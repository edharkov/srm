// Connects the game to the backend. Every kill, drop, run, wave, enlist and claim
// goes into one numbered queue. The card shows the last confirmed player with the
// queue applied on top, so it reacts instantly; the server applies the same rules.
import { applyActions, pickCard } from './rules.js';

const api = window.API_URL;
const game = window.game, boot = window.eventBoot;
const demo = new URLSearchParams(location.search).get('demo');
const account = 'nova.account.v1' + (demo ? ':' + demo : '');
const outbox = account + ':queue:';
const disk = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  drop(k) { try { localStorage.removeItem(k); } catch {} },
  keys() { try { return Object.keys(localStorage); } catch { return []; } },
};

const session = Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
const saved = disk.get(account);
const mine = { session, gen: saved?.gen ?? 0, actions: [] }; // gen changes when a demo pilot is reset
let queues = [mine]; // Ours, after anything an earlier page could not deliver.
let nextSeq = 1;
let token = saved?.token ?? null;
const t = boot.totals;
let confirmed = { id: '', name: '', gen: 1, coins: t.coins, kills: t.totalKills, runs: t.gamesPlayed, wave: t.bestWave, parts: {}, seen: {} };
let view = confirmed, card = null;
let catalogue = { rev: 0, events: [] };
let flush = { active: 2000, idle: 10000 };
let ready = false, sending = false, sendAgain = false, lastSend = 0, timer = 0, dueAt = Infinity, failures = 0;

// ---- Queue ----
function store(q) {
  if (!token) return; // Until then the game's own save holds these actions.
  if (q.actions.length) disk.set(outbox + q.session, { ...q, at: Date.now() });
  else disk.drop(outbox + q.session);
}
function add(action) {
  const before = cardKey(card);
  mine.actions.push({ s: nextSeq++, ...action });
  store(mine);
  update();
  const urgent = action.t === 'enlist' || action.t === 'claim' || cardKey(card) !== before;
  schedule(urgent ? 0 : lastSend + (card?.state === 'active' ? flush.active : flush.idle) - Date.now());
}
function schedule(delay) {
  if (failures) return; // A retry is already planned.
  const at = Date.now() + Math.max(0, delay);
  if (at >= dueAt) return;
  clearTimeout(timer);
  dueAt = at;
  timer = setTimeout(send, at - Date.now());
}
async function post(path, body) {
  const res = await fetch(api + path, {
    method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
    headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) },
  });
  if (!res.ok) throw Object.assign(new Error(path + ' ' + res.status), { status: res.status });
  return res.json();
}
async function send() {
  clearTimeout(timer);
  dueAt = Infinity;
  if (sending) { sendAgain = true; return; }
  sending = true;
  sendAgain = false;
  try {
    if (!ready) await connect();
    const q = queues.find(x => x.actions.length) ?? mine;
    lastSend = Date.now();
    const sent = q.actions.length;
    const reply = await post('/api/sync', { session: q.session, gen: q.gen, actions: q.actions.slice(0, 200) });
    accept(reply);
    failures = 0;
    if (sent > 200 || queues.some(x => x !== mine && x.actions.length)) sendAgain = true;
  } catch (e) {
    failures++;
    if (e.status === 401) { token = null; ready = false; mine.gen = 0; disk.drop(account); }
    // A rejected queue would block everything behind it forever.
    if (e.status === 400) { console.error('Rejected queue', e); for (const q of queues) { q.actions = []; store(q); } }
  }
  sending = false;
  update();
  if (failures) {
    dueAt = Date.now() + Math.min(15000, 500 * 2 ** failures) * (.5 + Math.random() / 2);
    timer = setTimeout(send, dueAt - Date.now());
  } else if (sendAgain) schedule(0);
  else if (mine.actions.length) schedule(card?.state === 'active' ? flush.active : flush.idle);
}
async function connect() {
  const p = confirmed;
  const reply = await post('/api/session', { ...(demo && { demo }), profile: { coins: p.coins, kills: p.kills, runs: p.runs, wave: p.wave } });
  token = reply.token;
  mine.gen ||= reply.player.gen;
  const old = disk.keys().filter(k => k.startsWith(outbox) && k !== outbox + session).map(k => disk.get(k)).filter(q => q?.actions?.length);
  queues = [...old.sort((a, b) => a.at - b.at).map(({ session, gen, actions }) => ({ session, gen, actions })), mine];
  store(mine);
  ready = true;
  accept(reply);
  listen();
}
/** Take the server's word for the player and drop what it has already counted. */
function accept(reply) {
  confirmed = reply.player;
  flush = reply.flush;
  for (const q of queues) {
    const seen = confirmed.seen[q.session]?.[0] ?? 0;
    const left = q.gen === confirmed.gen ? q.actions.filter(a => a.s > seen) : [];
    if (left.length !== q.actions.length) { q.actions = left; store(q); }
  }
  mine.gen = confirmed.gen;
  disk.set(account, { token, gen: mine.gen });
  queues = queues.filter(q => q === mine || q.actions.length);
  if (reply.rev > catalogue.rev) loadEvents(reply.rev);
  update();
}

// ---- Live event changes ----
let loading = false;
async function loadEvents(rev) {
  if (loading) return;
  loading = true;
  try {
    const next = await (await fetch(api + '/api/events?rev=' + rev)).json();
    if (next.rev > catalogue.rev || !catalogue.rev) { catalogue = next; update(); }
    if (next.rev < rev) setTimeout(() => loadEvents(rev), 1000); // That server has not caught up yet.
  } catch { setTimeout(() => loadEvents(rev), 2000); }
  loading = false;
}
let source;
function listen() {
  source?.close();
  source = new EventSource(api + '/api/stream?player=' + encodeURIComponent(confirmed.id));
  source.addEventListener('rev', e => { const { rev } = JSON.parse(e.data); if (rev !== catalogue.rev) loadEvents(rev); });
  source.addEventListener('event', e => {
    const { rev, event } = JSON.parse(e.data);
    if (rev <= catalogue.rev) return;
    if (rev !== catalogue.rev + 1) return void loadEvents(rev);
    catalogue = { rev, events: [...catalogue.events.filter(x => x.id !== event.id), event] };
    update();
  });
  source.addEventListener('player', () => schedule(0));
  // Browsers stop retrying after an HTTP error, such as a proxy's 502.
  source.onerror = () => { if (source.readyState === EventSource.CLOSED) setTimeout(listen, 2000 + Math.random() * 3000); };
}

// ---- Card ----
const root = document.getElementById('event');
const cardKey = c => c ? [c.state, c.event.id, c.part?.step].join() : '';
let drawn = '', shown = '', thanks = null;

function update() {
  view = confirmed;
  for (const q of queues) {
    // Until connected, the server's idea of this player is unknown.
    if (q === mine || q.gen === confirmed.gen) view = applyActions(view, q.session, q.actions, catalogue.events, Date.now()).player;
  }
  if (ready) game.setTotals({ coins: view.coins, kills: view.kills, runs: view.runs, wave: view.wave });
  card = ready ? pickCard(view, catalogue.events) : null;
  draw();
}
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
const things = { kill: 'Destroy drones', drop: 'Collect drops' };
function draw() {
  const note = thanks ? { text: thanks, cls: 'note good' } : failures ? { text: 'Reconnecting. Progress is saved here.', cls: 'note' } : null;
  const state = JSON.stringify([card, note, ready]);
  if (state === drawn) return;
  drawn = state;
  const key = cardKey(card), nodes = [];
  root.classList.toggle('empty', !card);
  if (!card) nodes.push(el('span', '', ready ? 'No event for you right now. Keep flying.' : 'Looking for events…'));
  else {
    const { event, part } = card, step = event.steps[part?.step ?? 0];
    root.style.setProperty('--accent', event.accent);
    const art = el('img', 'art');
    art.src = api + event.art;
    art.alt = '';
    const copy = el('div', 'copy'), name = el('div', 'name', event.title);
    copy.append(name);
    let button;
    if (card.state === 'invite') {
      name.append(el('span', '', `Reward: ${event.reward} coins`));
      copy.append(el('div', 'goal', event.tagline));
      button = [event.cta, 'enlist'];
    } else if (card.state === 'active') {
      name.append(el('span', '', `${event.stepName} ${part.step + 1} of ${event.steps.length}`));
      const meter = el('div', 'meter', things[step.type]), bar = el('progress');
      bar.max = step.goal;
      bar.value = part.n;
      bar.setAttribute('aria-label', things[step.type]);
      meter.append(bar, el('span', '', `${part.n}/${step.goal}`));
      copy.append(el('div', 'goal', step.title), meter);
    } else {
      name.append(el('span', '', 'Complete'));
      copy.append(el('div', 'goal', `Your ${event.reward} bonus coins are ready.`));
      button = [`Claim ${event.reward} coins`, 'claim'];
    }
    nodes.push(art, copy);
    if (button) {
      const b = el('button', 'go', button[0]);
      b.onclick = () => {
        add({ t: button[1], e: event.id });
        if (button[1] === 'claim') {
          thanks = `+${event.reward} coins from ${event.title}`;
          setTimeout(() => { thanks = null; draw(); }, 5000);
          draw();
        }
        if (game.getState().phase === 'playing') document.querySelector('canvas').focus({ preventScroll: true });
      };
      nodes.push(b);
    }
  }
  if (note) nodes.push(el('div', note.cls, note.text));
  root.replaceChildren(...nodes);
  if (key !== shown) {
    shown = key;
    root.classList.remove('arrive');
    void root.offsetWidth;
    root.classList.add('arrive');
  }
}

boot.stop();
game.onAction(add);
for (const a of boot.queue) mine.actions.push({ s: nextSeq++, ...a });
window.addEventListener('online', () => { if (failures) { failures = 0; send(); } });
window.addEventListener('pagehide', () => store(mine));
update();
send();
