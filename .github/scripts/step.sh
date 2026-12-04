#!/usr/bin/env bash
# Runs one CI step with a time limit. On failure, surfaces the end of its output as an error
# annotation (readable through the checks API as well as the Actions log) and fails the job.
name="$1"; shift
set -o pipefail
timeout "${STEP_TIMEOUT:-300}" "$@" 2>&1 | tee /tmp/step.log
code=$?
if [ "$code" -eq 0 ]; then
  if [ "${SUMMARY:-}" = "1" ]; then
    grep -E "Tests? +[0-9]|Test Files|Offline check|Release check|built in" /tmp/step.log | sed -e 's/\x1b\[[0-9;]*m//g' | tail -8 | awk 'BEGIN{ORS="%0A"}{print}' > /tmp/step.sum
    echo "::notice title=${name} summary::$(cat /tmp/step.sum)"
  fi
  exit 0
fi
[ "$code" -eq 124 ] && echo "(step timed out after ${STEP_TIMEOUT:-300}s)" >> /tmp/step.log
tail -c 2500 /tmp/step.log | sed -e 's/%/%25/g' -e 's/\r//g' -e 's/\x1b\[[0-9;]*m//g' | awk 'BEGIN{ORS="%0A"}{print}' > /tmp/step.ann
echo "::error title=${name} failed (exit ${code}, ${GITHUB_EVENT_NAME:-local})::$(cat /tmp/step.ann)"
exit "$code"
