#!/usr/bin/env bash
# Post each certificate the moment its PDF appears, instead of waiting for the
# whole batch to exit. Serialized through post_locked.sh so no two posters run.
cd "$(dirname "$0")" || exit 1
NUMS="${1:?numbers}"
LOG="${2:-/dev/null}"
declare -A done
for tick in $(seq 1 1440); do
  all=1
  for n in $NUMS; do
    [ "${done[$n]:-0}" = 1 ] && continue
    all=0
    f=$(ls certs/*_"$n".pdf 2>/dev/null | head -1)
    if [ -n "$f" ]; then
      echo "[watch $(date +%T)] $n ready -> posting" >> "$LOG"
      ./post_locked.sh --only "$n" >> "$LOG" 2>&1
      done[$n]=1
    fi
  done
  [ "$all" = 1 ] && { echo "[watch $(date +%T)] all posted" >> "$LOG"; break; }
  sleep 5
done
