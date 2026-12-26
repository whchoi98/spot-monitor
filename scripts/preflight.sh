#!/usr/bin/env bash
# Read-only checks before anything is deployed. Every AWS and kubectl call is a describe,
# get or list.
#
#   scripts/preflight.sh               one "- [PASS|FAIL|INFO] ..." line per check, IDs masked
#   scripts/preflight.sh --emit-env    the same, and writes infra/env.local.sh when every check passes
#
# infra/env.local.sh holds the real IDs. It is ignored by git and readable by its owner
# only; the IDs are never printed in full.
#
# Exit code 1 when any check fails.
set -u
# shellcheck disable=SC1091
. "$(dirname "${BASH_SOURCE[0]}")/deploy.sh"   # names and stack_status; sourcing runs nothing

CLUSTER="icn-eks-01"
KUBE_CONTEXT="icn-eks-01"   # the context is named on every kubectl call; the current context is never used
NODEPOOL="general"
MODELS="global.anthropic.claude-haiku-5-5 global.anthropic.claude-sonnet-5-6"
# the home Region comes from the one file that holds region codes
AWS_REGION=$(jq -r .homeRegion "$SM_ROOT/packages/shared/src/config/regions.json" 2>/dev/null)

emit=0
for arg in "$@"; do
  case "$arg" in
    --emit-env) emit=1 ;;
    *) echo "usage: $0 [--emit-env]" >&2; exit 2 ;;
  esac
done

fails=0
pass() { echo "- [PASS] $*"; }
fail() { echo "- [FAIL] $*"; fails=$((fails + 1)); }
info() { echo "- [INFO] $*"; }
# keeps the type prefix and the last four characters: "sg-…def0"
mask() { local v=$1; [ -n "$v" ] && printf '%s-…%s' "${v%%-*}" "${v: -4}"; }
awsr() { aws --region "$AWS_REGION" "$@"; }

echo "# Preflight"
echo ""
echo "Run at $(date -u +%Y-%m-%dT%H:%M:%SZ). Read-only. IDs are masked."
echo ""

# 1. the home Region and the caller
if [ -n "$AWS_REGION" ] && [ "$AWS_REGION" != "null" ]; then pass "home Region read from regions.json"; else fail "regions.json names no home Region"; AWS_REGION=""; fi
if [ -n "$(awsr sts get-caller-identity --query Arn --output text 2>/dev/null)" ]; then pass "the caller identity can be read"; else fail "the caller identity could not be read"; fi

# 2. tools
for tool in node docker kubectl aws envsubst jq sha256sum; do
  if command -v "$tool" >/dev/null 2>&1; then pass "tool: $tool"; else fail "tool missing: $tool"; fi
done
node_major=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
if [ "$node_major" -ge 24 ]; then pass "node $node_major (24 or later)"; else fail "node $node_major is older than 24"; fi
if docker buildx version >/dev/null 2>&1; then pass "tool: docker buildx"; else fail "tool missing: docker buildx"; fi

# 3. the kubectl context of that name points at the cluster
endpoint=$(awsr eks describe-cluster --name "$CLUSTER" --query cluster.endpoint --output text 2>/dev/null)
vpc_id=$(awsr eks describe-cluster --name "$CLUSTER" --query cluster.resourcesVpcConfig.vpcId --output text 2>/dev/null)
cluster_sg=$(awsr eks describe-cluster --name "$CLUSTER" --query cluster.resourcesVpcConfig.clusterSecurityGroupId --output text 2>/dev/null)
server=$(kube config view --minify -o jsonpath='{.clusters[0].cluster.server}' 2>/dev/null)
if [ -n "$endpoint" ] && [ "$server" = "$endpoint" ] && kube get ns -o name >/dev/null 2>&1; then
  pass "kubectl context '$KUBE_CONTEXT' points at $CLUSTER and lists namespaces"
else
  fail "kubectl context '$KUBE_CONTEXT' is missing, points at another cluster or cannot list namespaces"
fi

# igw_routes <subnet>: how many routes of the subnet's route table go to an internet gateway
igw_routes() {
  local tables
  tables=$(awsr ec2 describe-route-tables --filters "Name=association.subnet-id,Values=$1" --output json 2>/dev/null)
  if [ "$(printf '%s' "$tables" | jq -r '.RouteTables | length' 2>/dev/null)" = 0 ]; then
    # no explicit association: the main route table of the VPC applies
    tables=$(awsr ec2 describe-route-tables --filters "Name=vpc-id,Values=$vpc_id" "Name=association.main,Values=true" --output json 2>/dev/null)
  fi
  # a table that could not be read counts as public
  printf '%s' "$tables" | jq -r '[.RouteTables[0].Routes[] | select((.GatewayId // "") | startswith("igw-"))] | length' 2>/dev/null || echo 1
}

# 4. the nodes of the node pool sit in private subnets
node_azs=""
instances=$(kube get nodes -l "karpenter.sh/nodepool=$NODEPOOL" -o json 2>/dev/null | jq -r '.items[].spec.providerID | split("/") | .[-1]' | tr '\n' ' ')
if [ -z "${instances// /}" ]; then
  fail "node pool '$NODEPOOL' has no nodes to check"
else
  # shellcheck disable=SC2086
  node_info=$(awsr ec2 describe-instances --instance-ids $instances --output json 2>/dev/null \
    | jq -r '.Reservations[].Instances[] | "\(.SubnetId) \(.Placement.AvailabilityZone)"' | sort -u)
  public=0
  count=0
  while read -r subnet az; do
    [ -n "$subnet" ] || continue
    count=$((count + 1))
    node_azs="$node_azs $az"
    [ "$(igw_routes "$subnet")" = 0 ] || public=$((public + 1))
  done <<< "$node_info"
  if [ "$count" -gt 0 ] && [ "$public" = 0 ]; then
    pass "node pool '$NODEPOOL': $count node subnet(s), none has a route to an internet gateway"
  else
    fail "node pool '$NODEPOOL': $public of $count node subnet(s) have a route to an internet gateway"
  fi
fi

# 5. private subnets tagged for internal load balancers
alb_subnets=""
elb_info=$(awsr ec2 describe-subnets --filters "Name=vpc-id,Values=$vpc_id" "Name=tag:kubernetes.io/role/internal-elb,Values=1" --output json 2>/dev/null \
  | jq -r '.Subnets[] | "\(.SubnetId) \(.AvailabilityZone)"' | sort -k2)
elb_count=0
elb_public=0
elb_azs=""
# The ALB takes one tagged subnet in every AZ, not only the AZs that have a node now:
# Karpenter starts nodes in any AZ of the node pool, and a Pod in an AZ the ALB does not
# cover gets no traffic.
while read -r subnet az; do
  [ -n "$subnet" ] || continue
  elb_count=$((elb_count + 1))
  [ "$(igw_routes "$subnet")" = 0 ] || elb_public=$((elb_public + 1))
  case " $elb_azs " in
    *" $az "*) ;;
    *) elb_azs="$elb_azs $az"; alb_subnets="$alb_subnets,$subnet" ;;
  esac
done <<< "$elb_info"
alb_subnets=${alb_subnets#,}
if [ "$elb_count" -ge 2 ] && [ "$elb_public" = 0 ]; then
  pass "$elb_count subnets carry the internal-elb tag, none has a route to an internet gateway"
else
  fail "internal-elb subnets: $elb_count found, $elb_public of them with a route to an internet gateway (need two or more, all private)"
fi
uncovered=""
for az in $node_azs; do
  case " $elb_azs " in *" $az "*) ;; *) uncovered="$uncovered $az" ;; esac
done
if [ -n "$elb_azs" ] && [ -z "$uncovered" ]; then
  pass "the ALB subnets cover $(echo "$elb_azs" | wc -w) AZs, every AZ that has a node of the node pool among them"
else
  fail "nodes of the node pool run in AZs without an internal-elb subnet:${uncovered:- (no ALB subnet found)}"
fi

# 6. CloudFront VPC origin service security group
vpc_origin_sg=$(awsr ec2 describe-security-groups --filters "Name=vpc-id,Values=$vpc_id" "Name=group-name,Values=CloudFront-VPCOrigins-Service-SG" --output json 2>/dev/null | jq -r '.SecurityGroups[0].GroupId // empty')
if [ -n "$vpc_origin_sg" ]; then pass "CloudFront-VPCOrigins-Service-SG exists ($(mask "$vpc_origin_sg"))"; else fail "CloudFront-VPCOrigins-Service-SG not found in the cluster VPC"; fi

# 7. the cluster security group lets the load balancer controller's shared backend group reach port 8080
backend_sg=$(awsr ec2 describe-security-groups --filters "Name=vpc-id,Values=$vpc_id" "Name=tag:elbv2.k8s.aws/resource,Values=backend-sg" "Name=tag:elbv2.k8s.aws/cluster,Values=$CLUSTER" --output json 2>/dev/null | jq -r '.SecurityGroups[0].GroupId // empty')
allowed=$(awsr ec2 describe-security-groups --group-ids "$cluster_sg" --output json 2>/dev/null | jq -r --arg sg "$backend_sg" '
  [ .SecurityGroups[0].IpPermissions[]
    | select(any(.UserIdGroupPairs[]?; .GroupId == $sg))
    | select(.IpProtocol == "-1" or ((.FromPort // 0) <= 8080 and (.ToPort // 0) >= 8080)) ] | length')
if [ -n "$backend_sg" ] && [ "${allowed:-0}" -gt 0 ]; then
  pass "the cluster security group allows the shared backend group ($(mask "$backend_sg")) on port 8080"
else
  fail "the cluster security group does not allow the load balancer controller backend group on port 8080"
fi

# 8. the two inference profiles
for model in $MODELS; do
  status=$(awsr bedrock get-inference-profile --inference-profile-identifier "$model" --query status --output text 2>/dev/null)
  if [ "$status" = "ACTIVE" ]; then pass "inference profile $model is ACTIVE"; else fail "inference profile $model: ${status:-not found}"; fi
done

# 9. the Pods get their roles through EKS Pod Identity
addon=$(awsr eks describe-addon --cluster-name "$CLUSTER" --addon-name eks-pod-identity-agent --query addon.status --output text 2>/dev/null)
if [ "$addon" = "ACTIVE" ]; then pass "add-on eks-pod-identity-agent is ACTIVE"; else fail "add-on eks-pod-identity-agent: ${addon:-not installed}"; fi

# 10. what exists already (a fact, not a check: the scripts deploy over it)
existing=""
for stack in "$CORE_STACK" "$EDGE_STACK"; do
  status=$(stack_status "$stack")
  [ "$status" = "NONE" ] || existing="$existing $stack ($status),"
done
if kube get namespace "$NAMESPACE" -o name >/dev/null 2>&1; then existing="$existing namespace $NAMESPACE,"; fi
if [ -n "$existing" ]; then info "already there:${existing%,}"; else info "no stack or namespace named $PROJECT exists yet"; fi

echo ""
if [ "$fails" = 0 ]; then echo "Result: all checks passed."; else echo "Result: $fails check(s) failed."; fi

if [ "$emit" = 1 ]; then
  if [ "$fails" = 0 ]; then
    (
      umask 077
      cat > "$SM_ROOT/infra/env.local.sh" <<EOF
# Written by scripts/preflight.sh --emit-env. Real values: never commit this file.
export AWS_REGION="$AWS_REGION"
export CLUSTER_NAME="$CLUSTER"
export KUBE_CONTEXT="$KUBE_CONTEXT"
export VPC_ID="$vpc_id"
export ALB_SUBNET_IDS="$alb_subnets"
export VPC_ORIGIN_SG_ID="$vpc_origin_sg"
export CLUSTER_SG_ID="$cluster_sg"
export ALB_BACKEND_SG_ID="$backend_sg"
EOF
    )
    chmod 600 "$SM_ROOT/infra/env.local.sh"
    echo "infra/env.local.sh written (8 values)."
  else
    echo "infra/env.local.sh was not written."
  fi
fi

[ "$fails" = 0 ]
