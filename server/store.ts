import { createClient, createCluster } from 'redis';
import type { GameEvent, Player } from '../shared/rules.js';

/* Redis layout (every multi-key operation stays in one cluster slot)
   player:<id>      hash  v = version, d = player JSON
   {events}:all     hash  event id -> event JSON
   {events}:rev     int   bumped on every event change
   {events}:stats   hash  <event id>:<enlisted|finished|claimed> -> count
   art:<sha>.<ext>  string, base64 image
   bus              pub/sub channel that reaches every app server */

const SAVE_PLAYER = `
local v = redis.call('HGET', KEYS[1], 'v') or '0'
if v ~= ARGV[1] then return 0 end
redis.call('HSET', KEYS[1], 'v', tostring(tonumber(v) + 1), 'd', ARGV[2])
return 1`;
const SAVE_EVENT = `
local old = redis.call('HGET', KEYS[1], ARGV[1]) or ''
if old ~= ARGV[2] then return 0 end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[3])
return redis.call('INCR', KEYS[2])`;
const EVENTS = '{events}:all', REV = '{events}:rev', STATS = '{events}:stats', BUS = 'bus';

export type BusMessage = { t: 'event'; rev: number; event: GameEvent } | { t: 'player'; id: string };
export class Conflict extends Error {}

/** REDIS_URL is one address, or a comma-separated list of Redis Cluster nodes. */
export async function openStore(url: string) {
  const urls = url.split(',');
  // Fail fast while Redis is away: browsers keep their actions and retry.
  const make = () => urls.length > 1
    ? createCluster({ rootNodes: urls.map(u => ({ url: u })), defaults: { disableOfflineQueue: true } })
    : createClient({ url: urls[0], disableOfflineQueue: true });
  // The two client types share every command used here.
  const db = make() as ReturnType<typeof createClient>, sub = make() as ReturnType<typeof createClient>;
  for (const c of [db, sub]) c.on('error', (e: Error) => console.error('redis:', e.message));
  await Promise.all([db.connect(), sub.connect()]);

  async function loadPlayer(id: string): Promise<{ v: string; player: Player | null }> {
    const row = await db.hGetAll('player:' + id);
    return { v: row.v ?? '0', player: row.d ? JSON.parse(row.d) : null };
  }
  async function savePlayer(player: Player, v: string) {
    return await db.eval(SAVE_PLAYER, { keys: ['player:' + player.id], arguments: [v, JSON.stringify(player)] }) === 1;
  }

  return {
    loadPlayer,
    savePlayer,
    /** Read, change, write; start again if another request got in between. */
    async updatePlayer(id: string, change: (p: Player | null) => Player | null) {
      for (let i = 0; i < 20; i++) {
        const { v, player } = await loadPlayer(id);
        const next = change(player);
        if (!next || next === player || await savePlayer(next, v)) return next;
      }
      throw new Conflict('Player is busy');
    },
    async events() {
      const [rev, all] = await Promise.all([db.get(REV), db.hGetAll(EVENTS)]);
      return { rev: Number(rev ?? 0), events: Object.values(all).map(x => JSON.parse(x) as GameEvent) };
    },
    rev: async () => Number(await db.get(REV) ?? 0),
    async updateEvent(id: string, change: (e: GameEvent) => GameEvent) {
      const old = await db.hGet(EVENTS, id);
      if (!old) return null;
      const event = change(JSON.parse(old));
      const rev = Number(await db.eval(SAVE_EVENT, { keys: [EVENTS, REV], arguments: [id, old, JSON.stringify(event)] }));
      if (!rev) throw new Conflict('Someone else just changed this event');
      return { rev, event };
    },
    async addMissingEvents(events: GameEvent[]) {
      for (const e of events) await db.eval(SAVE_EVENT, { keys: [EVENTS, REV], arguments: [e.id, '', JSON.stringify(e)] });
    },
    async count(log: { event: string; kind: string }[]) {
      await Promise.all(log.map(l => db.hIncrBy(STATS, l.event + ':' + l.kind, 1)));
    },
    stats: () => db.hGetAll(STATS),
    putArt: (name: string, data: Buffer) => db.set('art:' + name, data.toString('base64')),
    async getArt(name: string) {
      const data = await db.get('art:' + name);
      return data === null ? null : Buffer.from(data, 'base64');
    },
    publish: (m: BusMessage) => db.publish(BUS, JSON.stringify(m)),
    subscribe: (fn: (m: BusMessage) => void) => sub.subscribe(BUS, (raw: string) => fn(JSON.parse(raw))),
    ping: () => db.ping(),
    close() { db.destroy(); sub.destroy(); },
  };
}
export type Store = Awaited<ReturnType<typeof openStore>>;
