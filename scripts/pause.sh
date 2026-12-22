#!/usr/bin/env bash
# Stops or starts the collection: suspends or resumes every CronJob of the namespace.
#
#   scripts/pause.sh <on|off>
#
#   on    no new Job starts. A Job that runs now ends by itself, and the API keeps serving
#         the last snapshots.
#   off   every CronJob runs on its schedule again.
#
# While a pause is on, scripts/deploy.sh manifests and backfill leave the prices job suspended.
#
# The forecast serving Deployment (scripts/deploy.sh forecast) follows the pause when it exists:
# on records the Pods it has in an annotation of the Deployment and scales it to 0 after the
# CronJobs are suspended, so its GPU node goes away; off puts the recorded Pods back before the
# CronJobs resume and removes the record. Without a record off leaves the Deployment alone: a
# serving that scripts/deploy.sh forecast --off stopped stays stopped. scripts/deploy.sh forecast
# applies 0 Pods while a pause is on and records 1 Pod for off.
#
# The alarms of the jobs (infra/core.yaml) send nothing while a pause is on: the silence is wanted.
#
# The forecast CronJob calls that Deployment, so off resumes it only when the Deployment has a
# Pod afterwards. At 0 Pods it stays suspended, and scripts/deploy.sh forecast starts both.
set -u
# shellcheck disable=SC1091
. "$(dirname "${BASH_SOURCE[0]}")/deploy.sh"

case "$#:${1:-}" in
  1:on) value=true ;;
  1:off) value=false ;;
  *) echo "usage: $0 <on|off>" >&2; exit 2 ;;
esac
load_env || exit 1

if ! jobs=$(kube -n "$NAMESPACE" get cronjobs -o name); then
  echo "the cluster could not be asked about the CronJobs of $NAMESPACE; nothing was changed" >&2
  exit 1
fi
if [ -z "$jobs" ]; then
  echo "namespace $NAMESPACE has no CronJob. Apply the manifests first: scripts/deploy.sh manifests" >&2
  exit 1
fi

# serving: 1 when the forecast serving Deployment exists. pods: the Pods it has now.
# kept: the Pods an earlier `on` recorded, empty without a record.
serving=0; pods=""; kept=""
if found=$(kube -n "$NAMESPACE" get deployment "$CHRONOS_NAME" -o name 2>&1); then
  serving=1
  if ! deployment=$(kube -n "$NAMESPACE" get deployment "$CHRONOS_NAME" -o json); then
    echo "the Deployment $CHRONOS_NAME could not be read; nothing was changed" >&2
    exit 1
  fi
  pods=$(echo "$deployment" | jq -r '.spec.replicas // 1')
  kept=$(echo "$deployment" | jq -r --arg key "$PAUSE_RECORD" '.metadata.annotations[$key] // empty')
  if ! [[ "$pods" =~ ^[0-9]+$ ]] || ! [[ "$kept" =~ ^[0-9]*$ ]]; then
    echo "the Deployment $CHRONOS_NAME has Pods or a pause record that is not a number; nothing was changed" >&2
    exit 1
  fi
elif ! echo "$found" | grep -q "NotFound"; then
  echo "the cluster could not be asked about the Deployment $CHRONOS_NAME; nothing was changed" >&2
  exit 1
fi
scale_serving() {
  if kube -n "$NAMESPACE" scale "deployment/$CHRONOS_NAME" --replicas="$1" >/dev/null; then
    echo "$CHRONOS_NAME: Pods: $1"
  else
    echo "$CHRONOS_NAME: could not be scaled" >&2
    failed=1
    return 1
  fi
}
# on: the record is written first (an earlier record stays: a second `on` finds 0 Pods), then the Pods go
stop_serving() {
  if [ -z "$kept" ] && ! kube -n "$NAMESPACE" annotate "deployment/$CHRONOS_NAME" "$PAUSE_RECORD=$pods" --overwrite >/dev/null; then
    echo "$CHRONOS_NAME: its $pods Pod(s) could not be recorded, so it was not scaled to 0" >&2
    failed=1
    return 1
  fi
  [ "$pods" = 0 ] || scale_serving 0
}
# off: the recorded Pods come back and the record goes; without a record nothing is started.
# after: the Pods the Deployment has once this is over.
start_serving() {
  if [ -z "$kept" ]; then
    echo "$CHRONOS_NAME: left at $pods Pods: no pause recorded its Pods. scripts/deploy.sh forecast starts it."
    return 0
  fi
  if [ "$kept" != "$pods" ]; then scale_serving "$kept" || return 1; fi
  after=$kept
  if ! kube -n "$NAMESPACE" annotate "deployment/$CHRONOS_NAME" "$PAUSE_RECORD-" >/dev/null; then
    echo "$CHRONOS_NAME: the pause record could not be removed" >&2
    failed=1
  fi
}

# suspend_of <CronJob>: the value this run sets. The forecast job has no Pod to call while the
# serving Deployment is at 0 Pods, so off keeps it suspended there.
suspend_of() {
  if [ "$value" = false ] && [ "$serving" = 1 ] && [ "$after" = 0 ] && [ "$1" = "$FORECAST_CRONJOB" ]; then echo true; else echo "$value"; fi
}

# job_alarms <disable|enable>: whether the alarms of the jobs may send
job_alarms() {
  local names
  if ! names=$(aws cloudwatch describe-alarms --region "$AWS_REGION" --alarm-name-prefix "$PROJECT-job-" --query 'MetricAlarms[].AlarmName' --output text); then
    echo "the alarms of the jobs could not be asked about; they send as before" >&2
    failed=1
    return 1
  fi
  [ -n "$names" ] || return 0
  # shellcheck disable=SC2086
  if aws cloudwatch "$1-alarm-actions" --region "$AWS_REGION" --alarm-names $names; then
    echo "alarms of the jobs: ${1}d"
  else
    echo "the alarms of the jobs could not be ${1}d" >&2
    failed=1
  fi
}

failed=0; after=$pods
if [ "$value" = true ]; then job_alarms disable; fi
if [ "$serving" = 1 ] && [ "$value" = false ]; then start_serving; fi
for job in $jobs; do
  want=$(suspend_of "${job##*/}")
  if kube -n "$NAMESPACE" patch "$job" --type merge -p "{\"spec\":{\"suspend\":$want}}" >/dev/null; then
    if [ "$want" = "$value" ]; then
      echo "${job##*/}: suspended: $value"
    else
      echo "${job##*/}: suspended: true: $CHRONOS_NAME has 0 Pods. scripts/deploy.sh forecast starts both."
    fi
  else
    echo "${job##*/}: could not be changed" >&2
    failed=1
  fi
done
if [ "$serving" = 1 ] && [ "$value" = true ]; then stop_serving; fi
if [ "$value" = false ]; then job_alarms enable; fi
exit "$failed"
