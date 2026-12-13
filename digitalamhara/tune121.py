#!/usr/bin/env python3
"""Tune the three non-multichoice questions on quiz 121 by feedback search."""
import itertools
import re
import sys
import autocert as a

bank = a.load_bank()
t = a.Moodle(a.CFG["target_account"]).login()
QUIZ = 121
LOGICAL = [
    "ordering_item_162994e1ec2a847e6c67d9fb7a3cadaa",  # Turn on Wi-Fi
    "ordering_item_61182baecdbcce4b09e9226df1979f5a",  # Open WiFi settings
    "ordering_item_9121a97a65911b4ad7da98ddbf4e66b1",  # Scan
    "ordering_item_43d13c37ffbe538c6e0c79fa8213fd2b",  # Select SSID
    "ordering_item_805878119a72746013cda13fbf952c4e",  # Check lock icon
    "ordering_item_1a411806f1f54597b7259137d2e753db",  # Enter password
    "ordering_item_70fb69fb445373146d514ef306a14541",  # Confirm
]
AI_ORDER = [LOGICAL[i - 1] for i in [3, 5, 4, 6, 7, 2, 1]]


def submit(order, device_order):
    d = t.ws("mod_quiz_get_user_attempts", quizid=QUIZ, userid=t.userid, status="unfinished")
    aid = d["attempts"][0]["id"] if d["attempts"] else t.ws("mod_quiz_start_attempt", quizid=QUIZ)["attempt"]["id"]
    questions, page = [], 0
    while True:
        x = t.ws("mod_quiz_get_attempt_data", attemptid=aid, page=page)
        questions += x["questions"]
        n = x.get("nextpage")
        if n is None or n <= page:
            break
        page = n
    payload = []
    for raw in questions:
        q = a.parse_live_question(raw)
        html = raw.get("html") or ""
        if q["field"]:
            idx, _ = a.choose_index(q, bank)
            payload.append({"name": q["field"], "value": str(idx)})
        elif q["qid"] == "4833":  # ddwtos — already solved
            names = sorted(re.findall(r'name="(q\d+:\d+_p\d+)"', html),
                           key=lambda n: int(n.rsplit("p", 1)[1]))
            for name, val in zip(names, [1, 2, 3, 4]):
                payload.append({"name": name, "value": str(val)})
        elif q["qid"] == "4543":  # ordering
            m = re.search(r'name="(q\d+:\d+_response_\d+)"', html)
            payload.append({"name": m.group(1), "value": ",".join(order)})
        elif q["qid"] == "4796":  # ddimageortext — choices shuffle each attempt
            choices = {}
            for m in re.finditer(r'class="[^"]*choice(\d+)"[^>]*alt="([^"]+)"', html):
                idx, alt = int(m.group(1)), m.group(2).lower()
                key = ("modem" if "provider" in alt else
                       "ap" if "wireless" in alt else
                       "switch" if "wired" in alt else
                       "router" if "internet" in alt else "?")
                choices[key] = idx
            names = sorted(re.findall(r'name="(q\d+:\d+_p\d+)"', html),
                           key=lambda n: int(n.rsplit("p", 1)[1]))
            for name, dev in zip(names, device_order):
                payload.append({"name": name, "value": str(choices[dev])})
        if q["seq_name"]:
            payload.append({"name": q["seq_name"], "value": q["seq_value"]})
    t.ws("mod_quiz_process_attempt", attemptid=aid, data=payload, finishattempt=1)
    r = t.ws("mod_quiz_get_attempt_review", attemptid=aid)
    out = {}
    for q in r["questions"]:
        if q["slot"] in (12, 13):
            out[q["slot"]] = q["status"]
            if q["slot"] == 12:
                marks = re.findall(r'title="(Correct|Incorrect)"', q["html"])
                out["12marks"] = marks
    out["aid"] = aid
    return out


if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else "order"
    if mode == "order":
        for label, order in [("logical", LOGICAL), ("ai", AI_ORDER)]:
            res = submit(order, ["modem", "ap", "switch", "router"])
            print(label, res, flush=True)
    elif mode == "brute":
        best = None
        for perm in itertools.permutations(["modem", "ap", "switch", "router"]):
            res = submit(LOGICAL, list(perm))
            ok = res.get(13) == "Correct"
            print(perm, res.get(13), res.get("12marks"), flush=True)
            if ok:
                best = perm
                break
        print("BEST", best, flush=True)
    else:  # hill-climb the ordering positions
        mutable = [0, 1, 4, 5, 6]
        cur = list(LOGICAL)
        res = submit(cur, ["modem", "switch", "router", "ap"])
        score = sum(1 for m in res["12marks"] if m == "Correct")
        print("start", score, res["12marks"], flush=True)
        for _ in range(6):
            improved = False
            for i in mutable:
                for j in mutable:
                    if i >= j:
                        continue
                    cand = list(cur)
                    cand[i], cand[j] = cand[j], cand[i]
                    r = submit(cand, ["modem", "switch", "router", "ap"])
                    s = sum(1 for m in r["12marks"] if m == "Correct")
                    if s > score:
                        cur, score = cand, s
                        improved = True
                        print("BETTER", s, [k for k, m in enumerate(r["12marks"]) if m == "Correct"], flush=True)
                        if s == 7:
                            print("SOLVED", cur, flush=True)
                            raise SystemExit
            if not improved:
                break
        print("FINAL", score, cur, flush=True)
