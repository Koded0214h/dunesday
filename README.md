# Dunesday

Desert combat kart racer for the browser. Three.js, everything (terrain, cars, drivers, worms) generated in code, and your phone works as the controller.

## Run

```bash
npm install
npm run dev
```

Open **https://localhost:5173** and accept the self-signed certificate warning. HTTPS is required for phone gyro steering.

### Split screen or multiplayer
The switch above the QR code in the lobby decides what a phone becomes when it scans the code (remembered on that screen):
- **SPLIT SCREEN**: every phone is a controller and everyone races on this screen, split up to 8 ways.
- **MULTIPLAYER**: every phone gets its own screen (camera, HUD, minimap) and races in the same session.

Other computers or TVs can always join a session by typing its code into **JOIN SESSION**, and each of them can have
its own split screen of phones.

### Phone controller
1. Make sure the phone is on the same Wi-Fi as the computer.
2. Set the lobby switch to **SPLIT SCREEN** and scan the QR code, or open `https://<your-LAN-IP>:5173/controller.html`
   and type the 4-letter code.
3. Accept the certificate warning on the phone, pick a steering mode (**Tilt**, **Buttons** or **Joystick**), then tap **Connect**.
4. Press **START** on the phone.

Reloading the game screen keeps the same code, and the phone reconnects by itself.

The controller is laid out for your thumbs, so you never have to look down: the steering wheel on the left, the
dashboard (speed, map, the HEALTH / BOOST / RIDE bars, the driver picker in the lobby) in the middle, and a **thumb wheel** on the right. The big
button in the corner is **NOS** (or **GAS** with AUTO GAS off). Round it, one roll of the thumb away, are BRAKE, DRIFT,
your two **powers** (their rims fill as the charge builds and glow when ready) and **CALL WORM** (its rim is your ride meter).
When the worm you called is in range the power buttons turn green: any of them rides it.
Lap someone and you're immune to their powers: they can't target you, and their shots pass straight through.
**SIZE** (top bar) resizes the buttons: all of them (70-140 %) and the big one on its own; it's remembered on the phone. The phone buzzes when your powers are
ready, when your ride meter is full and when it's time to hook.

### Install it as an app (full screen)
- **Android / desktop Chrome or Edge:** press **INSTALL APP** in the lobby (or **INSTALL CONTROLLER APP** on the
  controller's join screen). It opens from your home screen full screen and landscape.
- **iPhone / iPad:** Share → **Add to Home Screen**, then open it from there (Safari has no install button or fullscreen API).
- Installing needs a **trusted** HTTPS address, and the dev server's self-signed certificate isn't one. Run
  `npm run tunnel` (needs [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/),
  e.g. `brew install cloudflared`) next to `npm run dev` and open the `https://….trycloudflare.com` link it prints.
  The QR code then points phones at that address too. The link is public while the tunnel runs: stop it when you're done.
- **Full screen without installing:** phones go full screen at the first tap; on a computer press **F** or the ⛶ button.

### Other controls
- Keyboard: WASD/arrows, Space drift, Shift boost, Q/E powers, T call the worm, S/↓ brake (and jump off a ride), R reset, Enter start, P pause, F full screen
- Gamepad: left stick, RT gas, LT brake, RB drift, X boost, Start
- Touch (playing directly on a phone, e.g. a multiplayer phone that scanned the QR): ◀ ▶ (or TILT) on the left, and the same
  thumb wheel as the controller on the right: BOOST under your thumb, BRAKE, DRIFT, both powers and CALL WORM around it.
  **BUTTON SIZE** in the lobby resizes them (and the steering pads), with the buttons showing while you drag.

## The game
- **Title → driver select → race → results.** Pick a driver with arrows / tilt / phone buttons, START to race.
  **? HOW TO PLAY** in the lobby explains every bar and button in a line each (for the map you're on).
- **13 drivers**, each with their own car and a small stat spread (speed, accel, handling, boost):
  Iron Maverick, Captain Valor, Thorvald, The Bulk, Black Viper, Hawkshot, Little Viper, Winter Wolf,
  Red Guardsman, Agent Valor, Glitch, Maskmaster, Sentinel.
- **4 car classes**: Apex rally raider, Raptor trophy truck, Sandviper buggy, Mammoth monster rig.
- **The Arrakeen Run** (~2.5 km, about 85 s a lap), from the spaceport out into the deep desert and back:
  Arrakeen Spaceport → the Minor Erg (a crashed ornithopter on the racing line) → **the False Wall** (three switchbacks up
  the Great Dune, rock fins between the legs so nobody cuts across, then the Leap off the summit) → **the Broken Land**
  (the ribs of a wrecked harvester, then a boulder slalom across the road) → **Habbanya Ridge** (out into the rim mountains:
  a rough road, two ramps, then a knife-edge ridge with steep falls either side) → **the Red Chasm** (a slot canyon with a
  gap in the floor: hit it at 100+ km/h or fall in and lose time) → Sietch Tabr (past the Fremen mesa) → **Shield Wall
  Pass** (tight chicanes between sheer walls, under a natural arch) → the Bled (spice blows, a working harvester, another
  wreck) → Tanzerouft (the whoops) → the Old Testing Station (ruins, jump through the gate).
- **Arrakis around you:** the Shield Wall across the northern horizon with the Arrakeen Keep at its foot, two moons,
  a Coriolis storm building in the east, Wadi Rum-style jebels, ornithopters on patrol, a carryall that lifts the harvester
  clear when a worm comes, thumpers drumming in the deep desert, and a worm cruising the dunes with Fremen riders.
- 8 racers per race. When nobody is playing, the title screen runs an attract race with cinematic cameras.

### Maps
**MAP** in the lobby opens the map picker. In a session the host picks, and every screen moves to that map (the page
reloads into it, keeping its seat and its phones). Each screen remembers the last map.
- **Arrakis**: the Arrakeen Run above, at golden hour.
- **Shattered World** (~2.4 km): a broken planet at dusk, where a great battle shattered the crust and pulled its moon
  down. It plays and looks nothing like Arrakis:
  - **The ground**: no sand. Plates of dark bedrock heaved and tilted at angles, ochre dust drifted over the flats, black
    cracks, and here and there the molten core glowing up through them. The old roads are basalt slabs with a line of cold
    light still burning along each edge; the track arrows are cyan. At the rim the crust is shoved up into tilted shards.
  - **The sky**: heavy gold haze low down, teal overhead, a planetary ring system arcing across it (with the planet's
    shadow on it), a second small moon, a belt of drifting debris, and the broken moon trailing its pieces.
  - **The course**: the Citadel Steps (under a start gate whose lintel floats) → the Dead Road → **the Fallen Ring** (fast
    sweepers under the Great Arch) → **the Tower Graveyard** (a toppled tower across the road, a rubble slalom, the slab
    jump) → **the Crash Site** (a hairpin round a burning starship) → **the Rift** (a canyon, then the Fissure: jump the
    molten gap) → **Moonfall** → **the Gravity Well** (a raised causeway under floating rock and ruin) → **the Last Hall**
    (chicanes between canyon walls).
  - **Its own hazards**:
    - **Moonfall**: the moon is still coming down. On the Moonfall stretch (and now and then anywhere in the open) a
      ring of gold light marks the road where a piece will land; 1.7 s later a fireball hits it and throws whatever is
      inside. Swerve. The host calls them and every screen sees the same strikes; the sharper AI drivers dodge too.
    - **Low gravity** in the Gravity Well (42 %): the ramps throw you high and far. Don't float off the causeway.
    - **Sorcerers' portals in awkward places**: six spinning rings of sparks, none of them on the racing line. Get
      through one (either way) and you come out further round the course with three seconds of turbo, while a ring
      flashes open behind you. THE ARCH GATE (off the far left edge of the Great Arch ramp: take it wide, flat out),
      THE GRAVEYARD GAP (side-on at the edge of the boulder slalom), THE WRECK RING (out on the rough inside of the
      Crash Site hairpin), THE FISSURE GATE (over the Fissure, hard against the canyon wall: jump the gap on the
      wrong side), THE CRATER RIM (up a crater rim beside Moonfall, where the strikes land) and THE SKY GATE (high over
      the Gravity Well ramp: only a flat-out, low-gravity leap reaches it). Driving the normal line you'll miss them all.
  - **The Leviathan instead of the sandworm**: a colossal armoured sky-serpent (gunmetal plates, bronze edges, cold
    light in its seams, blades down its back, fins, a tail fluke, a skull with tusks, rows of eyes and a jaw that drops
    open). It tears a rift in the sky and pours out of it, swims down toward its prey, picks its spot (a red ring on the
    ground) and dives across it, skimming the ground, then climbs away into another rift. Same rules as the worm: it
    hunts the noisy and the leader, and cover (the rock sections) saves you. A giant one crosses the far sky now and then.
  - **Its own words**: LEVIATHAN ALERT instead of worm alert, AETHER instead of spice, CALL LEVIATHAN instead of call worm
    (at a full ride meter it comes out of a rift, you hook it when it turns green, and ride it on its back low over the
    ground). The ride music is the synthesised piece in a heroic major key (never the desert clip).
- `/?map=shattered` or `/?map=arrakis` opens a map directly (for testing).

## Mechanics
Three bars, one meter and one dial. Everything else is the road.
- **HEALTH** (green): rams and enemy powers take it. At zero you're knocked out for 1.5 s, then you're straight back on
  the road with a moment of shield. It repairs slowly on its own, and the glowing blue caches by the road heal 35.
- **BOOST** (orange): hold boost to burn it. It refills on its own after a moment off the button; spice motes, spice
  seams (a free rush) and spice blows (a launch from the sand) top it up.
- **Hits never take the wheel away:** a stun, a meteor or a shield bash is a short wobble (0.7 s at most) with weaker
  steering and throttle. You keep driving through it. (A worm that catches you, or a full knockout, is the 1.5 s out.)
- **Hero abilities:** every driver has an ATTACK and a DEFEND that share one charge dial (left of the screen, fills over ~18 s).
  Keys **Q** / **E**, gamepad d-pad up / down, or tap the buttons under the dial. AI racers use theirs too.
  **Long range:** shots lock on to the nearest rival down the road, in sight or not (missiles, shield throws and stings
  ~420-450 m, Hawkshot's arrow 650 m). A locked shot follows the road round the bends, then homes in. Thunderstrike reaches
  240 m, Solar Flare 170 m, Thunderclap 46 m.
  | Hero | Attack | Defend |
  |---|---|---|
  | Iron Maverick | Micro-missiles (3 homing rockets) | Repulsor shield |
  | Captain Valor | Shield throw (ricochets) | Shield up (rams hit 2×) |
  | Thorvald | Thunderstrike (3 bolts) | Storm call (speed + zap aura) |
  | The Bulk | Thunderclap (shockwave) | Rage (unstoppable) |
  | Black Viper | Viper sting (stun dart) | Vanish (cloak) |
  | Hawkshot | Explosive arrow | Smoke arrow (slows chasers) |
  | Little Viper | Sticky mines | Field kit (repair + boost) |
  | Winter Wolf | Arm slam | Iron grip |
  | Red Guardsman | Shield bash (charge) | Red armour |
  | Agent Valor | Shield strike (stun) | Serum rush (speed) |
  | Glitch | Phase jump (blink ahead) | Intangible |
  | Maskmaster | Mimic (copies the attack of the car ahead) | Counter (reflects hits) |
  | Sentinel | Solar flare (glare) | Golden aura |
- **WORM ALERT** (top of the screen; it fades back when it's empty): driving fast on open sand fills it, rock empties it.
  When **your** meter is full, the worm hunts **you**: one rule, nothing random. Watch for the travelling sand bulge, then
  the swirling vortex. Swerve, brake or boost to dodge, or reach rock to be safe. Rock sections (straight, graveyard,
  canyon, ruins) say so on their banner. (Between hunts a hungry worm may go after an AI racer, never a player.)
- **RIDE** (blue bar, real players only): big air, clearing the Red Chasm, a clean run through a hard section (False Wall,
  Broken Land, Habbanya Ridge, Shield Wall Pass), escaping a hunt, near misses and knockouts fill it, quietly (the bar
  glows). Getting knocked out costs some. When it's full:
  1. **Call the worm when you choose:** **T** (gamepad d-pad left/right, or the **CALL WORM** button), on open sand.
     It surges toward you; the HUD counts the metres down. Run onto rock and it waits for you.
  2. **At 50 m everything turns GREEN** (the marker over its head, a ring and a pillar of green light, the HUD, the
     phone's buttons). One tap or click anywhere (or Q/E, the d-pad, a green phone button) and you're on.
     It never takes you without a tap: it rears up in front of you and waits 4 s, then sinks away. Your meter stays full,
     so call it again whenever you like.
  3. **Riding** (10 s at ~330 km/h): it runs the course and you steer it across the road to line up rivals. It eats any
     car in front of it and smashes boulders, cairns, masts and wrecks out of its way (they rise back out of the sand
     once it has gone). Press **BRAKE** to jump off whenever you like; either way you're back in the car at full speed,
     pointed down the road.
  A good driver fills the bar once a race. AI racers never earn it.
- **Race music:** four tracks from MintoDog's *For Racing Game* collection on OpenGameArt (CC0: free to use, no credit
  required): *Sunny City*, *Joyful Jungle*, *Hot Roadway [Remake]* and *Pure Raceway*, in `public/sfx/music/`. Every race
  starts a random one, never the track that just played, and all four come round before any repeats (remembered on each
  screen). They're loudness-matched (-16 LUFS) AAC files and stream rather than decode, so phones don't hold them in memory.
- **Ride music:** put your own track at `public/sfx/worm-ride.mp3` (or `.m4a`/`.ogg`/`.wav`) and, optionally,
  `public/sfx/worm-ride.json` with `{ "start": 95, "volume": 1.5 }` to jump to the part you want. Both are gitignored, so
  they stay on your machine. Without them an original synthesised piece plays. Keep the clip short (under a minute):
  every screen, phones included, decodes the whole file into memory.
- Drift (hold while turning) charges a mini-turbo. Clean landings give a small boost.

## Accounts, drivers and ranked play

- **Accounts** (SIGN IN in the lobby) keep your name, unlocked drivers and race history. Click your name for your **profile**: last match, wins, podiums, best times per map, ranked rating, and which drivers you own.
- **Drivers** come in three tiers (`src/shared/catalog.ts`, the one place prices live):
  - **Starter**, free: Captain Valor, Black Viper, Hawkshot, Little Viper, Agent Valor, Red Guardsman.
  - **Elite**, ₦500: Iron Maverick, Thorvald, Winter Wolf, Maskmaster.
  - **Legendary**, ₦1,000: The Bulk, Glitch, Sentinel. These are the strongest kits.
  Unlocking is a one-time payment per account through Bachs, and needs an account. Everyone racing on your screen can use your drivers. AI drivers use the whole roster.
- **Bots**: the host can switch them off (BOTS: ON/OFF) for a people-only party race.
- **Ranked 1v1** (signed in): the server pairs you with another queued player in a private session. There are no bots, no phone controllers, and nobody else can join. The race starts on its own. A result counts toward the rating (Elo) and the **leaderboard** only when both screens report the same race with opposite results. Bot races and party races never reach the leaderboard.

## Production

```bash
npm ci && npm run build
cp .env.example .env     # Bachs keys, APP_URL, DB path
npm start                # node server/prod.ts → http://0.0.0.0:8080
```

One Node process (23.6 or newer; it runs the TypeScript directly) serves the built game, the API and the WebSocket relay. Put HTTPS in front of it: Cloudflare Tunnel, Caddy, nginx or a load balancer, because phones need HTTPS for tilt and install. Or set `TLS_CERT`/`TLS_KEY`. Data: set `DATABASE_URL` to a Postgres database and every server (say one in Lagos, one in Europe) shares the same accounts, purchases, ratings and leaderboard. Without it, a SQLite file in `data/` is used, which suits development or a single box (keep `data/` on a persistent disk). `REDIS_URL` adds a cache shared by the servers (sessions, ratings, leaderboard, sign-in limits) and makes a logout on one server end that session on all of them at once. Race rooms live on the server that created them, so friends join the same server by room code. `npm run db:copy -- data/dunesday.db postgres://…` moves an existing SQLite database into Postgres. `npm run test:multi` runs two servers against one Postgres and Redis (needs `TEST_DATABASE_URL`, a database whose name contains "test", and `TEST_REDIS_URL`). `GET /healthz` reports rooms and sockets. Bachs webhooks go to `https://YOUR-DOMAIN/api/pay/webhook`.

`npm run build && npm run test:server` runs the backend test suite against a real server and a fake Bachs. It covers payments (including racing confirms against webhooks), unlock-once, matches, ranked verification, relay edge cases, a message flood and 300 connections.

## Graphics and phones
- **AUTO** picks a tier from the device and adjusts render resolution to hold ~60 fps (GRAPHICS in the lobby cycles AUTO/LOW/MID/HIGH).
- Phones render at 1.5× (low) to 2× (mid) their CSS pixels, so the image is sharp on dense screens. Auto mode backs off if the frame rate drops.
- What keeps it fast: the terrain and merged rock scenery are tiles (the camera and shadow pass skip what they can't see);
  lighter boulders below the high tier; small car parts drop out for far-off cars and never cast shadows; one shadow
  update per frame however many players share the screen (every other frame on low); a lighter terrain shader on low.
  On a typical race frame that took the phone tier from ~2.1M triangles / ~560 draw calls to ~0.8M / ~390.
- Dust on phones: a small screen fills up fast, and your own car's plume sits between the camera and the car. On touch
  screens dust thins out much sooner near the camera, puffs are lighter and smaller, other cars kick up less, and big
  bursts (worm breaches, landings) are trimmed. Sparks, spice and boost glows are untouched.

## Debug URLs
- `/?demo`: the player car drives itself
- `/?demo&ff=20`: fast-forward 20 s into the race
- `/?demo&ff=12&worm=3`: force a worm attack on you
- `/?probe`: simulate 70 s and report whether any car part ends up under the sand
- `/?q=low`: low-quality renderer (no post-processing, smaller shadows); the default on touch devices
- Console: `game.debugView = { pos, look }` pins the camera (`THREE` is on `window`)

## Layout
```
server/relay.ts      WebSocket relay that pairs the phone with the game screen (Vite plugin)
src/main.ts          bootstrap + phone link
src/controller.ts    phone controller page
src/game/maps.ts     the maps: each circuit, height field, ground/rock colours, sky and light; which one is loaded
src/game/world.ts    track geometry, sections, banking, the heightfield, rock safe zones (from the loaded map)
src/game/terrain.ts  procedural sand / road / rock shader
src/game/env.ts      sky, height fog, sun, image-based lighting
src/game/post.ts     bloom, sun glare, grading, speed blur
src/game/props.ts    shared scenery (canyon walls, boulders, beacons, spice seams/blows, path arrows) + the Arrakis landmarks
src/game/shattered.ts  the Shattered World: ring megastructures, towers, crashed ship, lava, floating debris, ruins, meteors
src/game/leviathan.ts  the Shattered World's leviathan: the hunter, the ridden one, the beacon call
src/game/leviathanModel.ts  the leviathan's armoured body, fins and head
src/game/portalFx.ts   spark-ring portals and the leviathan's void rifts (shaders)
src/game/portals.ts    sorcerers' portals in awkward spots: teleport + boost (Shattered World)
src/game/moonfall.ts   pieces of the moon striking the road (Shattered World)
src/game/dune.ts     Shield Wall, Arrakeen Keep, spaceport, ornithopters, harvester + carryall, worm riders, thumpers, storm
src/game/cars.ts     the four car classes, wheels, liveries
src/game/heroes.ts   driver roster, rig, costumes, poses (incl. the worm-riding pose)
src/game/abilities.ts hero abilities: definitions, projectiles, hazards, effects, AI use
src/game/ride.ts     riding a sandworm (and the water cache model)
src/game/wreck.ts    what a ridden worm smashes: debris, rubble you can drive through, rising back out of the sand
src/game/chunk.ts    splits the terrain and merged scenery into tiles so off-screen parts are skipped
src/pwa.ts           installable app + full screen (game screen and controller)
src/btnsize.ts       touch button sizes (saved per device, shared by the controller and the game)
src/game/trial.ts    the Maker Trial: thumper, wormsign bulge, timing constants
src/game/wormModel.ts sandworm model (armoured body, three-petal maw, teeth, skin shader), shared by every worm
src/game/car.ts      arcade buggy physics
src/game/worm.ts     sandworm model + AI (stalk → tell → breach), and the colossal background worm
src/game/game.ts     flow, race loop, AI, pickups, pads, geysers, camera, effects
src/game/fx.ts       particles + tyre tracks
src/game/hud.ts      HUD, driver select, minimap, menus
src/game/audio.ts    synthesised sound
```
