// digitalamhara/bot/core.js — certificate search over the channel archive.
//
// The channel IS the store. Every certificate ever posted is in it, and
// channel_index.json maps number -> message id. Delivery is copyMessage from
// the channel, so nothing is uploaded, stored, or billed twice.
//
// Navigation is taps, not typing: pool -> hundred-range -> number -> cert.
// Typing still works for numbers and names. Node 18+, no dependencies.

let INDEX_FILE = {};
try { INDEX_FILE = require('./channel_index.json'); }
catch { try { INDEX_FILE = require('./manifest.json'); } catch { INDEX_FILE = { entries: [] }; } }

const API = (token, method) => `https://api.telegram.org/bot${token}/${method}`;

const CHANNEL = INDEX_FILE.channel || '@digitalAmharacert';

const MAX_TOKENS = 60;
const GAP_MS = 300;
const MAX_ATTEMPTS = 4;
const PER_PAGE = 12;
const RANGE_STEP = 100;
const GRID_THRESHOLD = 24;      // pools smaller than this skip the range screen

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const COURSE_NAMES = {
  1: 'Basic Digital Literacy',
  2: 'Intermediate Digital Literacy',
  3: 'Advanced Digital Literacy',
};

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
      await sleep(800 * (attempt + 1));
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

function slug(label) {
  return String(label || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')[0] || 'other';
}

function normaliseEntry(e) {
  return {
    number: String(e.number),
    label: e.label || 'Unknown',
    pool: slug(e.label),
    name: e.name || '',
    course: Number(e.course) || 1,
    course_name: e.course_name || COURSE_NAMES[Number(e.course)] || 'Certificate',
    date: e.date || '',
    code: e.code || '',
    photo: e.photo || null,
    document: e.document || null,
  };
}

let ENTRIES = [];
let BY_NUMBER = new Map();
let BY_POOL = new Map();
let BY_KEY = new Map();
let POOLS = [];

function buildIndex() {
  BY_NUMBER = new Map();
  BY_POOL = new Map();
  BY_KEY = new Map();
  ENTRIES = (INDEX_FILE.entries || []).map(normaliseEntry);
  const labelOf = new Map();
  for (const e of ENTRIES) {
    if (!BY_NUMBER.has(e.number)) BY_NUMBER.set(e.number, []);
    BY_NUMBER.get(e.number).push(e);

    const key = `${e.pool}:${e.number}`;
    if (!BY_KEY.has(key)) BY_KEY.set(key, []);
    BY_KEY.get(key).push(e);

    if (!BY_POOL.has(e.pool)) BY_POOL.set(e.pool, new Map());
    const m = BY_POOL.get(e.pool);
    if (!m.has(e.number)) m.set(e.number, []);
    m.get(e.number).push(e);
    labelOf.set(e.pool, e.label);
  }

  POOLS = [...BY_POOL.keys()].map((p) => {
    const nums = [...BY_POOL.get(p).keys()].map(Number).sort((a, b) => a - b);
    return {
      pool: p,
      label: labelOf.get(p) || p,
      numbers: nums,
      entries: [...BY_POOL.get(p).values()].reduce((n, v) => n + v.length, 0),
    };
  }).sort((a, b) => b.entries - a.entries);
}

buildIndex();

// The walker workflow commits a fresh channel_index.json to the repo after each
// batch. Pull it straight from raw GitHub, so a new certificate is searchable
// without a redeploy. Bundled copy is the offline fallback.
const INDEX_URL = 'https://raw.githubusercontent.com/Bruk127/Geniusbot/main/digitalamhara/bot/channel_index.json';
const INDEX_TTL_MS = 30 * 1000;
let LAST_FETCH = 0;

async function fetchRepoJson(path, rawUrl) {
  const gh = process.env.GITHUB_DISPATCH_TOKEN;
  if (gh) {
    try {
      const api = `https://api.github.com/repos/${process.env.GITHUB_REPO || 'Bruk127/Geniusbot'}/contents/${path}?ref=main&t=${Date.now()}`;
      const r = await fetch(api, {
        headers: {
          authorization: `Bearer ${gh}`,
          accept: 'application/vnd.github+json',
          'user-agent': 'digitalamhara-cert-search',
        },
      });
      if (r.ok) {
        const j = await r.json();
        if (j && j.content) {
          return JSON.parse(Buffer.from(j.content.replace(/\n/g, ''), 'base64').toString('utf8'));
        }
      }
    } catch { /* fall back to raw */ }
  }
  try {
    const r = await fetch(`${rawUrl}?t=${Date.now()}`, { cache: 'no-store' });
    if (r.ok) return await r.json();
  } catch { /* offline */ }
  return null;
}

async function refreshIndex(force = false) {
  if (!force && Date.now() - LAST_FETCH < INDEX_TTL_MS) return;
  LAST_FETCH = Date.now();
  try {
    const j = await fetchRepoJson('digitalamhara/bot/channel_index.json', INDEX_URL);
    if (j && Array.isArray(j.entries) && j.entries.length) {
      INDEX_FILE = j;
      buildIndex();
    }
  } catch { /* offline: keep bundled index */ }
}

function poolMeta(pool) {
  return POOLS.find((p) => p.pool === pool) || null;
}

function certsFor(pool, number) {
  return BY_KEY.get(`${pool}:${number}`) || BY_NUMBER.get(String(number)) || [];
}

// ---------------------------------------------------------------- parse

function resolve(token) {
  const t = String(token).trim();
  if (!t) return [];

  const qualified = t.match(/^([A-Za-z][\w.-]*):(\d+)$/);
  if (qualified) {
    const hits = BY_KEY.get(`${slug(qualified[1])}:${qualified[2]}`);
    if (hits) return hits;
    return BY_NUMBER.get(qualified[2]) || [];
  }

  if (/^\d+$/.test(t)) return BY_NUMBER.get(t) || [];

  const digits = t.match(/(\d+)/);
  if (digits && BY_NUMBER.has(digits[1])) return BY_NUMBER.get(digits[1]);

  if (t.length >= 3) {
    const needle = t.toLowerCase();
    return ENTRIES.filter((e) => e.name.toLowerCase().includes(needle)).slice(0, 20);
  }
  return [];
}

function parseInput(text) {
  const raw = String(text || '')
    .split(/[\s,;]+/)
    .map((s) => s.trim().replace(/[.)\]]+$/, ''))
    .filter(Boolean)
    .slice(0, MAX_TOKENS);

  const seen = new Set();
  const out = [];
  for (const token of raw) {
    const k = token.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ raw: token, hits: resolve(token) });
  }
  return out;
}

// ---------------------------------------------------------------- views

function captionFor(e) {
  const line1 = `${e.number} ${e.label}`;
  const line3 = `Course ${e.course}: ${e.course_name}, ${e.date}, Code: ${e.code}`;
  return `${line1}\n${e.name}\n${line3}\n${line1}`;
}

function mainMenu(from) {
  const rows = [];
  for (const p of POOLS) {
    rows.push([{
      text: `${p.label} — ${p.numbers.length} numbers`,
      callback_data: `p|${p.pool}`,
    }]);
  }
  rows.push([
    { text: '📊 Stats', callback_data: 'stats' },
    { text: '⏳ Worker status', callback_data: 'status' },
  ]);
  const last = [{ text: '⌨️ Search by number', callback_data: 'type' }];
  if (isWorkUser(from)) last.push({ text: '🚀 Run a batch', callback_data: 'run' });
  rows.push(last);
  return {
    text:
      `*Certificate search*\n\n` +
      `${BY_NUMBER.size} numbers · ${ENTRIES.length} certificates\n\n` +
      `Tap a batch, then a number.`,
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: rows },
  };
}

function numberButton(pool, number, certs) {
  const label = certs.length > 1 ? `${number} ·${certs.length}` : `${number}`;
  return { text: label, callback_data: `n|${pool}|${number}|0` };
}

function gridRows(pool, numbers, page, back) {
  const pages = Math.max(1, Math.ceil(numbers.length / PER_PAGE));
  const p = Math.min(Math.max(0, page), pages - 1);
  const slice = numbers.slice(p * PER_PAGE, p * PER_PAGE + PER_PAGE);

  const rows = [];
  for (let i = 0; i < slice.length; i += 3) {
    rows.push(slice.slice(i, i + 3).map((n) => numberButton(pool, n, certsFor(pool, n))));
  }
  if (pages > 1) {
    const nav = [];
    if (p > 0) nav.push({ text: '◀️', callback_data: back(p - 1) });
    nav.push({ text: `${p + 1}/${pages}`, callback_data: 'noop' });
    if (p < pages - 1) nav.push({ text: '▶️', callback_data: back(p + 1) });
    rows.push(nav);
  }
  return { rows, page: p, pages };
}

function poolScreen(pool, page = 0) {
  const meta = poolMeta(pool);
  if (!meta) return mainMenu();

  // small pools go straight to the number grid
  if (meta.numbers.length <= GRID_THRESHOLD) {
    const g = gridRows(pool, meta.numbers, page, (p) => `p|${pool}|${p}`);
    return {
      text: `*${meta.label}* — ${meta.numbers.length} numbers, ${meta.entries} certificates`,
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [...g.rows, [{ text: '🏠 Menu', callback_data: 'menu' }]],
      },
    };
  }

  // large pools: pick a hundred-range first
  const buckets = new Map();
  for (const n of meta.numbers) {
    const lo = Math.floor(n / RANGE_STEP) * RANGE_STEP;
    if (!buckets.has(lo)) buckets.set(lo, 0);
    buckets.set(lo, buckets.get(lo) + 1);
  }
  const rows = [];
  let row = [];
  for (const lo of [...buckets.keys()].sort((a, b) => a - b)) {
    row.push({
      text: `${lo}–${lo + RANGE_STEP - 1} (${buckets.get(lo)})`,
      callback_data: `r|${pool}|${lo}`,
    });
    if (row.length === 2) { rows.push(row); row = []; }
  }
  if (row.length) rows.push(row);
  rows.push([{ text: '🏠 Menu', callback_data: 'menu' }]);

  return {
    text:
      `*${meta.label}* — ${meta.numbers.length} numbers, ${meta.entries} certificates\n\n` +
      `Pick a range.`,
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: rows },
  };
}

function rangeScreen(pool, lo, page = 0) {
  const meta = poolMeta(pool);
  if (!meta) return mainMenu();
  const numbers = meta.numbers.filter((n) => n >= lo && n < lo + RANGE_STEP);
  const g = gridRows(pool, numbers, page, (p) => `r|${pool}|${lo}|${p}`);
  return {
    text: `*${meta.label}* — ${lo}–${lo + RANGE_STEP - 1} (${numbers.length} numbers)`,
    parse_mode: 'Markdown',
    reply_markup: {
      inline_keyboard: [
        ...g.rows,
        [
          { text: '◀️ Ranges', callback_data: `p|${pool}` },
          { text: '🏠 Menu', callback_data: 'menu' },
        ],
      ],
    },
  };
}

function statsScreen() {
  const lines = ['*Library*', `${ENTRIES.length} certificates · ${BY_NUMBER.size} numbers`, ''];
  for (const p of POOLS) {
    const courses = [...new Set(
      [...BY_POOL.get(p.pool).values()].flat().map((e) => e.course),
    )].sort();
    lines.push(`${p.label}: ${p.entries} (courses ${courses.join(', ')})`);
  }
  return {
    text: lines.join('\n'),
    parse_mode: 'Markdown',
    reply_markup: {
      inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'menu' }]],
    },
  };
}

// ---------------------------------------------------------------- send

async function deliver(token, chatId, entry) {
  // No caption override: copyMessage keeps the channel's own caption, which is
  // already the canonical four lines. Rebuilding it here only risks drift.
  const sent = [];
  if (entry.photo) {
    await call(token, 'copyMessage', {
      chat_id: chatId,
      from_chat_id: CHANNEL,
      message_id: entry.photo,
    });
    sent.push(entry.photo);
    await sleep(GAP_MS);
  }
  if (entry.document) {
    await call(token, 'copyMessage', {
      chat_id: chatId,
      from_chat_id: CHANNEL,
      message_id: entry.document,
    });
    sent.push(entry.document);
    await sleep(GAP_MS);
  }
  return sent;
}

async function sendNumber(token, chatId, pool, number) {
  const hits = certsFor(pool, number);
  if (!hits.length) {
    await call(token, 'sendMessage', {
      chat_id: chatId,
      text: `Didn't get that for ${number}.`,
      reply_markup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'menu' }]] },
    });
    return { found: 0 };
  }
  let sent = 0;
  for (const e of hits) sent += (await deliver(token, chatId, e)).length;
  await call(token, 'sendMessage', {
    chat_id: chatId,
    text: `✅ ${number} ${hits[0].label} — ${hits.length} certificate${hits.length === 1 ? '' : 's'}`,
    reply_markup: {
      inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'menu' }]],
    },
  });
  return { found: hits.length, sent };
}

// ---------------------------------------------------------------- work auth

// Search is open to everyone. Work commands (/run, /pool) need a chat that
// logged in with WORK_PASSWORD. Sessions live in bot/auth.json in the repo so
// they survive Vercel cold starts instead of dying with a lambda instance.
const WORK_PASSWORD = process.env.WORK_PASSWORD || '';
const WORK_USERNAME = (process.env.WORK_USERNAME || 'nameofbless').replace(/^@/, '').toLowerCase();
const WORK_LOCKED = `🔒 Only @${WORK_USERNAME} can run batches.\nSearch is open to everyone.`;
const AUTH_FILE = 'digitalamhara/bot/auth.json';
const AUTH_RAW = `https://raw.githubusercontent.com/${process.env.GITHUB_REPO || 'Bruk127/Geniusbot'}/main/${AUTH_FILE}`;
const AUTH_API = `https://api.github.com/repos/${process.env.GITHUB_REPO || 'Bruk127/Geniusbot'}/contents/${AUTH_FILE}`;
const AUTH_TTL_MS = 15 * 1000;
let AUTH_STATE = null;
let AUTH_FETCHED = 0;

async function ghHeaders() {
  const gh = process.env.GITHUB_DISPATCH_TOKEN;
  const h = {
    accept: 'application/vnd.github+json',
    'user-agent': 'digitalamhara-cert-search',
  };
  if (gh) h.authorization = `Bearer ${gh}`;
  return h;
}

async function loadAuth(force = false) {
  if (!force && AUTH_STATE && Date.now() - AUTH_FETCHED < AUTH_TTL_MS) return AUTH_STATE;
  AUTH_FETCHED = Date.now();
  try {
    const j = await fetchRepoJson(AUTH_FILE, AUTH_RAW);
    if (j && j.chats && typeof j.chats === 'object') AUTH_STATE = j;
  } catch { /* keep last known state */ }
  if (!AUTH_STATE) AUTH_STATE = { chats: {} };
  return AUTH_STATE;
}

function isWorkUser(from) {
  const u = String(from?.username || '').replace(/^@/, '').toLowerCase();
  return Boolean(u) && u === WORK_USERNAME;
}

async function isAuthed(chatId) {
  if (!WORK_PASSWORD) return false;
  const a = await loadAuth();
  return Boolean(a.chats[String(chatId)]);
}

async function canWork(from, chatId) {
  if (!isWorkUser(from)) return false;
  return isAuthed(chatId);
}

async function setAuthed(chatId, on) {
  const a = await loadAuth(true);
  const chats = { ...(a.chats || {}) };
  if (on) chats[String(chatId)] = Math.floor(Date.now() / 1000);
  else delete chats[String(chatId)];
  const next = { ...a, chats };
  AUTH_STATE = next;
  AUTH_FETCHED = Date.now();
  const gh = process.env.GITHUB_DISPATCH_TOKEN;
  if (!gh) return;
  try {
    let sha;
    const get = await fetch(AUTH_API, { headers: await ghHeaders() });
    if (get.ok) sha = (await get.json()).sha;
    const body = {
      message: on ? `bot: login ${chatId}` : `bot: logout ${chatId}`,
      content: Buffer.from(JSON.stringify(next, null, 1) + '\n').toString('base64'),
      branch: 'main',
    };
    if (sha) body.sha = sha;
    await fetch(AUTH_API, {
      method: 'PUT',
      headers: { ...(await ghHeaders()), 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch { /* in-memory auth still active for this instance */ }
}

const LOCKED_TEXT =
  '🔒 Locked.\nSearch is free — tap a pool or send a number/name.\nTo run batches: `/login <password>`';

function expandCourseSpec(spec) {
  const out = new Set();
  for (const part of String(spec).split(',')) {
    const t = part.trim();
    if (!t) continue;
    const m = t.match(/^(\d+)\s*-\s*(\d+)$/);
    if (m) {
      let lo = Number(m[1]), hi = Number(m[2]);
      if (lo > hi) [lo, hi] = [hi, lo];
      for (let i = lo; i <= hi; i++) out.add(i);
    } else if (/^\d+$/.test(t)) {
      out.add(Number(t));
    } else {
      return spec;
    }
  }
  return [...out].sort().join(',') || spec;
}

// ---------------------------------------------------------------- dispatch

const GITHUB_REPO = process.env.GITHUB_REPO || 'Bruk127/Geniusbot';
const WORKFLOW = 'walk.yml';
// Second runner lane (own repo + own token) so two batches can run for real
// in parallel instead of queueing on one lane.
const GITHUB_REPO_2 = process.env.GITHUB_REPO_2 || '';
const GITHUB_TOKEN_2 = process.env.GITHUB_DISPATCH_TOKEN_2 || '';
const LANES = [
  { repo: GITHUB_REPO, token: process.env.GITHUB_DISPATCH_TOKEN },
  ...(GITHUB_REPO_2 && GITHUB_TOKEN_2 ? [{ repo: GITHUB_REPO_2, token: GITHUB_TOKEN_2 }] : []),
];

async function laneRuns(lane, limit = 15) {
  try {
    const r = await fetch(
      `https://api.github.com/repos/${lane.repo}/actions/workflows/${WORKFLOW}/runs?per_page=${limit}&t=${Date.now()}`,
      { headers: { authorization: `Bearer ${lane.token}`, accept: 'application/vnd.github+json', 'user-agent': 'digitalamhara-cert-search' } },
    );
    if (!r.ok) return [];
    const j = await r.json();
    return j.workflow_runs || [];
  } catch { return []; }
}

async function pickLane() {
  if (LANES.length === 1) return LANES[0];
  const scored = await Promise.all(LANES.map(async (lane) => {
    const runs = await laneRuns(lane);
    const busy = runs.filter((r) => r.status === 'in_progress' || ['queued', 'waiting', 'pending'].includes(r.status)).length;
    return { lane, busy };
  }));
  scored.sort((a, b) => a.busy - b.busy);
  return scored[0].lane;
}

async function dispatchWalk(inputs) {
  const lane = await pickLane();
  const res = await fetch(
    `https://api.github.com/repos/${lane.repo}/actions/workflows/${WORKFLOW}/dispatches`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${lane.token}`,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
        'user-agent': 'digitalamhara-cert-search',
      },
      body: JSON.stringify({ ref: 'main', inputs }),
    },
  );
  if (res.status !== 204) {
    const t = await res.text().catch(() => '');
    throw new Error(`GitHub dispatch ${res.status}: ${t.slice(0, 140)}`);
  }
}

async function fetchRuns(limit = 10) {
  const lists = await Promise.all(LANES.map((lane) => laneRuns(lane, limit)));
  if (lists.every((l) => !l.length) && !process.env.GITHUB_DISPATCH_TOKEN) return null;
  const merged = lists.flat().sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  return merged;
}

async function cancelRun(runId) {
  for (const lane of LANES) {
    if (!lane.token) continue;
    try {
      const r = await fetch(
        `https://api.github.com/repos/${lane.repo}/actions/runs/${encodeURIComponent(runId)}/cancel`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${lane.token}`,
            accept: 'application/vnd.github+json',
            'user-agent': 'digitalamhara-cert-search',
          },
        },
      );
      if (r.status === 202 || r.ok) return { ok: true };
      if (r.status !== 404 && r.status !== 403) {
        const t = await r.text().catch(() => '');
        return { ok: false, error: t.slice(0, 120) };
      }
      // 404/403: run lives on the other lane — keep trying
    } catch (e) {
      // network hiccup on this lane — try the next
    }
  }
  return { ok: false, error: 'run not found on any lane' };
}

function runTitle(run) {
  return String(run.display_title || 'batch').replace(/^walk:\s*/i, '');
}

function runMins(run) {
  const start = Date.parse(run.run_started_at || run.created_at || Date.now());
  const end = run.status === 'completed' ? Date.parse(run.updated_at || Date.now()) : Date.now();
  return Math.max(0, Math.round((end - start) / 60000));
}

function runIcon(run) {
  if (['queued', 'waiting', 'pending'].includes(run.status)) return '🕒';
  if (run.status !== 'completed') return '⏳';
  return run.conclusion === 'success' ? '✅' : run.conclusion === 'cancelled' ? '⏹' : '⚠️';
}

function runLine(run) {
  const icon = runIcon(run);
  const tag = ['queued', 'waiting', 'pending'].includes(run.status)
    ? 'waiting'
    : run.status !== 'completed' ? 'running' : run.conclusion;
  return `${icon} ${runTitle(run)} — ${tag} · ${runMins(run)}m`;
}

async function statusScreen() {
  const runs = await fetchRuns(10);
  if (!runs) return { text: 'Worker status unavailable.', reply_markup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'menu' }]] } };
  if (!runs.length) return { text: 'No batches yet.', reply_markup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'menu' }]] } };
  const active = runs.find((r) => r.status === 'in_progress');
  const queued = runs.find((r) => ['queued', 'waiting', 'pending'].includes(r.status));
  const lines = ['*Worker status*', ''];
  if (active) lines.push(`▶️ Now: ${runTitle(active)} — ${runMins(active)}m`);
  if (queued) lines.push(`🕒 Next: ${runTitle(queued)} — waiting`);
  if (!active && !queued) lines.push(`Last: ${runLine(runs[0])}`);
  lines.push('', 'Pick a batch to see details, or see all.\nBatch detail has ⏹ Cancel.');
  const rows = runs.slice(0, 6).map((r) => [{
    text: `${runIcon(r)} ${runTitle(r).slice(0, 28)}`,
    callback_data: `st|${r.id}`,
  }]);
  rows.push([{ text: '📋 See all batches', callback_data: 'st|all' }]);
  rows.push([{ text: '🏠 Menu', callback_data: 'menu' }]);
  return { text: lines.join('\n'), parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } };
}

async function statusAllScreen() {
  const runs = await fetchRuns(15);
  if (!runs || !runs.length) return { text: 'No batches yet.', reply_markup: { inline_keyboard: [[{ text: '◀️ Status', callback_data: 'status' }, { text: '🏠 Menu', callback_data: 'menu' }]] } };
  const lines = ['*All batches*', ''];
  for (const r of runs) lines.push(runLine(r));
  return {
    text: lines.join('\n'),
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: [[{ text: '◀️ Status', callback_data: 'status' }, { text: '🏠 Menu', callback_data: 'menu' }]] },
  };
}

async function statusDetail(runId) {
  for (const lane of LANES) {
    if (!lane.token) continue;
    try {
      const r = await fetch(
        `https://api.github.com/repos/${lane.repo}/actions/runs/${encodeURIComponent(runId)}?t=${Date.now()}`,
        { headers: { authorization: `Bearer ${lane.token}`, accept: 'application/vnd.github+json', 'user-agent': 'digitalamhara-cert-search' } },
      );
      if (r.ok) {
        const run = await r.json();
        run._laneToken = lane.token;
        return statusDetailBody(run);
      }
    } catch { /* try next lane */ }
  }
  return { text: 'That batch is not available.' };
}

async function statusDetailBody(run) {
  {
    const title = runTitle(run);
    const icon = runIcon(run);
    const mins = runMins(run);
    const lines = [`${icon} *${title}*`, ''];
    const state = ['queued', 'waiting', 'pending'].includes(run.status)
      ? 'Waiting in queue'
      : run.status !== 'completed' ? 'Running' : `Finished — ${run.conclusion}`;
    lines.push(`Status: ${state}`);
    lines.push(`Time: ${mins}m`);
    let stepLine = '';
    try {
      const jr = await fetch(`${run.jobs_url}?t=${Date.now()}`, { headers: { authorization: `Bearer ${run._laneToken}`, accept: 'application/vnd.github+json', 'user-agent': 'digitalamhara-cert-search' } });
      if (jr.ok) {
        const jj = await jr.json();
        const job = (jj.jobs || [])[0];
        if (job) {
          const steps = job.steps || [];
          const done = steps.filter((x) => x.status === 'completed').length;
          const live = steps.find((x) => x.status === 'in_progress');
          if (live) lines.push(`Now: ${live.name}`);
          stepLine = `Steps: ${done}/${steps.length}`;
          if (stepLine) lines.push(stepLine);
        }
      }
    } catch { /* keep detail summary */ }
    const active = run.status !== 'completed';
    const rows = [];
    if (active) rows.push([{ text: '⏹ Cancel this batch', callback_data: `cx|${run.id}` }]);
    rows.push([{ text: '◀️ Status', callback_data: 'status' }, { text: '🏠 Menu', callback_data: 'menu' }]);
    return {
      text: lines.join('\n'),
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: rows },
    };
  }
}

async function workerStatus() {
  const runs = await fetchRuns(5);
  if (!runs) return 'Worker status unavailable.';
  if (!runs.length) return 'No batches yet.';
  return runs.map(runLine).join('\n');
}

const RUN_DRAFT = new Map();

function runPoolsScreen() {
  const rows = [];
  const pools = POOLS.length ? POOLS.map((p) => p.pool) : ['nigus'];
  if (!pools.includes('nigus')) pools.unshift('nigus');
  for (let i = 0; i < pools.length; i += 2) {
    rows.push(pools.slice(i, i + 2).map((pool) => ({
      text: (poolMeta(pool)?.label || pool),
      callback_data: `rp|${pool}`,
    })));
  }
  rows.push([{ text: '🏠 Menu', callback_data: 'menu' }]);
  return {
    text: '*Run a batch*\n\nPick the account pool.',
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: rows },
  };
}

function runCoursesScreen(pool) {
  const label = poolMeta(pool)?.label || pool;
  return {
    text: `*Run a batch* — ${label}\n\nPick the course.`,
    parse_mode: 'Markdown',
    reply_markup: {
      inline_keyboard: [
        [{ text: '📘 Course 1', callback_data: 'rc|1' }, { text: '📗 Course 2', callback_data: 'rc|2' }],
        [{ text: '📙 Course 3', callback_data: 'rc|3' }, { text: '🎯 Course 1–3', callback_data: 'rc|1-3' }],
        [{ text: '◀️ Pool', callback_data: 'run' }, { text: '🏠 Menu', callback_data: 'menu' }],
      ],
    },
  };
}

async function startBatch(token, chatId, pool, courses, accounts) {
  // Queue awareness: one batch runs at a time, the rest line up behind it.
  const runs = await fetchRuns(15);
  const running = (runs || []).filter((r) => r.status === 'in_progress').length;
  const queued = (runs || []).filter((r) => ['queued', 'waiting', 'pending'].includes(r.status)).length;
  const lane = running ? queued + 2 : queued + 1; // this batch's position
  await dispatchWalk({ accounts, courses, default_pool: pool });
  const courseText = courses.split(',').join(', ');
  const shown = accounts.split(/[\s,]+/).filter(Boolean).join(', ');
  let queueNote = '\nCertificates post to the channel as they finish.';
  if (lane >= 3) {
    queueNote = `\n⚠️ ${lane - 1} batches are already ahead — this one starts after all of them.\nLarge queues run slow. Send fewer batches at once or run them locally.`;
  } else if (lane === 2) {
    queueNote = '\n🕒 1 batch is running — this one starts right after it.';
  }
  await call(token, 'sendMessage', {
    chat_id: chatId,
    text: `✅ Started\n\n*${shown}* · ${pool} · Course ${courseText}${queueNote}`,
    parse_mode: 'Markdown',
    reply_markup: {
      inline_keyboard: [
        [{ text: '⏳ Check status', callback_data: 'status' }, { text: '🚀 Run another', callback_data: 'run' }],
        [{ text: '🏠 Menu', callback_data: 'menu' }],
      ],
    },
  });
}

async function consumeDraftAccounts(token, message, chatId, text) {
  const draft = RUN_DRAFT.get(String(chatId));
  if (!draft) return false;
  let courses = draft.courses;
  let pool = draft.pool;
  const accts = [];
  for (const tok of text.split(/\s+/)) {
    if (!tok) continue;
    let m;
    if ((m = tok.match(/^(?:c|courses?)=([0-9,-]+)$/i))) courses = expandCourseSpec(m[1]);
    else if ((m = tok.match(/^(?:p|pool)=([A-Za-z][\w.-]*)$/i))) pool = m[1];
    else if (/^[A-Za-z][\w.-]*:\d+$/.test(tok) || /^\d+$/.test(tok) || /^[\d,]+$/.test(tok)) {
      for (const part of tok.split(',')) if (part) accts.push(part.includes(':') ? part : `${part}`);
    } else {
      return false;
    }
  }
  if (!accts.length) {
    await call(token, 'sendMessage', {
      chat_id: chatId,
      text: 'Send account numbers, like `175,1080` or `nigus:175 nigus:1080`.',
      parse_mode: 'Markdown',
    });
    return true;
  }
  const accounts = accts.map((a) => (a.includes(':') ? a : `${pool}:${a}`)).join(' ');
  RUN_DRAFT.delete(String(chatId));
  try {
    await startBatch(token, chatId, pool, courses, accounts);
    return true;
  } catch (e) {
    await call(token, 'sendMessage', { chat_id: chatId, text: 'Could not start that batch. Try again in a minute.' });
    return true;
  }
}

function parseRunArgs(text) {
  const body = text.replace(/^\/run(@\w+)?/i, '').trim();
  let courses = '1';
  let pool = 'nigus';
  const acct = [];
  for (const tok of body.split(/\s+/)) {
    if (!tok) continue;
    let m;
    if ((m = tok.match(/^(?:c|courses?)=([0-9,-]+)$/i))) courses = expandCourseSpec(m[1]);
    else if ((m = tok.match(/^(?:p|pool)=([A-Za-z][\w.-]*)$/i))) pool = m[1];
    else acct.push(tok);
  }
  return { accounts: acct.join(' '), courses: expandCourseSpec(courses), pool };
}

// ---------------------------------------------------------------- handlers

async function handleMessage(token, message) {
  const chatId = message.chat.id;
  const text = (message.text || '').trim();
  await refreshIndex();

  if (/^\/login(@\w+)?\b/i.test(text)) {
    if (!isWorkUser(message.from)) {
      await call(token, 'sendMessage', { chat_id: chatId, text: WORK_LOCKED });
      return { ok: false, login: 'not_allowed' };
    }
    const pw = text.replace(/^\/login(@\w+)?\s*/i, '').trim();
    if (!WORK_PASSWORD) {
      await call(token, 'sendMessage', { chat_id: chatId, text: 'Login is not set up yet.' });
      return { ok: false, login: 'unconfigured' };
    }
    if (!pw) {
      await call(token, 'sendMessage', {
        chat_id: chatId,
        text: 'Usage: `/login <password>`',
        parse_mode: 'Markdown',
      });
      return { ok: true, login: 'usage' };
    }
    if (pw !== WORK_PASSWORD) {
      await call(token, 'sendMessage', { chat_id: chatId, text: 'Wrong password.' });
      return { ok: false, login: 'wrong' };
    }
    await setAuthed(chatId, true);
    await call(token, 'sendMessage', {
      chat_id: chatId,
      text: '🔓 Unlocked.\nSend `/run 1338 c=1-3` to start.\nLock again: `/logout`',
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'menu' }]] },
    });
    return { ok: true, login: 'ok' };
  }

  if (/^\/logout(@\w+)?\b/i.test(text)) {
    if (!isWorkUser(message.from)) {
      await call(token, 'sendMessage', { chat_id: chatId, text: WORK_LOCKED });
      return { ok: false, logout: 'not_allowed' };
    }
    await setAuthed(chatId, false);
    await call(token, 'sendMessage', { chat_id: chatId, text: '🔒 Logged out.' });
    return { ok: true, logout: true };
  }

  if (/^\/run(@\w+)?\b/i.test(text)) {
    let runText = text;
    if (!isWorkUser(message.from)) {
      await call(token, 'sendMessage', { chat_id: chatId, text: WORK_LOCKED });
      return { ok: false, run: 'not_allowed' };
    }
    if (!(await isAuthed(chatId))) {
      const rest = text.replace(/^\/run(@\w+)?\s*/i, '').trim();
      const first = rest.split(/\s+/)[0] || '';
      if (WORK_PASSWORD && first === WORK_PASSWORD) {
        await setAuthed(chatId, true);
        runText = '/run ' + rest.slice(first.length).trim();
      } else {
        await call(token, 'sendMessage', { chat_id: chatId, parse_mode: 'Markdown', text: LOCKED_TEXT });
        return { ok: false, run: 'locked' };
      }
    }
    const { accounts, courses, pool } = parseRunArgs(runText);
    if (!accounts) {
      await call(token, 'sendMessage', {
        chat_id: chatId,
        text: 'Example: `/run nigus:1338,488 c=1-3`\n`c=` takes 1, 2, 3 or a range like `1-3` (runs 1, 2 and 3).',
        parse_mode: 'Markdown',
      });
      return { ok: true, run: 'usage' };
    }
    try {
      await startBatch(token, chatId, pool, courses, accounts);
      return { ok: true, run: 'dispatched', accounts, courses, pool };
    } catch (e) {
      await call(token, 'sendMessage', {
        chat_id: chatId,
        text: 'Could not start that batch. Try again in a minute.',
      });
      return { ok: false, error: String(e.message).slice(0, 200) };
    }
  }

  if (/^\/pool(@\w+)?\b/i.test(text)) {
    if (!isWorkUser(message.from)) {
      await call(token, 'sendMessage', { chat_id: chatId, text: WORK_LOCKED });
      return { ok: false, pool: 'not_allowed' };
    }
    if (!(await isAuthed(chatId))) {
      await call(token, 'sendMessage', { chat_id: chatId, parse_mode: 'Markdown', text: LOCKED_TEXT });
      return { ok: false, pool: 'locked' };
    }
    const m = text.match(/^\/pool(@\w+)?\s+([A-Za-z][\w.-]*)\s+(\S+\{n\}\S*@\S+)/i);
    if (!m) {
      await call(token, 'sendMessage', {
        chat_id: chatId,
        text: 'Usage: `/pool habib habib_sec{n}_@gmail.com`',
        parse_mode: 'Markdown',
      });
      return { ok: true, pool: 'usage' };
    }
    try {
      await dispatchWalk({ pool_name: m[2], pool_template: m[3], accounts: '', courses: '1' });
      await call(token, 'sendMessage', {
        chat_id: chatId,
        text: `✅ Pool \`${m[2]}\` saved.\nNow send \`/run ${m[2]}:634 c=1\``,
        parse_mode: 'Markdown',
      });
      return { ok: true, pool: m[2] };
    } catch (e) {
      await call(token, 'sendMessage', { chat_id: chatId, text: 'Could not save that pool. Try again in a minute.' });
      return { ok: false, error: String(e.message).slice(0, 200) };
    }
  }

  if (/^\/cancel(@\w+)?$/i.test(text)) {
    if (RUN_DRAFT.has(String(chatId))) {
      RUN_DRAFT.delete(String(chatId));
      await call(token, 'sendMessage', { chat_id: chatId, text: 'Draft cancelled.', reply_markup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'menu' }]] } });
      return { ok: true, cancel: 'draft' };
    }
    const view = await statusScreen();
    await call(token, 'sendMessage', {
      chat_id: chatId,
      text: view.text + '\n\nPick a batch, then tap ⏹ Cancel this batch.',
      parse_mode: view.parse_mode,
      reply_markup: view.reply_markup,
    });
    return { ok: true, cancel: 'picker' };
  }
  if (!text || /^\/(start|menu)(@\w+)?$/i.test(text)) {
    RUN_DRAFT.delete(String(chatId));
    await call(token, 'sendMessage', { chat_id: chatId, ...mainMenu(message.from) });
    return { ok: true, menu: true };
  }
  if (/^\/stats(@\w+)?$/i.test(text)) {
    await call(token, 'sendMessage', { chat_id: chatId, ...statsScreen() });
    return { ok: true, stats: true };
  }
  if (/^\/status(@\w+)?$/i.test(text)) {
    const view = await statusScreen();
    await call(token, 'sendMessage', { chat_id: chatId, ...view });
    return { ok: true, status: true };
  }

  if (!text.startsWith('/') && RUN_DRAFT.has(String(chatId))) {
    const consumed = await consumeDraftAccounts(token, message, chatId, text);
    if (consumed) return { ok: true, run: 'draft_accounts' };
  }

  const parsed = parseInput(text);
  if (!parsed.length) {
    await call(token, 'sendMessage', { chat_id: chatId, ...mainMenu() });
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
      reply_markup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'menu' }]] },
    });
  }

  return { ok: true, searched: parsed.length, found: found.length, missing: missing.length };
}

async function handleCallback(token, cq) {
  const data = cq.data || '';
  const chatId = cq.message?.chat?.id;
  const msgId = cq.message?.message_id;
  const from = cq.from;
  await refreshIndex();

  const ack = async (extra = {}) => {
    try { await call(token, 'answerCallbackQuery', { callback_query_id: cq.id, ...extra }); }
    catch { /* expired query id — irrelevant to the delivery */ }
  };

  const edit = async (view) => {
    try {
      await call(token, 'editMessageText', { chat_id: chatId, message_id: msgId, ...view });
    } catch {
      try { await call(token, 'sendMessage', { chat_id: chatId, ...view }); } catch {}
    }
  };

  if (data === 'noop') { await ack(); return { ok: true }; }
  if (data === 'menu') { RUN_DRAFT.delete(String(chatId)); await edit(mainMenu(from)); await ack(); return { ok: true, menu: true }; }
  if (data === 'stats') {
    await edit(statsScreen());
    await ack();
    return { ok: true, stats: true };
  }
  if (data === 'status') {
    await ack();
    await edit(await statusScreen());
    return { ok: true, status: true };
  }
  if (data === 'run') {
    await ack();
    if (!isWorkUser(from)) {
      await call(token, 'sendMessage', { chat_id: chatId, text: WORK_LOCKED });
      return { ok: false, run: 'not_allowed' };
    }
    if (!(await isAuthed(chatId))) {
      await call(token, 'sendMessage', {
        chat_id: chatId,
        parse_mode: 'Markdown',
        text: LOCKED_TEXT,
      });
      return { ok: false, run: 'locked' };
    }
    await edit(runPoolsScreen());
    return { ok: true, run: 'pools' };
  }
  if (data === 'type') {
    await ack();
    await call(token, 'sendMessage', {
      chat_id: chatId,
      text: 'Send numbers, or part of a name:\n`574, 1251, catholik:564, Abdu`',
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'menu' }]] },
    });
    return { ok: true, type: true };
  }

  const parts = data.split('|');

  if (parts[0] === 'rp') {
    await ack();
    if (!isWorkUser(from)) {
      await call(token, 'sendMessage', { chat_id: chatId, text: WORK_LOCKED });
      return { ok: false, run: 'not_allowed' };
    }
    if (!(await isAuthed(chatId))) {
      await call(token, 'sendMessage', { chat_id: chatId, parse_mode: 'Markdown', text: LOCKED_TEXT });
      return { ok: false, run: 'locked' };
    }
    const pool = parts[1] || 'nigus';
    RUN_DRAFT.set(String(chatId), { pool, courses: '1' });
    await edit(runCoursesScreen(pool));
    return { ok: true, run: 'courses', pool };
  }
  if (parts[0] === 'rc') {
    await ack();
    if (!isWorkUser(from)) {
      await call(token, 'sendMessage', { chat_id: chatId, text: WORK_LOCKED });
      return { ok: false, run: 'not_allowed' };
    }
    if (!(await isAuthed(chatId))) {
      await call(token, 'sendMessage', { chat_id: chatId, parse_mode: 'Markdown', text: LOCKED_TEXT });
      return { ok: false, run: 'locked' };
    }
    const courses = expandCourseSpec(parts[1] || '1');
    const draft = RUN_DRAFT.get(String(chatId)) || { pool: 'nigus' };
    RUN_DRAFT.set(String(chatId), { pool: draft.pool, courses });
    await edit({
      text: `*Run a batch*\n\nPool: *${poolMeta(draft.pool)?.label || draft.pool}*\nCourse: *${courses.split(',').join(', ')}*\n\nSend the account numbers now (e.g. \`175,1080\`).`,
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [
          [{ text: '◀️ Course', callback_data: `rp|${draft.pool}` }, { text: '🏠 Menu', callback_data: 'menu' }],
        ],
      },
    });
    return { ok: true, run: 'await_accounts', courses, pool: draft.pool };
  }
  if (parts[0] === 'cx' || parts[0] === 'cy') {
    await ack();
    if (!isWorkUser(from)) {
      await call(token, 'sendMessage', { chat_id: chatId, text: WORK_LOCKED });
      return { ok: false, cancel: 'not_allowed' };
    }
    if (!(await isAuthed(chatId))) {
      await call(token, 'sendMessage', { chat_id: chatId, parse_mode: 'Markdown', text: LOCKED_TEXT });
      return { ok: false, cancel: 'locked' };
    }
    const runId = parts[1];
    if (!runId) { await edit(await statusScreen()); return { ok: true, cancel: 'no_run' }; }
    if (parts[0] === 'cx') {
      await edit({
        text: `⏹ *Cancel this batch?*\n\nBatch: \`${runId}\`\nThis stops the batch now. Certificates already posted stay in the channel.`,
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [
            [{ text: '✅ Yes, cancel it', callback_data: `cy|${runId}` }],
            [{ text: '◀️ No, keep it', callback_data: `st|${runId}` }],
          ],
        },
      });
      return { ok: true, cancel: 'confirm', run: runId };
    }
    const res = await cancelRun(runId);
    if (!res.ok) {
      await edit({
        text: `Could not cancel that batch.${res.error ? `\n${res.error}` : ''}`,
        reply_markup: { inline_keyboard: [[{ text: '◀️ Status', callback_data: 'status' }, { text: '🏠 Menu', callback_data: 'menu' }]] },
      });
      return { ok: false, cancel: 'failed', error: res.error };
    }
    await edit({
      text: '⏹ Cancel sent. The batch stops now.\nCertificates already posted stay in the channel.',
      reply_markup: { inline_keyboard: [[{ text: '⏳ Status', callback_data: 'status' }, { text: '🏠 Menu', callback_data: 'menu' }]] },
    });
    return { ok: true, cancel: 'sent', run: runId };
  }
  if (parts[0] === 'st') {
    await ack();
    if (parts[1] === 'all') {
      await edit(await statusAllScreen());
      return { ok: true, status: 'all' };
    }
    if (parts[1]) {
      await edit(await statusDetail(parts[1]));
      return { ok: true, status: 'detail', run: parts[1] };
    }
    await edit(await statusScreen());
    return { ok: true, status: true };
  }

  if (parts[0] === 'p') {
    const [, pool, page] = parts;
    await edit(poolScreen(pool, Number(page) || 0));
    await ack();
    return { ok: true, pool };
  }
  if (parts[0] === 'r') {
    const [, pool, lo, page] = parts;
    await edit(rangeScreen(pool, Number(lo) || 0, Number(page) || 0));
    await ack();
    return { ok: true, range: `${pool}:${lo}` };
  }
  if (parts[0] === 'n') {
    const [, pool, number] = parts;
    await ack({ text: `Sending ${number}…` });
    const r = await sendNumber(token, chatId, pool, number);
    return { ok: true, number, ...r };
  }

  await ack();
  return { ok: true, unknown: data };
}

function normalise(message) {
  // Keep bot commands intact (/run, /pool, /login, /logout, /menu, /stats);
  // stripping the slash here made every work command look like search text.
  return { ...message, text: (message.text || '').trim() };
}

module.exports = {
  handleMessage, handleCallback, normalise,
  parseInput, resolve, captionFor, call,
  CHANNEL, MAX_TOKENS, pools: () => POOLS, entries: () => ENTRIES,
};
