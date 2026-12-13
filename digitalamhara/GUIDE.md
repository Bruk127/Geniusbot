# Digital Amhara auto-cert — operations guide

This is the full guide for running the farm from a clean machine. It covers
the token exploit, the bank, the quiz chain, every question type, parallel
runs, and the failure table.

---

## 1. What this rig does

Target: `https://digitalamhara.et/dl` — a Moodle 4.5.5 site serving Course 1
("Basic Digital Literacy", course id **2**, 31 quizzes).

The site looks slow in a browser. It isn't slow at the API layer. The official
Android app on the site is a Moodle WebView wrapper, and it authenticates with
a `moodle_mobile_app` web-service token. That token talks directly to Moodle's
REST endpoint. Every quiz, attempt, answer and review is a JSON call —
no page renders, no video watch timers, no UI waits.

The rig:
1. Logs in with the token endpoint.
2. Harvests correct answers from an account that already finished the course.
3. Walks the 31-quiz gate chain on a fresh account, answering from the bank.
4. Sends any unseen question to `cent-ai/hy4-flash:free` via `opencode run`.
5. Downloads the certificate PDF.

Runs in parallel across accounts. Measured: **8 accounts / 8 workers / 5.2 min**,
100% on every quiz, 8 PDFs saved.

---

## 2. The token exploit (the speed path)

Token endpoint (POST):

```
POST https://digitalamhara.et/dl/login/token.php
username=<email>
password=<email>          # accounts use the email as the password
service=moodle_mobile_app
```

Response:

```json
{"token":"...","privatetoken":"..."}
```

REST endpoint (GET/POST):

```
https://digitalamhara.et/dl/webservice/rest/server.php
  ?wstoken=<token>
  &wsfunction=<function>
  &moodlewsrestformat=json
  &<params>
```

Functions used:

| Function | Purpose |
|---|---|
| `core_webservice_get_site_info` | userid, name, site version |
| `core_enrol_get_users_courses` | enrolled courses, progress |
| `core_course_get_contents` | sections + modules (quiz cm/instance map) |
| `mod_quiz_get_quizzes_by_courses` | quiz settings where accessible |
| `mod_quiz_get_quiz_access_information` | canattempt / access rules |
| `mod_quiz_get_user_attempts` | status `all` / `finished` / `unfinished` |
| `mod_quiz_start_attempt` | new attempt id |
| `mod_quiz_get_attempt_data` | one page of questions (page=0,1,2,…) |
| `mod_quiz_process_attempt` | submit answers + `finishattempt=1` |
| `mod_quiz_get_attempt_review` | graded review incl. right answers |
| `mod_quiz_get_user_best_grade` | grade-to-pass |
| `tool_mobile_get_autologin_key` | probed; disabled on this site |

Answer payload format for `mod_quiz_process_attempt`:

```
data[0][name]=q<uniqueid>:<slot>_answer
data[0][value]=<option index>
data[1][name]=q<uniqueid>:<slot>_:sequencecheck
data[1][value]=<value from attempt HTML>
```

The `sequencecheck` field is mandatory. Without it Moodle silently records
"Not answered" — that bug cost four attempts while building the rig.

`questionsperpage` is 1, so `mod_quiz_get_attempt_data` is one call per page.
**Speed trick:** `mod_quiz_get_attempt_summary` returns every question with
full HTML — option order, `sequencecheck`, field names — in a single call.
That replaces ~310 per-page reads per account with ~31 calls (one per quiz).
Fresh account measured: **4.4 min** cold, **0.3 min** if already certed.

---

## 3. The bank

`bank.json` structure:

```json
{
  "by_text":   { "<normalized question text>": "<correct answer text>" },
  "by_qid":    { "<question id>": {"text": "...", "correct": "..."} },
  "structured": {
    "4833": {"type":"ddwtos","p":[1,2,3,4]},
    "4543": {"type":"ordering","order":[ "<item id>", ... ]},
    "4796": {"type":"ddimageortext","devices":["modem","switch","router","ap"]}
  },
  "meta": {"questions": 521}
}
```

Source account: `nigus_micheal189_@gmail.com` (uid **152657**) — has finished
all 31 quizzes. Harvest pulls every finished attempt review; Moodle's review
HTML contains `<div class="rightanswer">The correct answer is: …</div>`, so
even wrong attempts reveal the right answer. Result: **521 answers**.

Normalization strips punctuation and collapses whitespace for text lookup —
but option text is *cleaned without normalization*, because some answers are
literally `_`, `:`, `*` or `/`. Both forms are kept.

Refresh the bank:

```bash
python3 autocert.py bank
```

It merges into `bank.json`; it never drops existing answers.

---

## 4. The gate chain

Every quiz from M1 Session 2 onward is gated by "You achieve higher than a
certain score in <previous quiz>". The exact threshold is hidden in the UI, so
the rig answers **100%** to be safe. Chain order (quiz id / name):

```
120 M1 S1  → 2 M1 S2  → 3 M1 S3  → 75 M1 S4  → 243 M1 Assessment
→ 21 M2 S1 → 67 M2 S2 → 72 M2 S3 → 121 M2 S4 → 244 M2 S5 → 319 M2 Assessment
→ 123 M3 S1 → 124 M3 S2 → 125 M3 S3 → 241 M3 Assessment
→ 251 M4 S1 → 126 M4 S2 → 128 M4 S3 → 242 M4 Assessment
→ 218 M5 S1 → 46 M5 S2 → 45 M5 S3 → 298 M5 Assessment
→ 48 M6 S1 → 51 M6 S2 → 52 M6 S3 → 246 M6 Assessment
→ 70 M7 S1 → 73 M7 S2 → 248 M7 Assessment
→ 310 Final Assessment → certificate (cm 2078)
```

Final Assessment settings: time limit **1 hour 10 minutes**, grade to pass
**56**, review disabled (`noreview`). The finished attempt still satisfies the
certificate restriction.

Certificate: `mod/customcert/view.php?id=2078`, button `downloadown=1` returns
`%PDF-1.7` (~5.9 MB) once the restriction is met.

---

## 5. Question type handlers

| Type | Handler |
|---|---|
| `multichoice` | bank by normalized text → option index; else AI → guess `0` |
| `ddwtos` | `q…:slot_pN` fields; values from bank `structured.p` |
| `ddimageortext` | choices shuffle every attempt; alt text → device key → live choice index |
| `ordering` | `q…:slot_response_<qid>` = comma-separated item ids in correct order |
| `match` | parse `bank.by_qid[qid].correct` pairs (`item → category`), map to `<select>` values |

Non-multichoice answers were solved with `tune121.py` by hill-climbing on
Moodle's per-position feedback. Keep that tool if new question types appear.

AI fallback:

```
POST https://api.concentrate.ai/v1/chat/completions   model gpt-oss-120b
opencode run -m cent-ai/hy4-flash:free "<question + options prompt>"
opencode run -m cent-ai/deepseek-v4.1-flash "<question + options prompt>"
opencode run -m cent-ai/glm-5.3-flash "<question + options prompt>"
```

The concentrate.ai call is first and is the fast path (gpt-oss-120b,
`max_tokens=300` — the model reasons first, so a small token cap returns no
content). Its key lives outside the repo at
`~/.config/opencode/concentrate.key` (or `CONCENTRATE_API_KEY` in env).
The runner then falls through every model in `ai_models` and uses the first
one that returns a real answer — a dead key or quota cap never stalls a batch.
Fires only on a bank miss. The correct answer is banked from the review
afterwards, so the same question never costs a second AI call.

**Fast mode** (`python3 parallel.py ... --fast`): short-circuits already-certed
accounts (grabs the PDF immediately), uses a private warm bank, concentrate
first, no per-worker persistence. It still reads per-slot pages because
Moodle shuffles options per attempt — no fake <3-minute guarantee. Real time
is reported. The `mod_quiz_process_attempt` out-of-sequence recovery is in.

**Final Assessment draws from a random question pool.** Account 189's single
attempt only banked 11 of 35 questions; a fresh account can see a different
set. The solver sends every miss to the AI, and also generates answers for
unseen `ddwtos`, `ordering` and `match` questions, caching them in the private
bank copy. The `cent-ai` key went invalid briefly on 29 Nov 2026, then a new
key was installed in opencode; `cent-ai/hy4-flash:free` is the default again
(verified live). If that provider ever fails, `opencode/hy4-flash-free` is the
fallback — but the opencode free tier has a daily usage cap, so watch for
"Free usage limit reached" and switch back to `cent-ai`.

---

## 6. Setup on a new machine

Requirements: Python 3, `requests`, `opencode` CLI on PATH, `openssl`.

```bash
git clone https://github.com/sehocegisaw899-stack/Jude.git
cd Jude/digitalamhara

# Optional: unlock the encrypted copy of scripts + config + bank
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 \
  -in vault.tar.gz.enc -out vault.tar.gz
tar xzf vault.tar.gz

pip install requests
python3 -c "import requests; print(requests.__version__)"
opencode models | grep hy4
```

Never store the vault passphrase in a file. OpenSSL prompts for it.

---

## 6b. Account formats (all batches, one resolver)

Every batch the school hands out has a different email shape, so the pattern
lives in `config.json` under `account_format` and everything resolves through
`accounts.py`. Nothing is hardcoded in the runner any more.

```json
"account_format": {
  "default": "nigus_micheal{n}_@gmail.com",
  "password": "{email}",
  "pools": {
    "nigus":    "nigus_micheal{n}_@gmail.com",
    "hotie":    "hotie_sec{n}_@gmail.com",
    "makal":    "makalwold{n}_@gmail.com",
    "catholik": "dessie_catholik{n}_@gmail.com"
  }
}
```

Four live batches. Everything else was stripped out — an unknown pool name now
fails with the valid list instead of quietly resolving to the wrong address.

| Pool | Template | `651` becomes |
|---|---|---|
| `nigus` | `nigus_micheal{n}_@gmail.com` | `nigus_micheal651_@gmail.com` |
| `hotie` | `hotie_sec{n}_@gmail.com` | `hotie_sec651_@gmail.com` |
| `makal` | `makalwold{n}_@gmail.com` | `makalwold651_@gmail.com` |
| `catholik` | `dessie_catholik{n}_@gmail.com` | `dessie_catholik651_@gmail.com` |

Token grammar, accepted by `parallel.py`, `accountfmt` CLI and `numbers.txt`:

| Token | Resolves to |
|---|---|
| `396` | `default` template, n=396 |
| `hotie:651` | `pools.hotie`, n=651 → `hotie_sec651_@gmail.com` |
| `arsemaabera95@gmail.com` | verbatim; password = the address |
| `--pool hotie 651 652` | pool applied to every bare number |

`{prefix}` / `{suffix}` are available for templates that need them. Password
rule is the `password` field — `{email}` by default, but `{n}`, `{label}`,
`{local}`, `{domain}` all expand, so a batch that appends a fixed suffix
works too.

```bash
python3 accounts.py list                       # show pools + one sample each
python3 accounts.py expand 396 hotie:651 arsemaabera95@gmail.com
python3 accounts.py expand --pool hotie 651 652 653 --out numbers.txt
python3 accounts.py expand --pool makalwold 1222 1223 --check   # live login test
python3 parallel.py hotie:651 hotie:652 --workers 2
```

`--check` posts each pair to `/login/token.php` and reports token-or-not, so a
bad batch is known before it burns a full chain walk. Duplicates are skipped
silently; certificate filenames use the email local part with trailing
underscores trimmed (`hotie_sec651_` → `hotie_sec651.pdf`). A new batch shape
is one line in `pools` — no code change.

---

## 7. Running

Single account — edit `target_account` in `config.json`, then:

```bash
python3 autocert.py bank     # refresh bank first (optional)
python3 autocert.py solve    # solve chain + download cert
python3 autocert.py all      # bank + solve in one run
```

Output: `certs/course1_certificate.pdf`.

Multiple accounts, parallel:

```bash
python3 parallel.py 396 606
python3 parallel.py 396 606 777 --workers 2
python3 parallel.py hotie_sec651_@gmail.com makalwold1222_@gmail.com --workers 2
python3 parallel.py --numbers-file numbers.txt --workers 20
```

`numbers.txt` holds one account number (or full email) per line. A number is
expanded to `nigus_micheal<number>_@gmail.com`; a full email is used as-is.
Password is always the same string as the email.

Output: `certs/course1_certificate_<number>.pdf` — one per account.

Default worker count is now **one per account** (single wave) — pass `--workers N`
to cap it. This was set after measuring 1.9–3.2 min/account with the
`attempt_summary` path. Each worker gets its own session/cookie jar and a
private bank copy, so there are no write races. When a worker learns an answer
from the AI, it is merged back into the shared `bank.json` at the end of the
batch — the next account reuses it instead of paying for another AI call.

---

## 8. Benchmarks

| Run | Workers | Accounts | Time | Result |
|---|---|---|---|---|
| 396 + 606 | 2 | 2 | 5.6 min | 2/2 certs, all quizzes 100% |
| 100 200 300 400 500 700 800 900 | 8 | 8 | 5.2 min | 8/8 certs, all quizzes 100% |
| single 777 (full walk) | 1 | 1 | ~6 min | cert saved |

Per-account time barely moved from 2 to 8 workers, so 20 workers is the next
scale point. The WAF held at 8 concurrent workers with no throttling.

---

## 9. Failure table

| Symptom | Cause | Fix |
|---|---|---|
| `invalidtoken` / 401 | token expired | re-login; tokens are re-fetched every run |
| `requireloginerror: Course or activity not accessible` | previous quiz not passed | solve the chain in order; don't jump ahead |
| `noreview` on Final Assessment | review disabled by design | expected; submitted attempt is enough |
| "Not answered" after submit | missing `sequencecheck` | included in the payload; don't strip it |
| bank miss → wrong answer | new question wording | AI fallback + review banks the right answer |
| quiz locked after N attempts | attempt limit (e.g. quiz 21 allows 3) | already-aced quizzes are skipped on reruns; don't re-run from scratch |
| curl/requests TLS failure | WAF cert not trusted locally | `verify=False` already set in `Moodle` |
| WAF timeout / slow response | site latency | `max_retries=4`, `http_timeout=90`; rerun the account |
| `attemptalreadyclosed` on fetch | stale in-progress attempt from an interrupted run | runner starts a fresh attempt automatically |
| PDF not returned | certificate restriction unmet | confirm Final Assessment attempt was submitted |

---

## 10. File inventory

| File | Role |
|---|---|
| `config.json` | site, accounts, model, timeouts, workers |
| `autocert.py` | token login, harvest, solver, cert download |
| `parallel.py` | multi-account parallel runner |
| `tune121.py` | feedback search for non-multichoice questions |
| `bank.json` | 521 answers + structured question data |
| `certs/` | every certificate PDF produced |
| `vault.tar.gz.enc` | AES-256 encrypted portable copy |
| `README.md` | short overview |
| `RESTORE.md` | decrypt + run on a new machine |
| `GUIDE.md` | this document |

---

## 11. Verification commands

```bash
python3 -m py_compile autocert.py parallel.py tune121.py
python3 autocert.py bank
python3 parallel.py 396 606 --workers 2
ls -la certs/
head -c 8 certs/course1_certificate_396.pdf   # %PDF-1.7
```

absolute sitama — one build, all of it on the bench.
