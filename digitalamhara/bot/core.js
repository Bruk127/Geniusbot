// digitalamhara/bot/core.js — shared logic for the cert searcher.
// Runs under Node 18+ (global fetch). No dependencies.

const MANIFEST = require('./manifest.json');

const API = (token, method) => `https://api.telegram.org/bot${token}/${method}`;
const CHANNEL = MANIFEST.channel || '@digitalAmharacert';

// Long messages with 30 numbers would flood; anything above this gets split.
const MAX_TOKENS = 60;
const GAP_MS = 350;          // between sends, keeps us under chat flood limits
const MAX_ATTEMPTS = 4;      // per send, on 429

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
      const wait = (data.parameters?.retry_after || 3) * 1000;
      await sleep(wait);
      continue;
    }
    throw new Error(`${method}: ${desc}`);
  }
  throw lastErr || new Error(`${method}: gave up`);
}

// ---------------------------------------------------------------- index

function buildIndex(entries) {
  const byKey = new Map();      // "catholik:574" -> [entry]
  const byNumber = new Map();   // "574" -> [entry]
  const byEmail = new Map();    // "dessie_catholik574_@gmail.com" -> [entry]
  const push = (map, k, v) => {
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(v);
  };
  for (const e of entries) {
    push(byKey, `${e.pool}:${e.number}`, e);
    push(byNumber, String(e.number), e);
    if (e.email) push(byEmail, e.email.toLowerCase(), e);
  }
  return { byKey, byNumber, byEmail };
}

const INDEX = buildIndex(MANIFEST.entries || []);
const POOLS = new Set((MANIFEST.entries || []).map((e) => e.pool));

// ---------------------------------------------------------------- parse

// Accepts: 574 | catholik:574 | dessie_catholik574_@gmail.com |
// "574, 651; 1243" | newline separated. Returns [{raw, hits}].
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
  const t = token.trim();
  if (t.includes('@')) return INDEX.byEmail.get(t.toLowerCase()) || [];
  const poolRef = t.match(/^([A-Za-z][\w.-]*):(\d+)$/);
  if (poolRef) {
    const [, pool, num] = poolRef;
    return INDEX.byKey.get(`${pool.toLowerCase()}:${num}`) || [];
  }
  if (/^\d+$/.test(t)) return INDEX.byNumber.get(t) || [];
  // bare local-part of an address, e.g. dessie_catholik574_
  const local = INDEX.byEmail.get(`${t.replace(/_+$/, '')}@gmail.com`.toLowerCase());
  if (local) return local;
  const stripped = t.match(/(\d+)_?$/);
  if (stripped) return INDEX.byNumber.get(stripped[1]) || [];
  return [];
}

// ---------------------------------------------------------------- reply

function captionFor(e) {
  const label = e.label || e.pool;
  const course = e.course_name || `Course ${e.course}: Basic Digital Literacy`;
  const bits = [course, e.date].filter(Boolean).join(', ');
  const code = e.code ? `, Code: ${e.code}` : '';
  return `${e.number} ${label}\n${e.name}\n${bits}${code}\n${e.number} ${label}`;
}

async function deliver(token, chatId, entry) {
  if (entry.photo) {
    await call(token, 'copyMessage', {
      chat_id: chatId,
      from_chat_id: CHANNEL,
      message_id: entry.photo,
      caption: captionFor(entry),
    });
    await sleep(GAP_MS);
  }
  if (entry.document) {
    await call(token, 'copyMessage', {
      chat_id: chatId,
      from_chat_id: CHANNEL,
      message_id: entry.document,
      caption: captionFor(entry),
    });
    await sleep(GAP_MS);
  }
}

// Main entry: takes a message object, does the whole job.
async function handleMessage(token, message) {
  const chatId = message.chat.id;
  const text = message.text || '';
  if (!text) return { ok: true, skipped: 'no text' };

  const parsed = parseInput(text);
  if (!parsed.length) {
    await call(token, 'sendMessage', {
      chat_id: chatId,
      text: 'Send account numbers separated by commas.\n\n574, 651, catholik:1243',
      disable_web_page_preview: true,
    });
    return { ok: true, empty: true };
  }

  const found = parsed.filter((p) => p.hits.length);
  const missing = parsed.filter((p) => !p.hits.length);

  await call(token, 'sendMessage', {
    chat_id: chatId,
    text: `Searching ${parsed.length} — found ${found.length}, missing ${missing.length}.`,
    disable_web_page_preview: true,
  });
  await sleep(GAP_MS);

  let sent = 0;
  for (const item of found) {
    for (const entry of item.hits) {
      try {
        await deliver(token, chatId, entry);
        sent += 1;
      } catch (e) {
        await call(token, 'sendMessage', {
          chat_id: chatId,
          text: `Could not send ${item.raw}: ${String(e.message).slice(0, 120)}`,
        });
      }
    }
  }

  if (missing.length) {
    const list = missing.map((m) => `• ${m.raw}`).join('\n');
    await call(token, 'sendMessage', {
      chat_id: chatId,
      text: `Didn't get that for:\n${list}`,
      disable_web_page_preview: true,
    });
  }

  return { ok: true, searched: parsed.length, found: found.length, sent, missing: missing.length };
}

// In a group the bot only sees commands, mentions and replies (privacy mode),
// so strip a leading @mention before parsing.
function normalise(message) {
  let text = message.text || '';
  const mention = text.match(/^\/\w+(@\w+)?\s*/);
  if (mention) text = text.slice(mention[0].length);
  text = text.replace(/^@\w+\s*/,'');
  return { ...message, text };
}

module.exports = { handleMessage, normalise, parseInput, resolve, captionFor, call, CHANNEL, POOLS, MAX_TOKENS };
