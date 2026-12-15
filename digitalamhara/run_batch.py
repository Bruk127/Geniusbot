#!/usr/bin/env python3
"""digitalamhara/run_batch.py — one job: accounts + courses -> certs in channel.

This is what the GitHub Actions workflow runs. The Telegram bot only dispatches
it; all the walking, posting and reindexing happens here.

    python3 run_batch.py --accounts "nigus:1338 nigus:488" --courses "1,3"
    python3 run_batch.py --pool-name habib --pool-template "habib_sec{n}_@gmail.com"

Accounts are `pool:number` tokens (bare numbers use --default-pool, or nigus).
Courses are display numbers 1, 2, 3.
"""
import argparse
import json
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG = os.path.join(HERE, "config.json")


def add_pool(name, template):
    d = json.load(open(CONFIG, encoding="utf-8"))
    pools = d.setdefault("account_format", {}).setdefault("pools", {})
    if not name or not template:
        return False
    if "{n}" not in template:
        raise SystemExit("pool template must contain {n}")
    if pools.get(name) == template:
        return False
    pools[name] = template
    json.dump(d, open(CONFIG, "w", encoding="utf-8"), indent=2)
    return True


def sh(cmd, log):
    print(f"[run] $ {' '.join(cmd)}", flush=True)
    p = subprocess.run(cmd, cwd=HERE)
    print(f"[run] exit {p.returncode}", flush=True)
    return p.returncode


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--accounts", default="")
    ap.add_argument("--courses", default="1")
    ap.add_argument("--default-pool", default="nigus")
    ap.add_argument("--workers", default="")
    ap.add_argument("--pool-name", default="")
    ap.add_argument("--pool-template", default="")
    args = ap.parse_args()

    added = add_pool(args.pool_name, args.pool_template)
    if added:
        print(f"[run] pool {args.pool_name} -> {args.pool_template}", flush=True)

    tokens = []
    for t in re.split(r"[\s,]+", args.accounts.strip()):
        if not t:
            continue
        tokens.append(t if ":" in t else f"{args.default_pool}:{t}")
    # dedupe, preserve order
    seen = set()
    tokens = [t for t in tokens if not (t in seen or seen.add(t))]

    if not tokens:
        print("[run] no accounts — pool update only", flush=True)
        print("CHANGED=" + ("config.json" if added else ""), flush=True)
        return

    # Courses accept single numbers and inclusive ranges: `1-3` is 1,2,3.
    courses = set()
    for raw in re.split(r"[\s,]+", args.courses.strip()):
        if not raw:
            continue
        m = re.fullmatch(r"(\d+)\s*-\s*(\d+)", raw)
        if m:
            lo, hi = int(m.group(1)), int(m.group(2))
            if lo > hi:
                lo, hi = hi, lo
            if lo < 1 or hi > 3:
                raise SystemExit(f"course range {raw!r} outside 1-3")
            courses.update(range(lo, hi + 1))
            continue
        if not raw.isdigit() or int(raw) not in (1, 2, 3):
            raise SystemExit(f"course {raw!r} not handled (1, 2, 3 or 1-3)")
        courses.add(int(raw))
    courses = sorted(courses)

    numbers = sorted({t.split(":")[-1] for t in tokens})
    workers = args.workers or str(max(1, min(len(tokens), 30)))

    if 1 in courses:
        sh([sys.executable, "-u", "parallel.py", "--fast", *tokens,
            "--workers", workers], None)

    adv = [c for c in courses if c in (2, 3)]
    if adv:
        sh([sys.executable, "-u", "multicourse.py", "run", *tokens,
            "--courses", *[str(c) for c in adv]], None)

    # post whatever got produced (tg_post skips anything already in the ledger;
    # pool:number keeps same-number accounts from different pools apart)
    sh([sys.executable, "-u", "tg_post.py", "--only", *tokens], None)

    # refresh the channel index the bot reads from raw GitHub
    sh([sys.executable, "-u", "index_channel.py"], None)

    changed = ["bot/channel_index.json", "certs/tg_posted.json",
               "certs/channel_scan_state.json"]
    if added:
        changed.append("config.json")
    print("CHANGED=" + " ".join(changed), flush=True)


if __name__ == "__main__":
    main()
