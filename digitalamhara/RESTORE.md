# Restore on another computer

The repo is private. Clone it with your GitHub account (`git clone <repo-url>`),
or download a ZIP from the repo page.

Everything needed to run the farm (scripts, config, bank) is also in an
AES-256 encrypted bundle: `vault.tar.gz.enc`. To unlock it on the new machine:

```bash
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 \
  -in vault.tar.gz.enc -out vault.tar.gz
tar xzf vault.tar.gz
```

OpenSSL prompts for the passphrase — type the one you were given.
The passphrase is deliberately not stored anywhere in this repo.

Then:

```bash
python3 autocert.py solve          # single target from config.json
python3 parallel.py 396 606 --workers 2
python3 parallel.py --numbers-file numbers.txt --workers 20
```

Requirements: Python 3, `requests`, and `opencode` on PATH for the AI fallback.
The `certs/` folder in the repo already holds the PDFs from every completed run.
