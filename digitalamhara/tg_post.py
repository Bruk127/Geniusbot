#!/usr/bin/env python3
"""Post earned certificates to the Telegram proof channel.

Format is copied from the channel itself (posts 114 / 117), four lines:

    1370 Nigus
    Esra Mold kassaw
    Course 1: Basic Digital Literacy, December 5, 2026, Code: aHu5huIMNx
    1370 Nigus

Fields come out of the PDF, not out of the filename: the certificate carries
the student name, the course title, the issue date and the valid certificate
id on page one. Filename only supplies the batch number and the pool.

Each account posts twice, image first then the PDF, both carrying the same
caption — that is the shape the channel already uses.

Token: TELEGRAM_BOT_TOKEN in env, or a .tg_token file next to this script
(gitignored). Never in config.json — this repo is public.

    python3 tg_post.py --dry-run                  # print captions, no network
    python3 tg_post.py --dry-run --only 569
    python3 tg_post.py                            # post everything new
    python3 tg_post.py --media image               # image only
    python3 tg_post.py --media doc                 # PDF only
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import tempfile
import time

import requests

try:
    from pypdf import PdfReader
except ImportError:  # pragma: no cover
    PdfReader = None

HERE = os.path.dirname(os.path.abspath(__file__))
CERTS = os.path.join(HERE, "certs")
LEDGER = os.path.join(CERTS, "tg_posted.json")
TOKEN_FILE = os.path.join(HERE, ".tg_token")

CHANNEL = "@digitalAmharacert"
API = "https://api.telegram.org/bot{token}/{method}"

DATE_RE = re.compile(
    r"^(January|February|March|April|May|June|July|August|September|"
    r"October|November|December)\s+(\d{1,2}),\s*(\d{4})\s+(\S+)$"
)
NOISE = re.compile(r"^(Powered by|TCPDF)", re.I)

# Batch label shown on line 1 and line 4. Keyed by the email prefix that
# accounts.py resolves, so the post always names the batch the cert came from.
POOL_LABEL = {
    "nigus": "Nigus",
    "hotie": "Hotie",
    "makal": "Makalwold",
    "catholik": "Catholik",
    "merkez": "Merkez",
}
POOL_PREFIX = {
    "nigus_micheal": "nigus",
    "hotie_sec": "hotie",
    "makalwold": "makal",
    "dessie_catholik": "catholik",
    "merkezel_sec": "merkez",
}

# Pools added later through /pool <name> <template> live in config.json; fold
# their email prefix and label in so new batches post without a code change.
def _load_config_pools():
    try:
        cfg = json.load(open(os.path.join(HERE, "config.json"), encoding="utf-8"))
    except (OSError, ValueError):
        return
    for name, tpl in (cfg.get("account_format") or {}).get("pools", {}).items():
        if "{n}" not in tpl:
            continue
        prefix = tpl.split("{n}", 1)[0].rstrip("_")
        if prefix and prefix not in POOL_PREFIX:
            POOL_PREFIX[prefix] = name
        POOL_LABEL.setdefault(name, name.title())

_load_config_pools()


def token() -> str:
    t = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    if not t and os.path.exists(TOKEN_FILE):
        t = open(TOKEN_FILE, encoding="utf-8").read().strip()
    if not t:
        raise SystemExit("no bot token: set TELEGRAM_BOT_TOKEN or write .tg_token")
    return t


def parse_filename(name: str) -> tuple[str, str]:
    """course1_certificate_dessie_catholik569.pdf -> ('catholik', '569')."""
    stem = re.sub(r"^course\d+_certificate_", "", name)
    stem = re.sub(r"\.pdf$", "", stem)
    m = re.search(r"(\d+)$", stem)
    if not m:
        raise SystemExit(f"no account number in {name!r}")
    number = m.group(1)
    prefix = stem[: m.start()].rstrip("_")
    pool = POOL_PREFIX.get(prefix)
    if not pool:
        raise SystemExit(f"unknown batch prefix {prefix!r} in {name!r} "
                         f"(known: {', '.join(sorted(POOL_PREFIX))})")
    return pool, number


def read_cert(path: str) -> dict:
    if PdfReader is None:
        raise SystemExit("pypdf missing: pip install pypdf")
    text = PdfReader(path).pages[0].extract_text() or ""
    lines = [l.strip() for l in text.splitlines() if l.strip() and not NOISE.match(l.strip())]
    if len(lines) < 2:
        raise SystemExit(f"{os.path.basename(path)}: no readable text layer")

    name = lines[0]
    course = next((l for l in lines if l.lower().startswith("course")), "Course 1: Basic Digital Literacy")
    date, code = "", ""
    for l in lines:
        m = DATE_RE.match(l)
        if m:
            date = f"{m.group(1)} {m.group(2)}, {m.group(3)}"
            code = m.group(4)
            break
    if not date:
        # last resort: the tail of the date line
        for l in lines:
            if re.search(r"\b(19|20)\d{2}\b", l):
                parts = l.rsplit(" ", 1)
                date, code = parts[0], (parts[1] if len(parts) > 1 else "")
                break
    return {"name": name, "course": course, "date": date, "code": code}


def caption_for(path: str, pool: str, number: str) -> str:
    cert = read_cert(path)
    label = POOL_LABEL.get(pool, pool.title())
    head = f"{number} {label}"
    course = cert["course"].split(":", 1)
    course_line = cert["course"]
    if len(course) == 2:
        course_line = f"{course[0].strip()}:{course[1]}"
    tail = ", ".join(x for x in (course_line, cert["date"]) if x)
    if cert["code"]:
        tail = f"{tail}, Code: {cert['code']}"
    return f"{head}\n{cert['name']}\n{tail}\n{head}", cert


def render_png(pdf_path: str, out_path: str, dpi: int = 150) -> str:
    import fitz  # PyMuPDF
    doc = fitz.open(pdf_path)
    page = doc.load_page(0)
    pix = page.get_pixmap(dpi=dpi)
    pix.save(out_path)
    doc.close()
    return out_path


def load_ledger() -> dict:
    if os.path.exists(LEDGER):
        with open(LEDGER, encoding="utf-8") as f:
            return json.load(f)
    return {}


def save_ledger(led: dict) -> None:
    """Merge under a lock: two batches can finish at the same moment."""
    import fcntl
    with open(LEDGER + ".lock", "a+") as fh:
        fcntl.flock(fh, fcntl.LOCK_EX)
        try:
            cur = load_ledger()
            cur.update(led)
            with open(LEDGER, "w", encoding="utf-8") as f:
                json.dump(cur, f, indent=1, ensure_ascii=False, sort_keys=True)
        finally:
            fcntl.flock(fh, fcntl.LOCK_UN)


def call(tok: str, method: str, data: dict, files: dict | None = None) -> dict:
    for attempt in range(3):
        try:
            r = requests.post(API.format(token=tok, method=method),
                              data=data, files=files, timeout=180)
            j = r.json()
            if j.get("ok"):
                return j["result"]
            desc = j.get("description", "")
            if "Too Many Requests" in desc and attempt < 2:
                wait = j.get("parameters", {}).get("retry_after", 3)
                time.sleep(wait)
                continue
            raise SystemExit(f"{method} failed: {desc}")
        except requests.RequestException as e:
            if attempt == 2:
                raise SystemExit(f"{method} network error: {e!r}")
            time.sleep(3)
    raise SystemExit(f"{method} gave up")


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--only", nargs="*", default=None,
                    help="account numbers or pool:number refs to post")
    ap.add_argument("--media", choices=("both", "image", "doc"), default="both")
    ap.add_argument("--channel", default=CHANNEL)
    ap.add_argument("--dpi", type=int, default=150)
    ap.add_argument("--force", action="store_true", help="repost even if in the ledger")
    args = ap.parse_args(argv)

    pdfs = sorted(f for f in os.listdir(CERTS) if f.lower().endswith(".pdf"))
    if not pdfs:
        print("no PDFs in certs/", file=sys.stderr)
        return 1

    # --only accepts bare numbers (any pool) or pool:number / label:number
    # pairs, so two pools sharing a number never post each other's PDF.
    wanted_numbers = set()
    wanted_pairs = set()
    if args.only:
        for w in args.only:
            w = str(w).strip()
            if ":" in w:
                left, num = w.rsplit(":", 1)
                wanted_pairs.add((left.lower(), num.strip()))
            else:
                wanted_numbers.add(w)

    ledger = load_ledger()
    tok = None if args.dry_run else token()
    posted = 0
    failed = 0

    for fname in pdfs:
        try:
            pool, number = parse_filename(fname)
        except SystemExit as e:
            print(f"[warn] {e}", file=sys.stderr)
            continue
        if args.only:
            key = (pool.lower(), number)
            stem = re.sub(r"^course\d+_certificate_", "", fname)
            stem = re.sub(r"\.pdf$", "", stem)
            prefix = stem[: len(stem) - len(number)].rstrip("_").lower()
            labels = {pool.lower(), prefix}
            pair_hit = any(lbl in labels and num == number for lbl, num in wanted_pairs)
            if number not in wanted_numbers and not pair_hit:
                continue
        path = os.path.join(CERTS, fname)
        text, cert = caption_for(path, pool, number)
        done = ledger.get(fname, {})
        needs_img = args.media in ("both", "image") and "photo" not in done
        needs_doc = args.media in ("both", "doc") and "document" not in done
        if not args.force and not (needs_img or needs_doc):
            print(f"[skip] {fname} already posted")
            continue

        print(f"[{fname}] {cert['name']} | {cert['date']} | {cert['code']}")
        print(text)
        if args.dry_run:
            try:
                png = os.path.join(tempfile.gettempdir(), fname.replace(".pdf", ".png"))
                render_png(path, png, dpi=args.dpi)
                print(f"[render] {png} {os.path.getsize(png)} bytes")
            except Exception as e:
                print(f"[render] failed: {e!r}")
            continue

        try:
            if needs_img:
                png = os.path.join(tempfile.gettempdir(), fname.replace(".pdf", ".png"))
                render_png(path, png, dpi=args.dpi)
                with open(png, "rb") as fh:
                    res = call(tok, "sendPhoto",
                               {"chat_id": args.channel, "caption": text},
                               {"photo": (os.path.basename(png), fh, "image/png")})
                done["photo"] = res["message_id"]
                print(f"[photo] msg {res['message_id']} -> {args.channel}", flush=True)
                time.sleep(2)

            if needs_doc:
                with open(path, "rb") as fh:
                    res = call(tok, "sendDocument",
                               {"chat_id": args.channel, "caption": text,
                                "disable_content_type_detection": "false"},
                               {"document": (fname, fh, "application/pdf")})
                done["document"] = res["message_id"]
                print(f"[doc]   msg {res['message_id']} -> {args.channel}", flush=True)
                time.sleep(2)
        except (Exception, SystemExit) as e:
            print(f"[post] {fname} failed: {e}", file=sys.stderr, flush=True)
            failed += 1
            continue

        done["at"] = int(time.time())
        done["name"] = cert["name"]
        done["code"] = cert["code"]
        ledger[fname] = done
        save_ledger(ledger)
        posted += 1

    if not args.dry_run:
        print(f"[done] {posted} accounts posted, {len(ledger)} in ledger")
    if failed:
        print(f"[done] {failed} failed", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
