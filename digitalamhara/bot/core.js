// digitalamhara/bot/core.js — cert search bot, button driven.
// Tapping beats typing: pool -> number -> certificate. Text search still works
// for anyone who prefers it. No dependencies, Node 18+.

const MANIFEST = require('./manifest.json');

const API = (token, method) => `https://api.telegram.org/bot${token}/${method}`;
const CHANNEL = MANIFEST.channel || '@digitalAmharacert';

const MAX_TOKENS = 60;
const GAP_MS = 300;
const MAX_ATTEMPTS = 4;
const PER_PAGE = 9;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(token, method, body) {
  let lastErr;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    let res;
    try {
      res = await fetch(API(token, method), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (e) {
      lastErr = e;
      await sleep(1000 * (attempt + 1));
      continue;
    }
    const data = await res.json().catch(() => ({}));
    if (data.ok) return data.result;
    const desc = data.description || `HTTP ${res.status}`;
    if (/Too Many Requests/i.test(desc) && attempt < MAX_ATTEMPTS - 1) {
      await sleep((data.parameters?.retry_after || 3) * 1000);
      continue;
    }
    throw new Error(`${method}: ${desc}`);
  }
  throw lastErr || new Error(`${method}: gave up`);
}

// ---------------------------------------------------------------- index

const ENTRIES = MANIFEST.entries || [];

const POOL_ORDER = ['nigus', 'hotie', 'makal', 'catholik'];
const POOL_ICON = { nigus: '🟢', hotie: '🔵', makal: '🟣', catholik: '🟠' };

function buildIndex(entries) {
  const byKey = new Map();
  const byNumber = new Map();
  const byEmail = new Map();
  const byPool = new Map();
  const push = (map, k, v) => {
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(v);
  };
  for (const e of entries) {
    push(byKey, `${e.pool}:${e.number}`, e);
    push(byNumber, String(e.number), e);
    if (e.email) push(byEmail, e.email.toLowerCase(), e);
    push(byPool, e.pool, e);
  }
  for (const list of byPool.values()) {
    list.sort((a, b) => Number(a.number) - Number(b.number) || a.course - b.course);
  }
  return { byKey, byNumber, byEmail, byPool };
}

const INDEX = buildIndex(ENTRIES);

function pools() {
  const known = new Set([...INDEX.byPool.keys(), ...POOL_ORDER]);
  return [...known].filter((p) => INDEX.byPool.has(p));
}

// ---------------------------------------------------------------- parse

function parseInput(text) {
  const raw = String(text || '')
    .replace(/[`,]/g, ',')
    .split(/[\s,;]+/)
    .map((t) => t.trim().replace(/[.)\]]+$/, ''))
    .filter(Boolean)
    .slice(0, MAX_TOKENS);

  const seen = new Set();
  const out = [];
  for (const token of raw) {
    const key = token.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ raw: token, hits: resolve(token) });
  }
  return out;
}

function resolve(token) {
  const t = String(token).trim();
  if (t.includes('@')) return INDEX.byEmail.get(t.toLowerCase()) || [];
  const poolRef = t.match(/^([A-Za-z][\w.-]*):(\d+)$/);
  if (poolRef) {
    const [, pool, num] = poolRef;
    return INDEX.byKey.get(`${pool.toLowerCase()}:${num}`) || [];
  }
  if (/^\d+$/.test(t)) return INDEX.byNumber.get(t) || [];
  const local = INDEX.byEmail.get(`${t.replace(/_+$/, '')}@gmail.com`.toLowerCase());
  if (local) return local;
  const stripped = t.match(/(\d+)_?$/);
  if (stripped) return INDEX.byNumber.get(stripped[1]) || [];
  return [];
}

// ---------------------------------------------------------------- view

function captionFor(e) {
  const label = e.label || e.pool;
  const course = e.course_name || `Course ${e.course}: Basic Digital Literacy`;
  const bits = [course, e.date].filter(Boolean).join(', ');
  const code = e.code ? `, Code: ${e.code}` : '';
  return `${e.number} ${label}\n${e.name}\n${bits}${code}\n${e.number} ${label}`;
}

function shortName(name) {
  const first = String(name || '').split(/\s+/)[0] || '';
  return first.length > 14 ? `${first.slice(0, 13)}…` : first;
}

function mainMenu() {
  const ps = pools();
  const rows = [];
  for (let i = 0; i < ps.length; i += 2) {
    rows.push(
      ps.slice(i, i + 2).map((p) => ({
        text: `${POOL_ICON[p] || '•'} ${cap(p)} (${INDEX.byPool.get(p).length})`,
        callback_data: `p|${p}|0`,
      })),
    );
  }
  rows.push([{ text: '📊 Stats', callback_data: 'stats' }]);
  rows.push([{ text: '⌨️ Type numbers instead', callback_data: 'type' }]);
  return {
    text:
      `*Certificate search*\n\n` +
      `${ENTRIES.length} certificates on file.\n\n` +
      `Tap a batch, then tap a number.`,
    reply_markup: { inline_keyboard: rows },
    parse_mode: 'Markdown',
  };
}

function cap(s) {
  return String(s).charAt(0).toUpperCase() + String(s).slice(1);
}

function poolPage(pool, page) {
  const list = INDEX.byPool.get(pool) || [];
  const pages = Math.max(1, Math.ceil(list.length / PER_PAGE));
  const p = Math.min(Math.max(0, page), pages - 1);
  const slice = list.slice(p * PER_PAGE, p * PER_PAGE + PER_PAGE);

  const rows = [];
  for (let i = 0; i < slice.length; i += 3) {
    rows.push(
      slice.slice(i, i + 3).map((e) => ({
        text: e.course > 1 ? `${e.number}·C${e.course}` : `${e.number}`,
        callback_data: `n|${e.pool}|${e.number}|${p}`,
      })),
    );
  }
  const nav = [];
  if (pages > 1) {
    if (p > 0) nav.push({ text: '◀️', callback_data: `p|${pool}|${p - 1}` });
    nav.push({ text: `${p + 1}/${pages}`, callback_data: 'noop' });
    if (p < pages - 1) nav.push({ text: '▶️', callback_data: `p|${pool}|${p + 1}` });
  }
  if (nav.length) rows.push(nav);
  rows.push([{ text: '🏠 Menu', callback_data: 'menu' }]);

  return {
    text: `${POOL_ICON[pool] || '•'} *${cap(pool)}* — ${list.length} certificate${list.length === 1 ? '' : 's'}\n\nTap a number. \`C2\`/\`C3\` means that course only.`,
    reply_markup: { inline_keyboard: rows },
    parse_mode: 'Markdown',
  };
}

function statsText() {
  const lines = [`*Library*`, `${ENTRIES.length} certificates`, ''];
  for (const p of pools()) {
    const list = INDEX.byPool.get(p);
    const courses = new Set(list.map((e) => e.course));
    lines.push(`${POOL_ICON[p] || '•'} ${cap(p)} — ${list.length} (courses ${[...courses].sort().join(', ')})`);
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------- send

async function deliver(token, chatId, entry) {
  if (entry.photo) {
    await call(token, 'copyMessage', {
      chat_id: chatId, from_chat_id: CHANNEL,
      message_id: entry.photo, caption: captionFor(entry),
    });
    await sleep(GAP_MS);
  }
  if (entry.document) {
    await call(token, 'copyMessage', {
      chat_id: chatId, from_chat_id: CHANNEL,
      message_id: entry.document, caption: captionFor(entry),
    });
    await sleep(GAP_MS);
  }
}

async function sendCert(token, chatId, pool, number, page) {
  const hits = INDEX.byKey.get(`${pool}:${number}`) || INDEX.byNumber.get(String(number)) || [];
  if (!hits.length) {
    await call(token, 'sendMessage', {
      chat_id: chatId,
      text: `Didn't get that for ${number}.`,
      reply_markup: { inline_keyboard: [[{ text: '◀️ Back', callback_data: `p|${pool}|${page || 0}` }]] },
    });
    return { found: 0 };
  }
  for (const e of hits) await deliver(token, chatId, e);
  await call(token, 'sendMessage', {
    chat_id: chatId,
    text: `✅ ${number} — ${hits.length} certificate${hits.length === 1 ? '' : 's'}`,
    reply_markup: {
      inline_keyboard: [[
        { text: '◀️ Back', callback_data: `p|${pool}|${page || 0}` },
        { text: '🏠 Menu', callback_data: 'menu' },
      ]],
    },
  });
  return { found: hits.length };
}

// ---------------------------------------------------------------- handlers

async function handleMessage(token, message) {
  const chatId = message.chat.id;
  const text = message.text || '';

  if (!text || /^\/start(?:@\w+)?$|^\/menu(?:@\w+)?$/i.test(text.trim())) {
    const m = mainMenu();
    await call(token, 'sendMessage', { chat_id: chatId, ...m });
    return { ok: true, menu: true };
  }
  if (/^\/stats(?:@\w+)?$/i.test(text.trim())) {
    await call(token, 'sendMessage', { chat_id: chatId, text: statsText(), parse_mode: 'Markdown' });
    return { ok: true, stats: true };
  }

  const parsed = parseInput(text);
  if (!parsed.length) {
    const m = mainMenu();
    await call(token, 'sendMessage', { chat_id: chatId, ...m });
    return { ok: true, empty: true };
  }

  const found = parsed.filter((p) => p.hits.length);
  const missing = parsed.filter((p) => !p.hits.length);

  for (const item of found) {
    for (const entry of item.hits) {
      try { await deliver(token, chatId, entry); }
      catch (e) {
        await call(token, 'sendMessage', {
          chat_id: chatId,
          text: `Could not send ${item.raw}: ${String(e.message).slice(0, 120)}`,
        });
      }
    }
  }

  if (missing.length) {
    await call(token, 'sendMessage', {
      chat_id: chatId,
      text: `Didn't get that for:\n${missing.map((m) => `• ${m.raw}`).join('\n')}`,
      reply_markup: {
        inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'menu' }]],
      },
    });
  }

  return { ok: true, searched: parsed.length, found: found.length, missing: missing.length };
}

async function handleCallback(token, cq) {
  const data = cq.data || '';
  // A stale/expired callback id must never abort the tap: ack is best effort,
  // the actual work happens regardless.
  const ack = async (extra = {}) => {
    try { await call(token, 'answerCallbackQuery', { callback_query_id: cq.id, ...extra }); }
    catch { /* expired query id — ignore */ }
  };
  const chatId = cq.message?.chat?.id;
  const msgId = cq.message?.message_id;

  const edit = async (view) => {
    try {
      await call(token, 'editMessageText', {
        chat_id: chatId, message_id: msgId, ...view,
      });
    } catch {
      await call(token, 'sendMessage', { chat_id: chatId, ...view });
    }
  };

  if (data === 'noop') {
    await ack();
    return { ok: true };
  }
  if (data === 'menu') {
    await edit(mainMenu());
    await ack();
    return { ok: true, menu: true };
  }
  if (data === 'stats') {
    await ack();
    await call(token, 'sendMessage', {
      chat_id: chatId, text: statsText(), parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'menu' }]] },
    });
    return { ok: true, stats: true };
  }
  if (data === 'type') {
    await ack();
    await call(token, 'sendMessage', {
      chat_id: chatId,
      text: 'Send numbers separated by commas:\n`574, 651, catholik:1243`',
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'menu' }]] },
    });
    return { ok: true, type: true };
  }

  const parts = data.split('|');
  if (parts[0] === 'p') {
    const [, pool, page] = parts;
    await ack();
    await edit(poolPage(pool, Number(page) || 0));
    return { ok: true, page: `${pool}:${page}` };
  }
  if (parts[0] === 'n') {
    const [, pool, number, page] = parts;
    await ack({ text: `Sending ${number}…` });
    const r = await sendCert(token, chatId, pool, number, Number(page) || 0);
    return { ok: true, number, ...r };
  }

  await ack();
  return { ok: true, unknown: data };
}

function normalise(message) {
  let text = message.text || '';
  text = text.replace(/^\/\w+(@\w+)?\s*/, '').replace(/^@\w+\s*/, '');
  return { ...message, text: text || message.text || '' };
}

module.exports = {
  handleMessage, handleCallback, normalise, parseInput, resolve,
  captionFor, call, CHANNEL, MAX_TOKENS,
};
