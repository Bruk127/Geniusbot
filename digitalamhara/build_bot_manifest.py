#!/usr/bin/env python3
"""Build bot/manifest.json from the certs on disk plus the Telegram ledger.

The searcher bot does not store PDFs. Every certificate already lives in the
channel as a photo + document pair, so the bot answers by copying those
messages — instant, no upload, no storage bill.

    python3 build_bot_manifest.py
    python3 build_bot_manifest.py --check     # list certs missing a channel post
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys

from pypdf import PdfReader

HERE = os.path.dirname(os.path.abspath(__file__))
CERTS = os.path.join(HERE, "certs")
LEDGER = os.path.join(CERTS, "tg_posted.json")
BOT_DIR = os.path.join(HERE, "bot")
OUT = os.path.join(BOT_DIR, "manifest.json")
CONFIG = os.path.join(HERE, "config.json")


def pool_templates() -> dict:
    """Real address shape per pool, straight from config.json."""
    try:
        with open(CONFIG, encoding="utf-8") as f:
            fmt = (json.load(f).get("account_format") or {}).get("pools") or {}
    except Exception:
        fmt = {}
    return fmt

POOL_LABEL = {
    "nigus": "Nigus",
    "hotie": "Hotie",
    "makal": "Makalwold",
    "catholik": "Catholik",
}
POOL_PREFIX = {
    "nigus_micheal": "nigus",
    "hotie_sec": "hotie",
    "makalwold": "makal",
    "dessie_catholik": "catholik",
}
COURSE_NO = {"1": 1, "2": 2, "3": 3}
DATE_RE = re.compile(
    r"^(January|February|March|April|May|June|July|August|September|October|November|December)"
    r"\s+(\d{1,2}),\s*(\d{4})\s+(\S+)$"
)
NOISE = re.compile(r"^(Powered by|TCPDF)", re.I)


def parse_filename(name: str):
    """course2_certificate_makalwold1251.pdf -> ('makal', '1251', 2)."""
    m = re.match(r"^course(\d+)_certificate_(.+)\.pdf$", name)
    if not m:
        return None
    course, stem = int(m.group(1)), m.group(2)
    num = re.search(r"(\d+)$", stem)
    if not num:
        return None
    prefix = stem[: num.start()].rstrip("_")
    pool = POOL_PREFIX.get(prefix)
    if not pool:
        return None
    return pool, num.group(1), course


def read_cert(path: str) -> dict:
    try:
        text = PdfReader(path).pages[0].extract_text() or ""
    except Exception:
        return {}
    lines = [l.strip() for l in text.splitlines() if l.strip() and not NOISE.match(l.strip())]
    if not lines:
        return {}
    out = {"name": lines[0]}
    for l in lines:
        if l.lower().startswith("course"):
            out["course_name"] = l
            break
    for l in lines:
        m = DATE_RE.match(l)
        if m:
            out["date"] = f"{m.group(1)} {m.group(2)}, {m.group(3)}"
            out["code"] = m.group(4)
            break
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args()

    ledger = {}
    if os.path.exists(LEDGER):
        with open(LEDGER, encoding="utf-8") as f:
            ledger = json.load(f)

    templates = pool_templates()
    entries, unposted = [], []
    for fname in sorted(os.listdir(CERTS)):
        if not fname.lower().endswith(".pdf"):
            continue
        parsed = parse_filename(fname)
        if not parsed:
            print(f"[skip] {fname}: filename not an account cert", file=sys.stderr)
            continue
        pool, number, course = parsed
        cert = read_cert(os.path.join(CERTS, fname))
        post = ledger.get(fname, {})
        entry = {
            "file": fname,
            "pool": pool,
            "label": POOL_LABEL.get(pool, pool.title()),
            "number": number,
            "course": course,
            "email": (templates.get(pool, "").replace("{n}", number) or ""),
            "name": cert.get("name") or post.get("name") or "unknown",
            "code": cert.get("code") or post.get("code") or "",
            "date": cert.get("date") or "",
            "course_name": cert.get("course_name") or "",
            "photo": post.get("photo"),
            "document": post.get("document"),
        }
        if not (entry["photo"] and entry["document"]):
            unposted.append(fname)
        entries.append(entry)

    os.makedirs(BOT_DIR, exist_ok=True)
    manifest = {
        "channel": "@digitalAmharacert",
        "built_from": "certs/ + certs/tg_posted.json",
        "count": len(entries),
        "entries": entries,
    }
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=1, sort_keys=True)

    print(f"[manifest] {len(entries)} certs -> {OUT}")
    if unposted:
        print(f"[manifest] {len(unposted)} without a channel post (bot cannot serve them):")
        for f in unposted:
            print("   ", f)
        if not args.check:
            print("[manifest] run tg_post.py first, then rebuild")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
