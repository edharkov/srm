# Sunset Raid: two weekend events

The game with one event card, a backend that runs the events, and a management page. The original brief is in [ASSIGNMENT.md](ASSIGNMENT.md).

- **Live game:** https://edharkov.github.io/srm/
- **Management:** https://edharkov.github.io/srm/admin.html (password sent separately)
- **Demo pilots:** [Pilot A](https://edharkov.github.io/srm/?demo=demo-patrol), four of five patrols done, and [Pilot B](https://edharkov.github.io/srm/?demo=demo-invite), looking at the invitation

The UI is static and hosted on GitHub Pages. The API runs on a Google Cloud VM.

## Run it locally

You need Docker with Compose.

```sh
cp .env.example .env      # then set ADMIN_PASSWORD and TOKEN_SECRET
docker compose --profile ui up -d --build --wait
```

- Game: http://localhost:8081
- Management: http://localhost:8081/admin.html (password from `.env`)
- API: http://localhost. If port 80 is taken, change `HTTP_PORT` in `.env` and the address in `public/config.js`.

**Tests:** `docker run --rm -d -p 6379:6379 redis:8-alpine`, then `npm ci && npm run check && npm test` (Node 24+).

## Deploy

**API on a VM** (here Google Cloud, an `e2-small` is enough). It needs a domain name, because GitHub Pages is HTTPS and browsers refuse to call plain HTTP from it. `<ip-with-dashes>.sslip.io` works without buying one.

1. Reserve a static IP, allow HTTP and HTTPS traffic, install Docker and clone the repository.
2. Create `.env` from `.env.example`. Set new secrets, `SITE_ADDRESS=<your domain>` and `UI_ORIGIN=https://<github-name>.github.io` (no path).
3. Run `docker compose up -d --build --wait`. Caddy gets the certificate by itself.

**UI on GitHub Pages.**

1. In the repository, set Settings → Pages → Source to **GitHub Actions**.
2. Set `API_URL` in `.github/workflows/pages.yml` to `https://<your domain>`.
3. Push to `main`, or run the "Publish UI to GitHub Pages" workflow by hand.

`rules.js` runs on both sides, so after changing it update the API and the UI together.

## The two cases

Both pilots start with 45 coins and 20 kills, one pickup away from Sunken Treasure.

1. Open the management page, press **Reset both pilots**, and open both games from the links there. Keep the windows side by side: the game pauses itself in a hidden tab.
2. Press Start in each game and collect one drop.

| Pilot | At 50 coins | Why |
|---|---|---|
| B, looking at the invitation | The card switches to Sunken Treasure at once | Nothing is lost, and the team wants it shown immediately |
| A, four of five patrols done | Night Watch stays. After 8 kills and the claim, Sunken Treasure appears | Never take away an event someone has nearly finished |

At 50 coins both pilots match both audiences, so the rule is: **a reward to claim, then the event in progress, then the highest-priority invitation.** The audience decides who is invited, not who may continue.

One consequence: a pilot who finishes Sunken Treasure first has 200 coins or more, so Night Watch no longer invites them.

**Playing as a normal new player** usually leads to Sunken Treasure, not Night Watch. Clearing wave 1 tends to give 50 coins and 10 kills before the player reaches wave 2 or a third run, and the 150-coin reward then puts them over Night Watch's limit. This follows from the audiences in the brief, so I kept them. If the producer wants more pilots in Night Watch, raising its coin limit on the management page is enough.

To see all five patrols, reset the pilots, open Pilot B and press **Enlist** before Start.

To test live control, switch events or edit an audience in the management page and watch both games.

- **Switched off:** the event disappears and its progress is kept for when it returns. A finished reward can still be claimed.
- **Late art:** the producer uploads the final illustration in the management page. No build is needed.

## How it works

```
GitHub Pages ── game and management page
                      │ HTTPS
                    Caddy ── app × N (stateless Node) ── Redis
```

- **One queue.** The game reports each kill, drop, run, wave, enlist and claim as a numbered action. Order is kept, so only the current step earns progress. The queue is saved in the browser until the server confirms it, and numbers already seen are skipped, so retries are safe.
- **Same rules on both sides.** `shared/rules.js` runs in the browser for an instant card and on the server, which decides.
- **Rewards once.** Coins and the "claimed" mark are in one player record, saved in one atomic write that fails if the record changed meanwhile.
- **Live changes.** An event change goes through Redis pub/sub to every server, then to every open game over Server-Sent Events. Each game picks its own card, so a change causes no player reads.
- **Events are data.** Audience, steps, reward, priority and art are stored in Redis, seeded from `server/seed.ts`.

The game itself gained two functions, `game.onAction` and `game.setTotals`, because it did not expose pickups or let anyone add coins.

## 10 million daily players

**Load.** 10M × 24 minutes is 167,000 players online on average, so 500,000 is a 3× peak. 100,000 participants produce 100,000 actions/s. They send every 2 s (50,000 requests/s) and the other 400,000 every 10 s (40,000/s). I plan for **100,000 requests/s**.

**Measured.** On an M2 Max, one Node process handled 32,000 requests/s, using about 32 µs of its own CPU and 14 µs of Redis CPU each. That was local, without TLS. For cloud vCPUs I assume about a quarter: 8,000/s per app vCPU and 20,000/s per Redis primary.

| Tier | Provision at peak | Reasoning |
|---|---|---|
| App | 30 × (2 vCPU, 4 GB) = 60 vCPU, 120 GB | CPU needs 13 vCPU. Connections decide: about 17,000 each, 25,000 with one of three zones down. At an assumed 50 KB each, that is 1.25 GB |
| Redis Cluster | 10 primaries + 10 replicas × (2 vCPU, 16 GB) = 40 vCPU, 320 GB | 10,000 requests/s per primary, about 50% busy. 50M accounts × 1 KB = 50 GB, 5 GB per primary |
| Edge | Managed load balancer and CDN | Replaces Caddy. GitHub Pages is fine for a demo; at this size the CDN serves the game, art and event list |

- **Database:** 100,000 reads/s and 100,000 atomic writes/s.
- **Network:** about 1 KB each way per request, so 0.8 Gbit/s in and 0.8 out. Changing one event sends 0.8 KB to 500,000 players: 400 MB in total, about 110 Mbit per server.
- **100 events:** about 80 KB of data, held in memory by every server and loaded once per session.

**Scaling out.** App servers hold no player state, so add more. Each player is one Redis key, so players spread evenly over shards. `REDIS_URL` accepts a list of cluster nodes.

**First limit: Redis write CPU.** Without batching, every action would be its own write. Batching halves the participants' writes, and `FLUSH_ACTIVE_MS` and `FLUSH_IDLE_MS` can be raised to shed load. After that, add shards. On the single server deployed here, the Node process would fill up first.

## Left out

- **Cheat protection.** The browser reports its own kills and coins, and the Live config panel makes drones trivial. The server checks the shape and size of requests, not whether the play was plausible. A new player's existing browser totals are also trusted once.
- **Start and end times,** and creating events in the management page. Events are switched by hand, and new ones go in `server/seed.ts`.
- **Accounts.** A player is tied to one browser. Demo pilots are shared by everyone with the link; set `DEMO=0` to remove them.
- **Management** has one shared password and no change history, and its sign-in page is public. There is no rate limiting.
- **Durability.** Redis writes to disk every second, so a crash can lose about the last second. Coins and claims are lost or kept together.
- **High availability.** The compose setup is one machine.

## AI use

Claude Code wrote the backend, event card, management page, tests and this README from the brief. Redis, Docker Compose, and hosting the UI on GitHub Pages with an API-only server were my decisions.

Checks it ran:

- Rule tests, and server tests with two servers sharing one Redis, including 20 simultaneous claims. The server tests also passed on a three-node Redis Cluster.
- Both cases played in the real game in Chrome against the Docker Compose stack, with the UI on a separate address and subpath as on GitHub Pages, plus live switching, an audience change, and a full server outage with a page reload.
- The live site played as two new players: one qualified on the third run and finished both events, the other qualified at wave 2.

I played the live game myself as a demo pilot and as new players, checked the saved player records in Redis, and changed Night Watch's audience on the live management page. That is how I noticed that normal play rarely reaches Night Watch.
