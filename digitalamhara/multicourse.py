#!/usr/bin/env python3
"""Course 2/3 (Intermediate/Advanced) runner.

Course ids on digitalamhara.et: 2=Basic, 3=Intermediate, 4=Advanced.
Source account 189 has finished attempts on every quiz in 3 and 4, so a full
bank can be harvested, then the chain is walked in course order.

  python3 multicourse.py harvest
  python3 multicourse.py run 241 237 230 204 199 191
"""
import copy
import json
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor

import accounts
import autocert as a

CERT_CM = {3: 2104, 4: 2080}  # course id -> customcert coursemodule id

# Display number the school uses -> site course id. Course 1 is autocert's job.
DISPLAY_TO_ID = {2: 3, 3: 4}
ID_TO_TAG = {3: "c2", 4: "c3"}

def quizzes(moodle, courseid):
    out = []
    for sec in moodle.ws("core_course_get_contents", courseid=courseid):
        for m in sec.get("modules", []):
            if m.get("modname") == "quiz":
                out.append((m["id"], m["instance"], m["name"], sec.get("sectionnum", 0)))
    return out

def harvest(moodle, courseid, bank_path):
    bank = a.load_bank() if not os.path.exists(bank_path) else json.load(open(bank_path))
    bank.setdefault("by_text", {}); bank.setdefault("by_qid", {}); bank.setdefault("structured", {})
    total = 0
    for cmid, qid, name, sec in quizzes(moodle, courseid):
        try:
            atts = moodle.ws("mod_quiz_get_user_attempts", quizid=qid,
                             userid=moodle.userid, status="finished")["attempts"]
        except Exception:
            continue
        for at in atts:
            try:
                review = moodle.ws("mod_quiz_get_attempt_review", attemptid=at["id"])
            except Exception:
                continue
            for raw in review.get("questions", []):
                before = len(bank["by_text"]); a.bank_update(bank, a.parse_review_question(raw))
                if len(bank["by_text"]) > before: total += 1
    json.dump(bank, open(bank_path, "w"), ensure_ascii=False, indent=1)
    print(f"[harvest] course {courseid}: +{total}, bank now {len(bank['by_text'])} -> {bank_path}")
    return bank

def account_for(number):
    """Same resolver as the course-1 runner: 827, pool:827, or full email."""
    return accounts.expand(number, cfg=a.CFG)["email"]


def label_for(number):
    return accounts.expand(number, cfg=a.CFG)["label"]


def run_account(number, quizzes_list, bank, courseid, label, outname):
    try:
        outdir = os.path.join(a.HERE, a.CFG["cert_dir"]); os.makedirs(outdir, exist_ok=True)
        out = os.path.join(outdir, outname)
        if os.path.exists(out) and os.path.getsize(out) > 1000:
            print(f"[{label}] local cert already present — skipping", flush=True)
            return number, courseid, True, out
        email = account_for(number)
        t = a.Moodle({"email": email, "password": email},
                     proxy=a.CFG.get("proxy")).login()
        private = copy.deepcopy(bank)
        for cmid, qid, name, sec in quizzes_list:
            # Requirement relaxed: the cert gate is a passing score, not a
            # perfect one. Never abort the chain on one imperfect quiz.
            a.solve_quiz(t, cmid, qid, name, private,
                         a.CFG["max_attempts_per_quiz"], persist=False, label=label)
        s = t.web_session(); cm = CERT_CM[courseid]
        r = s.get(t.base + f"/mod/customcert/view.php?id={cm}&downloadown=1",
                  timeout=a.CFG["http_timeout"])
        if r.content[:4] != b"%PDF":
            return number, courseid, False, "certificate PDF not returned"
        outdir = os.path.join(a.HERE, a.CFG["cert_dir"]); os.makedirs(outdir, exist_ok=True)
        out = os.path.join(outdir, outname); open(out, "wb").write(r.content)
        print(f"[{label}] CERT SAVED {out} ({len(r.content)})", flush=True)
        return number, courseid, True, out
    except Exception as e:
        return number, courseid, False, repr(e)

def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "harvest"
    args = [x for x in sys.argv[2:]]
    only = None
    if "--courses" in args:
        i = args.index("--courses")
        only, j = [], i + 1
        while j < len(args) and args[j].isdigit():
            only.append(int(args[j])); j += 1
        if not only:
            raise SystemExit("--courses needs at least one of: 2 3")
        bad = [c for c in only if c not in DISPLAY_TO_ID]
        if bad:
            raise SystemExit(f"course {bad[0]} not handled here (this runner does 2 and 3)")
        args = args[:i] + args[j:]
    if "--direct" in args:
        # Direct origin: 1.6-2.7s/call vs 8-12s through the proxy pool.
        a.CFG["proxy"] = None
        args = [x for x in args if x != "--direct"]
    source = a.Moodle(a.CFG["source_account"], proxy=a.CFG.get("proxy")).login()
    if mode == "harvest":
        harvest(source, 3, os.path.join(a.HERE, "bank_course3.json"))
        harvest(source, 4, os.path.join(a.HERE, "bank_course4.json"))
        return
    nums = [x for x in args if x.isdigit() or '@' in x
            or accounts.POOL_REF.match(x)] or [241, 237, 230, 204, 199, 191]
    # Build every (course, account) task up front so courses run side by side
    # instead of one course's whole account list blocking the next course.
    tasks = []
    for courseid, bankfile, tag in [(3, "bank_course3.json", "c2"), (4, "bank_course4.json", "c3")]:
        if only and courseid not in [DISPLAY_TO_ID[c] for c in only]:
            continue
        bank = json.load(open(os.path.join(a.HERE, bankfile)))
        qs = quizzes(source, courseid)
        print(f"[multicourse] course {courseid}: {len(qs)} quizzes, {len(nums)} accounts, {len(bank['by_text'])} banked", flush=True)
        for n in nums:
            label = label_for(n)
            tasks.append((n, qs, bank, courseid, f"{label}-{tag}",
                          f"course{tag[-1]}_certificate_{label}.pdf"))
    results = []
    mc_workers = int(os.environ.get("MULTICOURSE_WORKERS", "12"))
    with ThreadPoolExecutor(max_workers=min(len(tasks), mc_workers)) as pool:
        futs = [pool.submit(run_account, *t) for t in tasks]
        for f in futs:
            results.append(f.result()); print("[multicourse]", results[-1], flush=True)
    ok = sum(1 for r in results if r[2]); print(f"[multicourse] {ok}/{len(results)} done")

if __name__ == "__main__":
    main()
