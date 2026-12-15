#!/usr/bin/env bash
# digitalamhara/setup_actions.sh — wire the Vercel bot to the Actions walker.
#
# One classic GitHub PAT with `repo` + `workflow` scopes is enough:
#   - sets the TELEGRAM_BOT_TOKEN Actions secret from .tg_token
#   - stores the same PAT as GITHUB_DISPATCH_TOKEN in Vercel
#   - redeploys the bot so the env var is live
#
# Usage:
#   GH_PAT=ghp_xxx VERCEL_TOKEN=vcp_xxx ./setup_actions.sh
# VERCEL_TOKEN is optional if `vercel` is already logged in locally.
set -euo pipefail
cd "$(dirname "$0")"

: "${GH_PAT:?set GH_PAT to a GitHub classic PAT with repo + workflow scopes}"
REPO="Bruk127/Geniusbot"
PROJECT="prj_IsOUCXemzK84au9zvwUa1TVEByIY"

[ -s .tg_token ] || { echo ".tg_token missing in digitalamhara/" >&2; exit 1; }

echo "== checking PAT scopes"
code=$(curl -s -o /tmp/opencode/gh_pat_check.json -w '%{http_code}' \
  -H "Authorization: Bearer $GH_PAT" \
  -H "Accept: application/vnd.github+json" \
  "https://api.github.com/repos/$REPO/actions/workflows")
if [ "$code" != "200" ]; then
  echo "PAT cannot read Actions workflows (HTTP $code): $(head -c 200 /tmp/opencode/gh_pat_check.json)" >&2
  exit 1
fi

echo "== setting Actions secret TELEGRAM_BOT_TOKEN"
GH_TOKEN="$GH_PAT" gh secret set TELEGRAM_BOT_TOKEN --repo "$REPO" < .tg_token
GH_TOKEN="$GH_PAT" gh secret list --repo "$REPO"

echo "== setting Vercel env GITHUB_DISPATCH_TOKEN"
python3 - "$GH_PAT" <<'PY'
import json, sys, urllib.request
pat = sys.argv[1]
token = __import__("os").environ.get("VERCEL_TOKEN", "")
if not token:
    print("VERCEL_TOKEN unset — skipping Vercel env API; set it in the Vercel dashboard")
    sys.exit(0)
url = "https://api.vercel.com/v10/projects/prj_IsOUCXemzK84au9zvwUa1TVEByIY/env?upsert=true"
body = json.dumps({
    "key": "GITHUB_DISPATCH_TOKEN",
    "value": pat,
    "type": "sensitive",
    "target": ["production"],
}).encode()
req = urllib.request.Request(url, data=body, method="POST", headers={
    "Authorization": f"Bearer {token}",
    "Content-Type": "application/json",
})
with urllib.request.urlopen(req, timeout=30) as r:
    print("vercel env:", r.status, r.read().decode()[:160])
PY

echo "== redeploying bot"
if [ -d ../.botdeploy ] && [ -n "${VERCEL_TOKEN:-}" ]; then
  cp bot/core.js ../.botdeploy/bot/core.js
  cp bot/channel_index.json ../.botdeploy/bot/channel_index.json
  cp api/webhook.js ../.botdeploy/api/webhook.js
  (cd ../.botdeploy && npx --yes vercel@latest deploy --prod --yes \
    --token "$VERCEL_TOKEN" --name digitalamhara-cert-search)
else
  echo "manually redeploy .botdeploy with: npx vercel --prod --name digitalamhara-cert-search"
fi

echo "== done — send /run nigus:1338 c=1 to @HABESHA_Build_bot"
