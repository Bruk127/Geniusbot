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
import threading
import time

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


QUIZ_TOTALS = {1: 31, 2: 30, 3: 26}
ADMIN_CHAT = 7373296624


def bot_token():
    tok = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    if not tok:
        tf = os.path.join(HERE, ".tg_token")
        if os.path.exists(tf):
            tok = open(tf, encoding="utf-8").read().strip()
    return tok


def notify(text):
    tok = bot_token()
    if not tok:
        return
    try:
        import requests
        requests.post(
            f"https://api.telegram.org/bot{tok}/sendMessage",
            data={"chat_id": ADMIN_CHAT, "text": text[:900]},
            timeout=12,
        )
    except Exception:
        pass


class Progress:
    """Single Telegram message edited as quizzes finish: smooth progress bar."""

    def __init__(self, title, total):
        self.tok = bot_token()
        self.chat = ADMIN_CHAT
        self.title = title
        self.total = max(1, int(total))
        self.done = 0
        self.finished = False
        self.failed = False
        self.msg_id = None
        self.lock = threading.Lock()
        self.last_edit = 0.0
        self.seen = set()
        if self.tok:
            self._send(self._render())

    def _render(self):
        cells = 20
        blocks = "█" * cells
        track = "░" * cells
        if self.finished:
            pct = 100
            bar = blocks
            icon = "⚠️" if self.failed else "✅"
            mins = max(1, int((time.time() - self.t0) / 60)) if getattr(self, "t0", None) else 1
            return f"{icon} Finished\n{self.title}\n\n{bar} 100%\n{mins}m"
        pct = int(round(100 * self.done / self.total))
        pct = max(0, min(100, pct))
        filled = int(round(pct / 100 * cells))
        bar = blocks[:filled] + track[filled:]
        icon = "⏳" if (self.done // 2) % 2 == 0 else "⌛"
        return (f"{icon} Running\n{self.title}\n\n{bar} {pct}%\n"
                f"{self.done}/{self.total} quizzes")

    def _post(self, method, data):
        try:
            import requests
            r = requests.post(f"https://api.telegram.org/bot{self.tok}/{method}",
                              data=data, timeout=12)
            j = r.json()
            if j.get("ok"):
                return j.get("result")
        except Exception:
            pass
        return None

    def _send(self, text):
        res = self._post("sendMessage", {"chat_id": self.chat, "text": text})
        if isinstance(res, dict):
            self.msg_id = res.get("message_id")

    def _edit(self, text):
        if not self.msg_id:
            self._send(text)
        else:
            self._post("editMessageText", {"chat_id": self.chat,
                                           "message_id": self.msg_id,
                                           "text": text})

    def start(self):
        self.t0 = time.time()

    def bump(self, key=None):
        with self.lock:
            if key is not None:
                if key in self.seen:
                    return
                self.seen.add(key)
                self.done = min(self.total, len(self.seen))
            else:
                self.done = min(self.total, self.done + 1)
            if self.tok and self.done > 0:
                now = time.time()
                if now - self.last_edit >= 1.2:
                    self.last_edit = now
                    self._edit(self._render())

    def finish(self, ok=True):
        with self.lock:
            self.finished = True
            self.failed = not ok
            if self.tok:
                self._edit(self._render())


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
    acct_text = ", ".join(t.split(":")[-1] for t in tokens)
    course_text = ", ".join(str(c) for c in courses)
    t_start = time.time()
    total_quizzes = len(tokens) * sum(QUIZ_TOTALS[c] for c in courses)
    progress = Progress(f"{acct_text} · Course {course_text}", total_quizzes)
    progress.start()

    # Watch the cert folder while workers run; post each PDF the moment it
    # lands instead of waiting for the whole batch to drain.
    certs_dir = os.path.join(HERE, "certs")
    os.makedirs(certs_dir, exist_ok=True)
    stop_watch = threading.Event()
    seen_pdf = set()

    def watch_posts():
        while not stop_watch.is_set():
            try:
                now = {f for f in os.listdir(certs_dir) if f.lower().endswith(".pdf")}
                fresh = now - seen_pdf
                if fresh and all(os.path.getsize(os.path.join(certs_dir, f)) > 10000 for f in fresh):
                    time.sleep(1.5)
                    r = subprocess.run(["bash", "post_locked.sh", "--only", *tokens],
                                       cwd=HERE)
                    if r.returncode == 0:
                        seen_pdf.update(fresh)
                elif fresh:
                    # still being written; check again on the next tick
                    pass
            except Exception as e:
                print(f"[watch] post check failed: {e}", flush=True)
            stop_watch.wait(5)

    watcher = threading.Thread(target=watch_posts, daemon=True)
    watcher.start()

    procs = []
    if 1 in courses:
        procs.append(("course1", subprocess.Popen(
            [sys.executable, "-u", "parallel.py", "--fast", *tokens,
             "--workers", workers], cwd=HERE,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)))
    adv = [c for c in courses if c in (2, 3)]
    if adv:
        procs.append(("advanced", subprocess.Popen(
            [sys.executable, "-u", "multicourse.py", "run", *tokens,
             "--courses", *[str(c) for c in adv]], cwd=HERE,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)))

    quiz_line = re.compile(r"^\[([^\]]+)\] \[quiz (\d+) ")
    exit_codes = []

    def pump(proc):
        try:
            for line in iter(proc.stdout.readline, ""):
                sys.stdout.write(line)
                sys.stdout.flush()
                m = quiz_line.match(line)
                if m:
                    progress.bump(f"{m.group(1)}:{m.group(2)}")
        except Exception:
            pass
        finally:
            try:
                proc.stdout.close()
            except Exception:
                pass

    readers = []
    for _, p in procs:
        t = threading.Thread(target=pump, args=(p,), daemon=True)
        t.start()
        readers.append(t)
    for name, p in procs:
        rc = p.wait()
        exit_codes.append(rc)
        print(f"[run] {name} exit {rc}", flush=True)
    for t in readers:
        t.join(timeout=10)

    stop_watch.set()
    watcher.join(timeout=10)

    # final sweep for anything that landed during the last tick
    post_rc = sh([sys.executable, "-u", "tg_post.py", "--only", *tokens], None)

    # refresh the channel index the bot reads from raw GitHub
    sh([sys.executable, "-u", "index_channel.py"], None)

    changed = ["bot/channel_index.json", "certs/tg_posted.json",
               "certs/channel_scan_state.json"]
    if added:
        changed.append("config.json")
    ok = all(rc == 0 for rc in exit_codes) and post_rc == 0
    progress.finish(ok=ok)
    if ok:
        notify(f"🏁 Batch finished — {acct_text} · Course {course_text}\nCertificates are posted to @digitalAmharacert.")
    else:
        notify(f"⚠️ Batch finished with errors — {acct_text} · Course {course_text}")
    print("CHANGED=" + " ".join(changed), flush=True)


if __name__ == "__main__":
    main()
