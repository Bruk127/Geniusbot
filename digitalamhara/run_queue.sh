#!/usr/bin/env bash
# digitalamhara/run_queue.sh — detached supervisor.
# The harness reaps background shells; setsid keeps this off that process tree
# so a long wave survives. Everything logs to its own file.
#
#   setsid nohup bash run_queue.sh > queue.log 2>&1 < /dev/null &
set -u
cd "$(dirname "$0")" || exit 1

stamp() { date +'%F %T'; }
say()   { echo "[queue $(stamp)] $*"; }

CATHOLIK30="647 607 683 621 586 579 546 592 684 785 792 688 53 77 178 66 48 163 225 233 259 198 482 455 612 638 61 773 672 781"
NIGUS_NEW="1595 1437 1611"
NIGUS_C3="1475 1470"

say "start"

# 1 — the three nigus course-1 accounts left unfinished
say "course1 nigus: $NIGUS_NEW"
python3 -u parallel.py $(for n in $NIGUS_NEW; do printf 'nigus:%s ' "$n"; done) --workers 3 \
  > run-c1-nigus-rest.log 2>&1
say "course1 nigus exit=$?"

# 2 — the two nigus advanced accounts
say "course3 nigus: $NIGUS_C3"
python3 -u multicourse.py run $(for n in $NIGUS_C3; do printf 'nigus:%s ' "$n"; done) --courses 3 \
  > run-c3-1475-1470.log 2>&1
say "course3 nigus exit=$?"

# 3 — the 30-account catholik wave, all workers
say "course1 catholik x30"
python3 -u parallel.py --numbers-file numbers-catholik-30.txt --workers 30 \
  > run-catholik-30-w30.log 2>&1
say "catholik30 exit=$?"

# 4 — post everything that landed, including anything from earlier waves
say "posting to channel"
python3 -u tg_post.py \
  --only $CATHOLIK30 $NIGUS_NEW $NIGUS_C3 1314 779 \
  >> run-tgpost-final.log 2>&1
say "post exit=$?"

# 5 — refresh the search-bot manifest with whatever exists now
python3 build_bot_manifest.py >> run-tgpost-final.log 2>&1
say "manifest rebuilt"

say "done"
