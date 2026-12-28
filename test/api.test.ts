// Two real servers sharing one Redis, as in docker compose. Uses database 15 by default.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { after, before, test } from 'node:test';

const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379/15';
const A = 'http://127.0.0.1:3101', B = 'http://127.0.0.1:3102';
const servers: ChildProcess[] = [];
async function start(port: number) {
  const child = spawn(process.execPath, ['server/main.ts'], {
    env: { ...process.env, PORT: String(port), REDIS_URL, DEMO: '1', UI_ORIGIN: 'https://ui.example', ADMIN_PASSWORD: 'pw', TOKEN_SECRET: 's' }, stdio: ['ignore', 'ignore', 'inherit'],
  });
  servers.push(child);
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/healthz`)).ok) return child; } catch {}
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error('Server did not start. Is Redis running at ' + REDIS_URL + '?');
}
const auth = 'Basic ' + Buffer.from('x:pw').toString('base64');
async function admin(base: string, method: string, path: string, body?: BodyInit) {
  const res = await fetch(base + '/api/admin/' + path, { method, body, headers: { authorization: auth } });
  return { status: res.status, ...await res.json() as any };
}
async function post(base: string, path: string, body: unknown, token = '') {
  const res = await fetch(base + path, { method: 'POST', body: JSON.stringify(body), headers: { authorization: 'Bearer ' + token } });
  return { status: res.status, ...await res.json() as any };
}
let session = 0;
const newSession = () => 'session' + String(Date.now()) + session++;

before(async () => { await Promise.all([start(3101), start(3102)]); await restore(); });
after(async () => { await restore(); for (const s of servers) s.kill('SIGTERM'); });
async function restore() {
  for (const id of ['night-watch', 'sunken-treasure']) await admin(A, 'PATCH', 'events/' + id, JSON.stringify({ enabled: true }));
}

test('20 simultaneous claims on two servers pay once', async () => {
  const { token, player } = await post(A, '/api/session', { profile: { coins: 60, kills: 10, runs: 0, wave: 0 } });
  const s = newSession();
  const kinds = ['enlist', ...Array(5).fill('drop'), ...Array(10).fill('kill')];
  // Wait until both servers know that the events are on.
  for (const base of [A, B]) while (!(await (await fetch(base + '/api/events')).json() as any).events.every((e: any) => e.enabled)) await new Promise(r => setTimeout(r, 20));
  const actions = kinds.map((t, i) => ({ s: i + 1, t, ...(t === 'drop' && { c: 5 }), ...(t === 'enlist' && { e: 'sunken-treasure' }) }));
  const played = await post(A, '/api/sync', { session: s, gen: player.gen, actions }, token);
  assert.equal(played.player.coins, 85);
  // Half are retries of the same request, half are other tabs.
  const claims = await Promise.all(Array.from({ length: 20 }, (_, i) => i % 2
    ? post(i % 4 === 1 ? A : B, '/api/sync', { session: s, gen: player.gen, actions: [{ s: 100, t: 'claim', e: 'sunken-treasure' }] }, token)
    : post(i % 4 === 0 ? A : B, '/api/sync', { session: newSession(), gen: player.gen, actions: [{ s: 1, t: 'claim', e: 'sunken-treasure' }] }, token)));
  assert.ok(claims.some(c => c.status === 200));
  const end = await post(B, '/api/sync', { session: s, gen: player.gen, actions: [] }, token);
  assert.equal(end.player.coins, 235);
});

test('parallel progress from several tabs is not lost', async () => {
  const { token, player } = await post(A, '/api/session', {});
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => post(i % 2 ? A : B, '/api/sync', { session: newSession(), gen: player.gen, actions: [{ s: 1, t: 'kill' }] }, token)));
  assert.deepEqual(results.map(r => r.status), Array(8).fill(200));
  assert.equal((await post(A, '/api/sync', { session: newSession(), gen: player.gen, actions: [] }, token)).player.kills, 8);
});

test('a change made on one server reaches a player on the other', async () => {
  const abort = new AbortController();
  const res = await fetch(B + '/api/stream?player=someone', { signal: abort.signal });
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  await reader.read();
  const t0 = Date.now();
  const saved = await admin(A, 'PATCH', 'events/night-watch', JSON.stringify({ enabled: false }));
  assert.equal(saved.status, 200);
  let text = '';
  while (!text.includes(`"rev":${saved.rev},`)) text += (await reader.read()).value;
  assert.match(text, /"enabled":false/);
  assert.ok(Date.now() - t0 < 1000);
  abort.abort();
});

test('illustrations: upload, serve from the other server, refuse SVG', async () => {
  // The random tail makes it a new image on every run.
  const png = Buffer.concat([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'), randomBytes(8)]);
  const before = (await admin(A, 'GET', 'state')).events.find((e: any) => e.id === 'night-watch').art;
  const saved = await admin(A, 'PUT', 'events/night-watch/art', png);
  assert.notEqual(saved.event.art, before);
  const image = await fetch(B + saved.event.art);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
  assert.equal((await admin(A, 'PUT', 'events/night-watch/art', '<svg onload="alert(1)"/>')).status, 400);
});

test('bad input and missing credentials are refused', async () => {
  assert.equal((await fetch(A + '/api/admin/state')).status, 401);
  assert.equal((await fetch(A + '/api/admin/events/night-watch', { method: 'PATCH', body: '{}' })).status, 401);
  assert.equal((await admin(A, 'PATCH', 'events/night-watch', JSON.stringify({ reward: 9999 }))).status, 400);
  assert.equal((await admin(A, 'PATCH', 'events/night-watch', JSON.stringify({ audience: { all: [{ metric: 'coins', op: 'lt', value: null }], any: [] } }))).status, 400);
  assert.equal((await post(A, '/api/sync', { session: newSession(), gen: 1, actions: [] }, 'demo-patrol.forged')).status, 401);
  const { token, player } = await post(A, '/api/session', {});
  for (const actions of [[{ s: 2, t: 'kill' }, { s: 1, t: 'kill' }], [{ s: 1, t: 'drop', c: -5 }], [{ s: 1, t: 'gift' }], Array(201).fill({})]) {
    assert.equal((await post(A, '/api/sync', { session: newSession(), gen: player.gen, actions }, token)).status, 400);
  }
});

test('only the UI site may call the API from a browser', async () => {
  const ask = (origin: string, method: string, path: string) => fetch(A + path, { method, headers: { origin } });
  const allowed = await ask('https://ui.example', 'OPTIONS', '/api/sync');
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://ui.example');
  assert.match(allowed.headers.get('access-control-allow-headers')!, /authorization/);
  // Errors must be readable too, or the page cannot tell "wrong password" from "offline".
  assert.equal((await ask('https://ui.example', 'GET', '/api/admin/state')).headers.get('access-control-allow-origin'), 'https://ui.example');
  assert.equal((await ask('https://other.example', 'OPTIONS', '/api/sync')).headers.get('access-control-allow-origin'), null);
  assert.equal((await fetch(A + '/')).status, 404);
});

test('progress survives a server restart', async () => {
  const { token, player } = await post(B, '/api/session', { demo: 'demo-patrol' });
  await post(B, '/api/sync', { session: newSession(), gen: player.gen, actions: [{ s: 1, t: 'drop', c: 5 }] }, token);
  servers[1]!.kill('SIGKILL');
  await new Promise(r => servers[1]!.once('exit', r));
  await start(3102);
  const again = await post(B, '/api/session', {}, token);
  assert.equal(again.player.coins, player.coins + 5);
  assert.deepEqual(again.player.parts, player.parts);
});
