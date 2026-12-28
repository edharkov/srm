import type { GameEvent, Player } from '../shared/rules.js';

// Events are data. This list only fills in events that are missing from Redis;
// after that the management interface owns them.
export const seedEvents: GameEvent[] = [
  {
    id: 'night-watch', v: 1, title: 'Night Watch',
    tagline: 'A violet distress signal lights up the city skyline.',
    cta: 'Enlist', stepName: 'Patrol', accent: '#b794ff', art: '/art/night-watch.svg',
    enabled: true, priority: 10, reward: 100,
    audience: {
      all: [{ metric: 'coins', op: 'lt', value: 150 }],
      any: [{ metric: 'runs', op: 'gte', value: 3 }, { metric: 'wave', op: 'gte', value: 2 }],
    },
    steps: [
      { title: 'Clear the rooftops', type: 'kill', goal: 3 },
      { title: 'Recover the beacon', type: 'drop', goal: 2 },
      { title: 'Guard the bridge', type: 'kill', goal: 5 },
      { title: 'Restore the lights', type: 'drop', goal: 4 },
      { title: 'Break the siege', type: 'kill', goal: 8 },
    ],
  },
  {
    id: 'sunken-treasure', v: 1, title: 'Sunken Treasure',
    tagline: 'A gold diving bell and a turquoise sea mark a salvage expedition.',
    cta: 'Sign on', stepName: 'Dive', accent: '#3fe0d0', art: '/art/sunken-treasure.svg',
    enabled: true, priority: 20, reward: 150,
    audience: {
      all: [{ metric: 'coins', op: 'gte', value: 50 }, { metric: 'kills', op: 'gte', value: 10 }],
      any: [],
    },
    steps: [
      { title: 'Dive for gold', type: 'drop', goal: 5 },
      { title: 'Escape the reef', type: 'kill', goal: 10 },
    ],
  },
];

const base = { gen: 1, coins: 45, kills: 20, runs: 3, wave: 2, seen: {} };
/** Both pilots are one pickup (5 coins) away from qualifying for Sunken Treasure. */
export const demoPlayers: Player[] = [
  { ...base, id: 'demo-patrol', name: 'Pilot A · four of five patrols done', parts: { 'night-watch': { step: 4, n: 0, at: 1 } } },
  { ...base, id: 'demo-invite', name: 'Pilot B · looking at the invitation', parts: {} },
];
