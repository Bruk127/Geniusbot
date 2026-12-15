#!/usr/bin/env bash
# digitalamhara/run_queue2.sh — detached supervisor, catholik wave first.
#
#   setsid nohup bash run_queue2.sh > queue2.log 2>&1 < /dev/null &
set -u
cd "$(dirname "$0")" || exit 1

CATHOLIK30="647 607 683 621 586 579 546 592 684 785 792 688 53 77 178 66 48 163 225 233 259 198 482 455 612 638 61 773 672 781"

stamp() { date +'%F %T'; }
say()   { echo "[queue $(stamp)] $*"; }

say "start — catholik 30 first"

say "course1 catholik x30 @ 30 workers"
python3 -u parallel.py --numbers-file numbers-catholik-30.txt --workers 30 \
  > run-catholik-30-w30.log 2>&1
say "catholik30 exit=$?"

say "posting catholik + anything else landed"
python3 -u tg_post.py --only $CATHOLIK30 1475 1470 2>&1 \
  | grep -E "^\[photo\]|^\[doc\]|^\[skip\]|^\[done\]|msg " | tail -40
say "post exit=$?"

say "course3 nigus: 1475 1470"
python3 -u multicourse.py run nigus:1475 nigus:1470 --courses 3 \
  > run-c3-1475-1470.log 2>&1
say "course3 exit=$?"

say "posting course3"
python3 -u tg_post.py --only 1475 1470 >> run-tgpost-final.log 2>&1
say "post2 exit=$?"

say "refreshing channel index + bot manifest"
python3 -u index_channel.py >> run-index-channel.log 2>&1
python3 build_bot_manifest.py >> run-tgpost-final.log 2>&1
say "done"
