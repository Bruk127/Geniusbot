#!/usr/bin/env bash
# digitalamhara/post_locked.sh — serialize every poster.
# Two tg_post.py processes at once can read the same ledger, post, and write
# back the smaller snapshot, silently dropping entries (and the file list).
# Every posting call goes through this lock, so only one poster ever runs.
cd "$(dirname "$0")" || exit 1
mkdir -p certs
exec 9>certs/.post.lock
flock 9
python3 -u tg_post.py "$@"
