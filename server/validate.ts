import type { Action, Condition, GameEvent } from '../shared/rules.js';

export class BadRequest extends Error {}
const int = (v: unknown, min: number, max: number): v is number => Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const need = (ok: boolean, what: string) => { if (!ok) throw new BadRequest('Invalid ' + what); };

export function parseSync(body: unknown) {
  if (!isObject(body)) throw new BadRequest('Expected an object');
  const { session, gen, actions } = body;
  need(typeof session === 'string' && /^[a-z0-9]{8,40}$/.test(session), 'session');
  need(int(gen, 1, 1e9), 'gen');
  if (!Array.isArray(actions) || actions.length > 200) throw new BadRequest('Invalid actions');
  let last = 0;
  const clean = actions.map((a): Action => {
    if (!isObject(a) || !int(a.s, last + 1, Number.MAX_SAFE_INTEGER)) throw new BadRequest('Invalid action order');
    const s = last = a.s;
    if (a.t === 'kill' || a.t === 'run') return { s, t: a.t };
    // 10000 is the game's own limit for coinsPerPickup.
    if (a.t === 'drop' && int(a.c, 0, 10000)) return { s, t: 'drop', c: a.c };
    if (a.t === 'wave' && int(a.w, 1, 100000)) return { s, t: 'wave', w: a.w };
    if ((a.t === 'enlist' || a.t === 'claim') && typeof a.e === 'string' && a.e.length <= 64) return { s, t: a.t, e: a.e };
    throw new BadRequest('Invalid action');
  });
  return { session: session as string, gen: gen as number, actions: clean };
}

/** Totals a player already had in this browser before the backend existed. */
export function parseProfile(v: unknown) {
  const o = isObject(v) ? v : {};
  const n = (x: unknown) => int(x, 0, 1e9) ? x : 0;
  return { coins: n(o.coins), kills: n(o.kills), runs: n(o.runs), wave: n(o.wave) };
}

/** The fields a producer may change on a live event. Steps and rewards stay fixed. */
export function parseEventPatch(body: unknown): Partial<Pick<GameEvent, 'enabled' | 'priority' | 'audience'>> {
  if (!isObject(body)) throw new BadRequest('Expected an object');
  const out: ReturnType<typeof parseEventPatch> = {};
  for (const [k, v] of Object.entries(body)) {
    if (k === 'enabled' && typeof v === 'boolean') out.enabled = v;
    else if (k === 'priority' && int(v, 0, 1000)) out.priority = v;
    else if (k === 'audience' && isObject(v)) out.audience = { all: conditions(v.all), any: conditions(v.any) };
    else throw new BadRequest('Invalid ' + k);
  }
  return out;
}
function conditions(v: unknown): Condition[] {
  if (!Array.isArray(v) || v.length > 10) throw new BadRequest('Invalid audience');
  return v.map(c => {
    if (!isObject(c) || !['coins', 'kills', 'runs', 'wave'].includes(c.metric as string)
      || !['lt', 'gte'].includes(c.op as string) || !int(c.value, 0, 1e9)) throw new BadRequest('Audience values must be whole numbers, 0 or more');
    return { metric: c.metric, op: c.op, value: c.value } as Condition;
  });
}

/** Identify an image by its bytes. SVG is refused because it can carry scripts. */
export function imageType(b: Buffer) {
  if (b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png';
  if (b.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'jpg';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  throw new BadRequest('Use a PNG, JPEG or WebP image');
}
