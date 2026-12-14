// digitalamhara/api/webhook.js — Vercel serverless entry.
// Set TELEGRAM_BOT_TOKEN in the Vercel project env, then:
//   curl "https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://<deploy>/api/webhook"

const { handleMessage, normalise, call } = require('../bot/core');

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    res.status(200).json({ ok: true, service: 'digitalamhara-cert-search' });
    return;
  }
  if (!TOKEN) {
    res.status(500).json({ ok: false, error: 'TELEGRAM_BOT_TOKEN not set' });
    return;
  }

  // Vercel parses JSON bodies automatically; guard for the raw case anyway.
  const update = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};

  const msg = update.message;
  if (!msg || msg.from?.is_bot) {
    res.status(200).json({ ok: true, skipped: 'no message' });
    return;
  }

  // Work finishes BEFORE the response. A Vercel function is frozen as soon as
  // it responds, so acknowledging first would silently drop the delivery.
  const text = (msg.text || '').trim();
  try {
    if (/^\/start(?:@\w+)?$/.test(text) || /^\/help(?:@\w+)?$/.test(text)) {
      await call(TOKEN, 'sendMessage', {
        chat_id: msg.chat.id,
        text: 'Certificate search.\n\nSend account numbers separated by commas:\n574, 651, catholik:1243',
      });
      res.status(200).json({ ok: true, help: true });
      return;
    }
    const result = await handleMessage(TOKEN, normalise(msg));
    res.status(200).json({ ok: true, ...result });
  } catch (e) {
    try {
      await call(TOKEN, 'sendMessage', {
        chat_id: msg.chat.id,
        text: `Something went wrong: ${String(e.message).slice(0, 150)}`,
      });
    } catch {}
    res.status(200).json({ ok: false, error: String(e.message).slice(0, 200) });
  }
};
