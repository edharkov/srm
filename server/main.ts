import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { applyActions, pickCard, type GameEvent, type Player } from '../shared/rules.js';
import { demoPlayers, seedEvents } from './seed.ts';
import { Conflict, openStore } from './store.ts';
import { BadRequest, imageType, parseEventPatch, parseProfile, parseSync } from './validate.ts';

const env = process.env;
const production = env.NODE_ENV === 'production';
if (production && (!env.ADMIN_PASSWORD || !env.TOKEN_SECRET)) throw new Error('Set ADMIN_PASSWORD and TOKEN_SECRET');
const adminPassword = env.ADMIN_PASSWORD || 'admin', secret = env.TOKEN_SECRET || 'dev-only';
const demo = env.DEMO === '1';
// Sites allowed to call this API from a browser: the GitHub Pages address, comma-separated if several.
const uiOrigins = (env.UI_ORIGIN || 'http://localhost:8081').split(',').map(s => s.trim().replace(/\/$/, ''));
// How often a browser sends its queue: while in an event, and otherwise. Raise these to shed load.
const flush = { active: Number(env.FLUSH_ACTIVE_MS || 2000), idle: Number(env.FLUSH_IDLE_MS || 10000) };

const store = await openStore(env.REDIS_URL || 'redis://localhost:6379');
await store.addMissingEvents(seedEvents);
if (demo) for (const p of demoPlayers) await store.savePlayer(p, '0');

// ---- Event catalogue: held in memory on every server, kept fresh over pub/sub ----
let rev = 0, events: GameEvent[] = [];
const streams = new Map<string, Set<ServerResponse>>();
let online = 0;

function send(res: ServerResponse, type: string, data: unknown) {
  if (res.writableLength > 65536) return void res.destroy(); // Too slow; it will reconnect.
  res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
}
function broadcast(type: string, data: unknown) {
  for (const set of streams.values()) for (const res of set) send(res, type, data);
}
async function reload() {
  const fresh = await store.events();
  if (fresh.rev === rev) return;
  ({ rev, events } = fresh);
  broadcast('rev', { rev });
}
await store.subscribe(m => {
  if (m.t === 'player') { for (const res of streams.get(m.id) ?? []) send(res, 'player', {}); return; }
  if (m.rev <= rev) return;
  if (m.rev !== rev + 1) return void reload().catch(logError);
  rev = m.rev;
  events = [...events.filter(e => e.id !== m.event.id), m.event];
  broadcast('event', { rev, event: m.event });
});
await reload();
// Pub/sub does not redeliver, so a missed message is repaired here.
setInterval(() => store.rev().then(r => { if (r !== rev) return reload(); }).catch(logError), 3000).unref();
setInterval(() => { for (const set of streams.values()) for (const res of set) res.write(':\n\n'); }, 20000).unref();

// ---- HTTP helpers ----
const file = (path: string, type: string) => ({ body: readFileSync(new URL('../' + path, import.meta.url)), type });
const placeholders: Record<string, ReturnType<typeof file>> = {
  '/art/night-watch.svg': file('server/art/night-watch.svg', 'image/svg+xml'),
  '/art/sunken-treasure.svg': file('server/art/sunken-treasure.svg', 'image/svg+xml'),
};

function reply(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}
function replyFile(res: ServerResponse, f: { body: Buffer; type: string }, cache = 'no-cache') {
  res.writeHead(200, { 'content-type': f.type, 'cache-control': cache, 'x-content-type-options': 'nosniff' });
  res.end(f.body);
}
async function readBody(req: IncomingMessage, limit: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new BadRequest('Too large');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}
async function readJson(req: IncomingMessage): Promise<unknown> {
  const raw = await readBody(req, 65536);
  try { return JSON.parse(raw.toString()); } catch { throw new BadRequest('Invalid JSON'); }
}
const logError = (e: unknown) => console.error(e);
const same = (a: string, b: string) => {
  const h = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(h(a), h(b));
};
const sign = (id: string) => id + '.' + createHmac('sha256', secret).update(id).digest('base64url');
function playerId(req: IncomingMessage) {
  const token = (req.headers.authorization ?? '').replace(/^Bearer /, ''), id = token.split('.')[0]!;
  return id && same(token, sign(id)) ? id : null;
}

// ---- Player API ----
async function session(req: IncomingMessage, res: ServerResponse) {
  const body = await readJson(req) as { demo?: unknown; profile?: unknown } | null;
  let id = playerId(req);
  if (body?.demo !== undefined) {
    id = demo ? demoPlayers.find(p => p.id === body.demo)?.id ?? null : null;
    if (!id) return reply(res, 404, { error: 'No such demo pilot' });
  }
  id ??= randomUUID();
  const player = await store.updatePlayer(id, p => p
    ?? { id, name: 'Pilot ' + id.slice(0, 4), gen: 1, ...parseProfile(body?.profile), parts: {}, seen: {} });
  reply(res, 200, { token: sign(id), player, rev, flush });
}
async function sync(req: IncomingMessage, res: ServerResponse) {
  const id = playerId(req);
  if (!id) return reply(res, 401, { error: 'Unknown player' });
  const { session, gen, actions } = parseSync(await readJson(req));
  let log: ReturnType<typeof applyActions>['log'] = [];
  const player = await store.updatePlayer(id, (p: Player | null) => {
    log = [];
    // Actions queued before a demo reset belong to the old pilot: drop them.
    if (!p || p.gen !== gen || !actions.some(a => a.s > (p.seen[session]?.[0] ?? 0))) return p;
    const result = applyActions(p, session, actions, events, Date.now());
    log = result.log;
    return result.player;
  });
  if (!player) return reply(res, 401, { error: 'Unknown player' });
  if (log.length) store.count(log).catch(logError);
  reply(res, 200, { player, rev, flush });
}
function stream(req: IncomingMessage, res: ServerResponse, id: string) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
  // Random retry delay, so a restarted server is not hit by everyone at once.
  res.write(`retry: ${1000 + Math.floor(Math.random() * 2000)}\n\n`);
  send(res, 'rev', { rev });
  const set = streams.get(id) ?? new Set();
  streams.set(id, set.add(res));
  online++;
  res.on('close', () => {
    online--;
    set.delete(res);
    if (!set.size && streams.get(id) === set) streams.delete(id);
  });
}

// ---- Management API ----
async function admin(req: IncomingMessage, res: ServerResponse, path: string) {
  const password = Buffer.from((req.headers.authorization ?? '').replace(/^Basic /, ''), 'base64').toString().replace(/^[^:]*:/, '');
  // No www-authenticate header: the page has its own form, and a browser that never
  // stores the password cannot be tricked into sending it from another site.
  if (!same(password, adminPassword)) return reply(res, 401, { error: 'Wrong password' });
  if (path === '/api/admin/state' && req.method === 'GET') {
    const pilots = demo ? await Promise.all(demoPlayers.map(async d => (await store.loadPlayer(d.id)).player)) : [];
    return reply(res, 200, {
      rev, online, events, stats: await store.stats(),
      pilots: pilots.filter(p => p !== null).map(p => ({ ...p, seen: undefined, card: pickCard(p, events) })),
    });
  }
  const eventId = path.match(/^\/api\/admin\/events\/([a-z0-9-]+)(\/art)?$/);
  if (eventId) {
    let patch: Partial<GameEvent>;
    if (eventId[2] && req.method === 'PUT') {
      const image = await readBody(req, 4 * 1024 * 1024);
      const name = createHash('sha256').update(image).digest('hex').slice(0, 32) + '.' + imageType(image);
      await store.putArt(name, image);
      patch = { art: '/art/' + name };
    } else if (!eventId[2] && req.method === 'PATCH') patch = parseEventPatch(await readJson(req));
    else return reply(res, 405, { error: 'Method not allowed' });
    const saved = await store.updateEvent(eventId[1]!, e => ({ ...e, ...patch, v: e.v + 1 }));
    if (!saved) return reply(res, 404, { error: 'No such event' });
    await store.publish({ t: 'event', ...saved });
    return reply(res, 200, saved);
  }
  if (path === '/api/admin/reset-demo' && req.method === 'POST' && demo) {
    for (const d of demoPlayers) {
      await store.updatePlayer(d.id, p => ({ ...d, gen: (p?.gen ?? 0) + 1 }));
      await store.publish({ t: 'player', id: d.id });
    }
    return reply(res, 200, {});
  }
  reply(res, 404, { error: 'Not found' });
}

/** Let the UI, which lives on another site, read the answers. */
function allowUi(req: IncomingMessage, res: ServerResponse) {
  res.setHeader('vary', 'origin');
  const origin = req.headers.origin;
  if (!origin || !uiOrigins.includes(origin)) return;
  res.setHeader('access-control-allow-origin', origin);
  if (req.method !== 'OPTIONS') return;
  res.setHeader('access-control-allow-methods', 'GET, POST, PUT, PATCH');
  res.setHeader('access-control-allow-headers', 'authorization, content-type');
  res.setHeader('access-control-max-age', '7200'); // Asked once per session, not once per request.
}

async function route(req: IncomingMessage, res: ServerResponse) {
  allowUi(req, res);
  if (req.method === 'OPTIONS') return void res.writeHead(204).end();
  const url = new URL(req.url ?? '/', 'http://x'), path = url.pathname;
  if (path.startsWith('/api/admin/')) return admin(req, res, path);
  if (req.method === 'POST' && path === '/api/session') return session(req, res);
  if (req.method === 'POST' && path === '/api/sync') return sync(req, res);
  if (req.method !== 'GET') return reply(res, 405, { error: 'Method not allowed' });
  if (path === '/api/stream') return stream(req, res, url.searchParams.get('player') ?? '');
  if (path === '/api/events') {
    // A numbered catalogue never changes, so a CDN can answer for it.
    const current = url.searchParams.get('rev') === String(rev);
    return reply(res, 200, { rev, events }, current ? { 'cache-control': 'public, max-age=3600' } : {});
  }
  if (path === '/healthz') { await store.ping(); return reply(res, 200, { ok: true }); }
  if (placeholders[path]) return replyFile(res, placeholders[path]);
  const art = path.match(/^\/art\/([0-9a-f]{32}\.(png|jpg|webp))$/);
  const body = art && await store.getArt(art[1]!);
  if (art && body) return replyFile(res, { body, type: 'image/' + art[2]!.replace('jpg', 'jpeg') }, 'public, max-age=31536000, immutable');
  reply(res, 404, { error: 'Not found' });
}

const server = createServer((req, res) => {
  route(req, res).catch(e => {
    const status = e instanceof BadRequest ? 400 : e instanceof Conflict ? 409 : 503;
    if (status === 503) logError(e);
    if (res.headersSent) return void res.destroy();
    reply(res, status, { error: status === 503 ? 'Temporarily unavailable' : e.message }, status === 400 ? { connection: 'close' } : {});
  });
});
server.listen(Number(env.PORT || 3000), () => console.log(`Sunset Raid on port ${env.PORT || 3000}${production ? '' : ' (development passwords)'}`));

process.on('SIGTERM', () => {
  server.close(() => { store.close(); process.exit(0); });
  for (const set of streams.values()) for (const res of set) res.end();
  setTimeout(() => process.exit(0), 5000).unref();
});
