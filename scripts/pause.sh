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

failed=0
for job in $jobs; do
  if kube -n "$NAMESPACE" patch "$job" --type merge -p "{\"spec\":{\"suspend\":$value}}" >/dev/null; then
    echo "${job##*/}: suspended: $value"
  else
    echo "${job##*/}: could not be changed" >&2
    failed=1
  fi
done
exit "$failed"
