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
# The forecast job and its serving server are two of these CronJobs. After scripts/deploy.sh
# forecast --off, off leaves both suspended: scripts/deploy.sh forecast starts them. A server that
# runs when a pause begins ends by itself after the forecast.
#
# The alarms of the jobs (infra/core.yaml) send nothing while a pause is on: the silence is wanted.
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

if ! serving_cronjob; then
  echo "the cluster could not be asked about the CronJob $CHRONOS_NAME; nothing was changed" >&2
  exit 1
fi

# suspend_of <CronJob>: the value this run sets
suspend_of() {
  case "$value:$1" in
    "false:$FORECAST_CRONJOB"|"false:$CHRONOS_NAME") if serving_off; then echo true; else echo false; fi ;;
    *) echo "$value" ;;
  esac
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

failed=0
if [ "$value" = true ]; then job_alarms disable; fi
for job in $jobs; do
  want=$(suspend_of "${job##*/}")
  if kube -n "$NAMESPACE" patch "$job" --type merge -p "{\"spec\":{\"suspend\":$want}}" >/dev/null; then
    if [ "$want" = "$value" ]; then
      echo "${job##*/}: suspended: $value"
    else
      echo "${job##*/}: suspended: true: the forecast was switched off. scripts/deploy.sh forecast starts it."
    fi
  else
    echo "${job##*/}: could not be changed" >&2
    failed=1
  fi
done
if [ "$value" = false ]; then job_alarms enable; fi
exit "$failed"
