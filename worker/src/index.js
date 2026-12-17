const FREE = '__FREE__';
const MIN_FOR_SIZE = { 3: 9, 4: 16, 5: 24 };
const MAX_QUOTE_LEN = 120;
const MAX_NAME_LEN = 24;

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    try {
      const res = await route(request, env);
      for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
      return res;
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) console.error(err);
      return json({ error: status === 500 ? 'Er ging iets mis op de server' : err.message }, status, cors);
    }
  },
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim());
  const ok = allowed.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  return {
    'Access-Control-Allow-Origin': ok ? origin : allowed[0] || '',
    'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,X-Password',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}

// Lenient on case and spaces on purpose: friends type this on a phone keyboard.
function passwordOk(given, env) {
  const norm = (s) => String(s || '').trim().toLowerCase();
  const a = norm(given);
  const b = norm(env.PASSWORD);
  if (!b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function body(request) {
  try {
    return await request.json();
  } catch {
    throw new HttpError(400, 'Ongeldige invoer');
  }
}

async function route(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '');
  const method = request.method;
  const db = env.DB;

  if (path === '' || path === '/api/health') return json({ ok: true });

  if (path === '/api/login' && method === 'POST') {
    const { password } = await body(request);
    if (!passwordOk(password, env)) throw new HttpError(401, 'Verkeerd wachtwoord');
    return json({ ok: true });
  }

  if (!passwordOk(request.headers.get('X-Password'), env)) throw new HttpError(401, 'Verkeerd wachtwoord');

  if (path === '/api/quotes' && method === 'GET') {
    const { results } = await db.prepare('SELECT id, text, created_at FROM quotes ORDER BY created_at DESC, id DESC').all();
    return json({ quotes: results });
  }

  if (path === '/api/quotes' && method === 'POST') {
    const data = await body(request);
    const texts = (Array.isArray(data.texts) ? data.texts : [data.text])
      .map((t) => String(t || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    if (!texts.length) throw new HttpError(400, 'Typ eerst een uitspraak');
    const tooLong = texts.find((t) => t.length > MAX_QUOTE_LEN);
    if (tooLong) throw new HttpError(400, `Maximaal ${MAX_QUOTE_LEN} tekens per uitspraak`);
    const now = Date.now();
    const stmt = db.prepare('INSERT OR IGNORE INTO quotes (text, created_at) VALUES (?, ?)');
    const res = await db.batch(texts.map((t) => stmt.bind(t, now)));
    const added = res.reduce((n, r) => n + (r.meta.changes || 0), 0);
    return json({ added, skipped: texts.length - added });
  }

  const quoteMatch = path.match(/^\/api\/quotes\/(\d+)$/);
  if (quoteMatch && method === 'DELETE') {
    await db.prepare('DELETE FROM quotes WHERE id = ?').bind(Number(quoteMatch[1])).run();
    return json({ ok: true });
  }

  if (path === '/api/state' && method === 'GET') {
    return json(await state(db, url.searchParams.get('player')));
  }

  if (path === '/api/night' && method === 'POST') {
    const { size, mode } = await body(request);
    const winMode = mode === 'full' ? 'full' : 'line';
    const { count } = await db.prepare('SELECT COUNT(*) AS count FROM quotes').first();
    const wanted = [5, 4, 3].includes(Number(size)) ? Number(size) : [5, 4, 3].find((s) => count >= MIN_FOR_SIZE[s]);
    if (!wanted || count < MIN_FOR_SIZE[wanted]) {
      const need = MIN_FOR_SIZE[wanted || 3];
      throw new HttpError(400, `Voor deze kaart zijn minstens ${need} uitspraken nodig (nu ${count})`);
    }
    await db.batch([
      db.prepare('UPDATE nights SET active = 0 WHERE active = 1'),
      db.prepare('INSERT INTO nights (size, mode, active, created_at) VALUES (?, ?, 1, ?)').bind(wanted, winMode, Date.now()),
    ]);
    return json(await state(db, null));
  }

  if (path === '/api/join' && method === 'POST') {
    const data = await body(request);
    const name = String(data.name || '').replace(/\s+/g, ' ').trim();
    if (!name) throw new HttpError(400, 'Vul je naam in');
    if (name.length > MAX_NAME_LEN) throw new HttpError(400, `Maximaal ${MAX_NAME_LEN} tekens`);
    const night = await activeNight(db);
    if (!night) throw new HttpError(409, 'Er is nog geen avond gestart');

    const key = name.toLowerCase();
    let player = await db.prepare('SELECT id FROM players WHERE night_id = ? AND name_key = ?').bind(night.id, key).first();
    if (!player) {
      const { results } = await db.prepare('SELECT text FROM quotes').all();
      const cells = night.size * night.size;
      const free = night.size === 5;
      const need = free ? cells - 1 : cells;
      if (results.length < need) throw new HttpError(400, `Te weinig uitspraken voor deze kaart (${results.length}/${need})`);
      const picks = shuffle(results.map((r) => r.text)).slice(0, need);
      if (free) picks.splice(Math.floor(cells / 2), 0, FREE);
      const marks = picks.map((t) => (t === FREE ? 1 : 0));
      const id = crypto.randomUUID();
      await db
        .prepare('INSERT OR IGNORE INTO players (id, night_id, name, name_key, card, marks, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(id, night.id, name, key, JSON.stringify(picks), JSON.stringify(marks), Date.now())
        .run();
      player = await db.prepare('SELECT id FROM players WHERE night_id = ? AND name_key = ?').bind(night.id, key).first();
    }
    return json(await state(db, player.id));
  }

  const playerMatch = path.match(/^\/api\/players\/([\w-]+)$/);
  if (playerMatch && method === 'DELETE') {
    await db.prepare('DELETE FROM players WHERE id = ?').bind(playerMatch[1]).run();
    return json(await state(db, url.searchParams.get('player')));
  }

  const markMatch = path.match(/^\/api\/players\/([\w-]+)\/mark$/);
  if (markMatch && method === 'POST') {
    const { index, marked } = await body(request);
    const row = await db.prepare('SELECT p.card, p.night_id, n.active FROM players p JOIN nights n ON n.id = p.night_id WHERE p.id = ?').bind(markMatch[1]).first();
    if (!row) throw new HttpError(404, 'Kaart niet gevonden');
    if (!row.active) throw new HttpError(409, 'Deze avond is afgelopen');
    const card = JSON.parse(row.card);
    const i = Number(index);
    if (!Number.isInteger(i) || i < 0 || i >= card.length || card[i] === FREE) throw new HttpError(400, 'Ongeldig vakje');
    await db
      // D1 binds JS numbers as REAL, so both values are cast to keep the path "$[3]" and not "$[3.0]".
      .prepare(`UPDATE players SET marks = json_set(marks, '$[' || CAST(? AS INTEGER) || ']', CAST(? AS INTEGER)) WHERE id = ?`)
      .bind(i, marked ? Date.now() : 0, markMatch[1])
      .run();
    return json(await state(db, markMatch[1]));
  }

  throw new HttpError(404, 'Niet gevonden');
}

async function activeNight(db) {
  return db.prepare('SELECT id, size, mode, created_at FROM nights WHERE active = 1 ORDER BY id DESC LIMIT 1').first();
}

async function state(db, playerId) {
  const [night, quoteCount] = await Promise.all([
    activeNight(db),
    db.prepare('SELECT COUNT(*) AS count FROM quotes').first('count'),
  ]);
  if (!night) return { night: null, quoteCount, players: [], feed: [], me: null };

  const { results } = await db.prepare('SELECT id, name, card, marks, created_at FROM players WHERE night_id = ?').bind(night.id).all();
  const feed = [];
  let me = null;

  const players = results.map((p) => {
    const card = JSON.parse(p.card);
    const marks = JSON.parse(p.marks);
    const stats = score(card, marks, night.size, night.mode);
    card.forEach((text, i) => {
      if (text !== FREE && marks[i]) feed.push({ name: p.name, text, at: marks[i] });
    });
    if (p.id === playerId) me = { id: p.id, name: p.name, card, marks: marks.map(Boolean), ...stats };
    const { winningCells, ...summary } = stats;
    return { id: p.id, name: p.name, ...summary, joinedAt: p.created_at };
  });

  // Whoever got there first ranks higher among equals: the first line in line mode, the last square in full mode.
  const doneAt = (p) => (night.mode === 'full' ? p.fullAt : p.firstBingoAt) || Infinity;
  players.sort((a, b) =>
    night.mode === 'full'
      ? b.full - a.full || b.marked - a.marked || doneAt(a) - doneAt(b) || a.joinedAt - b.joinedAt
      : b.full - a.full || b.lines - a.lines || b.marked - a.marked || doneAt(a) - doneAt(b) || a.joinedAt - b.joinedAt,
  );
  feed.sort((a, b) => b.at - a.at);

  return { night, quoteCount, players, feed: feed.slice(0, 8), me };
}

function score(card, marks, size, mode) {
  const on = (r, c) => Boolean(marks[r * size + c]);
  const lines = [];
  for (let r = 0; r < size; r++) lines.push([...Array(size)].map((_, c) => [r, c]));
  for (let c = 0; c < size; c++) lines.push([...Array(size)].map((_, r) => [r, c]));
  lines.push([...Array(size)].map((_, i) => [i, i]));
  lines.push([...Array(size)].map((_, i) => [i, size - 1 - i]));

  const done = lines.filter((l) => l.every(([r, c]) => on(r, c)));
  // A line's completion time is when its last cell was marked; the earliest such time is the first bingo.
  const firstBingoAt = done.length
    ? Math.min(...done.map((l) => Math.max(...l.map(([r, c]) => (card[r * size + c] === FREE ? 0 : marks[r * size + c])))))
    : null;
  const playable = card.filter((t) => t !== FREE).length;
  const marked = card.filter((t, i) => t !== FREE && marks[i]).length;
  const full = marked === playable;
  const fullAt = full ? Math.max(...card.map((t, i) => (t === FREE ? 0 : marks[i]))) : null;
  const winningCells =
    mode === 'full'
      ? (full ? card.map((_, i) => i) : [])
      : [...new Set(done.flat().map(([r, c]) => r * size + c))];

  return { marked, total: playable, lines: done.length, full: full ? 1 : 0, firstBingoAt, fullAt, winningCells };
}

function shuffle(arr) {
  const a = arr.slice();
  const rnd = new Uint32Array(a.length);
  crypto.getRandomValues(rnd);
  for (let i = a.length - 1; i > 0; i--) {
    const j = rnd[i] % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
