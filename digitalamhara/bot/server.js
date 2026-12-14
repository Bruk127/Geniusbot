#!/usr/bin/env node
// digitalamhara/bot/server.js — long-poll runner for any always-on box.
//   TELEGRAM_BOT_TOKEN=... node bot/server.js
// Vercel uses api/webhook.js instead; same core.

const { handleMessage, handleCallback, normalise, call } = require('./core');

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
if (!TOKEN) {
  console.error('TELEGRAM_BOT_TOKEN missing');
  process.exit(1);
}

let offset = 0;
let stopping = false;

process.on('SIGINT', () => { stopping = true; });
process.on('SIGTERM', () => { stopping = true; });

async function poll() {
  try {
    await call(TOKEN, 'deleteWebhook', { drop_pending_updates: false });
  } catch (e) {
    console.warn('deleteWebhook:', e.message);
  }
  console.log('[bot] polling started');

  while (!stopping) {
    let updates = [];
    try {
      updates = await call(TOKEN, 'getUpdates', {
        offset, timeout: 50, allowed_updates: ['message', 'callback_query'],
      });
    } catch (e) {
      console.error('[bot] getUpdates:', e.message);
      await new Promise((r) => setTimeout(r, 3000));
      continue;
    }

    for (const u of updates) {
      offset = u.update_id + 1;
      try {
        if (u.callback_query) {
          const r = await handleCallback(TOKEN, u.callback_query);
          console.log(`[bot] callback ${u.callback_query.data} -> ${JSON.stringify(r)}`);
          continue;
        }
        const msg = u.message;
        if (!msg || msg.from?.is_bot) continue;
        const r = await handleMessage(TOKEN, normalise(msg));
        console.log(`[bot] ${msg.chat.id} "${(msg.text || '').slice(0, 50)}" -> ${JSON.stringify(r)}`);
      } catch (e) {
        console.error('[bot] handle:', e.message);
      }
    }
  }
  console.log('[bot] stopped');
}

poll();
