// The event rules. Runs unchanged on the server (authoritative) and in the
// browser (instant prediction), so the two can never disagree about a rule.
/**
 * @typedef {'coins'|'kills'|'runs'|'wave'} Metric
 * @typedef {{metric: Metric, op: 'lt'|'gte', value: number}} Condition
 * @typedef {{all: Condition[], any: Condition[]}} Audience
 * @typedef {{title: string, type: 'kill'|'drop', goal: number}} Step
 * @typedef {{id: string, v: number, title: string, tagline: string, cta: string, stepName: string,
 *   accent: string, art: string, enabled: boolean, priority: number, audience: Audience,
 *   steps: Step[], reward: number}} GameEvent
 * @typedef {{step: number, n: number, at: number, claimed?: boolean}} Participation
 * @typedef {{s: number, t: 'kill'} | {s: number, t: 'drop', c: number} | {s: number, t: 'run'}
 *   | {s: number, t: 'wave', w: number} | {s: number, t: 'enlist', e: string}
 *   | {s: number, t: 'claim', e: string}} Action
 * @typedef {{id: string, name: string, gen: number, coins: number, kills: number, runs: number, wave: number,
 *   parts: Record<string, Participation>, seen: Record<string, [seq: number, at: number]>}} Player
 * @typedef {{state: 'invite'|'active'|'done', event: GameEvent, part?: Participation}} Card
 */

const MAX = 1e12;
const SESSION_TTL = 7 * 864e5;

/** @param {Player} p @param {Audience} a */
export function matches(p, a) {
  const ok = (/** @type {Condition} */ c) => c.op === 'lt' ? p[c.metric] < c.value : p[c.metric] >= c.value;
  return a.all.every(ok) && (a.any.length === 0 || a.any.some(ok));
}

/**
 * What goes in the single card slot:
 *  1. a finished event waiting for its claim, even if it was switched off since;
 *  2. the event the player is part-way through (the latest joined, if several);
 *  3. the highest-priority live event whose audience they match.
 * The audience is only consulted for 3: it decides who is invited, not who may continue.
 * @param {Player} p @param {GameEvent[]} events @returns {Card|null}
 */
export function pickCard(p, events) {
  /** @type {Card[]} */
  const joined = [];
  for (const event of events) {
    const part = p.parts[event.id];
    if (!part || part.claimed) continue;
    if (part.step >= event.steps.length) joined.push({ state: 'done', event, part });
    else if (event.enabled) joined.push({ state: 'active', event, part });
  }
  joined.sort((a, b) => +(b.state === 'done') - +(a.state === 'done')
    || (b.part?.at ?? 0) - (a.part?.at ?? 0));
  if (joined[0]) return joined[0];
  const open = events
    .filter(e => e.enabled && !p.parts[e.id] && matches(p, e.audience))
    .sort((a, b) => b.priority - a.priority || (a.id < b.id ? -1 : 1));
  return open[0] ? { state: 'invite', event: open[0] } : null;
}

/**
 * Apply an ordered list of actions from one browser session. Actions carry a
 * sequence number; anything already seen is skipped, so resending is harmless.
 * Returns a new player and never modifies the one passed in.
 * @param {Player} player @param {string} session @param {Action[]} actions
 * @param {GameEvent[]} events @param {number} now
 */
export function applyActions(player, session, actions, events, now) {
  const p = structuredClone(player);
  /** @type {{event: string, kind: 'enlisted'|'finished'|'claimed'}[]} */
  const log = [];
  let last = p.seen[session]?.[0] ?? 0;
  for (const a of actions) {
    if (a.s <= last) continue;
    last = a.s;
    if (a.t === 'run') p.runs++;
    else if (a.t === 'wave') p.wave = Math.max(p.wave, a.w);
    else if (a.t === 'enlist') {
      const event = events.find(e => e.id === a.e);
      const busy = pickCard(p, events);
      if (event?.enabled && !p.parts[a.e] && matches(p, event.audience) && (!busy || busy.state === 'invite')) {
        p.parts[a.e] = { step: 0, n: 0, at: Object.keys(p.parts).length + 1 };
        log.push({ event: a.e, kind: 'enlisted' });
      }
    } else if (a.t === 'claim') {
      const event = events.find(e => e.id === a.e), part = p.parts[a.e];
      if (event && part && !part.claimed && part.step >= event.steps.length) {
        // Same record, same write: the coins and the "claimed" mark cannot be separated.
        part.claimed = true;
        p.coins = Math.min(MAX, p.coins + event.reward);
        log.push({ event: a.e, kind: 'claimed' });
      }
    } else {
      if (a.t === 'kill') p.kills++;
      else p.coins = Math.min(MAX, p.coins + a.c);
      const card = pickCardInProgress(p, events);
      const step = card?.event.steps[card.part.step];
      if (card && step?.type === a.t && ++card.part.n >= step.goal) {
        card.part.step++;
        card.part.n = 0;
        if (card.part.step >= card.event.steps.length) log.push({ event: card.event.id, kind: 'finished' });
      }
    }
  }
  if (last > (p.seen[session]?.[0] ?? 0)) p.seen[session] = [last, now];
  for (const [id, [, at]] of Object.entries(p.seen)) if (now - at > SESSION_TTL) delete p.seen[id];
  return { player: p, log };
}

/** Only the event on the card earns progress. @param {Player} p @param {GameEvent[]} events */
function pickCardInProgress(p, events) {
  if (!Object.values(p.parts).some(x => !x.claimed)) return null;
  const card = pickCard(p, events);
  return card?.state === 'active' && card.part ? { event: card.event, part: card.part } : null;
}
