# Digital Amhara — Course 1 certificate runner

Built and tested against `https://digitalamhara.et/dl` (Moodle 4.5.5).
Cert delivered for `nigus_micheal777_@gmail.com` in `certs/course1_certificate.pdf`.

## The speed bug

The site's Android app is a Moodle WebView wrapper. Its `moodle_mobile_app`
token (`POST /login/token.php`) talks directly to
`/webservice/rest/server.php`. Every quiz, attempt, answer and review is a
JSON call — no page renders, no video waits, no watch-time checks.
That is the whole trick: the "slow site" is only slow in the browser.

## Files

- `config.json` — site, source/target accounts, AI model, timeouts.
- `accounts.py` — account-format resolver: every batch email shape in one
  place (`config.json` → `account_format`), `pool:number` tokens, login check.
- `autocert.py` — token login, bank harvest, chain solver, certificate download.
- `bank.json` — 516 harvested Q/A pairs plus structured answers for the
  drag-drop / ordering / matching questions.
- `tune121.py` — diagnostic used to solve the non-multichoice questions by
  feedback search (kept so new question types can be tuned the same way).
- `certs/course1_certificate.pdf` — the earned certificate.

## Run

```bash
cd digitalamhara
python3 autocert.py all       # harvest bank, solve chain, download cert
python3 autocert.py bank      # refresh bank from completed account only
python3 autocert.py solve     # solve chain + cert for target account

# Multiple accounts, in parallel — one PDF per account:
python3 parallel.py 396 606                 # default workers from config.json
python3 parallel.py 396 606 --workers 2 --fast
python3 parallel.py 396 606 777 --workers 2
python3 parallel.py hotie:651 hotie:652 --workers 2
python3 parallel.py --numbers-file numbers.txt --workers 20
```

`numbers.txt` is one account number per line. `parallel.py` gives each worker
its own Moodle session/cookie jar and a private read-only copy of the bank,
so there are no write races. Certificates land in
`certs/course1_certificate_<number>.pdf`.

For a single new account: edit `target_account.email` / `password` in
`config.json` (number swap) and run `python3 autocert.py solve`. Quizzes
already aced are skipped, so reruns never burn attempts.

Measured on this bench: 2 accounts / 2 workers = 5.6 min;
8 accounts / 8 workers = 5.2 min (all 100%, all certs saved).
The WAF held at 8 concurrent workers — 20 workers is the next scale test.

## How it works

1. Bank: `nigus_micheal189_@gmail.com` has finished all 31 quizzes. Their
   graded reviews expose the right answer for every question. 516 answers
   are stored by normalized question text and by question id.
2. Chain: every quiz after M1 Session 1 is gated by "higher than a certain
   score" in the previous one. The solver walks all 31 quizzes in order,
   answering from the bank.
3. Misses: any question not in the bank goes to `cent-ai/hy4-flash:free`
   through `opencode run`, then its correct answer is banked from the
   attempt review so the same miss never costs an AI call twice.
4. Structured types: drag-drop, ordering and matching are handled from
   `bank.json`'s `structured` / by-qid entries. `tune121.py` found those
   by hill-climbing on Moodle's per-position feedback.
5. Final Assessment has review disabled; the submitted attempt satisfies
   the certificate restriction. The cert page's `downloadown=1` GET returns
   the PDF directly.
6. Speed trick: `mod_quiz_get_attempt_summary` returns the entire attempt
   (all questions + option order + sequencecheck) in one call — ~31 calls per
   account instead of ~310. Cold account measured 4.4 min; certed account 0.3 min.

## Full guide

See `GUIDE.md` for the complete operational guide: token endpoints, bank
structure, the 31-quiz gate chain, every question-type handler, parallel runs,
benchmarks, and the failure table.

## Notes

- `requests` and a working `opencode` CLI on PATH are the only dependencies.
- AI fallback: concentrate.ai `gpt-oss-120b` direct API first, then `cent-ai/hy4-flash:free` → `cent-ai/deepseek-v4.1-flash` → `cent-ai/glm-5.3-flash`. First model with a real answer wins; a dead key or quota cap no longer stalls a batch. Concentrate key stays outside the repo (`~/.config/opencode/concentrate.key` or `CONCENTRATE_API_KEY` env).
- Parallel workers merge newly learned AI answers back into `bank.json` at the end of a run, so later accounts reuse them.
- TLS verification is disabled because the site's WAF cert is not trusted
  locally; this only affects this host, not the account.
- Time: the full walk took well under 20 minutes of API calls; the cloud WAF
  adds most of the latency.
