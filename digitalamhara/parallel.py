#!/usr/bin/env python3
"""Parallel multi-account certificate runner.

Usage:
  python3 parallel.py 396 606
  python3 parallel.py 396 606 777 10 20 --workers 4
  python3 parallel.py --numbers-file numbers.txt

Each worker gets its own Moodle session + cookie jar and a private copy of
the bank (read-only, no write races). Certificates land in
certs/course1_certificate_<number>.pdf.
"""
import contextlib
import copy
import fcntl
import os
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed

import accounts
import autocert as a


def account_for(number):
    """Any token the rig accepts: 396, pool:396, or a full email."""
    acc = accounts.expand(number, cfg=a.CFG)
    return {"email": acc["email"], "password": acc["password"]}


def label_of(number):
    """Filename stem for any token shape (396 / pool:396 / full email)."""
    return accounts.expand(number, cfg=a.CFG)["label"]


def merge_learned(bank, base_bank, learned, lock):
    """Fold a worker's private answers back into the shared bank, once."""
    with lock:
        for section in ("by_text", "by_qid", "structured"):
            for k, v in bank.get(section, {}).items():
                if k not in base_bank.get(section, {}):
                    learned.setdefault(section, {})[k] = v


def run_account(number, quizzes, base_bank, workers_index, learned, lock):
    label = label_of(number)
    started = time.time()
    bank = copy.deepcopy(base_bank)  # private; no save races mid-run
    try:
        target = a.Moodle(account_for(number), proxy=a.CFG.get("proxy")).login()
        print(f"[{label}] logged in uid={target.userid}", flush=True)
        for cmid, quizid, name, sec in quizzes:
            ok = a.solve_quiz(target, cmid, quizid, name, bank,
                              a.CFG["max_attempts_per_quiz"],
                              persist=False, label=label)
            if not ok:
                return number, False, f"quiz {quizid} {name} failed", time.time() - started
        # Certificate download — one web session per account, separate PDF.
        s = target.web_session()
        url = target.base + "/mod/customcert/view.php?id=2078&downloadown=1"
        r = s.get(url, timeout=a.CFG["http_timeout"])
        if r.content[:4] != b"%PDF":
            return number, False, "certificate PDF not returned", time.time() - started
        outdir = os.path.join(a.HERE, a.CFG["cert_dir"])
        os.makedirs(outdir, exist_ok=True)
        out = os.path.join(outdir, f"course1_certificate_{label}.pdf")
        with open(out, "wb") as f:
            f.write(r.content)
        print(f"[{label}] CERT SAVED {out} ({len(r.content)} bytes)", flush=True)
        return number, True, out, time.time() - started
    except Exception as e:
        return number, False, repr(e), time.time() - started
    finally:
        # AI answers learned on this account are reused by every later run.
        merge_learned(bank, base_bank, learned, lock)


@contextlib.contextmanager
def _bank_lock():
    """Exclusive lock around the bank merge; flock releases on process death."""
    lockpath = a.BANK_PATH + ".lock"
    with open(lockpath, "a+") as fh:
        fcntl.flock(fh, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(fh, fcntl.LOCK_UN)


def parse_args(argv):
    numbers, workers, nfile, fast, direct = [], None, None, False, False
    i = 0
    while i < len(argv):
        arg = argv[i]
        if arg == "--fast":
            fast = True; i += 1; continue
        if arg == "--direct":
            direct = True; i += 1; continue
        if arg == "--workers" and i + 1 < len(argv):
            workers = int(argv[i + 1]); i += 2; continue
        if arg == "--numbers-file" and i + 1 < len(argv):
            nfile = argv[i + 1]; i += 2; continue
        if "@" in arg or accounts.POOL_REF.match(arg):
            numbers.append(arg)
        elif arg.isdigit():
            numbers.append(int(arg))
        i += 1
    if nfile:
        with open(nfile, encoding="utf-8") as f:
            for x in f:
                x = x.strip()
                if "@" in x or accounts.POOL_REF.match(x):
                    numbers.append(x)
                elif x.isdigit():
                    numbers.append(int(x))
    return numbers, workers, fast, direct


def main():
    numbers, workers, fast, direct = parse_args(sys.argv[1:])
    if direct:
        # Direct origin measured 1.6-2.7s vs 8-12s through the proxy pool.
        a.CFG["proxy"] = None
    if workers is None:
        workers = len(numbers) if numbers else a.CFG.get("parallel_workers", 4)
    if not numbers:
        numbers = a.CFG.get("target_numbers", [])
    if not numbers:
        print("no accounts given — pass numbers or set target_numbers in config.json")
        return
    t0 = time.time()
    # One template account supplies the quiz order; all accounts share it.
    try:
        template = a.Moodle(a.CFG["source_account"], proxy=a.CFG.get("proxy")).login()
        quizzes = template.quiz_modules()
    except Exception:
        # WAF challenge on the template login must not kill a batch.
        # Known course-1 quiz order (quiz ids) — same order as the site.
        quiz_ids = [120, 2, 3, 75, 243, 21, 67, 72, 121, 244, 319, 123, 124,
                    125, 241, 251, 126, 128, 242, 218, 46, 45, 298, 48, 51,
                    52, 246, 70, 73, 248, 310]
        quizzes = [(0, q, f"quiz {q}", 0) for q in quiz_ids]
    bank = a.load_bank()
    print(f"[parallel] {len(numbers)} accounts, {len(quizzes)} quizzes, "
          f"{workers} workers, bank={len(bank['by_text'])} answers", flush=True)

    learned = {"by_text": {}, "by_qid": {}, "structured": {}}
    lock = threading.Lock()
    results = []
    with ThreadPoolExecutor(max_workers=min(workers, len(numbers))) as pool:
        futures = ({pool.submit(run_account_fast, n, quizzes, bank, learned, lock): n
                    for i, n in enumerate(numbers)} if fast else
                   {pool.submit(run_account, n, quizzes, bank, i, learned, lock): n
                    for i, n in enumerate(numbers)})
        for fut in as_completed(futures):
            number, ok, detail, secs = fut.result()
            results.append((number, ok, detail, secs))
            print(f"[parallel] {number}: {'OK' if ok else 'FAIL'} "
                  f"in {secs/60:.1f} min — {detail}", flush=True)

    added = sum(len(v) for v in learned.values())
    if added:
        # Concurrent batches each merge on exit: re-read under a file lock so a
        # run that started earlier never clobbers answers another run just banked.
        with _bank_lock():
            fresh = a.load_bank()
            for section, entries in learned.items():
                fresh.setdefault(section, {}).update(entries)
            fresh.setdefault("meta", {})["questions"] = len(fresh.get("by_text", {}))
            a.save_bank(fresh)
        print(f"[parallel] banked {added} newly learned answers", flush=True)

    ok = sum(1 for r in results if r[1])
    print(f"[parallel] {ok}/{len(numbers)} certs in {(time.time()-t0)/60:.1f} min",
          flush=True)
    if ok != len(numbers):
        print("[parallel] failures: " +
              ", ".join(str(r[0]) for r in results if not r[1]), flush=True)



def run_account_fast(number, quizzes, base_bank, learned, lock):
    """Fast mode: short-circuit already-certed accounts; private warm bank;
    concentrate-first AI; no per-worker persistence. Real measured speed,
    no claimed 3-minute guarantee."""
    label = label_of(number)
    started = time.time()
    bank = copy.deepcopy(base_bank)
    try:
        outdir = os.path.join(a.HERE, a.CFG["cert_dir"])
        os.makedirs(outdir, exist_ok=True)
        out = os.path.join(outdir, f"course1_certificate_{label}.pdf")
        if os.path.exists(out) and os.path.getsize(out) > 1000:
            print(f"[{label}] local cert already present — skipping", flush=True)
            return number, True, out, time.time() - started
        target = a.Moodle(account_for(number), proxy=a.CFG.get("proxy")).login()
        s = target.web_session()
        url = target.base + "/mod/customcert/view.php?id=2078&downloadown=1"
        if a.cert_available(target, s):  # already certed — grab PDF and go
            r = s.get(url, timeout=a.CFG["http_timeout"])
            if r.content[:4] == b"%PDF":
                open(out, "wb").write(r.content)
                print(f"[{label}] ALREADY CERTED — saved {out}", flush=True)
                return number, True, out, time.time() - started
        for cmid, quizid, name, sec in quizzes:
            ok = a.solve_quiz(target, cmid, quizid, name, bank,
                              a.CFG["max_attempts_per_quiz"],
                              persist=False, label=label)
            if not ok:
                return number, False, f"quiz {quizid} {name} failed", time.time() - started
        r = s.get(url, timeout=a.CFG["http_timeout"])
        if r.content[:4] != b"%PDF":
            return number, False, "certificate PDF not returned", time.time() - started
        open(out, "wb").write(r.content)
        print(f"[{label}] CERT SAVED {out} ({len(r.content)} bytes)", flush=True)
        return number, True, out, time.time() - started
    except Exception as e:
        return number, False, repr(e), time.time() - started
    finally:
        merge_learned(bank, base_bank, learned, lock)

if __name__ == "__main__":
    main()
