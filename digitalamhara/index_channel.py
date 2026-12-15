#!/usr/bin/env python3
"""digitalamhara/index_channel.py — build a searchable index of every certificate
already posted in the Telegram channel, without storing or re-uploading a byte.

The channel is the archive. The bot answers with copyMessage(message_id) from it.
That only works if we know which message id holds which certificate — so this
walks the channel history once (and incrementally afterwards) and writes that map.

How the walk works with the Bot API, which has no getChatHistory:

  forwardMessage(channel -> dump chat) returns the full Message object, caption
  and media type included. Delete it straight away. The dump chat is the admin's
  DM, forwards are silent and removed within milliseconds.

Usage:
  python3 index_channel.py --full          # walk 1..max, rewrite the index
  python3 index_channel.py                 # walk only ids past the last scan
  python3 index_channel.py --from 900      # explicit start
  python3 index_channel.py --check         # print stats, touch nothing

Output:
  certs/channel_index.json   {"count": N, "entries": [...], "last_id": M}
"""

import argparse
import json
import os
import re
import sys
import time
from datetime import datetime

import requests

HERE = os.path.dirname(os.path.abspath(__file__))
TOKEN_FILE = os.path.join(HERE, ".tg_token")
OUT = os.path.join(HERE, "certs", "channel_index.json")
STATE = os.path.join(HERE, "certs", "channel_scan_state.json")

API = "https://api.telegram.org/bot{token}/{method}"

CHANNEL = "@digitalAmharacert"
DUMP_CHAT = 7373296624          # admin DM — forwards are silent and deleted at once

CALL_SLEEP = 0.06               # ~16 calls/s, under the 30/s global bot ceiling
FLOOD_SLEEP = 3.0
MAX_FLOODS = 6
TAIL_MISSES = 25                # stop after this many consecutive misses past last_id


def token():
    with open(TOKEN_FILE) as f:
        return f.read().strip()


def call(tok, method, **params):
    """One Bot API call with flood-wait handling. Returns result or raises."""
    url = API.format(token=tok, method=method)
    for attempt in range(MAX_FLOODS):
        try:
            r = requests.post(url, data=params, timeout=45)
        except requests.RequestException:
            time.sleep(1.5 * (attempt + 1))
            continue
        try:
            data = r.json()
        except ValueError:
            time.sleep(1.5 * (attempt + 1))
            continue
        if data.get("ok"):
            return data["result"]
        desc = data.get("description", "")
        if "Too Many Requests" in desc:
            wait = data.get("parameters", {}).get("retry_after", FLOOD_SLEEP)
            time.sleep(float(wait) + 0.5)
            continue
        raise RuntimeError(desc or f"HTTP {r.status_code}")
    raise RuntimeError("flood wait exhausted")


# ---------------------------------------------------------------- caption parse

COURSE_RE = re.compile(r"Course\s+(\d+)\s*:\s*(.+?),\s*(.+?),\s*Code:\s*(\S+)", re.I)


def parse_caption(caption):
    """Pull (number, label, name, course, course_name, date, code) out of a caption.

    Canonical shape, four lines:
        574 Catholik
        Ezedin Hussen Kemal
        Course 1: Basic Digital Literacy, December 14, 2026, Code: Bn6HJr4hfp
        574 Catholik
    """
    if not caption:
        return None
    lines = [l.strip() for l in caption.splitlines() if l.strip()]
    if not lines:
        return None

    m = COURSE_RE.search(caption)
    if not m:
        return None

    course = int(m.group(1))
    course_name = m.group(2).strip()
    date = m.group(3).strip()
    code = m.group(4).strip()

    # number + label from the first line, e.g. "574 Catholik" or "574 Catholik"
    number = None
    label = None
    head = lines[0]
    hm = re.match(r"^(\d+)\s*(.*)$", head)
    if hm:
        number = hm.group(1)
        label = hm.group(2).strip() or None
    if number is None:
        # fall back: any line that is purely a number, or the last line's first token
        for ln in lines:
            nm = re.match(r"^(\d+)\s+(.+)$", ln)
            if nm:
                number, label = nm.group(1), nm.group(2).strip()
                break
    if number is None:
        return None

    # name = the line before the course line, if it is not the number line
    idx = None
    for i, ln in enumerate(lines):
        if COURSE_RE.search(ln):
            idx = i
            break
    name = None
    if idx is not None and idx > 0:
        candidate = lines[idx - 1]
        if candidate != head and not re.match(r"^\d+\s", candidate):
            name = candidate
    if name is None and len(lines) >= 2:
        cand = lines[1]
        if not COURSE_RE.search(cand):
            name = cand

    return {
        "number": number,
        "label": label,
        "name": name,
        "course": course,
        "course_name": course_name,
        "date": date,
        "code": code,
    }


def media_kind(msg):
    for kind in ("photo", "document", "video", "animation", "audio"):
        if kind in msg:
            return kind
    return None


# ---------------------------------------------------------------- scan

def load_json(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def save_json(path, obj):
    tmp = path + ".tmp"
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


def scan(tok, start, end, entries, stop_at_tail_miss=True):
    """Forward+delete ids in [start, end]. Mutates entries: key -> entry."""
    misses = 0
    seen = 0
    last_ok = start - 1
    t0 = time.time()

    for mid in range(start, end + 1):
        try:
            msg = call(
                tok, "forwardMessage",
                chat_id=DUMP_CHAT, from_chat_id=CHANNEL, message_id=mid,
                disable_notification=True,
            )
        except RuntimeError as e:
            text = str(e)
            if "not found" in text.lower() or "message_id_invalid" in text.lower():
                misses += 1
                if stop_at_tail_miss and misses >= TAIL_MISSES:
                    print(f"[scan] {misses} consecutive misses at id {mid} — tail reached")
                    break
                time.sleep(CALL_SLEEP)
                continue
            print(f"[scan] id {mid}: {text}")
            time.sleep(CALL_SLEEP)
            continue

        misses = 0
        last_ok = mid
        seen += 1

        dumped_id = msg.get("message_id")
        kind = media_kind(msg)
        parsed = parse_caption(msg.get("caption") or "")

        if parsed:
            # Pool belongs in the key: the same number exists in several batches
            # (107 Nigus and 107 Catholik are different students), so a
            # number+course key silently drops one of them.
            key = f"{parsed['label'] or '?'}:{parsed['number']}:{parsed['course']}"
            e = entries.get(key) or {
                "number": parsed["number"],
                "label": parsed["label"],
                "name": parsed["name"],
                "course": parsed["course"],
                "course_name": parsed["course_name"],
                "date": parsed["date"],
                "code": parsed["code"],
                "photo": None,
                "document": None,
            }
            # fill gaps without clobbering what we already know
            for k in ("label", "name", "course_name", "date", "code"):
                if not e.get(k) and parsed.get(k):
                    e[k] = parsed[k]
            if kind == "photo" and not e["photo"]:
                e["photo"] = mid
            elif kind == "document" and not e["document"]:
                e["document"] = mid
            elif kind and not e["photo"] and not e["document"]:
                e["document" if kind != "photo" else "photo"] = mid
            entries[key] = e

        if dumped_id:
            try:
                call(tok, "deleteMessage", chat_id=DUMP_CHAT, message_id=dumped_id)
            except RuntimeError:
                pass

        if seen % 50 == 0:
            rate = seen / max(1e-6, time.time() - t0)
            print(f"[scan] id {mid} | certs {len(entries)} | {rate:.1f}/s")
            save_json(OUT, {"count": len(entries), "entries": list(entries.values()),
                            "last_id": last_ok})

        time.sleep(CALL_SLEEP)

    return last_ok


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--full", action="store_true", help="rescan from id 1")
    ap.add_argument("--from", dest="start", type=int, default=None)
    ap.add_argument("--to", dest="end", type=int, default=None)
    ap.add_argument("--check", action="store_true", help="print stats only")
    args = ap.parse_args()

    tok = token()
    state = load_json(STATE, {"last_id": 0})
    existing = load_json(OUT, {"entries": [], "last_id": 0})
    entries = {f"{e.get('label') or '?'}:{e['number']}:{e['course']}": e
               for e in existing.get("entries", [])}

    if args.check:
        print(f"indexed certificates: {len(entries)}")
        print(f"last scanned id:       {state.get('last_id', 0)}")
        pools = {}
        for e in entries.values():
            pools[e.get("label") or "?"] = pools.get(e.get("label") or "?", 0) + 1
        for p, n in sorted(pools.items(), key=lambda x: -x[1]):
            print(f"  {p:14} {n}")
        return

    if args.full:
        entries = {}
        start = 1
    elif args.start is not None:
        start = args.start
    else:
        # state file may be missing on a fresh runner; the index itself carries last_id
        last_seen = max(int(state.get("last_id", 0)), int(existing.get("last_id", 0)))
        start = last_seen + 1

    # how far to look: known tail is last_id + probe window
    if args.end is not None:
        end = args.end
    elif args.full:
        end = 3000
    else:
        # probe far enough for a big batch of photo+doc pairs; scan() stops
        # itself after TAIL_MISSES consecutive misses so an empty tail is cheap
        end = max(start + 200, last_seen + 5000)

    print(f"[scan] {start}..{end} | already indexed {len(entries)}")
    last_ok = scan(tok, start, end, entries)

    out = {
        "count": len(entries),
        "last_id": max(last_ok, int(state.get("last_id", 0))) if not args.full else last_ok,
        "built_at": datetime.now().isoformat(timespec="seconds"),
        "channel": CHANNEL,
        "entries": sorted(entries.values(),
                          key=lambda e: (e["course"], int(e["number"]), e.get("label") or "")),
    }
    save_json(OUT, out)
    save_json(STATE, {"last_id": out["last_id"]})

    # the bot reads its own copy; keep them identical and deploy together
    bot_copy = os.path.join(HERE, "bot", "channel_index.json")
    save_json(bot_copy, out)

    print(f"[scan] done — {len(entries)} certificates indexed, last id {out['last_id']}")
    print(f"[scan] wrote {OUT} and {bot_copy}")


if __name__ == "__main__":
    main()
