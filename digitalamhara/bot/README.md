# Cert search bot

24/7 searcher for the certificates this rig produces. Send account numbers,
get the certificate image and PDF back. Numbers that aren't on file come back
as an explicit miss list.

## Use it

Tap, don't type.

```
/start  ->  🟢 Nigus (12)   🔵 Hotie (0)
            🟣 Makal (11)   🟠 Catholik (13)
            📊 Stats        ⌨️ Type numbers instead
```

Batch -> grid of numbers -> tap one -> certificate arrives.
`C2` / `C3` in a button means that course only. Paging kicks in past 9 numbers.

Typing still works for anyone who wants it:

```
574
574, 651, catholik:1243
dessie_catholik569_@gmail.com
```

Reply shape, per number found: photo, then PDF, both captioned in the channel
format. For anything not found:

```
Didn't get that for:
• 651
• 999999
```

## How it answers without storing PDFs

Every certificate already exists in `@digitalAmharacert` as a photo + document
pair, and the channel message ids are recorded in `certs/tg_posted.json`.
The bot maps `number -> message_id` and answers with `copyMessage` from the
channel. No file storage, no upload, no bandwidth bill, sub-second replies.

`bot/manifest.json` is that map, built from the certs on disk:

```bash
python3 build_bot_manifest.py          # rebuild after new certs are posted
python3 build_bot_manifest.py --check  # list certs with no channel post yet
```

A cert on disk with no channel post cannot be served — post it first with
`tg_post.py`, then rebuild. The builder says so by name.

## Run it

Polling (any box, no host needed):

```bash
TELEGRAM_BOT_TOKEN=... node bot/server.js
```

Detached, so it survives the parent shell:

```bash
setsid nohup env TELEGRAM_BOT_TOKEN=$(cat .tg_token) \
  node bot/server.js > bot.log 2>&1 < /dev/null &
```

Serverless (Vercel), the 24/7 path:

```bash
# token lives in the project env, never in the repo
vercel env add TELEGRAM_BOT_TOKEN production
vercel --prod
curl "https://api.telegram.org/bot$TOKEN/setWebhook?url=https://<deploy>/api/webhook"
```

Do not run polling and a webhook at the same time — Telegram allows one
consumer per bot. `server.js` calls `deleteWebhook` on start for that reason.

## Input handling

| Input | Resolves |
|---|---|
| `574` | bare number, matches any pool |
| `catholik:574` | pool-qualified, unambiguous |
| `dessie_catholik574_@gmail.com` | full address |
| `1251` | every cert on that number (Course 1, 2 and 3 are all returned) |

Separators: commas, spaces, semicolons, newlines. Duplicates are dropped.
Cap is 60 tokens per message; anything longer gets parsed up to the cap.

## Callback data

| Data | Action |
|---|---|
| `p|<pool>|<page>` | pool grid, paged 9 at a time |
| `n|<pool>|<number>|<page>` | send that certificate |
| `menu` / `stats` / `type` / `noop` | menu, library stats, typing hint, inert |

Ack (`answerCallbackQuery`) is best-effort: an expired callback id is swallowed
rather than aborting the tap, because a dead ack must never swallow a delivery.

## Files

| File | Role |
|---|---|
| `bot/core.js` | parse, resolve, caption, send — no dependencies |
| `bot/server.js` | long-poll runner |
| `bot/manifest.json` | number -> channel message ids, generated |
| `api/webhook.js` | Vercel serverless entry |
| `build_bot_manifest.py` | manifest builder |
| `vercel.json` | function config + root rewrite |

Node 18+ (global `fetch`). No `npm install` required.
