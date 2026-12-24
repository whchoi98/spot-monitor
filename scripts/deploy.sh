#!/usr/bin/env bash
# Step-by-step deployment of Spot Monitor.
#
#   scripts/deploy.sh <core|image|manifests|edge|callback|backfill|status> [--dry-run]
#
#   core       the stack spot-monitor-core: repository, bucket, table, roles, user pool, secrets, ALB security group,
#              alarms of the jobs (ALARM_EMAIL=<address> sets who gets them)
#   image      builds the arm64 image and pushes it under a tag made from the files it is built from
#   manifests  the namespace, the API, the Ingress (internal ALB) and the four CronJobs
#   edge       the stack spot-monitor-edge: CloudFront distribution and VPC origin
#   callback   tells Cognito and the API the CloudFront address
#   backfill   the first load of the price history; the prices job is suspended meanwhile
#   status     the two stacks, the address and the CronJobs
#
#   scripts/deploy.sh forecast [--off] [--model base|large] [--dry-run]
#
#   forecast   the stack spot-monitor-forecast (image repository, model bucket, build project,
#              role of the serving Pod), the serving image and the model copy when they are
#              missing (both made by CodeBuild), then the node pool of the Chronos-3 serving server
#              and the CronJob that starts it on a Spot GPU node at minute 22 of every hour, for the
#              forecast job at minute 25. Run it after manifests: it needs the namespace.
#              --model   the model size; without it the size of the last deployment, or base
#              --off     suspends the forecast CronJob and the server's CronJob (the node pool, the
#                        stack, the image and the model copy stay). Without --off the step starts
#                        both again.
#              A forecast by hand needs both Jobs, the server first:
#                kubectl -n spot-monitor create job --from=cronjob/spot-monitor-chronos <name>
#                kubectl -n spot-monitor create job --from=cronjob/spot-monitor-forecast <name>
#
# --dry-run makes a change set, prints what would change and deletes it; for manifests and
# backfill the cluster tries the objects without storing them.
# Real values come from infra/env.local.sh (written by scripts/preflight.sh --emit-env).
#
# Other scripts source this file for the names and functions below; sourcing runs nothing.

SM_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
PROJECT="spot-monitor"
CORE_STACK="spot-monitor-core"
EDGE_STACK="spot-monitor-edge"
NAMESPACE="spot-monitor"
ALB_NAME="spot-monitor-icn-private"
API_NAME="spot-monitor-api"
PRICES_CRONJOB="spot-monitor-prices"
BACKFILL_JOB="spot-monitor-backfill"
FORECAST_STACK="spot-monitor-forecast"
CHRONOS_NAME="spot-monitor-chronos"
FORECAST_CRONJOB="spot-monitor-forecast"
# The node pool of the serving server (infra/k8s/gpu-nodepool.yaml).
GPU_POOL="chronos-gpu"
# The annotation forecast --off leaves on the server's CronJob: scripts/pause.sh off does not start it then.
OFF_MARK="spot-monitor/off"
export AWS_PAGER=""

# The variables the manifests take. envsubst replaces these and nothing else.
MANIFEST_VARS='${IMAGE} ${TABLE_NAME} ${BUCKET_NAME} ${COGNITO_DOMAIN} ${COGNITO_CLIENT_ID} ${COGNITO_USER_POOL_ID} ${COOKIE_KEY_SECRET_ID} ${PUBLIC_BASE_URL} ${ALB_SUBNET_IDS} ${ALB_SG_ID} ${ALB_BACKEND_SG_ID} ${ORIGIN_VERIFY_VALUES} ${PRICES_SUSPEND}'
MANIFEST_FILES="namespace.yaml api.yaml ingress.yaml cronjobs.yaml"
# The variables of infra/k8s/chronos.yaml, which only the forecast step applies.
CHRONOS_VARS='${CHRONOS_IMAGE} ${MODEL_BUCKET} ${MODEL_PREFIX} ${MODEL_LABEL} ${CHRONOS_SUSPEND}'

# Reads infra/env.local.sh. The Region of every call is the home Region of regions.json,
# the one file that holds region codes; an environment file for another Region is refused.
load_env() {
  if [ ! -f "$SM_ROOT/infra/env.local.sh" ]; then
    echo "infra/env.local.sh is missing. Run: scripts/preflight.sh --emit-env" >&2
    return 1
  fi
  # shellcheck disable=SC1091
  . "$SM_ROOT/infra/env.local.sh"
  HOME_REGION=$(jq -r .homeRegion "$SM_ROOT/packages/shared/src/config/regions.json") || return 1
  if [ -z "$HOME_REGION" ] || [ "${AWS_REGION:-}" != "$HOME_REGION" ]; then
    echo "AWS_REGION in infra/env.local.sh is not the home Region of regions.json. Run scripts/preflight.sh --emit-env again." >&2
    return 1
  fi
  if [ -z "${KUBE_CONTEXT:-}" ]; then
    echo "KUBE_CONTEXT is empty in infra/env.local.sh. Run scripts/preflight.sh --emit-env again." >&2
    return 1
  fi
}

# kubectl with an empty --context uses whatever context is current on this machine, which
# can be another cluster.
kube() {
  if [ -z "${KUBE_CONTEXT:-}" ]; then
    echo "KUBE_CONTEXT is empty in infra/env.local.sh. Run scripts/preflight.sh --emit-env again." >&2
    return 1
  fi
  kubectl --context "$KUBE_CONTEXT" "$@"
}

# stack_json <stack>: the stack's description as JSON. Prints nothing when CloudFormation
# says the stack does not exist, and fails when it could not be asked: a lookup that got
# no answer must never be read as "not there".
stack_json() {
  local out err status=0
  err=$(mktemp)
  out=$(aws cloudformation describe-stacks --region "$AWS_REGION" --stack-name "$1" --output json 2>"$err") || status=$?
  if [ "$status" = 0 ]; then
    rm -f "$err"
    printf '%s' "$out"
    return 0
  fi
  if grep -q "does not exist" "$err"; then rm -f "$err"; return 0; fi
  rm -f "$err"
  echo "CloudFormation could not be asked about the stack $1. Nothing was changed by this step." >&2
  return 1
}
# json_output <stack-json> <key>, json_parameter <stack-json> <key>, json_status <stack-json>
json_output() { printf '%s' "$1" | jq -r --arg k "$2" '.Stacks[0].Outputs[]? | select(.OutputKey == $k) | .OutputValue'; }
json_parameter() { printf '%s' "$1" | jq -r --arg k "$2" '.Stacks[0].Parameters[]? | select(.ParameterKey == $k) | .ParameterValue'; }
json_status() { printf '%s' "$1" | jq -r '.Stacks[0].StackStatus'; }

# stack_status <stack>: the status, NONE when the stack does not exist, UNKNOWN when
# CloudFormation could not be asked
stack_status() {
  local json
  if ! json=$(stack_json "$1" 2>/dev/null); then printf 'UNKNOWN'; return 0; fi
  if [ -z "$json" ]; then printf 'NONE'; else json_status "$json"; fi
}

# stack_output <stack> <key>: the output value, or nothing
stack_output() {
  local json
  json=$(stack_json "$1") || return 1
  [ -n "$json" ] && json_output "$json" "$2"
  return 0
}

# print_failures <stack>: the reasons of the failed resources, newest first
print_failures() {
  aws cloudformation describe-stack-events --region "$AWS_REGION" --stack-name "$1" --output json 2>/dev/null \
    | jq -r '[.StackEvents[] | select(.ResourceStatus | test("FAILED"))][0:8][] | "  \(.LogicalResourceId): \(.ResourceStatusReason // "")"'
}

# deploy_stack <stack> <template> [Name=Value ...]
#
# Makes a change set, prints it and executes it with rollback disabled, so a failed
# deployment keeps what it made and the template can be fixed and deployed again. With
# DRY_RUN=1 the change set is deleted instead of executed. On a deployed stack a parameter
# this call does not name keeps its value. It never deletes a deployed stack: the only
# thing it removes is the empty stack a change set for a new stack leaves behind when the
# change set is not executed.
deploy_stack() {
  local stack=$1 template=$2
  shift 2
  local json before kind=UPDATE name parameters pair template_keys reason waiter
  json=$(stack_json "$stack") || return 1
  if [ -z "$json" ]; then before=NONE; else before=$(json_status "$json"); fi
  case "$before" in
    NONE|REVIEW_IN_PROGRESS) kind=CREATE ;;
    ROLLBACK_COMPLETE|DELETE_FAILED|*_IN_PROGRESS)
      echo "$stack is $before. Nothing was changed; look at it before deploying again." >&2
      return 1 ;;
  esac

  parameters='[]'
  for pair in "$@"; do
    parameters=$(jq -c --arg k "${pair%%=*}" --arg v "${pair#*=}" '. + [{ParameterKey: $k, ParameterValue: $v}]' <<< "$parameters")
  done
  if [ "$kind" = UPDATE ]; then
    template_keys=$(aws cloudformation get-template-summary --region "$AWS_REGION" --template-body "file://$template" --output json \
      | jq -c '[.Parameters[]?.ParameterKey]') || return 1
    [ -n "$template_keys" ] || return 1
    parameters=$(jq -c --argjson stack "$json" --argjson template "$template_keys" '
      map(.ParameterKey) as $named
      | . + [$stack.Stacks[0].Parameters[]?.ParameterKey
          | select(. as $k | ($template | index($k)) and (($named | index($k)) | not))
          | {ParameterKey: ., UsePreviousValue: true}]' <<< "$parameters")
  fi

  # the empty stack a change set of the kind CREATE makes; gone again when nothing is executed
  drop_shell() {
    if [ "$before" = NONE ] && [ "$(stack_status "$stack")" = REVIEW_IN_PROGRESS ]; then
      aws cloudformation delete-stack --region "$AWS_REGION" --stack-name "$stack" >/dev/null 2>&1
      # the deletion takes some seconds, and a deployment that starts inside them finds a stack that is being deleted
      aws cloudformation wait stack-delete-complete --region "$AWS_REGION" --stack-name "$stack" 2>/dev/null \
        || echo "$stack: the empty stack is still being deleted. Check 'deploy.sh status' before the next deployment." >&2
    fi
  }

  name="$PROJECT-$(date +%s)"
  aws cloudformation create-change-set --region "$AWS_REGION" --stack-name "$stack" --change-set-name "$name" \
    --change-set-type "$kind" --template-body "file://$template" --capabilities CAPABILITY_NAMED_IAM \
    --tags Key=Project,Value="$PROJECT" --parameters "$parameters" >/dev/null || return 1
  if ! aws cloudformation wait change-set-create-complete --region "$AWS_REGION" --stack-name "$stack" --change-set-name "$name" 2>/dev/null; then
    reason=$(aws cloudformation describe-change-set --region "$AWS_REGION" --stack-name "$stack" --change-set-name "$name" \
      --query StatusReason --output text 2>/dev/null) || reason=""
    aws cloudformation delete-change-set --region "$AWS_REGION" --stack-name "$stack" --change-set-name "$name" >/dev/null 2>&1
    drop_shell
    case "$reason" in
      *"didn't contain changes"*|*"No updates are to be performed"*) echo "$stack: no changes"; return 0 ;;
    esac
    echo "$stack: the change set could not be made: ${reason:-no reason given}" >&2
    return 1
  fi
  echo "Change set for $stack ($kind):"
  aws cloudformation describe-change-set --region "$AWS_REGION" --stack-name "$stack" --change-set-name "$name" --output json \
    | jq -r '.Changes[].ResourceChange | "  \(.Action)\t\(.LogicalResourceId)\t\(.ResourceType)\(if .Replacement == "True" then "\t(replacement)" else "" end)"'

  if [ "${DRY_RUN:-0}" = 1 ]; then
    aws cloudformation delete-change-set --region "$AWS_REGION" --stack-name "$stack" --change-set-name "$name" >/dev/null
    drop_shell
    echo "Dry run: the change set was deleted and nothing was deployed."
    return 0
  fi

  aws cloudformation execute-change-set --region "$AWS_REGION" --stack-name "$stack" --change-set-name "$name" --disable-rollback || return 1
  waiter=stack-update-complete
  [ "$kind" = CREATE ] && waiter=stack-create-complete
  # one wait gives up after an hour; a CloudFront distribution with a VPC origin stays inside it
  if aws cloudformation wait "$waiter" --region "$AWS_REGION" --stack-name "$stack"; then
    echo "$stack: $(stack_status "$stack")"
  else
    echo "$stack: $(stack_status "$stack"). Failed resources:" >&2
    print_failures "$stack" >&2
    return 1
  fi
}

# ALARM_EMAIL in the environment sets who gets the alarms; without it the stack keeps the address it has
cmd_core() {
  local email=()
  if [ -n "${ALARM_EMAIL:-}" ]; then email=("AlarmEmail=$ALARM_EMAIL"); fi
  deploy_stack "$CORE_STACK" "$SM_ROOT/infra/core.yaml" \
    "VpcId=$VPC_ID" \
    "VpcOriginSecurityGroupId=$VPC_ORIGIN_SG_ID" \
    "ClusterSecurityGroupId=$CLUSTER_SG_ID" \
    "ClusterName=$CLUSTER_NAME" \
    "${email[@]}" \
    "$@"
}

# image_tag: the first 12 hex characters of a SHA-256 over every file the image is built
# from (the Dockerfile, the lock file, the root manifests, the two scripts the image
# carries and packages/ without node_modules, build output and the CLAUDE.md files, which
# the image does not hold). The same files give the same tag on any machine; one changed
# file gives another.
image_tag() {
  local tag
  if [ ! -f "$SM_ROOT/Dockerfile" ] || [ ! -f "$SM_ROOT/package-lock.json" ] || [ ! -d "$SM_ROOT/packages" ]; then
    echo "Dockerfile, package-lock.json or packages/ is missing: no image tag" >&2
    return 1
  fi
  tag=$(
    cd "$SM_ROOT" || exit 1
    {
      find . -maxdepth 1 -type f \( -name Dockerfile -o -name .dockerignore -o -name package.json -o -name package-lock.json -o -name 'tsconfig*.json' \) -print0
      find scripts -maxdepth 1 -type f \( -name check-web-dist.mjs -o -name bedrock-check.mjs \) -print0
      find packages \( -type d \( -name node_modules -o -name dist -o -name test-results -o -name playwright-report \) -prune \) \
        -o \( -type f ! -name '*.tsbuildinfo' ! -name CLAUDE.md -print0 \)
    } | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -c1-12
  )
  if ! [[ "$tag" =~ ^[0-9a-f]{12}$ ]]; then echo "the image tag could not be computed" >&2; return 1; fi
  printf '%s' "$tag"
}

# image_state <repository-uri> <tag>: present, missing, or unknown when ECR could not be asked
image_state() {
  local out
  if out=$(aws ecr describe-images --region "$AWS_REGION" --repository-name "${1#*/}" --image-ids "imageTag=$2" 2>&1 >/dev/null); then
    echo present
  elif echo "$out" | grep -q "ImageNotFoundException"; then
    echo missing
  else
    echo unknown
  fi
}

# Builds the image and pushes it, unless the repository already holds the tag (its tags
# cannot be overwritten).
cmd_image() {
  local repository tag
  repository=$(stack_output "$CORE_STACK" RepositoryUri) || return 1
  if [ -z "$repository" ]; then echo "deploy core first: RepositoryUri is missing" >&2; return 1; fi
  tag=$(image_tag) || return 1
  echo "image tag: $tag"
  if [ "${DRY_RUN:-0}" = 1 ]; then echo "dry run: the image is not built or pushed"; return 0; fi
  if [ "$(image_state "$repository" "$tag")" = present ]; then
    echo "the repository already holds this tag; not building again"
    return 0
  fi
  docker buildx build --builder default --platform linux/arm64 --load -t "$repository:$tag" "$SM_ROOT" >&2 || return 1
  aws ecr get-login-password --region "$AWS_REGION" | docker login --username AWS --password-stdin "${repository%%/*}" >&2 || return 1
  docker push "$repository:$tag" >&2 || return 1
  echo "pushed"
}

# origin_verify_version <secret> [stage]: the ID of the version that has the stage
# (AWSCURRENT without one). Prints nothing when no version has it; fails when the secret
# could not be described.
origin_verify_version() {
  local json
  if ! json=$(aws secretsmanager describe-secret --region "$AWS_REGION" --secret-id "$1" --output json 2>/dev/null); then
    echo "the origin-verify secret could not be described" >&2
    return 1
  fi
  printf '%s' "$json" | jq -r --arg stage "${2:-AWSCURRENT}" \
    '.VersionIdsToStages // {} | to_entries[] | select(.value | index($stage)) | .key'
}

# origin_verify_value <secret> [version-id]: the value, the current one without an ID.
# Letters and digits only, because it goes into JSON inside a YAML string.
origin_verify_value() {
  local value
  value=$(aws secretsmanager get-secret-value --region "$AWS_REGION" --secret-id "$1" \
    ${2:+--version-id "$2"} --query SecretString --output text 2>/dev/null)
  if ! [[ "$value" =~ ^[A-Za-z0-9]{32,}$ ]]; then
    echo "the origin-verify secret could not be read or has an unexpected form" >&2
    return 1
  fi
  printf '%s' "$value"
}

# origin_versions_wanted <secret> <edge-stack-json>: the secret versions the ALB has to
# accept now, one a line, the current one first.
#   - the current version, always
#   - the version the edge stack names, while CloudFront still sends an older one
#   - the previous version as well while the edge stack is not in a COMPLETE state: after
#     a failed or unfinished update its parameter does not say what CloudFront sends
# So a new secret value is taken into use without refusing a request: manifests (the ALB
# accepts both), edge (CloudFront sends the new one), manifests (the ALB accepts it only).
origin_versions_wanted() {
  local secret=$1 edge=$2 current sent previous="" version listed=""
  current=$(origin_verify_version "$secret") || return 1
  if [ -z "$current" ]; then echo "the origin-verify secret has no current version" >&2; return 1; fi
  echo "$current"
  [ -n "$edge" ] || return 0
  sent=$(json_parameter "$edge" OriginVerifyVersion)
  case "$(json_status "$edge")" in
    CREATE_COMPLETE|UPDATE_COMPLETE) ;;
    *) previous=$(origin_verify_version "$secret" AWSPREVIOUS) || return 1 ;;
  esac
  for version in $sent $previous; do
    [ "$version" = "$current" ] && continue
    case " $listed " in *" $version "*) continue ;; esac
    listed="$listed $version"
    echo "$version"
  done
}

# price_state <bucket>: present or missing, for the price state of the home Region, the
# file the first load writes. Fails when S3 could not be asked: "missing" is never a guess.
price_state() {
  local err status=0
  err=$(aws s3api head-object --region "$AWS_REGION" --bucket "$1" --key "state/prices/$HOME_REGION.json.gz" 2>&1 >/dev/null) || status=$?
  if [ "$status" = 0 ]; then echo present; return 0; fi
  if echo "$err" | grep -qE '\(404\)|Not Found'; then echo missing; return 0; fi
  echo "the data bucket could not be asked about the price state. Nothing was applied." >&2
  return 1
}

# paused: 0 when a pause is on, 1 when not, 2 when the cluster could not be asked.
# A CronJob other than these three is suspended only by scripts/pause.sh on: prices follows the
# price state, and forecast and its server follow forecast --off.
paused() {
  local json
  json=$(kube -n "$NAMESPACE" get cronjobs -o json 2>/dev/null) || return 2
  [ -n "$json" ] || return 2
  printf '%s' "$json" | jq -e --arg p "$PRICES_CRONJOB" --arg f "$FORECAST_CRONJOB" --arg c "$CHRONOS_NAME" \
    'any(.items[]?; ([.metadata.name] | inside([$p, $f, $c]) | not) and .spec.suspend == true)' >/dev/null
}

# serving_cronjob: sets SERVING_JSON to the CronJob of the serving server, empty when it is not
# there. Fails when the cluster could not be asked.
serving_cronjob() {
  local err status=0
  err=$(mktemp)
  SERVING_JSON=$(kube -n "$NAMESPACE" get cronjob "$CHRONOS_NAME" -o json 2>"$err") || status=$?
  if [ "$status" != 0 ]; then
    SERVING_JSON=""
    if grep -q "NotFound" "$err"; then status=0; fi
  fi
  rm -f "$err"
  return "$status"
}
# serving_suspended, serving_off: what the last serving_cronjob found
serving_suspended() { printf '%s' "$SERVING_JSON" | jq -e '.spec.suspend == true' >/dev/null; }
serving_off() { printf '%s' "$SERVING_JSON" | jq -e --arg k "$OFF_MARK" '.metadata.annotations[$k] == "true"' >/dev/null; }

# set_forecast_suspend <true|false>: the forecast job calls the serving server, so its CronJob is
# suspended while the server's is (forecast --off, or a pause) and runs again when forecast
# started that one. Says what it did in one line. A CronJob that is not there is no error:
# scripts/deploy.sh manifests creates it.
set_forecast_suspend() {
  local out
  if out=$(kube -n "$NAMESPACE" patch cronjob "$FORECAST_CRONJOB" --type merge -p "{\"spec\":{\"suspend\":$1}}" 2>&1); then
    echo "$FORECAST_CRONJOB: suspended: $1"
    return 0
  fi
  if echo "$out" | grep -q "NotFound"; then
    echo "$FORECAST_CRONJOB: not there; scripts/deploy.sh manifests creates it"
    return 0
  fi
  echo "$FORECAST_CRONJOB: could not be changed" >&2
  return 1
}

# hold_forecast_job: after an apply, the forecast CronJob is suspended when the CronJob of the
# serving server is. kubectl apply leaves a suspend value that a patch set, but it creates a
# CronJob that was deleted as one that runs.
hold_forecast_job() {
  if ! serving_cronjob; then
    echo "the cluster could not be asked about the CronJob $CHRONOS_NAME: the CronJob $FORECAST_CRONJOB was left as it is" >&2
    return 1
  fi
  serving_suspended || return 0
  set_forecast_suspend true
}

# manifest_values: one read of each stack, the secret, the bucket and the cluster; sets the
# M_* variables render fills the manifests with. A stack, secret, bucket or cluster that
# could not be read stops here: no placeholder is ever applied.
#
# The prices job is suspended while the price state of the home Region is missing (the
# first load has not run) and while a pause is on.
manifest_values() {
  local core edge secret versions version value key tag state rc=0
  core=$(stack_json "$CORE_STACK") || return 1
  if [ -z "$core" ]; then echo "deploy core first: the stack $CORE_STACK does not exist" >&2; return 1; fi
  for key in RepositoryUri TableName BucketName CognitoDomain UserPoolClientId UserPoolId CookieKeySecretArn AlbSecurityGroupId OriginVerifySecretArn; do
    if [ -z "$(json_output "$core" "$key")" ]; then echo "deploy core first: $key is missing" >&2; return 1; fi
  done
  edge=$(stack_json "$EDGE_STACK") || return 1
  secret=$(json_output "$core" OriginVerifySecretArn)
  versions=$(origin_versions_wanted "$secret" "$edge") || return 1
  M_ORIGIN_VERIFY_VALUES=""
  for version in $versions; do
    value=$(origin_verify_value "$secret" "$version") || return 1
    M_ORIGIN_VERIFY_VALUES="${M_ORIGIN_VERIFY_VALUES:+$M_ORIGIN_VERIFY_VALUES,}\"$value\""
  done
  if [ "$(echo "$versions" | wc -l)" -gt 1 ]; then
    echo "the ALB also accepts the value CloudFront may still send, until the edge stack is deployed" >&2
  fi
  tag=$(image_tag) || return 1
  M_REPOSITORY=$(json_output "$core" RepositoryUri)
  M_IMAGE_TAG=$tag
  M_TABLE_NAME=$(json_output "$core" TableName)
  M_BUCKET_NAME=$(json_output "$core" BucketName)
  M_COGNITO_DOMAIN=$(json_output "$core" CognitoDomain)
  M_COGNITO_CLIENT_ID=$(json_output "$core" UserPoolClientId)
  M_COGNITO_USER_POOL_ID=$(json_output "$core" UserPoolId)
  M_COOKIE_KEY_SECRET_ID=$(json_output "$core" CookieKeySecretArn)
  M_ALB_SG_ID=$(json_output "$core" AlbSecurityGroupId)
  # the address the Cognito client allows; until the edge stack exists there is none
  M_PUBLIC_BASE_URL=$(json_parameter "$core" PublicBaseUrl)
  [ -n "$M_PUBLIC_BASE_URL" ] || M_PUBLIC_BASE_URL="https://pending.invalid"
  state=$(price_state "$M_BUCKET_NAME") || return 1
  paused || rc=$?
  case "$rc" in
    0) M_PAUSED=true ;;
    1) M_PAUSED=false ;;
    *) echo "the cluster could not be asked about its CronJobs. Nothing was applied." >&2; return 1 ;;
  esac
  M_PRICES_SUSPEND=false
  if [ "$state" = missing ] || [ "$M_PAUSED" = true ]; then M_PRICES_SUSPEND=true; fi
}

# render <file of infra/k8s> ...: the files with their variables filled, as one stream.
# The text holds the origin-verify value: pipe it to kubectl, never to a file or the terminal.
render() {
  local file first=1
  for file in "$@"; do
    [ "$first" = 1 ] || echo "---"
    first=0
    IMAGE="$M_REPOSITORY:$M_IMAGE_TAG" \
    TABLE_NAME=$M_TABLE_NAME \
    BUCKET_NAME=$M_BUCKET_NAME \
    COGNITO_DOMAIN=$M_COGNITO_DOMAIN \
    COGNITO_CLIENT_ID=$M_COGNITO_CLIENT_ID \
    COGNITO_USER_POOL_ID=$M_COGNITO_USER_POOL_ID \
    COOKIE_KEY_SECRET_ID=$M_COOKIE_KEY_SECRET_ID \
    PUBLIC_BASE_URL=$M_PUBLIC_BASE_URL \
    ALB_SUBNET_IDS=$ALB_SUBNET_IDS \
    ALB_SG_ID=$M_ALB_SG_ID \
    ALB_BACKEND_SG_ID=$ALB_BACKEND_SG_ID \
    ORIGIN_VERIFY_VALUES=$M_ORIGIN_VERIFY_VALUES \
    PRICES_SUSPEND=$M_PRICES_SUSPEND \
      envsubst "$MANIFEST_VARS" < "$SM_ROOT/infra/k8s/$file" || return 1
  done
}

# require_image: the repository holds the image the manifests name
require_image() {
  case "$(image_state "$M_REPOSITORY" "$M_IMAGE_TAG")" in
    present) return 0 ;;
    missing) echo "run scripts/deploy.sh image first: the repository has no image with the tag $M_IMAGE_TAG" >&2 ;;
    *) echo "ECR could not be asked about the image tag $M_IMAGE_TAG. Nothing was applied." >&2 ;;
  esac
  return 1
}

# serving_ready: the forecast CronJob of the manifests has a serving server to call. On a
# first installation there is no namespace yet and the forecast step needs one, so the manifests
# go first there; in a namespace that exists they wait for the forecast step.
serving_ready() {
  local out
  if ! out=$(kube get namespace "$NAMESPACE" 2>&1); then
    if echo "$out" | grep -q "NotFound"; then
      echo "first installation: run scripts/deploy.sh forecast next. The forecast job fails until the CronJob $CHRONOS_NAME exists."
      return 0
    fi
    echo "the cluster could not be asked about the namespace $NAMESPACE. Nothing was applied." >&2
    return 1
  fi
  if ! serving_cronjob; then
    echo "the cluster could not be asked about the CronJob $CHRONOS_NAME. Nothing was applied." >&2
    return 1
  fi
  [ -z "$SERVING_JSON" ] || return 0
  echo "run scripts/deploy.sh forecast first: the CronJob $CHRONOS_NAME does not exist, and the forecast job of the manifests calls its server. Nothing was applied." >&2
  return 1
}

# Applies the namespace, the API, the Ingress and the CronJobs, then waits for the Pods and
# the ALB.
#
# Every step is checked by hand (|| return 1): this function is also called as
# `cmd_manifests || return 1`, and bash does not stop a function at a failed command there.
cmd_manifests() {
  manifest_values || return 1
  if [ "${DRY_RUN:-0}" = 1 ]; then
    echo "dry run: image tag $M_IMAGE_TAG, prices job suspended: $M_PRICES_SUSPEND"
    if kube get namespace "$NAMESPACE" >/dev/null 2>&1; then
      # shellcheck disable=SC2086
      render $MANIFEST_FILES | kube apply --dry-run=server -f - || return 1
    else
      # The server cannot try objects in a namespace that does not exist yet. It tries the
      # Namespace; the rest is checked here against the cluster's schema.
      echo "namespace $NAMESPACE does not exist yet: server dry run for the Namespace, strict client validation for the rest"
      kube create namespace "$NAMESPACE" --dry-run=server || return 1
      # shellcheck disable=SC2086
      render $MANIFEST_FILES | kube apply --dry-run=client --validate=strict -f - || return 1
    fi
    return 0
  fi

  require_image || return 1
  serving_ready || return 1
  # shellcheck disable=SC2086
  if ! render $MANIFEST_FILES | kube apply -f -; then
    echo "the manifests were not applied: the cluster keeps what it had" >&2
    return 1
  fi
  hold_forecast_job || return 1
  kube -n "$NAMESPACE" rollout status "deployment/$API_NAME" --timeout=420s || return 1

  local address="" i
  for i in $(seq 1 36); do
    address=$(kube -n "$NAMESPACE" get ingress "$API_NAME" -o jsonpath='{.status.loadBalancer.ingress[0].hostname}' 2>/dev/null)
    [ -n "$address" ] && break
    sleep 5
  done
  if [ -z "$address" ]; then echo "the Ingress has no ALB address after 3 minutes" >&2; return 1; fi
  echo "pods running: $(kube -n "$NAMESPACE" get pods -l "app.kubernetes.io/name=$API_NAME" --field-selector=status.phase=Running -o name | wc -l)"
  echo "prices job suspended: $M_PRICES_SUSPEND"
  echo "ALB address: ${address%%-*}-$ALB_NAME-….${address#*.}"
}

# Creates the CloudFront distribution and the VPC origin in front of the internal ALB.
# The address goes to the terminal only; no file holds it.
cmd_edge() {
  local alb arn dns secret version address
  alb=$(aws elbv2 describe-load-balancers --region "$AWS_REGION" --names "$ALB_NAME" --output json 2>/dev/null) || alb=""
  arn=$(echo "$alb" | jq -r '.LoadBalancers[0].LoadBalancerArn // empty')
  dns=$(echo "$alb" | jq -r '.LoadBalancers[0].DNSName // empty')
  if [ -z "$arn" ] || [ -z "$dns" ]; then echo "run scripts/deploy.sh manifests first: the ALB $ALB_NAME does not exist" >&2; return 1; fi
  secret=$(stack_output "$CORE_STACK" OriginVerifySecretArn) || return 1
  if [ -z "$secret" ]; then echo "deploy core first: OriginVerifySecretArn is missing" >&2; return 1; fi
  version=$(origin_verify_version "$secret") || return 1
  if [ -z "$version" ]; then echo "the origin-verify secret has no current version" >&2; return 1; fi
  deploy_stack "$EDGE_STACK" "$SM_ROOT/infra/edge.yaml" \
    "AlbArn=$arn" "AlbDnsName=$dns" "OriginVerifySecretArn=$secret" "OriginVerifyVersion=$version" || return 1
  [ "${DRY_RUN:-0}" = 1 ] && return 0
  address=$(stack_output "$EDGE_STACK" DistributionDomainName) || return 1
  if [ -n "$address" ]; then echo "address: https://$address"; fi
}

# Tells Cognito and the API the CloudFront address: deploys core with PublicBaseUrl, then
# the manifests, whose PUBLIC_BASE_URL is read from that parameter.
cmd_callback() {
  local domain
  domain=$(stack_output "$EDGE_STACK" DistributionDomainName) || return 1
  if [ -z "$domain" ]; then echo "deploy edge first: DistributionDomainName is missing" >&2; return 1; fi
  cmd_core "PublicBaseUrl=https://$domain" || return 1
  if [ "${DRY_RUN:-0}" = 1 ]; then
    echo "dry run: the manifests would be applied again with the CloudFront address"
    return 0
  fi
  cmd_manifests || return 1
  echo "address: https://$domain"
}

# job_state: none, running, complete or failed for the backfill Job; unknown when the
# cluster could not be asked
job_state() {
  local out
  if out=$(kube -n "$NAMESPACE" get job "$BACKFILL_JOB" -o jsonpath='{.status.conditions[?(@.status=="True")].type}' 2>&1); then
    case " $out " in
      *" Complete "*) echo complete ;;
      *" Failed "*) echo failed ;;
      *) echo running ;;
    esac
  elif echo "$out" | grep -q "NotFound"; then
    echo none
  else
    echo unknown
  fi
}

set_prices_suspend() {
  kube -n "$NAMESPACE" patch cronjob "$PRICES_CRONJOB" --type merge -p "{\"spec\":{\"suspend\":$1}}" >/dev/null
}

# Runs the backfill Job to its end. The prices job is suspended by the caller.
run_backfill_job() {
  local i active="" state started=$SECONDS
  # A prices Job that started before the suspension writes the same items and the same
  # state file: wait for it. Its deadline is 9 minutes.
  for i in $(seq 1 66); do
    if ! active=$(kube -n "$NAMESPACE" get cronjob "$PRICES_CRONJOB" -o jsonpath='{.status.active[*].name}' 2>/dev/null); then
      echo "the cluster could not be asked about the prices job; the first load was not started" >&2
      return 1
    fi
    [ -z "$active" ] && break
    sleep 10
  done
  if [ -n "$active" ]; then echo "a prices Job still runs after 11 minutes; the first load was not started" >&2; return 1; fi

  state=$(job_state)
  case "$state" in
    unknown) echo "the cluster could not be asked about the Job $BACKFILL_JOB; the first load was not started" >&2; return 1 ;;
    running) echo "$BACKFILL_JOB already runs: waiting for it" ;;
    *)
      # a Job cannot be changed, so one that has ended makes room for the new one
      kube -n "$NAMESPACE" delete job "$BACKFILL_JOB" --ignore-not-found --wait=true >/dev/null || return 1
      render backfill-job.yaml | kube apply -f - || return 1 ;;
  esac

  # the Job gives up after 2 hours (activeDeadlineSeconds); this loop a little later
  for i in $(seq 1 500); do
    state=$(job_state)
    case "$state" in
      complete)
        echo "$BACKFILL_JOB: complete after $(( (SECONDS - started) / 60 )) min"
        return 0 ;;
      failed)
        echo "$BACKFILL_JOB: failed after $(( (SECONDS - started) / 60 )) min. Its last lines:" >&2
        kube -n "$NAMESPACE" logs "job/$BACKFILL_JOB" --tail=20 >&2 || true
        return 1 ;;
    esac
    if [ $((i % 4)) = 0 ]; then echo "$BACKFILL_JOB: running, $(( (SECONDS - started) / 60 )) min so far (about 60 min in all)"; fi
    sleep 15
  done
  echo "$BACKFILL_JOB still runs after 125 minutes" >&2
  return 1
}

# The first load of the price history: 90 days for every Region. The prices job and this
# Job write the same items, so the prices job is suspended first and put back afterwards,
# also when the Job fails (it stays suspended only while a pause is on). Run it again
# while its Job still runs and it waits for that Job instead of starting another.
cmd_backfill() {
  local result=0
  manifest_values || return 1
  if [ "${DRY_RUN:-0}" = 1 ]; then
    echo "dry run: would suspend $PRICES_CRONJOB, run the Job $BACKFILL_JOB and put $PRICES_CRONJOB back"
    render backfill-job.yaml | kube apply --dry-run=server -f - || return 1
    return 0
  fi
  require_image || return 1
  if ! set_prices_suspend true; then
    echo "the prices job could not be suspended. Apply the manifests first: scripts/deploy.sh manifests" >&2
    return 1
  fi
  echo "$PRICES_CRONJOB: suspended"
  run_backfill_job || result=1
  if set_prices_suspend "$M_PAUSED"; then
    if [ "$M_PAUSED" = true ]; then echo "$PRICES_CRONJOB: left suspended (a pause is on)"; else echo "$PRICES_CRONJOB: resumed"; fi
  else
    echo "$PRICES_CRONJOB could not be put back and is still suspended. Run: scripts/pause.sh off" >&2
    result=1
  fi
  return "$result"
}

# ---------------------------------------------------------------- forecast (plan 3)
# chronos_tag: the first 12 hex characters of a SHA-256 over the files of serving/chronos, the
# folder the serving image is built from, without its CLAUDE.md, which the image does not hold.
chronos_tag() {
  local tag
  if [ ! -f "$SM_ROOT/serving/chronos/Dockerfile" ]; then echo "serving/chronos/Dockerfile is missing: no image tag" >&2; return 1; fi
  tag=$(
    cd "$SM_ROOT/serving/chronos" || exit 1
    find . \( -type d -name __pycache__ -prune \) -o \( -type f ! -name '*.pyc' ! -name CLAUDE.md -print0 \) \
      | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -c1-12
  )
  if ! [[ "$tag" =~ ^[0-9a-f]{12}$ ]]; then echo "the serving image tag could not be computed" >&2; return 1; fi
  printf '%s' "$tag"
}

# chronos_model: base or large, the size of the last deployment. Prints nothing when there is no
# CronJob or its annotation names no model of models.json; fails when the cluster could not be
# asked.
chronos_model() {
  local label
  if ! serving_cronjob; then
    echo "the cluster could not be asked about the CronJob $CHRONOS_NAME. Nothing was changed." >&2
    return 1
  fi
  [ -n "$SERVING_JSON" ] || return 0
  label=$(printf '%s' "$SERVING_JSON" | jq -r '.metadata.annotations["spot-monitor/model"] // empty')
  jq -r --arg l "$label" 'to_entries[] | (.value.name + "@") as $start | select($l | startswith($start)) | .key' "$SM_ROOT/serving/chronos/models.json"
}

# model_copy_state <bucket> <prefix>: present or missing, for the _COMPLETE marker of a model
# copy. Fails when S3 could not be asked.
model_copy_state() {
  local err status=0
  err=$(aws s3api head-object --region "$AWS_REGION" --bucket "$1" --key "$2_COMPLETE" 2>&1 >/dev/null) || status=$?
  if [ "$status" = 0 ]; then echo present; return 0; fi
  if echo "$err" | grep -qE '\(404\)|Not Found'; then echo missing; return 0; fi
  echo "the model bucket could not be asked about the model copy. Nothing was applied." >&2
  return 1
}

# run_build <project> <bucket> <tag> <NAME=value ...>: starts a build of the source
# build/<tag>.zip with the variables and waits for its end. A build stops itself after an hour.
run_build() {
  local project=$1 bucket=$2 tag=$3 pair id status="" i started=$SECONDS
  shift 3
  local overrides=()
  for pair in "$@"; do overrides+=("name=${pair%%=*},value=${pair#*=},type=PLAINTEXT"); done
  id=$(aws codebuild start-build --region "$AWS_REGION" --project-name "$project" \
    --source-type-override S3 --source-location-override "$bucket/build/$tag.zip" \
    --environment-variables-override "${overrides[@]}" --query build.id --output text) || return 1
  if [ -z "$id" ] || [ "$id" = None ]; then echo "the build could not be started" >&2; return 1; fi
  echo "build ${id##*:} started ($1)"
  for i in $(seq 1 260); do
    status=$(aws codebuild batch-get-builds --region "$AWS_REGION" --ids "$id" --query 'builds[0].buildStatus' --output text 2>/dev/null) || status=""
    case "$status" in
      SUCCEEDED)
        echo "build ${id##*:}: succeeded after $(( (SECONDS - started + 30) / 60 )) min"
        return 0 ;;
      FAILED|FAULT|STOPPED|TIMED_OUT)
        echo "build ${id##*:}: $status after $(( (SECONDS - started + 30) / 60 )) min. Its failed phases:" >&2
        aws codebuild batch-get-builds --region "$AWS_REGION" --ids "$id" --output json 2>/dev/null \
          | jq -r '.builds[0].phases[]? | select(.phaseStatus != null and .phaseStatus != "SUCCEEDED") | "  \(.phaseType): \([.contexts[]?.message] | join(" ") | .[0:300])"' >&2
        echo "  the log is in the group /aws/codebuild/$project" >&2
        return 1 ;;
    esac
    if [ $((i % 8)) = 0 ]; then echo "build ${id##*:}: running, $(( (SECONDS - started) / 60 )) min so far"; fi
    sleep 15
  done
  echo "build ${id##*:} still runs after 65 minutes" >&2
  return 1
}

# upload_build_source <bucket> <tag>: serving/chronos as build/<tag>.zip, buildspec.yml at its top
upload_build_source() {
  local scratch result=0
  scratch=$(mktemp -d) || return 1
  if (cd "$SM_ROOT/serving/chronos" && zip -q -r "$scratch/source.zip" . -x '*__pycache__*' -x '*.pyc'); then
    aws s3 cp "$scratch/source.zip" "s3://$1/build/$2.zip" --only-show-errors --region "$AWS_REGION" || result=1
  else
    echo "serving/chronos could not be packed" >&2
    result=1
  fi
  rm -rf "$scratch"
  return "$result"
}

# render_serving <image> <bucket> <prefix> <label> <suspend>: the node pool, then
# infra/k8s/chronos.yaml with its variables filled
render_serving() {
  cat "$SM_ROOT/infra/k8s/gpu-nodepool.yaml" || return 1
  echo "---"
  CHRONOS_IMAGE=$1 MODEL_BUCKET=$2 MODEL_PREFIX=$3 MODEL_LABEL=$4 CHRONOS_SUSPEND=$5 \
    envsubst "$CHRONOS_VARS" < "$SM_ROOT/infra/k8s/chronos.yaml"
}

# The forecast serving: the stack, the image and the model copy when missing, then the node pool
# and the CronJob of the server. The repository address and the bucket name are read from the
# stack and go to the cluster only; the terminal sees the tag and the model.
cmd_forecast() {
  local model=${FORECAST_MODEL:-} name repo revision prefix label tag forecast repository bucket project
  local sourced=0 suspend=false rc=0 held=1

  if [ "${FORECAST_OFF:-0}" = 1 ]; then
    if [ "${DRY_RUN:-0}" = 1 ]; then
      echo "dry run: nothing is changed. Without --dry-run: the CronJobs $FORECAST_CRONJOB and $CHRONOS_NAME are suspended until scripts/deploy.sh forecast runs again, also when a pause ends."
      return 0
    fi
    # no new forecast Job first, then the server it would call. A forecast CronJob that could not
    # be suspended does not keep the GPU: the server is suspended anyway and the step fails.
    set_forecast_suspend true || held=0
    if ! kube -n "$NAMESPACE" patch cronjob "$CHRONOS_NAME" --type merge \
        -p "{\"metadata\":{\"annotations\":{\"$OFF_MARK\":\"true\"}},\"spec\":{\"suspend\":true}}" >/dev/null; then
      echo "$CHRONOS_NAME: could not be suspended: its server starts every hour until it is. Run this step again." >&2
      return 1
    fi
    if [ "$held" = 0 ]; then
      echo "$CHRONOS_NAME: suspended, but the CronJob $FORECAST_CRONJOB could not be suspended: its Job fails every hour until it is. Run this step again." >&2
      return 1
    fi
    echo "$CHRONOS_NAME: suspended. A server that runs now ends by itself, 10 minutes after its last forecast at the latest. scripts/deploy.sh forecast starts the server and the forecast job again."
    return 0
  fi

  if ! kube get namespace "$NAMESPACE" >/dev/null 2>&1; then
    echo "namespace $NAMESPACE does not exist (or the cluster did not answer). Run scripts/deploy.sh manifests first; nothing was created." >&2
    return 1
  fi
  if [ -z "$model" ]; then
    model=$(chronos_model) || return 1
    [ -n "$model" ] || model=base
  fi
  name=$(jq -r --arg m "$model" '.[$m].name // empty' "$SM_ROOT/serving/chronos/models.json")
  repo=$(jq -r --arg m "$model" '.[$m].repo // empty' "$SM_ROOT/serving/chronos/models.json")
  revision=$(jq -r --arg m "$model" '.[$m].revision // empty' "$SM_ROOT/serving/chronos/models.json")
  if [ -z "$name" ] || [ -z "$repo" ] || ! [[ "$revision" =~ ^[0-9a-f]{40}$ ]]; then
    echo "serving/chronos/models.json has no usable entry for the model $model" >&2
    return 1
  fi
  prefix="models/$name/$revision/"
  label="$name@${revision:0:8}"
  tag=$(chronos_tag) || return 1
  echo "serving image tag: $tag, model: $label"

  deploy_stack "$FORECAST_STACK" "$SM_ROOT/infra/forecast.yaml" "ClusterName=$CLUSTER_NAME" || return 1
  forecast=$(stack_json "$FORECAST_STACK") || return 1
  repository=""; bucket=""; project=""
  if [ -n "$forecast" ]; then
    repository=$(json_output "$forecast" ChronosRepositoryUri)
    bucket=$(json_output "$forecast" ModelBucketName)
    project=$(json_output "$forecast" BuildProjectName)
  fi

  if [ "${DRY_RUN:-0}" = 1 ]; then
    echo "dry run: no build is started and nothing is applied"
    # a stack that does not exist yet has no repository or bucket to name: the server tries the objects with stand-ins
    render_serving "${repository:-registry.invalid/$CHRONOS_NAME}:$tag" "${bucket:-pending}" "$prefix" "$label" false \
      | kube apply --dry-run=server -f - || return 1
    return 0
  fi
  if [ -z "$repository" ] || [ -z "$bucket" ] || [ -z "$project" ]; then
    echo "the stack $FORECAST_STACK has no outputs: look at it before deploying again" >&2
    return 1
  fi

  case "$(image_state "$repository" "$tag")" in
    present) echo "the repository already holds the serving image $tag; not building again" ;;
    missing)
      upload_build_source "$bucket" "$tag" || return 1
      sourced=1
      run_build "$project" "$bucket" "$tag" "BUILD_MODE=image" "IMAGE_TAG=$tag" || return 1 ;;
    *) echo "ECR could not be asked about the serving image $tag. Nothing was applied." >&2; return 1 ;;
  esac
  case "$(model_copy_state "$bucket" "$prefix")" in
    present) echo "the model bucket already holds $label; not copying again" ;;
    missing)
      if [ "$sourced" = 0 ]; then upload_build_source "$bucket" "$tag" || return 1; fi
      run_build "$project" "$bucket" "$tag" "BUILD_MODE=model" "MODEL_NAME=$name" "MODEL_REPO=$repo" "MODEL_REVISION=$revision" || return 1 ;;
    *) return 1 ;;
  esac

  paused || rc=$?
  case "$rc" in
    0) suspend=true ;;
    1) ;;
    *) echo "the cluster could not be asked about its CronJobs. Nothing was applied." >&2; return 1 ;;
  esac
  if ! render_serving "$repository:$tag" "$bucket" "$prefix" "$label" "$suspend" | kube apply -f -; then
    echo "the serving manifests were not applied: the cluster keeps what it had" >&2
    return 1
  fi
  # an earlier forecast --off is over; without its mark scripts/pause.sh off starts both CronJobs
  if ! kube -n "$NAMESPACE" annotate "cronjob/$CHRONOS_NAME" "$OFF_MARK-" >/dev/null; then
    echo "$CHRONOS_NAME: applied, but the mark of forecast --off could not be removed. Run this step again." >&2
    return 1
  fi
  if [ "$suspend" = true ]; then
    echo "$CHRONOS_NAME: applied and suspended (a pause is on), model $label. scripts/pause.sh off starts it."
    return 0
  fi
  # the forecast job has a server to call again (forecast --off suspended it)
  set_forecast_suspend false || return 1
  echo "$CHRONOS_NAME: starts at minute 22 of every hour, model $label"
}

# chronos_line: the serving server in one line; nothing when its CronJob is not there
chronos_line() {
  local nodes
  serving_cronjob || return 0
  [ -n "$SERVING_JSON" ] || return 0
  nodes=$(kube get nodes -l "karpenter.sh/nodepool=$GPU_POOL" -o json 2>/dev/null \
    | jq -r '[.items[].metadata.labels | "\(.["node.kubernetes.io/instance-type"]) (\(.["karpenter.sh/capacity-type"]))"] | join(", ") | if . == "" then "none" else . end') || nodes="-"
  printf '%s' "$SERVING_JSON" | jq -r --arg n "${nodes:--}" \
    '"\(.metadata.name)\tmodel: \(.metadata.annotations["spot-monitor/model"] // "-")\tGPU node now: \($n)"'
}

cmd_status() {
  local address
  printf '%-20s %-16s %s\n' "$CORE_STACK" "$AWS_REGION" "$(stack_status "$CORE_STACK")"
  printf '%-20s %-16s %s\n' "$EDGE_STACK" "$AWS_REGION" "$(stack_status "$EDGE_STACK")"
  address=$(stack_output "$EDGE_STACK" DistributionDomainName 2>/dev/null) || address=""
  if [ -n "$address" ]; then echo "address: https://$address"; fi
  printf '%-20s %-16s %s\n' "$FORECAST_STACK" "$AWS_REGION" "$(stack_status "$FORECAST_STACK")"
  chronos_line
  kube -n "$NAMESPACE" get cronjobs -o json 2>/dev/null \
    | jq -r '.items[]? | "\(.metadata.name)\tsuspended: \(.spec.suspend // false)\tlast success: \(.status.lastSuccessfulTime // "-")"' || true
}

# No `set -e`: every step checks its commands by hand and says what failed. With it, a
# lookup that finds nothing would end the run without a message.
main() {
  set -uo pipefail
  local usage="usage: $0 <core|image|manifests|edge|callback|backfill|status> [--dry-run]"
  usage="$usage"$'\n'"       $0 forecast [--off] [--model base|large] [--dry-run]"
  local command=${1:-}
  [ "$#" -gt 0 ] && shift
  case "$command" in
    core|image|manifests|edge|callback|backfill|status) ;;
    forecast) ;;
    *) echo "$usage" >&2; exit 2 ;;
  esac
  DRY_RUN=0
  FORECAST_OFF=0
  FORECAST_MODEL=""
  local arg model_next=0 forecast_options=0
  for arg in "$@"; do
    if [ "$model_next" = 1 ]; then
      case "$arg" in
        base|large) FORECAST_MODEL=$arg; model_next=0; continue ;;
        *) echo "--model takes base or large" >&2; echo "$usage" >&2; exit 2 ;;
      esac
    fi
    case "$arg" in
      --dry-run) DRY_RUN=1 ;;
      --off) FORECAST_OFF=1; forecast_options=1 ;;
      --model) model_next=1; forecast_options=1 ;;
      *) echo "unknown option: $arg" >&2; echo "$usage" >&2; exit 2 ;;
    esac
  done
  if [ "$model_next" = 1 ]; then echo "--model takes base or large" >&2; echo "$usage" >&2; exit 2; fi
  if [ "$forecast_options" = 1 ] && [ "$command" != forecast ]; then
    echo "--off and --model belong to the forecast step" >&2; echo "$usage" >&2; exit 2
  fi
  export DRY_RUN
  load_env || exit 1
  "cmd_$command"
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  main "$@"
fi
