#!/usr/bin/env bash
# Deletes everything Spot Monitor created, in the reverse order of the deployment.
#
#   scripts/cleanup.sh all --yes
#
# Run it only when the owner of the app has said so. What it deletes cannot be brought back:
# the snapshots in the bucket, the users of the pool. Of the table DynamoDB keeps a system
# backup for 35 days, because point-in-time recovery is on; after that its history is gone too.
# Without --yes it exits 2 and makes no call.
#
#   1. edge        the CloudFront distribution and the VPC origin (stack spot-monitor-edge).
#                  First, because its VPC origin points at the ALB.
#   2. manifests   the Ingress with its internal ALB, then the namespace spot-monitor and the
#                  node pool spot-monitor-gpu with its nodes
#   3. core        turns the deletion protection of the table off, empties the bucket, then
#                  stack spot-monitor-core (the stack empties the image repository itself)
#
# Between 2 and 3, when the forecast step was deployed: empties the model bucket, then stack
# spot-monitor-forecast (the stack empties the serving image repository itself). The serving
# server is gone with the namespace by then, so its Pod Identity association has no Pod.
#
# It handles only what carries the mark of the app: a stack and an ALB the tag
# Project=spot-monitor, the namespace and the node pool the label
# app.kubernetes.io/part-of=spot-monitor, a bucket a name that starts with spot-monitor. Every mark is checked before the first
# delete, and a check that cannot be made (the API or the cluster does not answer) counts
# as failed. What is already gone is skipped, so the command can be run again after a failure.
set -u
# shellcheck disable=SC1091
. "$(dirname "${BASH_SOURCE[0]}")/deploy.sh"

usage="usage: $0 all --yes   (deletes the edge stack, the namespace with its ALB and the core stack; --yes is required)"
target=${1:-}
yes=0
[ "$#" -gt 0 ] && shift
for arg in "$@"; do
  case "$arg" in
    --yes) yes=1 ;;
    *) echo "$usage" >&2; exit 2 ;;
  esac
done
if [ "$target" != "all" ] || [ "$yes" != 1 ]; then echo "$usage" >&2; exit 2; fi
load_env || exit 1

refuse() { echo "refused: $*" >&2; }
gone() { echo "deleted: $*"; }

# stack_mark <stack>: sets STACK_JSON (empty when the stack is not there). Fails when
# CloudFormation could not be asked or the stack does not carry the tag of the app.
stack_mark() {
  local tag
  if ! STACK_JSON=$(stack_json "$1" 2>/dev/null); then refuse "CloudFormation could not be asked about stack $1"; return 1; fi
  [ -n "$STACK_JSON" ] || return 0
  tag=$(printf '%s' "$STACK_JSON" | jq -r '[.Stacks[0].Tags[]? | select(.Key == "Project") | .Value][0] // ""')
  if [ "$tag" != "$PROJECT" ]; then refuse "stack $1 does not carry the tag Project=$PROJECT"; return 1; fi
}

# namespace_state: present, absent, or unknown when the cluster could not be asked
namespace_state() {
  local out
  if out=$(kube get namespace "$NAMESPACE" -o name 2>&1); then
    echo present
  elif echo "$out" | grep -q "NotFound"; then
    echo absent
  else
    echo unknown
  fi
}

# alb_lookup: sets ALB_ARN, empty when the ALB is not there. Fails when ELB could not be asked.
alb_lookup() {
  local out
  ALB_ARN=""
  if out=$(aws elbv2 describe-load-balancers --region "$AWS_REGION" --names "$ALB_NAME" --query "LoadBalancers[0].LoadBalancerArn" --output text 2>&1); then
    [ "$out" != "None" ] && ALB_ARN=$out
    return 0
  fi
  echo "$out" | grep -q "LoadBalancerNotFound"
}

# ---------------------------------------------------------------- every mark, before the first delete
stack_mark "$EDGE_STACK" || exit 1
has_edge=0; [ -n "$STACK_JSON" ] && has_edge=1
stack_mark "$CORE_STACK" || exit 1
has_core=0; [ -n "$STACK_JSON" ] && has_core=1
bucket=""; table=""
if [ "$has_core" = 1 ]; then
  bucket=$(json_output "$STACK_JSON" BucketName)
  table=$(json_output "$STACK_JSON" TableName)
  case "$bucket" in
    ""|"$PROJECT"*) ;;
    *) refuse "the data bucket's name does not start with $PROJECT"; exit 1 ;;
  esac
  case "$table" in
    ""|"$PROJECT"*) ;;
    *) refuse "the table's name does not start with $PROJECT"; exit 1 ;;
  esac
fi
stack_mark "$FORECAST_STACK" || exit 1
has_forecast=0; [ -n "$STACK_JSON" ] && has_forecast=1
model_bucket=""
if [ "$has_forecast" = 1 ]; then
  model_bucket=$(json_output "$STACK_JSON" ModelBucketName)
  case "$model_bucket" in
    ""|"$PROJECT"*) ;;
    *) refuse "the model bucket's name does not start with $PROJECT"; exit 1 ;;
  esac
fi
has_namespace=0
case "$(namespace_state)" in
  unknown) refuse "the cluster could not be asked about namespace $NAMESPACE"; exit 1 ;;
  present)
    has_namespace=1
    label=$(kube get namespace "$NAMESPACE" -o jsonpath='{.metadata.labels.app\.kubernetes\.io/part-of}' 2>/dev/null)
    if [ "$label" != "$PROJECT" ]; then refuse "namespace $NAMESPACE does not carry the label app.kubernetes.io/part-of=$PROJECT"; exit 1; fi ;;
esac
has_pool=0
if label=$(kube get nodepools.karpenter.sh "$GPU_POOL" -o jsonpath='{.metadata.labels.app\.kubernetes\.io/part-of}' 2>&1); then
  has_pool=1
  if [ "$label" != "$PROJECT" ]; then refuse "the node pool $GPU_POOL does not carry the label app.kubernetes.io/part-of=$PROJECT"; exit 1; fi
elif ! echo "$label" | grep -q "NotFound"; then
  refuse "the cluster could not be asked about the node pool $GPU_POOL"; exit 1
fi
if ! alb_lookup; then refuse "ELB could not be asked about ALB $ALB_NAME"; exit 1; fi
if [ -n "$ALB_ARN" ]; then
  tag=$(aws elbv2 describe-tags --region "$AWS_REGION" --resource-arns "$ALB_ARN" --query "TagDescriptions[0].Tags[?Key=='Project'].Value | [0]" --output text 2>/dev/null)
  if [ "$tag" != "$PROJECT" ]; then refuse "ALB $ALB_NAME does not carry the tag Project=$PROJECT"; exit 1; fi
fi

# delete_stack <stack>: deletes it and waits. One wait gives up after an hour; a CloudFront
# distribution with a VPC origin stays inside it.
delete_stack() {
  aws cloudformation delete-stack --region "$AWS_REGION" --stack-name "$1" || return 1
  if aws cloudformation wait stack-delete-complete --region "$AWS_REGION" --stack-name "$1"; then
    gone "stack $1"
  else
    echo "$1: $(stack_status "$1"). Failed resources:" >&2
    print_failures "$1" >&2
    return 1
  fi
}
stop() { echo "stopped at '$1'. Nothing after it was run; run the command again when the cause is gone." >&2; exit 1; }

# ---------------------------------------------------------------- 1. edge
if [ "$has_edge" = 1 ]; then delete_stack "$EDGE_STACK" || stop edge; else echo "$EDGE_STACK: not there"; fi

# ---------------------------------------------------------------- 2. manifests
if [ "$has_namespace" = 0 ] && [ -z "$ALB_ARN" ]; then
  echo "namespace $NAMESPACE and ALB $ALB_NAME: not there"
else
  if [ "$has_namespace" = 1 ]; then
    # the load balancer controller deletes the ALB before it lets the Ingress go
    kube -n "$NAMESPACE" delete ingress "$API_NAME" --ignore-not-found --wait=true --timeout=600s || stop manifests
  fi
  ALB_ARN=unknown
  for _ in $(seq 1 60); do
    alb_lookup && [ -z "$ALB_ARN" ] && break
    ALB_ARN=unknown
    sleep 10
  done
  if [ -n "$ALB_ARN" ]; then echo "ALB $ALB_NAME is still there after 10 minutes; the namespace was not deleted" >&2; stop manifests; fi
  if [ "$has_namespace" = 1 ]; then
    kube delete namespace "$NAMESPACE" --wait=true --timeout=600s || stop manifests
  fi
  gone "namespace $NAMESPACE and the internal ALB $ALB_NAME"
fi
# after the namespace: no Pod asks for a node of the pool any more
if [ "$has_pool" = 1 ]; then
  kube delete nodepools.karpenter.sh "$GPU_POOL" --wait=true --timeout=600s || stop manifests
  gone "the node pool $GPU_POOL"
fi

# ---------------------------------------------------------------- forecast (between 2 and 3)
if [ "$has_forecast" = 1 ]; then
  if [ -n "$model_bucket" ]; then
    aws s3 rm "s3://$model_bucket" --recursive --only-show-errors --region "$AWS_REGION" || stop forecast
    gone "the objects of the model bucket"
  fi
  delete_stack "$FORECAST_STACK" || stop forecast
else
  echo "$FORECAST_STACK: not there"
fi

# ---------------------------------------------------------------- 3. core
# unprotect_table <table>: turns its deletion protection off; a table that is gone already is fine
unprotect_table() {
  local out
  if ! out=$(aws dynamodb describe-table --region "$AWS_REGION" --table-name "$1" --query Table.DeletionProtectionEnabled --output text 2>&1); then
    echo "$out" | grep -q "ResourceNotFoundException" && return 0
    echo "DynamoDB could not be asked about the table $1" >&2
    return 1
  fi
  [ "$out" = True ] || return 0
  aws dynamodb update-table --region "$AWS_REGION" --table-name "$1" --no-deletion-protection-enabled >/dev/null || return 1
  # the table is UPDATING for some seconds, and a table in that state cannot be deleted
  aws dynamodb wait table-exists --region "$AWS_REGION" --table-name "$1"
}
if [ "$has_core" = 1 ]; then
  if [ -n "$table" ]; then unprotect_table "$table" || stop core; fi
  if [ -n "$bucket" ]; then
    aws s3 rm "s3://$bucket" --recursive --only-show-errors --region "$AWS_REGION" || stop core
    gone "the objects of the data bucket"
  fi
  delete_stack "$CORE_STACK" || stop core
else
  echo "$CORE_STACK: not there"
fi
