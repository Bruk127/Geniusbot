#!/usr/bin/env bash
# digitalamhara/vault_unlock.sh — decrypt the protected working tree at runtime.
set -euo pipefail
cd "$(dirname "$0")"
VAULT_KEY="${VAULT_KEY:-$(cat "$(dirname "$0")/.vault_key" 2>/dev/null)}"
: "${VAULT_KEY:?VAULT_KEY is not set and no .vault_key file}"
export VAULT_KEY
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:VAULT_KEY \
  -in vault.tar.gz.enc | tar -xzf -
sha256sum config.json bank*.json > .vault_config.sha256 2>/dev/null || sha256sum config.json > .vault_config.sha256
chmod +x post_locked.sh watch_post.sh run_queue.sh run_queue2.sh setup_actions.sh 2>/dev/null || true
