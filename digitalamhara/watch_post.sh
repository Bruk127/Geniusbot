#!/usr/bin/env bash
# Post each certificate the moment its PDF appears, instead of waiting for the
# whole batch to exit. Serialized through post_locked.sh so no two posters run.
cd "$(dirname "$0")" || exit 1
NUMS="${1:?numbers}"
LOG="${2:-/dev/null}"
COURSE_TAG="${3:-}"
ADMIN_CHAT="7373296624"

notify() {
  local tok
  tok=$(cat .tg_token 2>/dev/null)
  [ -z "$tok" ] && return 0
  curl -s -X POST "https://api.telegram.org/bot${tok}/sendMessage" \
    --data-urlencode "chat_id=${ADMIN_CHAT}" \
    --data-urlencode "text=$1" >/dev/null 2>&1 || true
}

find_cert() {
  local n="$1"
  if [ -n "$COURSE_TAG" ]; then
    ls certs/course${COURSE_TAG}_certificate_*.pdf 2>/dev/null | grep -E "(^|/|[^0-9])${n}\.pdf$" | head -1
  else
    ls certs/*.pdf 2>/dev/null | grep -E "(^|/|[^0-9])${n}\.pdf$" | head -1
  fi
}

declare -A done
for tick in $(seq 1 1440); do
  all=1
  for n in $NUMS; do
    [ "${done[$n]:-0}" = 1 ] && continue
    all=0
    f=$(find_cert "$n")
    if [ -n "$f" ]; then
      echo "[watch $(date +%T)] $n ready -> posting $f" >> "$LOG"
      notify "⏳ ${n} ready — posting to @digitalAmharacert..."
      if ./post_locked.sh --only "$n" >> "$LOG" 2>&1; then
        echo "[watch $(date +%T)] $n posted" >> "$LOG"
        notify "✅ Certificate ${n} posted to @digitalAmharacert"
      else
        echo "[watch $(date +%T)] $n post failed" >> "$LOG"
        notify "⚠️ Could not post ${n} — check the worker."
      fi
      done[$n]=1
    fi
  done
  if [ "$all" = 1 ]; then
    echo "[watch $(date +%T)] all posted" >> "$LOG"
    notify "🏁 Batch finished — all certificates posted to @digitalAmharacert: ${NUMS}"
    break
  fi
  sleep 5
done
