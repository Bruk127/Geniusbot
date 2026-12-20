#!/usr/bin/env bash
# digitalamhara/vault_pack.sh — re-encrypt config changes into the vault,
# then remove plaintext working files before git commit.
set -euo pipefail
cd "$(dirname "$0")"
VAULT_KEY="${VAULT_KEY:-$(cat "$(dirname "$0")/.vault_key" 2>/dev/null)}"
: "${VAULT_KEY:?VAULT_KEY is not set and no .vault_key file}"
export VAULT_KEY

FILES=(
  accounts.py
  autocert.py
  .tr_key
  bank.json
  bank_course3.json
  bank_course4.json
  build_bot_manifest.py
  config.json
  gofile_upload.py
  index_channel.py
  multicourse.py
  numbers-catholik-30.txt
  numbers-catholik.txt
  parallel.py
  post_locked.sh
  proxies.txt
  proxies_ok.txt
  run_batch.py
  run_queue.sh
  run_queue2.sh
  setup_actions.sh
  tg_post.py
  tune121.py
  watch_post.sh
  GUIDE.md
  README.md
  RESTORE.md
  bot/README.md
  bot/core.js
  bot/server.js
  api/webhook.js
  certs/README.md
  certs/GOFILE_LINKS.md
  vercel.json
)
EXISTING=()
for f in "${FILES[@]}"; do
  [ -e "$f" ] && EXISTING+=("$f")
done

CONFIG_CHANGED=1
if [ "${VAULT_PACK_FORCE:-0}" != "1" ] && [ -f .vault_config.sha256 ] && sha256sum -c --quiet .vault_config.sha256 >/dev/null 2>&1; then
  CONFIG_CHANGED=0
fi

if [ "$CONFIG_CHANGED" = "1" ] && [ "${#EXISTING[@]}" -gt 0 ]; then
  tar -czf - "${EXISTING[@]}" | openssl enc -aes-256-cbc -salt -pbkdf2 -iter 200000 \
    -pass env:VAULT_KEY -out vault.tar.gz.enc
fi

if [ "${KEEP_PLAINTEXT:-0}" != "1" ]; then
  rm -f -- "${EXISTING[@]}"
fi
