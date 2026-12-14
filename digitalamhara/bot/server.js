#!/usr/bin/env node
// digitalamhara/bot/server.js — long-poll runner (works anywhere, no host needed).
//   TELEGRAM_BOT_TOKEN=... node server.js
// Vercel deployment uses api/webhook.js instead; same core.

const { handleMessage, normalise, call } = require('./core');

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
if (!TOKEN) {
  console.error('TELEGRAM_BOT_TOKEN missing');
  process.exit(1);
}

const HELP =
  'Certificate search.\n\n' +
  'Send one or many account numbers, comma separated:\n' +
  '574, 651, catholik:1243\n\n' +
  'You get the certificate image and PDF for each one found.\n' +
  'If a number is not on file you get a list of what was missing.';

let offset = 0;
let stopping = false;

process.on('SIGINT', () => { stopping = true; });
process.on('SIGTERM', () => { stopping = true; });

async function poll() {
  // Clear any webhook first — getUpdates and a webhook are mutually exclusive.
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
        offset,
        timeout: 50,
        allowed_updates: ['message'],
      });
    } catch (e) {
      console.error('[bot] getUpdates:', e.message);
      await new Promise((r) => setTimeout(r, 3000));
      continue;
    }

    for (const u of updates) {
      offset = u.update_id + 1;
      const msg = u.message;
      if (!msg || msg.from?.is_bot) continue;
      const text = (msg.text || '').trim();
      if (/^\/start(?:@\w+)?$/.test(text) || /^\/help(?:@\w+)?$/.test(text)) {
        await call(TOKEN, 'sendMessage', { chat_id: msg.chat.id, text: HELP });
        continue;
      }
      try {
        const res = await handleMessage(TOKEN, normalise(msg));
        console.log(`[bot] ${msg.chat.id} "${text.slice(0, 60)}" -> ${JSON.stringify(res)}`);
      } catch (e) {
        console.error('[bot] handle:', e.message);
        try {
          await call(TOKEN, 'sendMessage', {
            chat_id: msg.chat.id,
            text: `Something went wrong: ${String(e.message).slice(0, 150)}`,
          });
        } catch {}
      }
    }
  }
  console.log('[bot] stopped');
}

poll();
