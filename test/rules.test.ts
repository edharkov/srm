import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyActions, pickCard, type Action, type Player } from '../shared/rules.js';
import { demoPlayers, seedEvents } from '../server/seed.ts';

const [night, treasure] = seedEvents as [typeof seedEvents[0], typeof seedEvents[0]];
const [pilotA, pilotB] = demoPlayers as [Player, Player];
type Loose = Action extends infer A ? A extends Action ? Omit<A, 's'> : never : never;
const seq = (list: Loose[], from = 1) => list.map((a, i) => ({ s: from + i, ...a }) as Action);
const times = (n: number, a: Loose) => Array.from({ length: n }, () => a);
const run = (p: Player, list: Loose[], events = seedEvents, session = 'x') =>
  applyActions(p, session, seq(list, (p.seen[session]?.[0] ?? 0) + 1), events, 1000).player;
const kill = { t: 'kill' } as const, drop = { t: 'drop', c: 5 } as const;
const shows = (p: Player, events = seedEvents) => { const c = pickCard(p, events); return c && c.state + ' ' + c.event.id; };

test('audience boundaries', () => {
  const p = { ...pilotB, coins: 0, kills: 0, runs: 0, wave: 0 };
  assert.equal(shows(p), null);
  assert.equal(shows({ ...p, runs: 2, wave: 1 }), null);
  assert.equal(shows({ ...p, runs: 3 }), 'invite night-watch');
  assert.equal(shows({ ...p, wave: 2 }), 'invite night-watch');
  assert.equal(shows({ ...p, wave: 2, coins: 149 }), 'invite night-watch');
  assert.equal(shows({ ...p, wave: 2, coins: 150 }), null);
  assert.equal(shows({ ...p, coins: 50, kills: 9 }), null);
  assert.equal(shows({ ...p, coins: 50, kills: 10 }), 'invite sunken-treasure');
});

test('case 1: four of five patrols done, 45 to 50 coins, stays until claimed', () => {
  let p = run(pilotA, [drop]);
  assert.equal(p.coins, 50);
  assert.equal(shows(p), 'active night-watch');
  p = run(p, times(8, kill));
  assert.equal(shows(p), 'done night-watch');
  p = run(p, [{ t: 'claim', e: 'night-watch' }]);
  assert.equal(p.coins, 150);
  assert.equal(shows(p), 'invite sunken-treasure');
});

test('case 2: looking at the invitation, 45 to 50 coins, switches', () => {
  assert.equal(shows(pilotB), 'invite night-watch');
  assert.equal(shows(run(pilotB, [drop])), 'invite sunken-treasure');
});

test('only the current step earns progress, in the order things happened', () => {
  let p = run(pilotB, [{ t: 'enlist', e: 'night-watch' }, drop, drop, drop]);
  assert.deepEqual(p.parts['night-watch'], { step: 0, n: 0, at: 1 });
  // The third kill ends step 1, so only the drop after it counts.
  p = run(p, [kill, kill, drop, kill, drop, kill]);
  assert.deepEqual(p.parts['night-watch'], { step: 1, n: 1, at: 1 });
  assert.equal(p.kills, pilotB.kills + 4);
});

test('earning past the audience limit does not remove a joined event', () => {
  const p = run(pilotB, [{ t: 'enlist', e: 'night-watch' }, ...times(40, drop)]);
  assert.ok(p.coins > 150);
  assert.equal(shows(p), 'active night-watch');
});

test('resending actions and claiming twice change nothing', () => {
  const list = seq([{ t: 'enlist', e: 'night-watch' }, ...times(3, kill), ...times(2, drop), ...times(5, kill), ...times(4, drop), ...times(8, kill), { t: 'claim', e: 'night-watch' }]);
  const once = applyActions(pilotB, 'x', list, seedEvents, 1).player;
  assert.equal(once.coins, 45 + 30 + 100);
  assert.deepEqual(applyActions(once, 'x', list, seedEvents, 1).player, once);
  assert.equal(run(once, [{ t: 'claim', e: 'night-watch' }], seedEvents, 'other-tab').coins, once.coins);
  assert.equal(run(once, [{ t: 'enlist', e: 'night-watch' }]).parts['night-watch']?.claimed, true);
});

test('no early claim, no uninvited enlist, no second event at once', () => {
  assert.equal(run(pilotA, [{ t: 'claim', e: 'night-watch' }]).coins, 45);
  assert.deepEqual(run(pilotB, [{ t: 'enlist', e: 'sunken-treasure' }]).parts, {});
  assert.equal(run(pilotA, [drop, { t: 'enlist', e: 'sunken-treasure' }]).parts['sunken-treasure'], undefined);
});

test('switching off pauses progress; a finished reward stays claimable', () => {
  const off = [{ ...night, enabled: false }, treasure];
  const p = run(pilotA, times(3, kill));
  assert.equal(shows(p, off), null);
  assert.equal(run(p, [kill], off).parts['night-watch']?.n, 3);
  assert.equal(shows(run(p, [kill], off)), 'active night-watch');
  const done = run(pilotA, times(8, kill));
  assert.equal(shows(done, off), 'done night-watch');
  assert.equal(run(done, [{ t: 'claim', e: 'night-watch' }], off).coins, 145);
});

test('Sunken Treasure from start to finish', () => {
  const p = run({ ...pilotB, coins: 50 }, [{ t: 'enlist', e: 'sunken-treasure' }, ...times(5, drop), ...times(10, kill), { t: 'claim', e: 'sunken-treasure' }]);
  assert.equal(p.coins, 50 + 25 + 150);
});
