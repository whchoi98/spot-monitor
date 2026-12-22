#!/usr/bin/env bash
# Tests for scripts/{deploy,preflight,create-user,pause,cleanup}.sh. Nothing real is touched:
# the scripts run in a copy of the repository layout with fake `aws`, `kubectl`, `docker`
# and `sleep` commands first in PATH. The fakes keep the "account" and the "cluster" as
# files in a state folder and write every call to a log.
set -u

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

pass=0
fail=0
ok() { pass=$((pass + 1)); echo "PASS  $1"; }
no() { fail=$((fail + 1)); echo "FAIL  $1"; [ -n "${2:-}" ] && echo "$2" | sed 's/^/      /'; }

CONTEXT="icn-eks-01"
HOME_REGION=$(jq -r .homeRegion "$here/../packages/shared/src/config/regions.json")
ADDRESS="d111111abcdef8.cloudfront.net"

# ---------------------------------------------------------------- the fakes
mkdir -p "$tmp/bin"

cat > "$tmp/bin/aws" <<'FAKE'
#!/usr/bin/env bash
# state files
#   stack-<name>.json        StackStatus, Outputs, Parameters, Tags (absent: no such stack)
#   outputs-<name>.json      the outputs a stack gets when a change set is executed
#   changeset-<name>.json    the parameters of the last change set
#   no-changes               the next change set holds no change
#   execute-fails            executing a change set leaves the stack in a FAILED state
#   secret-versions, secret-value-<version>     the origin-verify secret
#   image-<tag>              the repository holds this tag
#   object-<key, / as _>     the bucket holds this object
#   alb                      the internal ALB exists (holds its Project tag)
#   user-<name>, password-<name>, refuse-password      the user pool
#   igw-<subnet>             the subnet's route table has a route to an internet gateway
#   broken                   a pattern: a matching call fails the way an unreachable service does
#   builds, build-<n>        how many builds were started, and the call that started build n
#   build-fails              a build ends as FAILED and leaves nothing
#   table                    the table exists; holds its deletion protection (True or False)
#   alarms                   the names of the alarms, one per line, each with its actions on or off
all="$*"
echo "aws $all" >> "$CALLS"
if [ -f "$STATE/broken" ] && echo "$all" | grep -qE "$(cat "$STATE/broken")"; then
  echo "An error occurred (ServiceUnavailable) when calling the operation" >&2
  exit 255
fi
arg() { local want=$1; shift; while [ "$#" -gt 0 ]; do [ "$1" = "$want" ] && { echo "$2"; return; }; shift; done; }
stack=$(arg --stack-name "$@")
query=$(arg --query "$@")
output=$(arg --output "$@")
file="$STATE/stack-$stack.json"
set_stack() { local t; t=$(mktemp); jq "$@" "$file" > "$t" && mv "$t" "$file"; }
current() { jq -r 'to_entries[] | select(.value | index("AWSCURRENT")) | .key' "$STATE/secret-versions"; }
case "$all" in
  *"cloudformation describe-stacks"*)
    [ -f "$file" ] || { echo "An error occurred (ValidationError) when calling the DescribeStacks operation: Stack with id $stack does not exist" >&2; exit 254; }
    case "$query" in
      "") jq '{Stacks: [.]}' "$file" ;;
      *StackStatus*) jq -r '.StackStatus' "$file" ;;
      *Tags*) jq -r '[.Tags[]? | select(.Key == "Project") | .Value][0] // "None"' "$file" ;;
      *"OutputKey=="*)
        key=${query#*OutputKey==\'}; key=${key%%\'*}
        jq -r --arg k "$key" '[.Outputs[]? | select(.OutputKey == $k) | .OutputValue][0] // "None"' "$file" ;;
      *) echo "fake aws: unexpected query: $query" >&2; exit 99 ;;
    esac ;;
  *"cloudformation get-template-summary"*)
    # the parameter names of the template file, read from its Parameters block
    template=$(arg --template-body "$@"); template=${template#file://}
    awk '/^Parameters:/ {on=1; next} /^[A-Za-z]/ {on=0} on && /^  [A-Za-z0-9]+:/ {sub(":.*", ""); sub("^  ", ""); print}' "$template" \
      | jq -R . | jq -s '{Parameters: map({ParameterKey: .})}' ;;
  *"cloudformation create-change-set"*)
    kind=$(arg --change-set-type "$@")
    if [ "$kind" = CREATE ]; then
      [ -f "$file" ] && [ "$(jq -r .StackStatus "$file")" != REVIEW_IN_PROGRESS ] && { echo "An error occurred (ValidationError): Stack [$stack] already exists" >&2; exit 254; }
      echo '{"StackStatus":"REVIEW_IN_PROGRESS","Outputs":[],"Parameters":[],"Tags":[]}' > "$file"
    else
      [ -f "$file" ] || { echo "An error occurred (ValidationError): Stack [$stack] does not exist" >&2; exit 254; }
    fi
    arg --parameters "$@" > "$STATE/changeset-$stack.json"
    jq -e 'type == "array"' "$STATE/changeset-$stack.json" >/dev/null || { echo "fake aws: --parameters is not a JSON list" >&2; exit 99; }
    echo '{"Id":"arn:test:changeset"}' ;;
  *"cloudformation wait change-set-create-complete"*) [ -f "$STATE/no-changes" ] && exit 255; exit 0 ;;
  *"cloudformation describe-change-set"*)
    if [ -f "$STATE/no-changes" ]; then echo "The submitted information didn't contain changes. Submit different information to create a change set."
    else echo '{"Changes":[{"ResourceChange":{"Action":"Add","LogicalResourceId":"Table","ResourceType":"AWS::DynamoDB::Table"}}]}'; fi ;;
  *"cloudformation delete-change-set"*) : ;;
  *"cloudformation execute-change-set"*)
    was=$(jq -r .StackStatus "$file")
    next=UPDATE; [ "$was" = REVIEW_IN_PROGRESS ] && next=CREATE
    if [ -f "$STATE/execute-fails" ]; then set_stack --arg s "${next}_FAILED" '.StackStatus = $s'; exit 0; fi
    outputs='[]'; [ -f "$STATE/outputs-$stack.json" ] && outputs=$(cat "$STATE/outputs-$stack.json")
    set_stack --arg s "${next}_COMPLETE" --argjson o "$outputs" --slurpfile c "$STATE/changeset-$stack.json" '
      ($c[0] | map(select(has("ParameterValue")))) as $new
      | .StackStatus = $s | .Outputs = $o | .Tags = [{Key: "Project", Value: "spot-monitor"}]
      | .Parameters = ([.Parameters[] | select(.ParameterKey as $k | ($new | map(.ParameterKey) | index($k)) | not)]
          + ($new | map({ParameterKey, ParameterValue})))' ;;
  *"cloudformation wait stack-"*"-complete"*)
    case "$all" in *stack-delete-complete*) [ ! -f "$file" ]; exit ;; esac
    jq -e '.StackStatus | test("FAILED") | not' "$file" >/dev/null ;;
  *"cloudformation describe-stack-events"*) echo '{"StackEvents":[]}' ;;
  *"cloudformation list-stack-resources"*) echo 12 ;;
  *"cloudformation delete-stack"*)
    # CloudFormation cannot delete a stack whose table is protected
    if [ "$stack" = spot-monitor-core ] && [ "$(cat "$STATE/table" 2>/dev/null)" = True ]; then set_stack '.StackStatus = "DELETE_FAILED"'; exit 0; fi
    rm -f "$file" ;;
  *"dynamodb describe-table"*)
    [ -f "$STATE/table" ] || { echo "An error occurred (ResourceNotFoundException) when calling the DescribeTable operation" >&2; exit 254; }
    cat "$STATE/table" ;;
  *"dynamodb update-table"*"--no-deletion-protection-enabled"*) echo False > "$STATE/table" ;;
  *"dynamodb wait table-exists"*) : ;;
  *"cloudwatch describe-alarms"*) [ -f "$STATE/alarms" ] && cut -d' ' -f1 "$STATE/alarms" | paste -s -d'\t'; exit 0 ;;
  *"cloudwatch disable-alarm-actions"*) sed -i 's/ .*/ off/' "$STATE/alarms" ;;
  *"cloudwatch enable-alarm-actions"*) sed -i 's/ .*/ on/' "$STATE/alarms" ;;
  *"secretsmanager describe-secret"*) jq '{VersionIdsToStages: .}' "$STATE/secret-versions" ;;
  *"secretsmanager get-secret-value"*)
    version=$(arg --version-id "$@"); [ -n "$version" ] || version=$(current)
    cat "$STATE/secret-value-$version" ;;
  *"ecr describe-images"*)
    tag=$(arg --image-ids "$@"); tag=${tag#imageTag=}
    [ -f "$STATE/image-$tag" ] || { echo "An error occurred (ImageNotFoundException) when calling the DescribeImages operation" >&2; exit 254; } ;;
  *"ecr get-login-password"*) echo "login-token" ;;
  *"s3api head-object"*)
    key=$(arg --key "$@")
    [ -f "$STATE/object-${key//\//_}" ] || { echo "An error occurred (404) when calling the HeadObject operation: Not Found" >&2; exit 254; }
    echo '{}' ;;
  *"s3api list-objects-v2"*) echo 7 ;;
  *"s3 rm"*) : ;;
  *"s3 cp"*)
    dest=""; for a in "$@"; do case "$a" in s3://*) dest=$a ;; esac; done
    key=${dest#s3://}; key=${key#*/}
    : > "$STATE/object-${key//\//_}" ;;
  *"codebuild start-build"*)
    n=$(( $(cat "$STATE/builds" 2>/dev/null || echo 0) + 1 ))
    echo "$n" > "$STATE/builds"
    echo "$all" > "$STATE/build-$n"
    echo "spot-monitor-chronos-build:test-$n" ;;
  *"codebuild batch-get-builds"*)
    id=$(arg --ids "$@"); n=${id##*-}
    if [ "$output" = json ]; then
      echo '{"builds":[{"phases":[{"phaseType":"BUILD","phaseStatus":"FAILED","contexts":[{"message":"exit status 1"}]}]}]}'
      exit 0
    fi
    if [ -f "$STATE/build-fails" ]; then echo FAILED; exit 0; fi
    # a build that succeeds leaves what it was started for: the image tag or the marker of the model copy
    call=$(cat "$STATE/build-$n")
    value() { echo "$call" | grep -oE "name=$1,value=[^,]+" | head -1 | sed 's/.*value=//'; }
    case "$call" in
      *"name=BUILD_MODE,value=image"*) : > "$STATE/image-$(value IMAGE_TAG)" ;;
      *"name=BUILD_MODE,value=model"*) : > "$STATE/object-models_$(value MODEL_NAME)_$(value MODEL_REVISION)__COMPLETE" ;;
    esac
    echo SUCCEEDED ;;
  *"elbv2 describe-load-balancers"*)
    [ -f "$STATE/alb" ] || { echo "An error occurred (LoadBalancerNotFound) when calling the DescribeLoadBalancers operation" >&2; exit 254; }
    if [ "$output" = json ]; then echo '{"LoadBalancers":[{"LoadBalancerArn":"arn:test:alb","DNSName":"internal-test.elb.test"}]}'; else echo "arn:test:alb"; fi ;;
  *"elbv2 describe-tags"*) cat "$STATE/alb" ;;
  *"cognito-idp admin-get-user"*)
    name=$(arg --username "$@")
    [ -f "$STATE/user-$name" ] || { echo "An error occurred (UserNotFoundException)" >&2; exit 254; } ;;
  *"cognito-idp admin-create-user"*) : > "$STATE/user-$(arg --username "$@")" ;;
  *"cognito-idp admin-set-user-password"*)
    [ "$(arg --password "$@")" = "file:///dev/stdin" ] || { echo "fake aws: the password was an argument" >&2; exit 99; }
    if [ -f "$STATE/refuse-password" ]; then
      cat > /dev/null
      echo "An error occurred (InvalidPasswordException): Password did not conform with policy" >&2
      exit 254
    fi
    cat > "$STATE/password-$(arg --username "$@")" ;;
  # ---- preflight (read-only calls)
  *"sts get-caller-identity"*) echo "arn:test:sts::assumed-role/test/session" ;;
  *"eks describe-cluster"*)
    case "$query" in
      *endpoint*) echo "https://cluster.test" ;;
      *vpcId*) echo "vpc-test" ;;
      *clusterSecurityGroupId*) echo "sg-cluster" ;;
    esac ;;
  *"eks describe-addon"*) echo "ACTIVE" ;;
  *"ec2 describe-instances"*)
    echo '{"Reservations":[{"Instances":[{"SubnetId":"subnet-na","Placement":{"AvailabilityZone":"zone-a"}},{"SubnetId":"subnet-nb","Placement":{"AvailabilityZone":"zone-b"}}]}]}' ;;
  *"ec2 describe-route-tables"*)
    subnet=$(echo "$all" | grep -oE 'association.subnet-id,Values=[^ ]+' | cut -d= -f2)
    if [ -n "$subnet" ] && [ -f "$STATE/igw-$subnet" ]; then
      echo '{"RouteTables":[{"Routes":[{"DestinationCidrBlock":"10.0.0.0/16","GatewayId":"local"},{"DestinationCidrBlock":"0.0.0.0/0","GatewayId":"igw-test"}]}]}'
    else
      echo '{"RouteTables":[{"Routes":[{"DestinationCidrBlock":"10.0.0.0/16","GatewayId":"local"},{"DestinationCidrBlock":"0.0.0.0/0","NatGatewayId":"nat-test"}]}]}'
    fi ;;
  *"ec2 describe-subnets"*)
    echo '{"Subnets":[{"SubnetId":"subnet-la","AvailabilityZone":"zone-a"},{"SubnetId":"subnet-lb","AvailabilityZone":"zone-b"},{"SubnetId":"subnet-lc","AvailabilityZone":"zone-c"}]}' ;;
  *"ec2 describe-security-groups"*)
    case "$all" in
      *CloudFront-VPCOrigins-Service-SG*) echo '{"SecurityGroups":[{"GroupId":"sg-origin"}]}' ;;
      *backend-sg*) echo '{"SecurityGroups":[{"GroupId":"sg-backend"}]}' ;;
      *) echo '{"SecurityGroups":[{"IpPermissions":[{"IpProtocol":"-1","UserIdGroupPairs":[{"GroupId":"sg-backend"}]}]}]}' ;;
    esac ;;
  *"bedrock get-inference-profile"*) echo "ACTIVE" ;;
  *) echo "fake aws: unexpected call: $all" >&2; exit 99 ;;
esac
FAKE

cat > "$tmp/bin/kubectl" <<'FAKE'
#!/usr/bin/env bash
# state files
#   namespace                the namespace exists (holds its part-of label)
#   cronjob-<name>           a CronJob; holds its suspend value
#   prices-active            how many more polls show a prices Job that still runs
#   job                      the backfill Job exists
#   job-polls, job-outcome   how many more polls show it running, then complete or failed
#   apply-fails              the server refuses the manifests
#   applied.yaml             the last manifests the server took
#   chronos, chronos-replicas    the serving Deployment exists (holds its model annotation), and its replicas
#   chronos-paused           the replicas a pause recorded on the serving Deployment (its annotation)
all="$*"
echo "kubectl $all" >> "$CALLS"
case "$all" in
  "--context icn-eks-01 "*) ;;
  *) echo "fake kubectl: called without --context icn-eks-01" >&2; exit 1 ;;
esac
if [ -f "$STATE/broken" ] && echo "$all" | grep -qE "$(cat "$STATE/broken")"; then
  echo "Unable to connect to the server" >&2
  exit 1
fi
countdown() { local n; n=$(cat "$STATE/$1" 2>/dev/null || echo 0); [ "$n" -gt 0 ] || return 1; echo $((n - 1)) > "$STATE/$1"; }
case "$all" in
  *"config view"*) echo "https://cluster.test" ;;
  *"apply"*"-f -"*)
    manifest=$(cat)
    if [ -f "$STATE/apply-fails" ]; then
      echo 'Error from server (InternalError): admission webhook denied the request' >&2
      exit 1
    fi
    [ -n "$manifest" ] || { echo "error: no objects passed to apply" >&2; exit 1; }
    case "$all" in *--dry-run*) exit 0 ;; esac
    echo "$manifest" > "$STATE/applied.yaml"
    echo "$manifest" | grep -q '^kind: Namespace' && echo "spot-monitor" > "$STATE/namespace"
    echo "$manifest" | grep -q '^kind: Job' && : > "$STATE/job"
    for name in $(echo "$manifest" | grep -A3 '^kind: CronJob' | grep -oE 'name: spot-monitor-[a-z]+' | cut -d' ' -f2); do
      [ -f "$STATE/cronjob-$name" ] || echo false > "$STATE/cronjob-$name"
    done
    value=$(echo "$manifest" | grep -oE '^  suspend: (true|false)' | awk '{print $2}')
    [ -n "$value" ] && echo "$value" > "$STATE/cronjob-spot-monitor-prices"
    if echo "$manifest" | grep -q '^  name: spot-monitor-chronos'; then
      echo "$manifest" | grep -oE 'spot-monitor/model: "[^"]+"' | cut -d'"' -f2 > "$STATE/chronos"
      echo "$manifest" | grep -oE '^  replicas: [0-9]+' | awk '{print $2}' > "$STATE/chronos-replicas"
    fi
    exit 0 ;;
  *"create namespace"*) : ;;
  *"get namespace"*jsonpath*) cat "$STATE/namespace" 2>/dev/null ;;
  *"get namespace"*|*"get ns spot-monitor"*)
    [ -f "$STATE/namespace" ] || { echo 'Error from server (NotFound): namespaces "spot-monitor" not found' >&2; exit 1; }
    echo "namespace/spot-monitor" ;;
  *"get ns"*) echo "namespace/default" ;;
  *"get nodes"*) echo '{"items":[{"spec":{"providerID":"aws:///zone-a/i-a"}},{"spec":{"providerID":"aws:///zone-b/i-b"}}]}' ;;
  *"get cronjobs -o json"*)
    for f in "$STATE"/cronjob-*; do
      [ -f "$f" ] || continue
      jq -n --arg n "${f##*/cronjob-}" --argjson s "$(cat "$f")" '{metadata: {name: $n}, spec: {suspend: $s}}'
    done | jq -s '{items: .}' ;;
  *"get cronjobs -o name"*)
    for f in "$STATE"/cronjob-*; do [ -f "$f" ] && echo "cronjob.batch/${f##*/cronjob-}"; done ;;
  *"patch cronjob"*)
    name=$(echo "$all" | grep -oE 'spot-monitor-[a-z]+' | head -1)
    [ -f "$STATE/cronjob-$name" ] || { echo "Error from server (NotFound): cronjobs.batch \"$name\" not found" >&2; exit 1; }
    echo "$all" | grep -oE '"suspend":(true|false)' | cut -d: -f2 > "$STATE/cronjob-$name" ;;
  *"get cronjob spot-monitor-prices"*) countdown prices-active && echo "spot-monitor-prices-1"; exit 0 ;;
  *"get job spot-monitor-backfill"*)
    [ -f "$STATE/job" ] || { echo 'Error from server (NotFound): jobs.batch "spot-monitor-backfill" not found' >&2; exit 1; }
    if countdown job-polls; then echo ""; elif [ "$(cat "$STATE/job-outcome" 2>/dev/null)" = failed ]; then echo "FailureTarget Failed"; else echo "SuccessCriteriaMet Complete"; fi ;;
  *"delete job"*) rm -f "$STATE/job" ;;
  *"logs"*) echo "last line of the job log" ;;
  *"rollout status"*) echo "deployment \"spot-monitor-api\" successfully rolled out" ;;
  *"get ingress"*) echo "internal-test-1234.region.elb.test" ;;
  *"get deployment spot-monitor-chronos"*)
    [ -f "$STATE/chronos" ] || { echo 'Error from server (NotFound): deployments.apps "spot-monitor-chronos" not found' >&2; exit 1; }
    case "$all" in
      *"-o name"*) echo "deployment.apps/spot-monitor-chronos" ;;
      *) jq -n --arg m "$(cat "$STATE/chronos")" --argjson r "$(cat "$STATE/chronos-replicas" 2>/dev/null || echo 1)" --arg p "$(cat "$STATE/chronos-paused" 2>/dev/null)" \
           '{metadata: {name: "spot-monitor-chronos", annotations: ({"spot-monitor/model": $m} + (if $p == "" then {} else {"spot-monitor/paused-replicas": $p} end))}, spec: {replicas: $r}, status: {readyReplicas: $r}}' ;;
    esac ;;
  *"annotate deployment/spot-monitor-chronos"*)
    [ -f "$STATE/chronos" ] || { echo 'Error from server (NotFound): deployments.apps "spot-monitor-chronos" not found' >&2; exit 1; }
    case "$all" in
      *"spot-monitor/paused-replicas-") rm -f "$STATE/chronos-paused" ;;
      *) echo "$all" | grep -oE 'spot-monitor/paused-replicas=[0-9]+' | cut -d= -f2 > "$STATE/chronos-paused" ;;
    esac ;;
  *"scale deployment/spot-monitor-chronos"*)
    [ -f "$STATE/chronos" ] || { echo 'Error from server (NotFound): deployments.apps "spot-monitor-chronos" not found' >&2; exit 1; }
    echo "$all" | grep -oE 'replicas=[0-9]+' | cut -d= -f2 > "$STATE/chronos-replicas" ;;
  *"get pods"*"spot-monitor-chronos"*) echo "node-test" ;;
  *"get node "*) echo "g6.xlarge" ;;
  *"get pods"*) printf 'pod/a\npod/b\n' ;;
  *"get deployments"*) printf 'deployment/a\nservice/b\ningress/c\n' ;;
  *"delete ingress"*) rm -f "$STATE/alb" ;;   # the controller removes the ALB with the Ingress
  *"delete namespace"*) rm -f "$STATE/namespace" "$STATE"/cronjob-* ;;
  *) echo "fake kubectl: unexpected call: $all" >&2; exit 99 ;;
esac
FAKE

cat > "$tmp/bin/docker" <<'FAKE'
#!/usr/bin/env bash
echo "docker $*" >> "$CALLS"
case "$*" in
  "buildx version") ;;
  "push "*) ref=${*#push }; : > "$STATE/image-${ref##*:}" ;;
  login*) cat > /dev/null ;;
esac
exit 0
FAKE

printf '#!/usr/bin/env bash\nexit 0\n' > "$tmp/bin/sleep"
chmod +x "$tmp/bin/"*

# ---------------------------------------------------------------- one run
SECRET_VALUE="OriginVerifyValueOnlyForTheseTestsAaBbCc"
CORE_OUTPUTS='[["RepositoryUri","registry.test/spot-monitor"],["TableName","spot-monitor"],["BucketName","spot-monitor-data-test"],
  ["CognitoDomain","login.auth.test"],["UserPoolClientId","client-test"],["UserPoolId","pool-test"],["CookieKeySecretArn","arn:test:cookie"],
  ["AlbSecurityGroupId","sg-alb"],["OriginVerifySecretArn","arn:test:origin"]]'

# The repository address of a real stack starts with the account number; this one starts with
# the example number of the documentation, so a test can look for it in the output.
FORECAST_OUTPUTS='[["ChronosRepositoryUri","111122223333.registry.test/spot-monitor-chronos"],
  ["ModelBucketName","spot-monitor-forecast-modelbucket-test"],["BuildProjectName","spot-monitor-chronos-build"]]'

# fresh: the core stack is deployed, nothing else is. No namespace, no image, no price state.
fresh() {
  root="$tmp/root-$((pass + fail))"
  rm -rf "$root"
  mkdir -p "$root/scripts" "$root/infra/k8s" "$root/state" "$root/packages/shared/src/config" "$root/packages/api/src" \
    "$root/packages/api/node_modules/dep" "$root/packages/api/dist"
  local script
  for script in deploy preflight create-user pause cleanup; do
    [ -f "$here/$script.sh" ] && cp "$here/$script.sh" "$root/scripts/"
  done
  echo "// test" > "$root/scripts/check-web-dist.mjs"
  echo "// test" > "$root/scripts/bedrock-check.mjs"
  cp "$here/../infra/core.yaml" "$here/../infra/edge.yaml" "$root/infra/"
  [ -f "$here/../infra/forecast.yaml" ] && cp "$here/../infra/forecast.yaml" "$root/infra/"
  [ -d "$here/../serving" ] && cp -r "$here/../serving" "$root/"
  cp "$here/../infra/k8s/"*.yaml "$root/infra/k8s/"
  cp "$here/../packages/shared/src/config/regions.json" "$root/packages/shared/src/config/"
  cp "$here/../Dockerfile" "$root/"
  echo '{"name":"test"}' > "$root/package.json"
  echo '{"lockfileVersion":3}' > "$root/package-lock.json"
  echo '{}' > "$root/tsconfig.json"
  echo 'export const a = 1;' > "$root/packages/api/src/a.ts"
  echo 'module.exports = 1;' > "$root/packages/api/node_modules/dep/index.js"
  echo 'export const a = 1;' > "$root/packages/api/dist/a.js"
  cat > "$root/infra/env.local.sh" <<ENV
export AWS_REGION="$HOME_REGION"
export CLUSTER_NAME="icn-eks-01"
export KUBE_CONTEXT="$CONTEXT"
export VPC_ID="vpc-test"
export ALB_SUBNET_IDS="subnet-la,subnet-lb"
export VPC_ORIGIN_SG_ID="sg-origin"
export CLUSTER_SG_ID="sg-cluster"
export ALB_BACKEND_SG_ID="sg-backend"
ENV
  jq -n --argjson o "$CORE_OUTPUTS" '$o | map({OutputKey: .[0], OutputValue: .[1]})' > "$root/state/outputs-spot-monitor-core.json"
  jq -n --slurpfile o "$root/state/outputs-spot-monitor-core.json" '{StackStatus: "CREATE_COMPLETE", Outputs: $o[0],
    Tags: [{Key: "Project", Value: "spot-monitor"}],
    Parameters: [{ParameterKey: "VpcId", ParameterValue: "vpc-test"}, {ParameterKey: "PublicBaseUrl", ParameterValue: "https://pending.invalid"}]}' \
    > "$root/state/stack-spot-monitor-core.json"
  jq -n --argjson o "$FORECAST_OUTPUTS" '$o | map({OutputKey: .[0], OutputValue: .[1]})' > "$root/state/outputs-spot-monitor-forecast.json"
  echo '{"v1":["AWSCURRENT"]}' > "$root/state/secret-versions"
  printf '%s' "$SECRET_VALUE" > "$root/state/secret-value-v1"
  : > "$root/calls"
}
# run <script> <args...>: sets out, code and calls. Standard input is empty.
run() {
  local script=$1; shift
  out=$(PATH="$tmp/bin:$PATH" STATE="$root/state" CALLS="$root/calls" bash "$root/scripts/$script" "$@" 2>&1 < /dev/null)
  code=$?
  calls=$(cat "$root/calls")
}
# run_stdin <text> <script> <args...>: the same with text on standard input
run_stdin() {
  local text=$1 script=$2; shift 2
  out=$(printf '%s' "$text" | PATH="$tmp/bin:$PATH" STATE="$root/state" CALLS="$root/calls" bash "$root/scripts/$script" "$@" 2>&1)
  code=$?
  calls=$(cat "$root/calls")
}
report() { printf 'exit %s\n%s\n-- calls\n%s' "$code" "$out" "$calls"; }
called() { echo "$calls" | grep -cE -- "$1"; }
state() { cat "$root/state/$1" 2>/dev/null; }
no_core() { rm -f "$root/state/stack-spot-monitor-core.json"; }
# the edge stack is deployed and CloudFront sends version v1
with_edge() {
  jq -n --arg d "$ADDRESS" '{StackStatus: "CREATE_COMPLETE", Tags: [{Key: "Project", Value: "spot-monitor"}],
    Outputs: [{OutputKey: "DistributionDomainName", OutputValue: $d}],
    Parameters: [{ParameterKey: "OriginVerifyVersion", ParameterValue: "v1"}]}' > "$root/state/stack-spot-monitor-edge.json"
}
# the image of the tree is in the repository
with_image() { run deploy.sh image; : > "$root/calls"; }
# the namespace and its five CronJobs exist, none suspended
with_cluster() {
  echo "spot-monitor" > "$root/state/namespace"
  for job in prices scores advisor catalog models; do echo false > "$root/state/cronjob-spot-monitor-$job"; done
}
with_price_state() { : > "$root/state/object-state_prices_$HOME_REGION.json.gz"; }
# the forecast stack is deployed
with_forecast() {
  jq -n --slurpfile o "$root/state/outputs-spot-monitor-forecast.json" '{StackStatus: "CREATE_COMPLETE", Outputs: $o[0],
    Tags: [{Key: "Project", Value: "spot-monitor"}], Parameters: [{ParameterKey: "ClusterName", ParameterValue: "icn-eks-01"}]}' \
    > "$root/state/stack-spot-monitor-forecast.json"
}
# the serving Deployment runs one Pod with the model of the label
with_chronos() { echo "${1:-chronos-3-base@b65dbfd2}" > "$root/state/chronos"; echo 1 > "$root/state/chronos-replicas"; }
# the forecast CronJob exists; $1 is its suspend value
with_forecast_job() { echo "${1:-false}" > "$root/state/cronjob-spot-monitor-forecast"; }

# ---------------------------------------------------------------- deploy.sh core
name="core --dry-run on a new stack makes a CREATE change set, never executes it and leaves no stack behind"
fresh; no_core; run deploy.sh core --dry-run
if [ "$code" = 0 ] && [ "$(called 'create-change-set .*--change-set-type CREATE')" = 1 ] && [ "$(called execute-change-set)" = 0 ] \
    && [ "$(called delete-change-set)" = 1 ] && [ ! -f "$root/state/stack-spot-monitor-core.json" ]; then ok "$name"; else no "$name" "$(report)"; fi

name="core --dry-run on a new stack waits until the empty stack is deleted, so a deployment right after it finds none"
fresh; no_core; run deploy.sh core --dry-run
steps=$(echo "$calls" | grep -- '--stack-name spot-monitor-core' | grep -oE 'cloudformation delete-stack|wait stack-delete-complete' | tr '\n' ' ')
if [ "$code" = 0 ] && [ "$steps" = "cloudformation delete-stack wait stack-delete-complete " ]; then ok "$name"; else no "$name" "steps: $steps $(report)"; fi

name="core --dry-run on a deployed stack makes an UPDATE change set and never executes it or deletes the stack"
fresh; run deploy.sh core --dry-run
if [ "$code" = 0 ] && [ "$(called 'create-change-set .*--change-set-type UPDATE')" = 1 ] && [ "$(called execute-change-set)" = 0 ] \
    && [ "$(called delete-stack)" = 0 ] && [ -f "$root/state/stack-spot-monitor-core.json" ]; then ok "$name"; else no "$name" "$(report)"; fi

name="core executes the change set with rollback disabled and names the values of the environment file"
fresh; no_core; run deploy.sh core
params=$(state changeset-spot-monitor-core.json)
if [ "$code" = 0 ] && [ "$(called 'execute-change-set .*--disable-rollback')" = 1 ] && [ "$(called 'wait stack-create-complete')" = 1 ] \
    && [ "$(called 'create-change-set .*--capabilities CAPABILITY_NAMED_IAM .*--tags Key=Project,Value=spot-monitor')" = 1 ] \
    && [ "$(echo "$params" | jq -r 'map("\(.ParameterKey)=\(.ParameterValue)") | sort | join(" ")')" = "ClusterName=icn-eks-01 ClusterSecurityGroupId=sg-cluster VpcId=vpc-test VpcOriginSecurityGroupId=sg-origin" ] \
    && [ "$(jq -r .StackStatus "$root/state/stack-spot-monitor-core.json")" = CREATE_COMPLETE ]; then ok "$name"; else no "$name" "$(report)"; fi

name="core on a deployed stack keeps the callback address: a parameter it does not name uses the previous value"
fresh; run deploy.sh core
params=$(state changeset-spot-monitor-core.json)
if [ "$code" = 0 ] && [ "$(echo "$params" | jq -c '.[] | select(.ParameterKey == "PublicBaseUrl")')" = '{"ParameterKey":"PublicBaseUrl","UsePreviousValue":true}' ] \
    && [ "$(called 'wait stack-update-complete')" = 1 ]; then ok "$name"; else no "$name" "$(report)"; fi

name="core with nothing to change ends well without executing a change set"
fresh; : > "$root/state/no-changes"; run deploy.sh core
if [ "$code" = 0 ] && [ "$(called execute-change-set)" = 0 ] && echo "$out" | grep -q "no changes"; then ok "$name"; else no "$name" "$(report)"; fi

name="core that fails reports the failure and deletes nothing"
fresh; : > "$root/state/execute-fails"; run deploy.sh core
if [ "$code" != 0 ] && [ "$(called delete-stack)" = 0 ] && echo "$out" | grep -q "UPDATE_FAILED"; then ok "$name"; else no "$name" "$(report)"; fi

name="a stack CloudFormation does not answer about is never taken for a missing one"
fresh; echo "describe-stacks" > "$root/state/broken"; run deploy.sh core
if [ "$code" != 0 ] && [ "$(called create-change-set)" = 0 ] && echo "$out" | grep -q "could not be asked"; then ok "$name"; else no "$name" "$(report)"; fi

# ---------------------------------------------------------------- deploy.sh image
tag_of() { echo "$out" | grep -oE 'image tag: [0-9a-f]+' | awk '{print $3}'; }
name="image tags the build with 12 hex characters of a hash, builds for arm64 and pushes it"
fresh; run deploy.sh image; first=$(tag_of)
if [ "$code" = 0 ] && [[ "$first" =~ ^[0-9a-f]{12}$ ]] && [ "$(called "docker buildx build .*--platform linux/arm64 .*-t registry.test/spot-monitor:$first")" = 1 ] \
    && [ "$(called "docker push registry.test/spot-monitor:$first")" = 1 ]; then ok "$name"; else no "$name" "$(report)"; fi

name="the same files give the same tag, and a tag the repository holds is not built again"
: > "$root/calls"; run deploy.sh image
if [ "$code" = 0 ] && [ "$(tag_of)" = "$first" ] && [ "$(called 'docker (buildx build|push)')" = 0 ]; then ok "$name"; else no "$name" "$(report)"; fi

name="a file in node_modules or dist does not change the tag"
echo "changed" > "$root/packages/api/node_modules/dep/index.js"; echo "changed" > "$root/packages/api/dist/a.js"
run deploy.sh image --dry-run
if [ "$code" = 0 ] && [ "$(tag_of)" = "$first" ]; then ok "$name"; else no "$name" "$(report)"; fi

name="a changed source file, lock file, Dockerfile or root manifest each change the tag"
same=""
for file in packages/api/src/a.ts package-lock.json Dockerfile package.json scripts/bedrock-check.mjs; do
  cp "$root/$file" "$root/keep"; echo "# changed" >> "$root/$file"
  run deploy.sh image --dry-run
  [ "$(tag_of)" != "$first" ] && [[ "$(tag_of)" =~ ^[0-9a-f]{12}$ ]] || same="$same $file"
  cp "$root/keep" "$root/$file"
done
run deploy.sh image --dry-run
if [ -z "$same" ] && [ "$(tag_of)" = "$first" ] && [ "$(called 'docker (buildx build|push)')" = 0 ]; then ok "$name"; else no "$name" "no new tag for:$same"$'\n'"$(report)"; fi

name="image without the core stack says to deploy core first"
fresh; no_core; run deploy.sh image
if [ "$code" != 0 ] && echo "$out" | grep -q "deploy core first" && [ "$(called docker)" = 0 ]; then ok "$name"; else no "$name" "$(report)"; fi

# ---------------------------------------------------------------- deploy.sh manifests
name="manifests applies the four files with every variable filled and names the context on every kubectl call"
fresh; with_image; run deploy.sh manifests
applied=$(state applied.yaml)
if [ "$code" = 0 ] && [ "$(called '^kubectl ')" -gt 0 ] && [ "$(called '^kubectl ')" = "$(called "^kubectl --context $CONTEXT ")" ] \
    && ! echo "$applied" | grep -v '^ *#' | grep -q '\${' \
    && [ "$(echo "$applied" | grep -c '^kind: ')" = 13 ] && ! echo "$applied" | grep -q '^kind: Job' \
    && echo "$applied" | grep -q "image: registry.test/spot-monitor:[0-9a-f]\{12\}$" \
    && echo "$applied" | grep -q "\"values\":\[\"$SECRET_VALUE\"\]" \
    && echo "$applied" | grep -q "subnets: subnet-la,subnet-lb" && echo "$applied" | grep -q "security-groups: 'sg-alb,sg-backend'" \
    && echo "$applied" | grep -q '{ name: ACCESS, value: "public" }' \
    && ! echo "$out" | grep -q "$SECRET_VALUE"; then ok "$name"; else no "$name" "$(report)"; fi

name="manifests creates the prices job suspended while the price state of the home Region is missing"
if [ "$(state cronjob-spot-monitor-prices)" = true ] && [ "$(called "s3api head-object .*--key state/prices/$HOME_REGION.json.gz")" = 1 ] \
    && [ "$(state cronjob-spot-monitor-scores)" = false ]; then ok "$name"; else no "$name" "$(report)"; fi

name="manifests leaves the prices job running once the price state exists"
fresh; with_image; with_price_state; run deploy.sh manifests
if [ "$code" = 0 ] && [ "$(state cronjob-spot-monitor-prices)" = false ]; then ok "$name"; else no "$name" "$(report)"; fi

name="manifests keeps the prices job suspended while a pause is on"
fresh; with_image; with_price_state; with_cluster; with_chronos; echo true > "$root/state/cronjob-spot-monitor-scores"; run deploy.sh manifests
if [ "$code" = 0 ] && [ "$(state cronjob-spot-monitor-prices)" = true ]; then ok "$name"; else no "$name" "$(report)"; fi

name="manifests without the serving Deployment says to run forecast first and applies nothing"
fresh; with_image; with_cluster; run deploy.sh manifests
if [ "$code" != 0 ] && [ "$(called 'apply -f -')" = 0 ] && echo "$out" | grep -q "deploy.sh forecast first"; then ok "$name"; else no "$name" "$(report)"; fi

name="manifests applies the forecast job once the serving Deployment exists, at 0 Pods as well"
fresh; with_image; with_cluster; with_chronos; echo 0 > "$root/state/chronos-replicas"; run deploy.sh manifests
if [ "$code" = 0 ] && [ "$(called 'apply -f -')" = 1 ] && grep -q "name: spot-monitor-forecast" "$root/state/applied.yaml" \
    && grep -q 'CHRONOS_URL, value: "http://spot-monitor-chronos.spot-monitor.svc:8080"' "$root/state/applied.yaml"; then ok "$name"; else no "$name" "$(report)"; fi

name="manifests suspends the forecast job it creates while the serving has 0 Pods, and does not take that for a pause"
fresh; with_image; with_price_state; with_cluster; with_chronos; echo 0 > "$root/state/chronos-replicas"; run deploy.sh manifests
if [ "$code" = 0 ] && [ "$(state cronjob-spot-monitor-forecast)" = true ] && [ "$(state cronjob-spot-monitor-prices)" = false ] \
    && [ "$(called 'patch cronjob spot-monitor-forecast .*"suspend":true')" = 1 ] \
    && [ "$(echo "$calls" | grep -nE 'apply -f -|patch cronjob spot-monitor-forecast' | sed -E 's/^[0-9]+:.*(apply|patch).*/\1/' | tr '\n' ' ')" = "apply patch " ]; then ok "$name"; else no "$name" "$(report)"; fi

name="manifests after forecast --off leaves the forecast job suspended and the prices job running"
fresh; with_image; with_price_state; with_cluster; with_forecast; with_forecast_job; with_chronos; run deploy.sh forecast --off; run deploy.sh manifests
if [ "$code" = 0 ] && [ "$(state cronjob-spot-monitor-forecast)" = true ] && [ "$(state cronjob-spot-monitor-prices)" = false ] \
    && [ "$(state chronos-replicas)" = 0 ]; then ok "$name"; else no "$name" "$(report)"; fi

name="manifests leaves the forecast job alone while the serving has a Pod"
fresh; with_image; with_price_state; with_cluster; with_forecast_job; with_chronos; run deploy.sh manifests
if [ "$code" = 0 ] && [ "$(state cronjob-spot-monitor-forecast)" = false ] && [ "$(called 'patch cronjob')" = 0 ]; then ok "$name"; else no "$name" "$(report)"; fi

name="a forecast job that could not be suspended fails manifests after the apply"
fresh; with_image; with_price_state; with_cluster; with_chronos; echo 0 > "$root/state/chronos-replicas"; echo "patch cronjob" > "$root/state/broken"; run deploy.sh manifests
if [ "$code" != 0 ] && [ "$(called 'apply -f -')" = 1 ] && echo "$out" | grep -q "spot-monitor-forecast: could not be changed"; then ok "$name"; else no "$name" "$(report)"; fi

name="the first manifests of an installation applies, and says that forecast comes next"
fresh; with_image; run deploy.sh manifests
if [ "$code" = 0 ] && [ "$(called 'apply -f -')" = 1 ] && echo "$out" | grep -q "deploy.sh forecast next"; then ok "$name"; else no "$name" "$(report)"; fi

name="a cluster that cannot be asked about the serving Deployment stops manifests"
fresh; with_image; with_cluster; with_chronos; echo "get deployment" > "$root/state/broken"; run deploy.sh manifests
if [ "$code" != 0 ] && [ "$(called 'apply -f -')" = 0 ] && echo "$out" | grep -q "could not be asked about the Deployment"; then ok "$name"; else no "$name" "$(report)"; fi

name="a cluster that cannot be asked about the namespace stops manifests: it is never taken for a first installation"
fresh; with_image; with_cluster; with_chronos; echo "get namespace" > "$root/state/broken"; run deploy.sh manifests
if [ "$code" != 0 ] && [ "$(called 'apply -f -')" = 0 ] && echo "$out" | grep -q "could not be asked about the namespace" \
    && ! echo "$out" | grep -q "first installation"; then ok "$name"; else no "$name" "$(report)"; fi

name="manifests stops with a message when the core outputs are missing, and applies nothing"
fresh; with_image; echo '[]' > "$root/state/outputs-spot-monitor-core.json"
jq '.Outputs = []' "$root/state/stack-spot-monitor-core.json" > "$root/keep" && mv "$root/keep" "$root/state/stack-spot-monitor-core.json"
run deploy.sh manifests
if [ "$code" != 0 ] && echo "$out" | grep -q "deploy core first" && [ "$(called 'kubectl .*apply')" = 0 ]; then ok "$name"; else no "$name" "$(report)"; fi

name="manifests without the core stack says so and applies nothing"
fresh; no_core; run deploy.sh manifests
if [ "$code" != 0 ] && echo "$out" | grep -q "deploy core first" && [ "$(called 'kubectl .*apply')" = 0 ]; then ok "$name"; else no "$name" "$(report)"; fi

name="manifests refuses an image tag the repository does not hold"
fresh; run deploy.sh manifests
if [ "$code" != 0 ] && echo "$out" | grep -q "deploy.sh image first" && [ "$(called 'kubectl .*apply')" = 0 ]; then ok "$name"; else no "$name" "$(report)"; fi

name="a bucket that could not be asked stops manifests: the prices job is never started on a guess"
fresh; with_image; echo "s3api head-object" > "$root/state/broken"; run deploy.sh manifests
if [ "$code" != 0 ] && [ "$(called 'kubectl .*apply')" = 0 ] && echo "$out" | grep -q "could not be asked"; then ok "$name"; else no "$name" "$(report)"; fi

name="a core stack CloudFormation does not answer about never sets a placeholder address"
fresh; with_image; echo "describe-stacks.*spot-monitor-core" > "$root/state/broken"; run deploy.sh manifests
if [ "$code" != 0 ] && [ "$(called 'kubectl .*apply')" = 0 ] && echo "$out" | grep -q "could not be asked"; then ok "$name"; else no "$name" "$(report)"; fi

name="an empty kubectl context stops manifests before kubectl runs"
fresh; with_image; sed -i 's/^export KUBE_CONTEXT=.*/export KUBE_CONTEXT=""/' "$root/infra/env.local.sh"; run deploy.sh manifests
if [ "$code" != 0 ] && [ "$(called '^kubectl ')" = 0 ] && echo "$out" | grep -q "KUBE_CONTEXT"; then ok "$name"; else no "$name" "$(report)"; fi

name="manifests --dry-run asks the server to try the objects and changes nothing"
fresh; with_image; with_cluster; run deploy.sh manifests --dry-run
if [ "$code" = 0 ] && [ "$(called 'kubectl .*apply --dry-run=server')" = 1 ] && [ -z "$(state applied.yaml)" ]; then ok "$name"; else no "$name" "$(report)"; fi

name="an environment file for another Region is refused"
fresh; sed -i 's/^export AWS_REGION=.*/export AWS_REGION="xx-test-1"/' "$root/infra/env.local.sh"; run deploy.sh status
if [ "$code" != 0 ] && [ -z "$calls" ] && echo "$out" | grep -q "preflight"; then ok "$name"; else no "$name" "$(report)"; fi

# ---------------------------------------------------------------- deploy.sh backfill
# the order of the calls that matter, one word each
order() { echo "$calls" | grep -oE 'patch cronjob spot-monitor-prices .*"suspend":(true|false)|apply -f -|delete job|get job' \
  | sed -E 's/.*"suspend":true/suspend/; s/.*"suspend":false/resume/; s/apply -f -/create/; s/delete job/delete/; s/get job/poll/' | uniq | tr '\n' ' '; }

name="backfill suspends the prices job, creates the Job, waits for it and resumes the prices job"
fresh; with_image; with_cluster; echo 3 > "$root/state/job-polls"; run deploy.sh backfill
if [ "$code" = 0 ] && [ "$(order)" = "suspend poll delete create poll resume " ] && [ "$(state cronjob-spot-monitor-prices)" = false ] \
    && grep -q '^kind: Job' "$root/state/applied.yaml" && ! grep -v '^ *#' "$root/state/applied.yaml" | grep -q '\${' \
    && [ "$(called 'get job')" -ge 4 ]; then ok "$name"; else no "$name" "$(order)"$'\n'"$(report)"; fi

name="backfill resumes the prices job even when the Job fails, and the run fails"
fresh; with_image; with_cluster; echo failed > "$root/state/job-outcome"; run deploy.sh backfill
if [ "$code" != 0 ] && [ "$(state cronjob-spot-monitor-prices)" = false ] && [ "$(order)" = "suspend poll delete create poll resume " ] \
    && echo "$out" | grep -q "last line of the job log"; then ok "$name"; else no "$name" "$(order)"$'\n'"$(report)"; fi

name="backfill waits for a prices Job that still runs before it creates its own"
fresh; with_image; with_cluster; echo 2 > "$root/state/prices-active"; run deploy.sh backfill
before=$(echo "$calls" | grep -n 'get cronjob spot-monitor-prices' | tail -1 | cut -d: -f1)
created=$(echo "$calls" | grep -n 'apply -f -' | head -1 | cut -d: -f1)
if [ "$code" = 0 ] && [ "$(called 'get cronjob spot-monitor-prices')" = 3 ] && [ "$before" -lt "$created" ]; then ok "$name"; else no "$name" "$(report)"; fi

name="backfill joins a Job that already runs: it is not deleted or created again"
fresh; with_image; with_cluster; : > "$root/state/job"; echo 2 > "$root/state/job-polls"; run deploy.sh backfill
if [ "$code" = 0 ] && [ "$(called 'delete job')" = 0 ] && [ "$(called 'apply -f -')" = 0 ] && [ "$(state cronjob-spot-monitor-prices)" = false ]; then ok "$name"; else no "$name" "$(report)"; fi

name="backfill during a pause leaves the prices job suspended afterwards"
fresh; with_image; with_cluster; for job in prices scores advisor catalog models; do echo true > "$root/state/cronjob-spot-monitor-$job"; done
run deploy.sh backfill
if [ "$code" = 0 ] && [ "$(state cronjob-spot-monitor-prices)" = true ] && grep -q '^kind: Job' "$root/state/applied.yaml"; then ok "$name"; else no "$name" "$(report)"; fi

name="backfill before the manifests are applied says so and creates nothing"
fresh; with_image; run deploy.sh backfill
if [ "$code" != 0 ] && [ "$(called 'apply -f -')" = 0 ] && echo "$out" | grep -q "deploy.sh manifests"; then ok "$name"; else no "$name" "$(report)"; fi

name="backfill --dry-run changes nothing"
fresh; with_image; with_cluster; run deploy.sh backfill --dry-run
if [ "$code" = 0 ] && [ "$(called 'patch cronjob')" = 0 ] && [ "$(called 'delete job')" = 0 ] && [ -z "$(state applied.yaml)" ]; then ok "$name"; else no "$name" "$(report)"; fi

# ---------------------------------------------------------------- deploy.sh edge, callback, status
name="edge names the ALB and the current version of the origin-verify secret"
fresh; : > "$root/state/alb"; run deploy.sh edge
params=$(state changeset-spot-monitor-edge.json | jq -r 'map("\(.ParameterKey)=\(.ParameterValue)") | sort | join(" ")')
if [ "$code" = 0 ] && [ "$params" = "AlbArn=arn:test:alb AlbDnsName=internal-test.elb.test OriginVerifySecretArn=arn:test:origin OriginVerifyVersion=v1" ] \
    && [ "$(called 'execute-change-set .*--disable-rollback')" = 1 ]; then ok "$name"; else no "$name" "$params"$'\n'"$(report)"; fi

name="edge before the manifests says the ALB does not exist"
fresh; run deploy.sh edge
if [ "$code" != 0 ] && [ "$(called create-change-set)" = 0 ] && echo "$out" | grep -q "deploy.sh manifests"; then ok "$name"; else no "$name" "$(report)"; fi

name="callback gives core the CloudFront address and applies the manifests with it"
fresh; with_image; with_cluster; with_chronos; with_edge; run deploy.sh callback
params=$(state changeset-spot-monitor-core.json)
if [ "$code" = 0 ] && [ "$(echo "$params" | jq -r '.[] | select(.ParameterKey == "PublicBaseUrl") | .ParameterValue')" = "https://$ADDRESS" ] \
    && grep -q "PUBLIC_BASE_URL, value: \"https://$ADDRESS\"" "$root/state/applied.yaml" && ! grep -q "pending.invalid" "$root/state/applied.yaml"; then ok "$name"; else no "$name" "$(report)"; fi

name="callback before edge says to deploy edge first"
fresh; with_image; run deploy.sh callback
if [ "$code" != 0 ] && [ "$(called create-change-set)" = 0 ] && echo "$out" | grep -q "deploy edge first"; then ok "$name"; else no "$name" "$(report)"; fi

name="status prints the two stacks and changes nothing"
fresh; run deploy.sh status
if [ "$code" = 0 ] && echo "$out" | grep -q "spot-monitor-core .*CREATE_COMPLETE" && echo "$out" | grep -q "spot-monitor-edge .*NONE" \
    && [ "$(called 'create-change-set|apply|patch|delete')" = 0 ]; then ok "$name"; else no "$name" "$(report)"; fi

name="an unknown step prints the usage with the seven steps and exits 2"
fresh; run deploy.sh web
if [ "$code" = 2 ] && echo "$out" | grep -q "core|image|manifests|edge|callback|backfill|status" && [ -z "$calls" ]; then ok "$name"; else no "$name" "$(report)"; fi

# ---------------------------------------------------------------- deploy.sh forecast
MODEL_BUCKET_TEST="spot-monitor-forecast-modelbucket-test"
BASE_REVISION=$(jq -r .base.revision "$here/../serving/chronos/models.json" 2>/dev/null)
LARGE_REVISION=$(jq -r .large.revision "$here/../serving/chronos/models.json" 2>/dev/null)
chronos_tag_of() { echo "$out" | grep -oE 'serving image tag: [0-9a-f]+' | awk '{print $4}'; }
variable() { echo "name=$1,value=$2,type=PLAINTEXT"; }

name="forecast before the manifests says to run manifests first and creates nothing"
fresh; run deploy.sh forecast
if [ "$code" != 0 ] && echo "$out" | grep -q "deploy.sh manifests first" \
    && [ "$(called 'create-change-set|codebuild|s3 cp|kubectl .*apply')" = 0 ]; then ok "$name"; else no "$name" "$(report)"; fi

name="the first forecast deploys the stack with the cluster name, builds the image, copies the model and waits for one Pod"
fresh; with_cluster; run deploy.sh forecast; tag=$(chronos_tag_of)
params=$(state changeset-spot-monitor-forecast.json | jq -r 'map("\(.ParameterKey)=\(.ParameterValue)") | join(" ")')
applied=$(state applied.yaml)
steps=$(echo "$calls" | grep -oE 'execute-change-set|s3 cp|start-build .*BUILD_MODE,value=(image|model)|apply -f -|rollout status deployment/spot-monitor-chronos' \
  | sed -E 's/start-build .*value=(image|model)/build-\1/' | tr '\n' ' ')
if [ "$code" = 0 ] && [[ "$tag" =~ ^[0-9a-f]{12}$ ]] && [ "$params" = "ClusterName=icn-eks-01" ] \
    && [ "$steps" = "execute-change-set s3 cp build-image build-model apply -f - rollout status deployment/spot-monitor-chronos " ] \
    && [ "$(called "s3 cp .* s3://$MODEL_BUCKET_TEST/build/$tag.zip ")" = 1 ] \
    && [ "$(called "start-build .*--project-name spot-monitor-chronos-build .*--source-type-override S3 --source-location-override $MODEL_BUCKET_TEST/build/$tag.zip .*$(variable BUILD_MODE image) $(variable IMAGE_TAG "$tag")")" = 1 ] \
    && [ "$(called "start-build .*$(variable BUILD_MODE model) $(variable MODEL_NAME chronos-3-base) $(variable MODEL_REPO amazon/chronos-3-base) $(variable MODEL_REVISION "$BASE_REVISION")")" = 1 ] \
    && [ "$(echo "$applied" | grep -c '^kind: ')" = 4 ] && ! echo "$applied" | grep -v '^ *#' | grep -q '\${' \
    && echo "$applied" | grep -q "^  replicas: 1$" \
    && echo "$applied" | grep -q "image: 111122223333.registry.test/spot-monitor-chronos:$tag$" \
    && echo "$applied" | grep -q "{ name: MODEL_BUCKET, value: \"$MODEL_BUCKET_TEST\" }" \
    && echo "$applied" | grep -q "{ name: MODEL_PREFIX, value: \"models/chronos-3-base/$BASE_REVISION/\" }" \
    && echo "$applied" | grep -q "spot-monitor/model: \"chronos-3-base@${BASE_REVISION:0:8}\"" \
    && [ "$(called '^kubectl ')" = "$(called "^kubectl --context $CONTEXT ")" ] \
    && ! echo "$out" | grep -q "111122223333" && ! echo "$out" | sed "s/$tag//g" | grep -qE '(^|[^0-9])[0-9]{12}([^0-9]|$)'; then ok "$name"; else no "$name" "steps: $steps"$'\n'"$(report)"; fi

name="the build source holds the files of serving/chronos with buildspec.yml at its top"
fresh; with_cluster
cat > "$tmp/bin/zip" <<'FAKE'
#!/usr/bin/env bash
echo "zip $* (in ${PWD##*/})" >> "$CALLS"
exec /usr/bin/zip "$@"
FAKE
chmod +x "$tmp/bin/zip"
run deploy.sh forecast
rm -f "$tmp/bin/zip"
if [ "$code" = 0 ] && [ "$(called '^zip .* \(in chronos\)$')" = 1 ] && [ -f "$root/serving/chronos/buildspec.yml" ] \
    && [ -z "$(find "$root" -name 'source.zip')" ]; then ok "$name"; else no "$name" "$(report)"; fi

name="forecast with the image and the model copy in place starts no build"
: > "$root/calls"; run deploy.sh forecast
if [ "$code" = 0 ] && [[ "$(chronos_tag_of)" =~ ^[0-9a-f]{12}$ ]] && [ "$(called 'codebuild|s3 cp')" = 0 ] \
    && [ "$(called 'apply -f -')" = 1 ] && [ "$(called 'rollout status')" = 1 ] \
    && echo "$out" | grep -q "not building again" && echo "$out" | grep -q "not copying again"; then ok "$name"; else no "$name" "$(report)"; fi

name="a changed file of serving/chronos changes the serving tag, and a file of the app does not"
first=$(chronos_tag_of)
echo "# changed" >> "$root/serving/chronos/server.py"; run deploy.sh forecast --dry-run; second=$(chronos_tag_of)
echo "// changed" >> "$root/packages/api/src/a.ts"; run deploy.sh forecast --dry-run
if [[ "$second" =~ ^[0-9a-f]{12}$ ]] && [ "$second" != "$first" ] && [ "$(chronos_tag_of)" = "$second" ]; then ok "$name"; else no "$name" "$first $second $(report)"; fi

name="a build that fails stops forecast: nothing is applied"
fresh; with_cluster; : > "$root/state/build-fails"; run deploy.sh forecast
if [ "$code" != 0 ] && [ "$(called 'start-build')" = 1 ] && [ "$(called 'kubectl .*apply')" = 0 ] \
    && echo "$out" | grep -q "FAILED" && echo "$out" | grep -q "exit status 1"; then ok "$name"; else no "$name" "$(report)"; fi

name="a repository ECR does not answer about starts no build and applies nothing"
fresh; with_cluster; with_forecast; echo "ecr describe-images" > "$root/state/broken"; run deploy.sh forecast
if [ "$code" != 0 ] && [ "$(called 'start-build|kubectl .*apply')" = 0 ] && echo "$out" | grep -q "could not be asked"; then ok "$name"; else no "$name" "$(report)"; fi

name="forecast --model large names the prefix, the label and the repository of the large model"
fresh; with_cluster; run deploy.sh forecast --model large
applied=$(state applied.yaml)
if [ "$code" = 0 ] && echo "$applied" | grep -q "{ name: MODEL_PREFIX, value: \"models/chronos-3-large/$LARGE_REVISION/\" }" \
    && echo "$applied" | grep -q "{ name: MODEL_LABEL, value: \"chronos-3-large@${LARGE_REVISION:0:8}\" }" \
    && [ "$(called "start-build .*$(variable MODEL_NAME chronos-3-large) $(variable MODEL_REPO amazon/chronos-3-large) $(variable MODEL_REVISION "$LARGE_REVISION")")" = 1 ]; then ok "$name"; else no "$name" "$(report)"; fi

name="forecast without --model keeps the size the Deployment serves, and --model base goes back"
: > "$root/calls"; rm "$root/state/applied.yaml"; run deploy.sh forecast; kept_code=$code; kept=$(grep -c "chronos-3-large@${LARGE_REVISION:0:8}" "$root/state/applied.yaml" 2>/dev/null)
kept_builds=$(called 'codebuild')
run deploy.sh forecast --model base
if [ "$code" = 0 ] && [ "$kept_code" = 0 ] && [ "$kept" = 2 ] && [ "$kept_builds" = 0 ] \
    && [ "$(state chronos)" = "chronos-3-base@${BASE_REVISION:0:8}" ]; then ok "$name"; else no "$name" "kept: $kept_code $kept $kept_builds $(report)"; fi

name="forecast --off suspends the forecast job, scales to 0, forgets the Pods a pause recorded, and makes no aws call"
fresh; with_cluster; with_forecast; with_forecast_job; with_chronos; echo 1 > "$root/state/chronos-paused"; run deploy.sh forecast --off
if [ "$code" = 0 ] && [ "$(echo "$calls" | wc -l)" = 3 ] \
    && [ "$(echo "$calls" | sed -n 1p)" = "kubectl --context $CONTEXT -n spot-monitor patch cronjob spot-monitor-forecast --type merge -p {\"spec\":{\"suspend\":true}}" ] \
    && [ "$(echo "$calls" | sed -n 2p)" = "kubectl --context $CONTEXT -n spot-monitor scale deployment/spot-monitor-chronos --replicas=0" ] \
    && [ "$(echo "$calls" | sed -n 3p)" = "kubectl --context $CONTEXT -n spot-monitor annotate deployment/spot-monitor-chronos spot-monitor/paused-replicas-" ] \
    && [ "$(state chronos-replicas)" = 0 ] && [ ! -f "$root/state/chronos-paused" ] && [ "$(state cronjob-spot-monitor-forecast)" = true ] \
    && [ "$(cat "$root"/state/cronjob-spot-monitor-{prices,scores,advisor,catalog,models} | sort -u)" = false ] \
    && echo "$out" | grep -q "spot-monitor-forecast: suspended: true"; then ok "$name"; else no "$name" "$(report)"; fi

name="forecast --off without a forecast job still scales to 0 and says the job is not there"
fresh; with_cluster; with_forecast; with_chronos; run deploy.sh forecast --off
if [ "$code" = 0 ] && [ "$(state chronos-replicas)" = 0 ] && echo "$out" | grep -q "spot-monitor-forecast: not there"; then ok "$name"; else no "$name" "$(report)"; fi

name="forecast --off with a forecast job that cannot be suspended still scales to 0, and fails"
fresh; with_cluster; with_forecast; with_forecast_job; with_chronos; echo "patch cronjob" > "$root/state/broken"; run deploy.sh forecast --off
if [ "$code" != 0 ] && [ "$(state chronos-replicas)" = 0 ] && [ "$(state cronjob-spot-monitor-forecast)" = false ] \
    && echo "$out" | grep -q "could not be suspended"; then ok "$name"; else no "$name" "$(report)"; fi

name="forecast --off --dry-run makes no call and says the steps it would take"
fresh; with_cluster; with_forecast; with_forecast_job; with_chronos; run deploy.sh forecast --off --dry-run
if [ "$code" = 0 ] && [ -z "$calls" ] && [ "$(state chronos-replicas)" = 1 ] && [ "$(state cronjob-spot-monitor-forecast)" = false ] && echo "$out" | grep -q "dry run" \
    && echo "$out" | grep -q "CronJob spot-monitor-forecast is suspended" \
    && echo "$out" | grep -q "scale deployment/spot-monitor-chronos --replicas=0"; then ok "$name"; else no "$name" "$(report)"; fi

name="forecast after forecast --off starts the serving and then resumes the forecast job: --off is not a pause"
fresh; with_cluster; with_forecast_job; run deploy.sh forecast; run deploy.sh forecast --off; off=$(state cronjob-spot-monitor-forecast); : > "$root/calls"; run deploy.sh forecast
if [ "$code" = 0 ] && [ "$off" = true ] && [ "$(state cronjob-spot-monitor-forecast)" = false ] && [ "$(state chronos-replicas)" = 1 ] \
    && grep -q "^  replicas: 1$" "$root/state/applied.yaml" && ! echo "$out" | grep -q "pause" \
    && [ "$(echo "$calls" | grep -oE 'rollout status|patch cronjob spot-monitor-forecast' | tr '\n' ' ')" = "rollout status patch cronjob spot-monitor-forecast " ]; then ok "$name"; else no "$name" "off: $off $(report)"; fi

name="forecast during a pause leaves the forecast job suspended"
fresh; with_cluster; with_forecast_job true; echo true > "$root/state/cronjob-spot-monitor-scores"; run deploy.sh forecast
if [ "$code" = 0 ] && [ "$(state cronjob-spot-monitor-forecast)" = true ] && [ "$(called 'patch cronjob')" = 0 ]; then ok "$name"; else no "$name" "$(report)"; fi

name="forecast during a pause applies 0 Pods and waits for none"
fresh; with_cluster; echo true > "$root/state/cronjob-spot-monitor-scores"; run deploy.sh forecast
if [ "$code" = 0 ] && grep -q "^  replicas: 0$" "$root/state/applied.yaml" && [ "$(called 'rollout status')" = 0 ] \
    && echo "$out" | grep -q "pause"; then ok "$name"; else no "$name" "$(report)"; fi

name="forecast during a pause records 1 Pod, so pause off starts the serving"
fresh; with_cluster; echo true > "$root/state/cronjob-spot-monitor-scores"; run deploy.sh forecast; first=$(state chronos-paused); run pause.sh off
if [ "$code" = 0 ] && [ "$first" = 1 ] && [ "$(state chronos-replicas)" = 1 ] && [ ! -f "$root/state/chronos-paused" ]; then ok "$name"; else no "$name" "first: $first $(report)"; fi

name="forecast --dry-run deletes the change set, starts no build and asks the server to try the objects"
fresh; with_cluster; run deploy.sh forecast --dry-run
if [ "$code" = 0 ] && [ "$(called delete-change-set)" = 1 ] && [ "$(called 'execute-change-set|codebuild|s3 cp')" = 0 ] \
    && [ "$(called 'kubectl .*apply --dry-run=server')" = 1 ] && [ "$(called 'kubectl .*apply')" = 1 ] \
    && [ -z "$(state applied.yaml)" ] && [ ! -f "$root/state/stack-spot-monitor-forecast.json" ]; then ok "$name"; else no "$name" "$(report)"; fi

name="--model with another value, and --off or --model on another step, exit 2 without a call"
fresh; with_cluster
run deploy.sh forecast --model huge; a=$code; run deploy.sh forecast --model; b=$code
run deploy.sh manifests --off; c=$code; run deploy.sh status --model base; d=$code
if [ "$a$b$c$d" = 2222 ] && [ -z "$calls" ] && echo "$out" | grep -q "forecast \[--off\] \[--model base|large\] \[--dry-run\]"; then ok "$name"; else no "$name" "$a$b$c$d $(report)"; fi

name="status prints the forecast stack and the serving Deployment with its model and node type"
fresh; with_cluster; with_forecast; with_chronos; run deploy.sh status
if [ "$code" = 0 ] && echo "$out" | grep -q "spot-monitor-forecast .*CREATE_COMPLETE" \
    && echo "$out" | grep -qE "spot-monitor-chronos[[:space:]]+ready: 1/1[[:space:]]+model: chronos-3-base@b65dbfd2[[:space:]]+node: g6.xlarge" \
    && [ "$(called 'create-change-set|apply|patch|delete|scale')" = 0 ]; then ok "$name"; else no "$name" "$(report)"; fi

# ---------------------------------------------------------------- create-user.sh
typed="Made-Up-Test-Value-1"
name="create-user refuses a password given as an argument: exit 2 with the usage and no call"
fresh; run create-user.sh demo "$typed"
if [ "$code" = 2 ] && echo "$out" | grep -q "^usage:" && [ -z "$calls" ]; then ok "$name"; else no "$name" "$(report)"; fi

name="create-user makes the user and sends the password on standard input only"
fresh; run_stdin "$typed"$'\n' create-user.sh demo@example.com
if [ "$code" = 0 ] && [ "$(called 'admin-create-user .*--username demo@example.com --message-action SUPPRESS')" = 1 ] \
    && [ "$(state password-demo@example.com)" = "$typed" ] && ! echo "$calls$out" | grep -q "$typed"; then ok "$name"; else no "$name" "$(report)"; fi

name="create-user sets a new password for a user that exists"
fresh; : > "$root/state/user-demo"; run_stdin "$typed" create-user.sh demo
if [ "$code" = 0 ] && [ "$(called admin-create-user)" = 0 ] && [ "$(state password-demo)" = "$typed" ]; then ok "$name"; else no "$name" "$(report)"; fi

name="create-user with no password on standard input changes nothing"
fresh; run create-user.sh demo
if [ "$code" = 1 ] && [ "$(called cognito-idp)" = 0 ] && echo "$out" | grep -q "nothing was changed"; then ok "$name"; else no "$name" "$(report)"; fi

name="create-user reports a password the pool refuses"
fresh; : > "$root/state/refuse-password"; run_stdin "$typed" create-user.sh demo
if [ "$code" = 1 ] && echo "$out" | grep -q "InvalidPasswordException" && echo "$out" | grep -q "the password was not set" \
    && ! echo "$out" | grep -q "$typed"; then ok "$name"; else no "$name" "$(report)"; fi

refused=""
for user in "a b" "a;b" "a/b" 'a$b' "" "$(printf 'x%.0s' $(seq 1 65))"; do
  fresh; run_stdin "$typed" create-user.sh "$user"
  if [ "$code" != 2 ] || ! echo "$out" | grep -q "^usage:" || [ -n "$calls" ]; then refused="$refused [$user]"; fi
done
name="create-user refuses names with other characters, empty names and names over 64 characters before any call"
if [ -z "$refused" ]; then ok "$name"; else no "$name" "accepted:$refused"; fi

# ---------------------------------------------------------------- cleanup.sh
deployed() { fresh; with_cluster; with_edge; echo "spot-monitor" > "$root/state/alb"; }
name="cleanup all without --yes exits 2 and makes no call"
deployed; run cleanup.sh all
if [ "$code" = 2 ] && [ -z "$calls" ] && echo "$out" | grep -q -- "--yes"; then ok "$name"; else no "$name" "$(report)"; fi

name="cleanup with another target exits 2"
deployed; run cleanup.sh core --yes
if [ "$code" = 2 ] && [ -z "$calls" ]; then ok "$name"; else no "$name" "$(report)"; fi

name="cleanup all --yes deletes edge, then the Ingress and the namespace, then empties the bucket and deletes core"
deployed; run cleanup.sh all --yes
steps=$(echo "$calls" | grep -oE 'delete-stack .*--stack-name [a-z-]+|delete ingress|delete namespace|s3 rm' | sed -E 's/.*--stack-name //' | tr '\n' ' ')
if [ "$code" = 0 ] && [ "$steps" = "spot-monitor-edge delete ingress delete namespace s3 rm spot-monitor-core " ] \
    && [ "$(called "^kubectl ")" = "$(called "^kubectl --context $CONTEXT ")" ] \
    && [ "$(called 's3 rm s3://spot-monitor-data-test --recursive')" = 1 ]; then ok "$name"; else no "$name" "$steps"$'\n'"$(report)"; fi

name="cleanup turns the deletion protection of the table off before it empties the bucket and deletes core"
deployed; echo True > "$root/state/table"; run cleanup.sh all --yes
steps=$(echo "$calls" | grep -oE 'delete-stack .*--stack-name [a-z-]+|delete namespace|s3 rm|update-table .*|wait table-exists' | sed -E 's/.*--stack-name //; s/update-table .*--table-name ([a-z-]+) --no-deletion-protection-enabled.*/unprotect \1/' | tr '\n' ' ')
if [ "$code" = 0 ] && [ "$steps" = "spot-monitor-edge delete namespace unprotect spot-monitor wait table-exists s3 rm spot-monitor-core " ] \
    && [ ! -f "$root/state/stack-spot-monitor-core.json" ]; then ok "$name"; else no "$name" "$steps"$'\n'"$(report)"; fi

name="cleanup stops before it empties the bucket when the table cannot be asked about"
deployed; echo True > "$root/state/table"; echo "dynamodb describe-table" > "$root/state/broken"; run cleanup.sh all --yes
if [ "$code" != 0 ] && [ "$(called 's3 rm|stack-name spot-monitor-core.*delete|delete-stack .*spot-monitor-core')" = 0 ] && echo "$out" | grep -q "stopped at 'core'"; then ok "$name"; else no "$name" "$(report)"; fi

name="cleanup run again when everything is gone ends well and deletes nothing"
deployed; run cleanup.sh all --yes
: > "$root/calls"; run cleanup.sh all --yes
if [ "$code" = 0 ] && [ "$(called 'delete-stack|delete ingress|delete namespace|s3 rm')" = 0 ]; then ok "$name"; else no "$name" "$(report)"; fi

name="cleanup refuses a stack that does not carry the tag Project=spot-monitor"
deployed; jq '.Tags = []' "$root/state/stack-spot-monitor-edge.json" > "$root/keep" && mv "$root/keep" "$root/state/stack-spot-monitor-edge.json"
run cleanup.sh all --yes
if [ "$code" != 0 ] && [ "$(called 'delete-stack|delete ingress|delete namespace|s3 rm')" = 0 ] && echo "$out" | grep -q "refused"; then ok "$name"; else no "$name" "$(report)"; fi

name="cleanup refuses a namespace that does not carry the label of the app"
deployed; rm "$root/state/stack-spot-monitor-edge.json"; echo "other" > "$root/state/namespace"; run cleanup.sh all --yes
if [ "$code" != 0 ] && [ "$(called 'delete ingress|delete namespace|s3 rm|delete-stack')" = 0 ] && echo "$out" | grep -q "refused"; then ok "$name"; else no "$name" "$(report)"; fi

name="a cluster that does not answer stops cleanup before core is deleted"
deployed; rm "$root/state/stack-spot-monitor-edge.json"; echo "get namespace" > "$root/state/broken"; run cleanup.sh all --yes
if [ "$code" != 0 ] && [ "$(called 'delete-stack|s3 rm|delete namespace')" = 0 ] && echo "$out" | grep -q "refused"; then ok "$name"; else no "$name" "$(report)"; fi

name="cleanup all --yes empties the model bucket and deletes the forecast stack after the namespace and before core"
deployed; with_forecast; run cleanup.sh all --yes
steps=$(echo "$calls" | grep -oE 'delete-stack .*--stack-name [a-z-]+|delete ingress|delete namespace|s3 rm s3://[a-z-]+' | sed -E 's/.*--stack-name //; s#s3 rm s3://#empty #' | tr '\n' ' ')
if [ "$code" = 0 ] && [ "$steps" = "spot-monitor-edge delete ingress delete namespace empty $MODEL_BUCKET_TEST spot-monitor-forecast empty spot-monitor-data-test spot-monitor-core " ] \
    && [ "$(called "s3 rm s3://$MODEL_BUCKET_TEST --recursive")" = 1 ]; then ok "$name"; else no "$name" "$steps"$'\n'"$(report)"; fi

name="cleanup refuses a model bucket whose name does not start with spot-monitor, before the first delete"
deployed; with_forecast
jq '(.Outputs[] | select(.OutputKey == "ModelBucketName") | .OutputValue) = "other-bucket"' "$root/state/stack-spot-monitor-forecast.json" > "$root/keep" \
  && mv "$root/keep" "$root/state/stack-spot-monitor-forecast.json"
run cleanup.sh all --yes
if [ "$code" != 0 ] && [ "$(called 'delete-stack|delete ingress|delete namespace|s3 rm')" = 0 ] && echo "$out" | grep -q "refused"; then ok "$name"; else no "$name" "$(report)"; fi

name="cleanup refuses a forecast stack that does not carry the tag Project=spot-monitor"
deployed; with_forecast; jq '.Tags = []' "$root/state/stack-spot-monitor-forecast.json" > "$root/keep" && mv "$root/keep" "$root/state/stack-spot-monitor-forecast.json"
run cleanup.sh all --yes
if [ "$code" != 0 ] && [ "$(called 'delete-stack|delete ingress|delete namespace|s3 rm')" = 0 ] && echo "$out" | grep -q "refused"; then ok "$name"; else no "$name" "$(report)"; fi

# ---------------------------------------------------------------- pause.sh
name="pause on patches every CronJob with suspend true"
fresh; with_cluster; run pause.sh on
if [ "$code" = 0 ] && [ "$(called 'patch cronjob.* .*"suspend":true')" = 5 ] && [ "$(called "^kubectl ")" = "$(called "^kubectl --context $CONTEXT ")" ] \
    && [ "$(cat "$root"/state/cronjob-* | sort -u)" = true ]; then ok "$name"; else no "$name" "$(report)"; fi

name="pause off patches every CronJob with suspend false"
run pause.sh off
if [ "$code" = 0 ] && [ "$(cat "$root"/state/cronjob-* | sort -u)" = false ]; then ok "$name"; else no "$name" "$(report)"; fi

name="pause on silences the alarms of the jobs, and pause off lets them speak again"
fresh; with_cluster; printf 'spot-monitor-job-prices-us-east-1 on\nspot-monitor-job-scores-all on\n' > "$root/state/alarms"
run pause.sh on; first=$code; silent=$(cut -d' ' -f2 "$root/state/alarms" | sort -u); run pause.sh off
if [ "$first" = 0 ] && [ "$code" = 0 ] && [ "$silent" = off ] && [ "$(cut -d' ' -f2 "$root/state/alarms" | sort -u)" = on ] \
    && [ "$(called 'describe-alarms .*--alarm-name-prefix spot-monitor-job-')" = 2 ] \
    && [ "$(called '(disable|enable)-alarm-actions .*--alarm-names spot-monitor-job-prices-us-east-1 spot-monitor-job-scores-all$')" = 2 ]; then ok "$name"; else no "$name" "$(report)"; fi

name="pause on still suspends the CronJobs when CloudWatch does not answer, and ends with an error"
fresh; with_cluster; echo "cloudwatch" > "$root/state/broken"; run pause.sh on
if [ "$code" != 0 ] && [ "$(cat "$root"/state/cronjob-* | sort -u)" = true ] && echo "$out" | grep -q "alarms"; then ok "$name"; else no "$name" "$(report)"; fi

name="core passes the alarm address when ALARM_EMAIL is set, and otherwise keeps what the stack has"
fresh; run deploy.sh core; first=$(jq -c 'map(select(.ParameterKey == "AlarmEmail"))' "$root/state/changeset-spot-monitor-core.json")
ALARM_EMAIL=ops@example.com run deploy.sh core
if [ "$first" = "[]" ] && [ "$(jq -r '.[] | select(.ParameterKey == "AlarmEmail") | .ParameterValue' "$root/state/changeset-spot-monitor-core.json")" = ops@example.com ] \
    && ! echo "$out" | grep -q "ops@example.com"; then ok "$name"; else no "$name" "first: $first $(report)"; fi

name="pause without on or off exits 2, and with no CronJob it fails"
fresh; run pause.sh; first=$code; run pause.sh on
if [ "$first" = 2 ] && [ "$code" != 0 ] && [ "$(called 'patch')" = 0 ]; then ok "$name"; else no "$name" "$(report)"; fi

# the order of the pause calls that matter, one word each
pause_order() { echo "$calls" | grep -oE 'patch cronjob[^ ]* .*"suspend":(true|false)|scale deployment/spot-monitor-chronos --replicas=[0-9]+' \
  | sed -E 's/.*"suspend":true/suspend/; s/.*"suspend":false/resume/; s/.*--replicas=/pods-/' | uniq | tr '\n' ' '; }

name="pause on suspends the CronJobs and then scales the serving Deployment to 0"
fresh; with_cluster; with_chronos; run pause.sh on
if [ "$code" = 0 ] && [ "$(pause_order)" = "suspend pods-0 " ] && [ "$(state chronos-replicas)" = 0 ] \
    && [ "$(called "^kubectl ")" = "$(called "^kubectl --context $CONTEXT ")" ]; then ok "$name"; else no "$name" "$(pause_order)"$'\n'"$(report)"; fi

name="pause off scales the serving Deployment to 1 and then resumes the CronJobs"
: > "$root/calls"; run pause.sh off
if [ "$code" = 0 ] && [ "$(pause_order)" = "pods-1 resume " ] && [ "$(state chronos-replicas)" = 1 ]; then ok "$name"; else no "$name" "$(pause_order)"$'\n'"$(report)"; fi

# the calls of a pause that touch the serving Deployment or a CronJob, one word each
serving_steps() { echo "$calls" | grep -oE 'patch cronjob[^ ]* .*"suspend":(true|false)|scale deployment/spot-monitor-chronos --replicas=[0-9]+|annotate deployment/spot-monitor-chronos [^ ]+' \
  | sed -E 's/.*"suspend":true/suspend/; s/.*"suspend":false/resume/; s/.*--replicas=/pods-/; s#.*paused-replicas=#record-#; s#.*paused-replicas-$#forget#' | uniq | tr '\n' ' '; }

name="pause on records the Pods of the serving Deployment before it scales to 0"
fresh; with_cluster; with_chronos; run pause.sh on
if [ "$code" = 0 ] && [ "$(serving_steps)" = "suspend record-1 pods-0 " ] && [ "$(state chronos-paused)" = 1 ]; then ok "$name"; else no "$name" "$(serving_steps)"$'\n'"$(report)"; fi

name="pause off puts the recorded Pods back, forgets the record and then resumes the CronJobs"
: > "$root/calls"; run pause.sh off
if [ "$code" = 0 ] && [ "$(serving_steps)" = "pods-1 forget resume " ] && [ "$(state chronos-replicas)" = 1 ] \
    && [ ! -f "$root/state/chronos-paused" ]; then ok "$name"; else no "$name" "$(serving_steps)"$'\n'"$(report)"; fi

name="a serving Deployment that was stopped on purpose stays at 0 Pods through a pause"
fresh; with_cluster; with_chronos; echo 0 > "$root/state/chronos-replicas"; run pause.sh on; a=$code; first=$(state chronos-paused); run pause.sh off
if [ "$a$code" = 00 ] && [ "$first" = 0 ] && [ "$(called 'scale .*--replicas=1')" = 0 ] && [ "$(state chronos-replicas)" = 0 ] \
    && [ ! -f "$root/state/chronos-paused" ]; then ok "$name"; else no "$name" "first: $first $(report)"; fi

name="pause off without a record leaves the serving Deployment alone and says so"
fresh; with_cluster; with_chronos; echo 0 > "$root/state/chronos-replicas"; run pause.sh off
if [ "$code" = 0 ] && [ "$(called 'scale|annotate')" = 0 ] && [ "$(state chronos-replicas)" = 0 ] \
    && echo "$out" | grep -q "left at 0 Pods"; then ok "$name"; else no "$name" "$(report)"; fi

name="a second pause on keeps the record of the first"
fresh; with_cluster; with_chronos; run pause.sh on; run pause.sh on
if [ "$code" = 0 ] && [ "$(state chronos-paused)" = 1 ] && [ "$(called 'annotate')" = 1 ]; then ok "$name"; else no "$name" "$(report)"; fi

name="a record that cannot be written stops pause on before it scales the serving Deployment"
fresh; with_cluster; with_chronos; echo "annotate" > "$root/state/broken"; run pause.sh on
if [ "$code" != 0 ] && [ "$(called 'scale')" = 0 ] && [ "$(state chronos-replicas)" = 1 ]; then ok "$name"; else no "$name" "$(report)"; fi

name="forecast --off during a pause holds after it: pause off does not start the serving"
fresh; with_cluster; with_forecast; with_chronos; run pause.sh on; run deploy.sh forecast --off; run pause.sh off
if [ "$code" = 0 ] && [ "$(called 'scale .*--replicas=1')" = 0 ] && [ "$(state chronos-replicas)" = 0 ]; then ok "$name"; else no "$name" "$(report)"; fi

name="pause off keeps the forecast job suspended while the serving stays at 0 Pods, and says so"
fresh; with_cluster; with_forecast_job; with_chronos; echo 0 > "$root/state/chronos-replicas"; run pause.sh off
if [ "$code" = 0 ] && [ "$(state cronjob-spot-monitor-forecast)" = true ] \
    && [ "$(cat "$root"/state/cronjob-spot-monitor-{prices,scores,advisor,catalog,models} | sort -u)" = false ] \
    && [ "$(echo "$out" | grep -c "spot-monitor-forecast: suspended: true: spot-monitor-chronos has 0 Pods")" = 1 ]; then ok "$name"; else no "$name" "$(report)"; fi

name="forecast --off, then a pause on and off: the forecast job stays suspended and the others resume"
fresh; with_cluster; with_forecast; with_forecast_job; with_chronos; run deploy.sh forecast --off; run pause.sh on; run pause.sh off
if [ "$code" = 0 ] && [ "$(state cronjob-spot-monitor-forecast)" = true ] && [ "$(state chronos-replicas)" = 0 ] \
    && [ "$(cat "$root"/state/cronjob-spot-monitor-{prices,scores,advisor,catalog,models} | sort -u)" = false ]; then ok "$name"; else no "$name" "$(report)"; fi

name="pause off resumes the forecast job when it puts the serving Pod back"
fresh; with_cluster; with_forecast_job; with_chronos; run pause.sh on; held=$(state cronjob-spot-monitor-forecast); run pause.sh off
if [ "$code" = 0 ] && [ "$held" = true ] && [ "$(state chronos-replicas)" = 1 ] && [ "$(cat "$root"/state/cronjob-* | sort -u)" = false ]; then ok "$name"; else no "$name" "held: $held $(report)"; fi

name="a serving that pause off could not scale back keeps the forecast job suspended"
fresh; with_cluster; with_forecast_job; with_chronos; run pause.sh on; echo "scale deployment" > "$root/state/broken"; run pause.sh off
if [ "$code" != 0 ] && [ "$(state chronos-replicas)" = 0 ] && [ "$(state cronjob-spot-monitor-forecast)" = true ] \
    && [ "$(state cronjob-spot-monitor-scores)" = false ]; then ok "$name"; else no "$name" "$(report)"; fi

name="pause without a serving Deployment scales nothing"
fresh; with_cluster; run pause.sh on
if [ "$code" = 0 ] && [ "$(called 'scale')" = 0 ] && [ "$(called 'patch cronjob.* .*"suspend":true')" = 5 ]; then ok "$name"; else no "$name" "$(report)"; fi

name="a cluster that does not answer about the serving Deployment stops pause before any change"
fresh; with_cluster; with_chronos; echo "get deployment" > "$root/state/broken"; run pause.sh on
if [ "$code" != 0 ] && [ "$(called 'patch|scale')" = 0 ]; then ok "$name"; else no "$name" "$(report)"; fi

# ---------------------------------------------------------------- preflight.sh
name="preflight --emit-env writes the environment file and prints no ID in full"
fresh; rm "$root/infra/env.local.sh"; run preflight.sh --emit-env
env_file="$root/infra/env.local.sh"
if [ "$code" = 0 ] && [ -f "$env_file" ] && grep -qx "export AWS_REGION=\"$HOME_REGION\"" "$env_file" && grep -qx "export KUBE_CONTEXT=\"$CONTEXT\"" "$env_file" \
    && grep -qx 'export VPC_ID="vpc-test"' "$env_file" && grep -qx 'export ALB_SUBNET_IDS="subnet-la,subnet-lb,subnet-lc"' "$env_file" \
    && grep -qx 'export VPC_ORIGIN_SG_ID="sg-origin"' "$env_file" && grep -qx 'export CLUSTER_SG_ID="sg-cluster"' "$env_file" \
    && grep -qx 'export ALB_BACKEND_SG_ID="sg-backend"' "$env_file" && [ "$(stat -c %a "$env_file")" = 600 ] \
    && ! echo "$out" | grep -qE "vpc-test|sg-origin|sg-cluster|sg-backend|subnet-l[abc]" && ! echo "$out" | grep -q "FAIL" \
    && [ "$(called "^kubectl ")" = "$(called "^kubectl --context $CONTEXT ")" ]; then ok "$name"; else no "$name" "$(report)"; fi

name="preflight fails when a node subnet has a route to an internet gateway, and writes no environment file"
fresh; rm "$root/infra/env.local.sh"; : > "$root/state/igw-subnet-nb"; run preflight.sh --emit-env
if [ "$code" = 1 ] && [ ! -f "$root/infra/env.local.sh" ] && echo "$out" | grep -q "FAIL.*node"; then ok "$name"; else no "$name" "$(report)"; fi

name="preflight fails when an ALB subnet has a route to an internet gateway"
fresh; : > "$root/state/igw-subnet-lc"; run preflight.sh
if [ "$code" = 1 ] && echo "$out" | grep -q "FAIL.*internal-elb"; then ok "$name"; else no "$name" "$(report)"; fi

name="preflight makes read-only calls only"
fresh; run preflight.sh
if [ "$code" = 0 ] && [ "$(echo "$calls" | grep -vcE '^aws .*(describe-|get-|list-)|^kubectl .* (get|config view) |^docker buildx version')" = 0 ]; then ok "$name"; else no "$name" "$(echo "$calls" | grep -vE '^aws .*(describe-|get-|list-)|^kubectl .* (get|config view) |^docker buildx version')"$'\n'"$out"; fi

# ---------------------------------------------------------------- every script parses
bad=""
for file in "$here"/*.sh; do bash -n "$file" 2>/dev/null || bad="$bad ${file##*/}"; done
for want in deploy preflight create-user pause cleanup; do [ -f "$here/$want.sh" ] || bad="$bad $want.sh(missing)"; done
name="every script is there and parses"
if [ -z "$bad" ]; then ok "$name"; else no "$name" "$bad"; fi

echo
echo "$pass passed, $fail failed"
[ "$fail" = 0 ]
