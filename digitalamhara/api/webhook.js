// digitalamhara/api/webhook.js — Vercel serverless entry.
// Env: TELEGRAM_BOT_TOKEN
//   curl "https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://<deploy>/api/webhook&allowed_updates=%5B%22message%22,%22callback_query%22%5D"

const { handleMessage, handleCallback, normalise, call } = require('../bot/core');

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

  const update = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};

  // Work finishes BEFORE the response: a Vercel function freezes on respond,
  // so acking first would silently drop the delivery.
  try {
    if (update.callback_query) {
      const r = await handleCallback(TOKEN, update.callback_query);
      res.status(200).json({ ok: true, ...r });
      return;
    }

    const msg = update.message;
    if (!msg || msg.from?.is_bot) {
      res.status(200).json({ ok: true, skipped: 'nothing to do' });
      return;
    }

    const r = await handleMessage(TOKEN, normalise(msg));
    res.status(200).json({ ok: true, ...r });
  } catch (e) {
    const chatId = update.message?.chat?.id || update.callback_query?.message?.chat?.id;
    if (chatId) {
      try {
        await call(TOKEN, 'sendMessage', {
          chat_id: chatId,
          text: `Something went wrong: ${String(e.message).slice(0, 150)}`,
        });
      } catch {}
    }
    res.status(200).json({ ok: false, error: String(e.message).slice(0, 200) });
  }
};
