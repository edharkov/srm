# Sunset Raid · Two weekend launches

Add both events to the browser game and build the backend to run them.

Please spend no more than one working day (8 hours) on this exercise, including deployment and the capacity estimate. Feel free to split the work across multiple days. One server, a minimal interface, placeholder images and seeded demo data are enough.

## Night Watch

A violet distress signal lights up the city skyline. Invite pilots with fewer than 150 coins who have either started at least three runs or reached wave 2 at least once.

Enlist, then finish these patrols in order. Only the current patrol earns progress. Completing the last one lets you claim 100 bonus coins.

1. Clear the rooftops — destroy 3 drones.
2. Recover the beacon — collect 2 drops.
3. Guard the bridge — destroy 5 drones.
4. Restore the lights — collect 4 drops.
5. Break the siege — destroy 8 drones.

## Sunken Treasure

A gold diving bell and a turquoise sea mark a salvage expedition. Invite pilots with at least 50 coins and at least 10 lifetime drone kills.

Sign on, recover 5 drops in “Dive for gold”, then destroy 10 drones in “Escape the reef”. Claim 150 bonus coins when you return.

## Running the weekend

Show the next objective and keep progress across runs. A player should receive each reward only once, even if they retry a claim. Our artists deliver the final illustrations after the game build is locked. The producer still needs to put them in the game for launch.

We’d like to run these events for different audiences over the weekend.

There is room for one event card. The team wants Sunken Treasure to appear immediately. Two pilots with at least 10 lifetime kills go from 45 to 50 coins. One has finished four of the five Night Watch patrols. The other is looking at the invitation. Decide what each pilot sees next and show us both cases.

We’ll open the game in two browsers as different players and keep both running. During the demo, we’ll use your management interface to switch events on and off and change who gets invited, then check both games without refreshing.

## What would it take to serve 10 million daily players?

Assume two 12-minute sessions per daily player, 500,000 players online at peak and 100 live events. One in five online players participates in an event and generates one progress action per second. The others are still playing.

In about half a page, explain how you would scale your design across servers. Estimate the resources you would provision at peak, including instance counts, vCPUs, RAM, network traffic and database throughput. Show your assumptions and rough calculations. Which limit would you hit first? No load test is required.

## What to send

Deploy the game, backend and management interface wherever you like. Send us links to the live game and management interface, along with your source code.

Include a short README with local setup, steps to reproduce both cases, your capacity estimate and anything you left out. AI tools are welcome. If you use them, briefly describe what you delegated and how you checked the result.
