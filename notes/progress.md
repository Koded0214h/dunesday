# Dunesday: Progress Log & Roadmap

*Last updated: 2026-12-01. Covers session 1: research, the first playable build (PR #1), then multiplayer, the phone cockpit and edge-case fixes.*

---

## 1. Where we are (TL;DR)

A playable 3D desert kart racer runs in the browser. Your phone is the controller: scan a QR code and steer by tilt, buttons or joystick. You race 5 AI buggies over 3 laps on one track. The core loop works: collect spice to boost, protect your water, and don't make enough noise to wake the worm.

- **Run:** `npm install && npm run dev`, then open https://localhost:5173 (accept the certificate warning)
- **Branch:** `koded/dev`, merged into `main` via [PR #1](https://github.com/Koded0214h/dunesday/pull/1)
- **Stack:** Vite 8 + TypeScript + Three.js r187. No physics engine: the arcade physics is custom. All models and audio are generated in code.

---

## 2. What was done this session

### Research
- Wrote `notes/notes.md` covering Dune lore → mechanics mapping, items, drivers, modes, scoring, HUD, tech stack, assets, IP caveats and sources.

### World (`src/game/world.ts`)
- Procedural dune heightfield: 1000 m square, 321×321 grid, simplex noise with diagonal ridges.
- Closed track spline (about 1.8 km) with smoothed elevation and **3 jump ramps**.
- Terrain blends from the flat road into the dunes, with berms on the shoulders.
- **4 rocky safe zones** on the circuit. Worms can't breach there and tremor drains there.
- Surface types: `track` / `sand` / `rock`, each with its own top speed, grip and drag.
- Height lookup matches the rendered triangles exactly. A spatial hash finds the nearest track point quickly.

### Vehicles (`src/game/car.ts`)
- Arcade buggy model:
  - throttle, brake and reverse
  - lateral grip
  - slope gravity
  - jumps and air control
  - landings, with a clean landing giving a mini-boost
- **Drift** (hold while turning) charges a mini-turbo.
- **Boost** burns spice.
- **No sinking into sand:** the car rides on all 4 wheel contacts, tilts to the ground plane, and the model lifts on twisted crests.
  - Verified with `?probe`: no body part ever goes under the sand. Worst tyre is 5–19 cm, which is the intended squash.
- Knockback and stun when a worm hits.

### Sandworm (`src/game/worm.ts`)
- 34-segment body that follows its head like a rope, with a petal mouth that opens and rings of teeth.
- Behaviour: **stalk** (a sand mound closes in) → **tell** (a 0.7 s sand vortex marks the eruption point, so you can swerve, brake or boost) → **breach** (erupts, arcs over and dives).
- Gives up if the target reaches rock. Ambient breaches happen in the distance for spectacle.

### Race (`src/game/game.ts`)
- 6 racers: you plus 5 AI. You start at the back.
- 3-2-1 countdown with a camera swoop and a launch boost.
- Lap and position tracking with protection against shortcuts and driving backwards.
- Finish, then a results screen with times and score.
- AI: follows the track with a lookahead, wanders its lane, slows for hairpins, boosts on straights, rubber-bands against you, dodges worms, and respawns if stuck.
- Pickups: spice crystals (rows and racing-line diagonals) and water caches, which respawn.
- Resources:
  - **Tremor:** speed on sand and boosting fill it. Rock drains it.
  - **Water:** worm hits and crashes cost it, and open sand slowly drains it. At 0 you're dehydrated and stall.
- Scoring: spice +5, drift boost +25, clean landing +15, ram +50, safe on rock +150, near miss +200, plus finish-position points.
- Collisions: car vs car, and car vs rocks and harvesters.

### Visuals & effects
- Procedural models:
  - buggies with roll cage, driver, glowing spice tank and pennant
  - the worm
  - rocks and spires
  - mesas
  - abandoned harvesters
  - start arch
  - track-side flags
  - a sky dome with a sun
- Effects:
  - tyre tracks that fade over time
  - sand spray from the wheels
  - glowing spice trail when boosting
  - drift sparks
  - landing dust
  - pickup bursts
  - wind-blown sand
- Camera: bloom on desktop, speed lines, wider view when boosting, camera shake, red warning glow when the worm is near.
- Synthesised audio: engine, wind, worm rumble and roar, pickups, countdown.

### HUD (`src/game/hud.ts`)
- Position, lap, timer, speed, water and spice meters, tremor bar with a "WORM SIGN" warning, minimap with a worm marker, pop-up messages, countdown, menu with QR pairing, results table, mute button.

### Phone controller (`src/controller.ts`, `server/relay.ts`, `src/net.ts`)
- A WebSocket relay built into the Vite server pairs the phone and the game screen with a 4-letter code and a QR code.
- Steering modes: **Tilt / Buttons / Joystick**, chosen on the join screen and switchable mid-race. Tilt has centre and invert buttons.
- Auto-accelerate. Buttons for BOOST, DRIFT and BRAKE, plus START and RESET.
- Mini meters on the phone, haptics (hits, jumps, worm), and the screen stays awake.
- The room code stays the same across reloads, and the phone reconnects automatically. Tested with a scripted phone.
- **Fullscreen:** Android goes fullscreen and landscape on Connect, and on any later tap. On iPhone you need Add to Home Screen; the manifest is included and a tip shows.
- HTTPS (self-signed) because phone gyroscopes need a secure page.

### Other inputs
- Keyboard, gamepad, and on-screen touch buttons when playing directly on a phone.

### Debug tools
- `?demo` (the player car drives itself)
- `?demo&ff=20` (fast-forward)
- `?demo&ff=12&worm=3` (force a worm attack)
- `?probe` / `?probe=offroad` (sinking test)

### Bugs fixed during the session
- Cars and camera dipping under the sand → 4-wheel sampling, plus clamping the camera above the terrain.
- Phone dropped on every reload → the code stays the same, the new page takes over the room, and there's an 8 s grace period.
- Dust balloon-growth (particles grew about 15×) → growth is now linear.
- Tyre tracks too dark → lighter and thinner.
- Rock geometry tearing into shards → rock shapes are now distorted per vertex position, so faces stay joined.
- Worm hits were unavoidable → added the vortex tell and reduced the hit radius.
- Steering-mode highlight not initialising.

---

## 2b. Update: multiplayer, cockpit, edge cases

### Multiplayer sessions
- **One session, many players.** Each session has a 4-letter code. Any number of *screens* can join it: a laptop, a TV, or a phone playing on its own. Each screen can also have phone *controllers*.
- **Laptop + phones:** each phone controller attached to a screen gets its own player. With 2–4 phones the screen splits (side by side or 2×2), and each player gets a mini HUD.
- **Phone-only:** open the site on a phone and play with the on-screen buttons, or turn on TILT. Other phones join with the code (lobby → JOIN SESSION, or the "PLAY ON OWN PHONE" QR code).
- **Who runs what:** the first screen is the host. It runs the AI, decides what the worm does, and controls start and finish. If the host leaves, the next screen takes over.
- Each screen simulates its own cars and sends their state 20 times a second. Other screens smooth those positions out between updates.
- Car-to-car bumps only push the cars that the screen simulates itself.
- Worm decisions (hunt / tell / give up / ambient) are sent as events. Every screen plays out the eruption the same way, and hit checks run only for each screen's own cars.
- Pickups are local to each screen.
- New lobby: racer list (name, device, host), join box, QR tabs, and a "try next address" option for the LAN IP.

### Phone controller → realistic cockpit
- **Steering wheel.** Three modes: tilt (centre + invert), ◀ ▶ buttons, or **drag the wheel** with your thumb (it springs back when you let go).
- **Pedals:** GAS and BRAKE. An AUTO GAS toggle (on by default) lets you ignore the gas pedal.
- **NOS** push-button for boost (greys out when spice is empty) and a **handbrake lever** for drift.
- **Dashboard:** position, lap, analog speed dial (glows while boosting), **minimap** (track, rocks, every car, worm marker), spice and water gauges, and a WORM warning light (warm → flashing red).
- Name entry. Phones keep their id when they reconnect, so they stay attached to the same screen across reloads.
- `controller.html?preview` shows the cockpit with sample data.

### Edge cases fixed (from §3)
- Lap counting uses **10 checkpoint sectors in order** (one can be skipped). Driving backwards or taking shortcuts doesn't count. Shows a WRONG WAY warning.
- Results no longer show DNF straight away. After you finish you see *live* results ("racing…") while your car cruises on autopilot.
  - The host ends the race when everyone has finished, 8 s after the last human finishes, or 30 s after the first human finishes.
  - Unfinished cars get an estimated time (shown with `~`).
- RESET has a 3 s cooldown. **Auto-recover** when stuck (4 s), lost in the desert (8 s), or past the world edge (TURN BACK warning, push back, then recover).
- Worm: 4 s immunity after a respawn and 3 s after a hit. It gives up on a car that respawns. **Near miss** now requires the eruption to be within 35 m and you not being hit. Ambient eruptions stay 60 m clear of every car.
- Car-to-car pushes are capped and rocks are resolved last, so cars can't be shoved into a rock.
- The axle-switch micro-hop is fixed: vertical follow speed now comes from the centre height.
- AI steers around rocks and harvesters.
- LAN address picker ranks Wi-Fi addresses above VPN/Docker ones.
- "Click anywhere for sound" hint when the browser blocks audio.
- Pause is disabled in multi-screen sessions.
- Starting is blocked while a screen is still joining a session (it used to start a solo race).

### Debug
- `?debug` writes errors and live state (`room`, `leader`, every car `[id, Local/Remote, x, z, lap, net age]`) into hidden `<pre>` tags.
- `/api/rooms` lists the live sessions. Run the server with `RELAY_DEBUG=1` to log joins.

---

## 2c. Update (2026-12-01): phones as full screens, knockouts, hungry worm
- **Phones join as their own full screen** (QR → `/?join=CODE`): own camera, HUD, minimap, all opponents. The lobby no longer offers "phone as controller" (pad code in `controller.ts` is still there, just not linked).
- **Name tags** float over every car (hidden over your own).
- **Knockouts**: cars have ARMOR. A hard ram (closing speed > 7 m/s) damages whoever got hit more; boosting hits harder. At 0 the car is knocked out (barrel-roll, 2.2 s), respawns with a 3 s blinking shield (no collisions). Each screen damages only its own cars and broadcasts `{t:'ko'}`; every screen plays `public/sfx/knockout.m4a` (real-knockout-sound.m4a, untrimmed, volume-normalised).
- **Worm**: a worm hit is now a knockout. The worm also gets *hungry*: if it hasn't hunted for 25–40 s it picks a human (usually the leader) even without full tremor.
- **AI jitter**: wandering steering error, reaction lag, and the odd mistake (run wide / lift / brake for nothing). Skill range 0.86–0.97.
- **Fixes**: cars no longer reverse during the countdown/lobby (held with `hold` input); countdown runs on the real clock and followers jump to GO when the leader does; phone HUD rearranged for short landscape screens.

## 2d. Update (2026-12-01): graphics overhaul merged into multiplayer
- `graphics-overhaul` (hero drivers, cars, new Khaldar Grand Loop, env/post, colossus, showroom) was built on the old single-player game. It is merged with our multiplayer `game.ts` as the base: heroes travel in the roster/race spec (`hero` index), AI drive unpicked heroes, the lobby backdrop is their attract-mode race with cinematic cuts, the driver select opens from the lobby (DRIVER button) or results (CHANGE DRIVER).
- Worm sync events were re-applied on their bigger worm; the colossus is local scenery only. Geysers run off the wall clock so screens agree.
- The worm favours the race leader: notices them at 65 tremor (others 100), 80% of hungry hunts go for them, and it gets hungry again sooner.
- **Graphics tiers** (`src/game/quality.ts`): Low / Mid / High + Auto (default). Auto detects from GPU/memory/cores, then adapts render resolution to hold ~60 fps and drops a tier if needed. Lobby GRAPHICS button cycles and remembers; `?q=low|mid|high` overrides.
- Sound: engine pitched up with a harmonic so laptop/phone speakers play it, louder master, quiet engine in the lobby, "click for sound" hint in the lobby.

## 2e. Update (2026-12-01): make it Arrakis
- **Places:** sections renamed to Arrakis locations: Arrakeen Spaceport, the Minor Erg, the Broken Land, Sietch Tabr, Shield Wall Pass, the Bled, Tanzerouft, Old Testing Station. Banners say "ROCK · SHAI-HULUD CANNOT FOLLOW" / "OPEN SAND · WALK WITHOUT RHYTHM".
- **No more race-circuit look:** gantry, striped posts, chevron boards, tyre stacks, flags and painted grid are gone. Start/finish is a brutalist Arrakeen gate with spice-lamp start lights; Fremen cairns and beacon masts mark the route; the road is a caravan trail with drifting sand.
- **Scenery (`src/game/dune.ts`):** Shield Wall escarpment across the north with the Arrakeen Keep and city; spaceport by the start (pads, hangar, parked thopters); ornithopters on patrol (one shadows the race leader); a harvester + carryall that lifts it clear before a colossal worm takes the spot; a worm cruising the dunes with Fremen riders; thumpers; Coriolis storm on the horizon; two moons.
- **Props:** Sietch Tabr mesa (hidden entrance, windtraps, Fremen watchers), Broken Land harvester wreck, brutalist testing station, Wadi Rum-style jebels and sandstone colouring.
- **Pickups/hazards restyled:** spice seams (was boost pads, toast SPICE RUSH!), melange motes (was crystals), spice blows that swell before erupting (was geysers, toast SPICE BLOW!).
- **Multiplayer:** spice blows stay on the wall clock and only launch each screen's own cars; the harvester cycle and the riding worm also run off the wall clock so every screen sees the same thing. On the Low tier the riding worm reshapes every 3rd frame, scenery particles drop to 40% and one thopter is hidden.
- **Fixes:** each rock style gets its own shader program (they were sharing one, so concrete rendered as canyon rock); paving no longer bleeds onto sand sections; driver chip filled at startup and shown in the hero's accent colour; arrow keys step the driver grid once per press.

## 2f. Update (2026-12-02): hero abilities + the Water of Life
- **Account power-ups removed** (shop, `/api/shop*`, `/api/inventory/use`, the `inventory` table, the POWER-UPS sheet and the race tray). Accounts/sign-in stay. Existing databases keep their old `inventory` table harmlessly.
- **Hero abilities** (`src/game/abilities.ts`): one charge dial per car (left side, ~18 s to fill, 35% head start at GO), spent on ATTACK (Q / d-pad up / button) or DEFEND (E / d-pad down / button). 13 heroes × 2 moves: homing projectiles (missiles, ricocheting shield, arrow, sting dart, heavy shield), area hits (lightning, shockwave, solar flare cone, arm slam), hazards (mines, smoke), self buffs (guard, phase/cloak, aura, rage, bash charge, speed, grip, reflect), blink.
  - Net: the user's screen picks targets and broadcasts `{t:'ab'}`; every screen plays it out. Hits are decided only by the screen owning the target (`abilityHit`), which broadcasts `{t:'abfx'}` (projectile/mine resolved, ricochet target) and `{t:'abnote'}` (tell the attacker). Reflected hits on a remote attacker go as `{t:'abhit'}`.
  - Statuses live on `car.ab` and count down on every screen. Guard/rage/phase/riding make a car untouchable (rams, knockouts, ability hits); rage/bash triple ram damage; auras and bashes hit on contact.
  - AI spends a full charge: defend when hunted/targeted/low armour, attack when someone is in range.
- **Water of Life** (`src/game/ride.ts`): water canisters replaced by two vials per lap hidden in rings of spice (respawn 38 s). Drinking one = ride a sandworm for 12 s (`car.ride`): faster surface model, untouchable, worm-immune, eats any local car within 7.5 m of the mouth (knockout credited to the rider). The car keeps simulating; the model is swapped for a worm + the hero in a riding pose with maker hooks. Ends with a mini-boost so there's no slowdown. Synced by `{t:'ride'}` + a snapshot flag (bit 256). Water now only drains on open sand (0.8/s).
- **Only humans can drink the Water of Life** (`car.human`); when someone on another screen starts a ride, the vial near them disappears here too.
- **Ride music:** `Sfx.wormRide` plays `public/sfx/worm-ride.{mp3,m4a,ogg,wav}` if present, from `start` seconds at `volume` (read from `public/sfx/worm-ride.json`). These files are gitignored (each player brings their own). Otherwise an original synthesised piece plays: brass hits, taiko, a choir moving i–VI–VII–i, and a solo voice that climbs over a climax at ~7 s. The car engine is silent while riding.
- **Service worker fix:** `/sfx/*` was cache-first and cached the dev server's HTML fallback for missing files, so a track added later never played. It now never caches `text/html` for assets and never caches `/sfx/worm-ride*`. Cache bumped to `dunesday-v2`.
- **Sandworm model rewrite** (`src/game/wormModel.ts`; `worm.ts` re-exports it): a denser tube with deep overlapping armour rings, a procedural skin (plates, seams, occlusion, sand caked in patches, a paler belly, raw flesh inside), lips, three armoured lobes lined with curved baleen teeth, and a short glowing gullet. Teeth are anchored at their base (they used to poke out through the shells). Normals are computed analytically (about 0.3 ms per worm per frame on an M-series Mac).
- **Rider fix:** the riding hero's orientation is set as yaw/pitch/roll directly. lookAt plus overwriting `rotation.z` flipped the figure upside down (buried in the worm) for some headings.

## 2g. Update (2026-12-02): the Maker Trial and a harder, longer track
- **Water of Life is earned, not collected.** The ground vials are gone. Real players fill `car.honour` (0–100) on their own screen via `addHonour` (big air on landing, the chasm, clean gauntlet runs, worm escapes, near misses, knockouts, +0.25 per spice; −20 when knocked out). At 100 on open sand, `beginTrial`: a thumper plus a wormsign bulge (`trial.ts`, drawn on every screen via `{t:'trial', id, st:'begin'|'end'}`). It arrives at `CALL_TIME` (6 s); attack/defend within ±`HOOK_WINDOW` (0.2 s) of arrival = `startRide`. Early (once the ring is up) or late = swallowed (worm knockout). Fleeing to rock or being knocked out ends it too, and honour drops back to 15/30/50. While a trial runs the ability buttons are the hook, the hunting worm leaves you alone, and other toasts are held.
- **Water caches** (`WATER_AT`, +35, all cars) replace the vials as the only water refill.
- **Track v2 (2,509 m, was 1,986 m)**: new control points; every control-point reference in dune.ts/props.ts/world.ts was renumbered. New sections in `SECTIONS` carry `tip`, `gauntlet`, `rough`. Hard parts:
  - False Wall switchbacks (11–12 m hairpins), with rock fins between the legs (colliders) to stop cuts.
  - Boulder slalom in the Broken Land: pairs of boulders blocking alternate halves of the road.
  - Habbanya Ridge: a rough road (part of the raw terrain kept), two kickers, and `RIDGE` raised 6 m with a 9 m shoulder (`track.shoulder`) so falling off is steep.
  - The Red Chasm (`CHASM`): a lip, a 24 m gap, the floor 11 m down (`track.pit`). Dropping below the far lip while over the gap = knockout (`'fall'`), respawning 60 m back. You need about 100 km/h to clear it; AI fall about 1 time in 10.
  - Shield Wall chicanes (12 m radius, 8.5 m half-width).
  - Crashed ornithopters (colliders, smoke) on three fast stretches, and rock massifs inside the Habbanya loop.
- **Physics tweak:** the first contact on landing takes at most 2 m/s of upward speed (`car.ts`). It used to fling cars up to 18 m/s when they touched down onto higher ground, such as the far wall of the chasm.
- Canyon wall ribbons now hug the inside of tight bends (curvature clamp + no noise), so they don't fold into shards.

## 2h. Update (2026-12-04): phones, install, an unstoppable worm, long-range powers
- **Phone controller: thumb wheel.** The powers and thumper used to sit in the middle dash, so you had to look down. Now
  the right side is a wheel: NOS (GAS with auto gas off) big in the corner, then BRAKE, DRIFT, ATTACK, DEFEND and THUMPER on
  an arc around it (laid out in JS from the column size: `layoutWheel()` in `controller.ts`). The power rims are the charge
  dial and the thumper's rim is the honour bar. In the trial the power buttons turn gold and act as HOOK. Haptics fire for
  power ready, full honour and the hook. The dash keeps the readouts and the lobby driver picker.
- **Phone as its own screen (multiplayer phones):** the same wheel in the game HUD (`.twheel`, `Hud.layoutWheel()`), so
  powers are under the thumb there too. The ability dial stays top-left as a readout.
- **Worm ride:** 16 s (was 12) at 92 m/s (~330 km/h; a boosting car does ~55 m/s). `Car.rideStep()` runs the worm on a
  rail along the course (its own speed `rideV`, lane `rideLane` steered by the rider, eased onto the line so hairpins
  round off). It never takes off, ignores rocks and canyon walls, skips the chasm check, and never dismounts over the gap
  or inside a rock. At the end it hands back pointed down the road at ≤54 m/s. No wormsign builds while riding.
- **Wrecking (`wreck.ts`):** the worm's head smashes what it touches. Boulders, cairns, beacon masts and the crashed
  thopters burst into tumbling debris, drop flat with the collider off (cars drive through the rubble), then rise back
  out of the sand once no worm is within 45 m and nobody is parked on the spot. Scenery too big to hide (mesas, ruins)
  throws rubble where the worm grinds through. It runs on every screen from the ride positions, so everyone sees it.
- **Powers reach much further:** `pickAhead` looks down the road (not just in the headlights): missiles 450 m, shield
  throws and stings ~420 m, the arrow 650 m. A locked shot follows the road (`aimPoint`) until it's within 75 m, then homes,
  with a sharper last-30 m turn so it doesn't orbit the target. Flight time is set from the road distance. The toast names the target.
- **Performance:** the terrain and the big merged rock meshes are split into tiles (`chunk.ts`), so the camera and the
  shadow pass skip what they can't see. Boulders use a 320-triangle mesh below the high tier (1280 on high); cairn pebbles
  80. Small car parts (<0.3 m) never cast shadows and drop out beyond 85 m. The shadow map renders once per frame
  (every other frame on low). The showroom spotlight is removed from the scene outside driver select. The terrain shader
  gets a `LOWQ` define on low (ripples and lumps only close up). Measured on a race frame at the low tier: ~2.1M
  triangles / ~560 draw calls down to ~0.8M / ~390.
- **Sharper phones:** the render resolution range has a phone setting (`touchRatio`): low 1.5×→0.8×, mid 2×→1×, high 2.25×→1.2×.
- **Install + full screen (`pwa.ts`):** INSTALL APP (lobby) and INSTALL CONTROLLER APP (join screen) use the browser's
  install prompt, or explain Add to Home Screen on iPhone, or explain the certificate problem. FULL SCREEN button, F key,
  ⛶ in races (desktop), first tap on phones. The controller manifest has its own id/scope and PNG icons. The SW caches
  both pages (cache v3). Installing needs a trusted HTTPS address: `npm run tunnel` (cloudflared quick tunnel).
- **Not tested on real hardware yet:** install from a phone via the tunnel, the thumb wheel's feel, and frame rate on a mid-range Android.

## 2i. Update (2026-12-04): button sizes, a Maker Trial you can't miss
- **Button sizes (`btnsize.ts`):** two sliders, ALL BUTTONS 70-140 % and BIG BUTTON 75-130 %, saved per device and
  shared by the controller (SIZE in its top bar; the right column widens and the steering wheel gives up room) and
  the game's phone controls (BUTTON SIZE in the lobby, shown only on touch screens, with the controls previewed while you drag; the steering pads scale too).
- **Maker Trial is now unmissable:** once the worm is within `GREEN_DIST` (50 m, `GREEN_TIME` ≈ 3.9 s after the
  thumper) it goes GREEN everywhere: a green chevron, a pulsing ring and a pillar of light at its head, a green throat
  glow, "RIDE IT!" with green rings on the HUD, green screen edges, and green RIDE buttons on the phone, plus a chime
  and a buzz. Any tap then rides. Taps before green are ignored. If it arrives with no tap you're carried on anyway
  (`AUTO_RIDE` 0.35 s after arrival). Rock or a knockout pauses its approach (`MakerTrials.hold`; it keeps animating)
  instead of failing. The fail paths (fled / too early / too late) are gone.

## 2j. Update (2026-12-05): a session leaderboard you can trust

- **The bug**: on each screen, cars driven from *other* screens never updated their race progress. It stayed at
  their grid slot all race, so the board, the position readout, the phones, the AI's catch-up and the worm's
  "hunt the leader" all ranked them wrong. Remote cars now take progress from their owner's lap count plus
  where they're drawn.
- **One race clock**: the relay answers clock pings (`{ping}` → `{t:'pong'}`), every display syncs to the server
  clock, and the host schedules GO on it (`RaceSpec.goAt`). The lights go out together, and the timer and finish
  times match on every screen (to the millisecond).
- **Official results**: the host freezes the result at the flag and sends it with `end` (time, who had finished,
  how far everyone else got). A finish from before the flag whose news arrives late still counts, on every
  screen. Place points come from that final order.
- **Live results**: once you finish, the list keeps updating (positions, LAP x/3) until the race ends, and the
  30 s wait starts when the first human on *any* screen finishes.
- **Layout**: on windows up to ~800 px tall the power dial covered the bottom of the board. It now moves under
  the board, or beside it on short windows.
- **Lapped-rival immunity**: a car a full lap (or more) ahead of an attacker can't be hurt by that attacker's powers.
  It's never picked as a target, shots fly straight through it, and area hits and contact hits are blocked
  (`lappedBy` in abilities.ts, checked in `abilityHit`). This applies to bots and humans; the leader can still hit
  the car it lapped.
- Verified with two headless screens in one room: the same board, the same countdown and race time, and
  identical final results.

## 2k. Update (2026-12-05): 8-way split screen, and a clear choice between split screen and multiplayer

- **Up to 8 players on one screen** (`MAX_LOCAL = 8`), one phone controller each. Layouts: 2 side by side, 2x2, 3x2
  and 4x2, turned round on a portrait screen. With an odd number the short row's screens are wider, so there's no
  empty hole. Panels switch to compact text on small screens. A 9th phone is told the screen is full.
- **A lobby switch for how phones join** (above the QR code, stored in `dunesday-phones`):
  - SPLIT SCREEN: the QR opens `controller.html?room=CODE&d=<this screen>`, so the phone is a controller attached
    here, and the lobby shows "n/8 joined".
  - MULTIPLAYER: the QR opens `/?join=CODE`, so the phone is its own screen in the session.
- The lobby's pairing box gets more compact on shorter desktop windows so it doesn't cover the buttons.
- Tested headless: 8 relay pads on one screen gave 8 views in landscape and portrait, the sim kept real time,
  and there were no errors. A real machine drawing 8 views is heavier: the graphics setting will step down
  on its own if needed.

## 2l. Update (2026-12-07): a second map, the Shattered World, and less dust on phones

- **Maps** (`src/game/maps.ts`): a map is a circuit (control points, sections, kickers, whoops, ridge, chasm, pads,
  vents, water, slalom), a height field, ground and rock colours, and a sky (sun, fog, ambient light, exposure).
  `MAP` is the map the page loaded with. The world, terrain shader, rock material, sky, dust colours and set pieces all
  build from it, so each system still builds once. Picking another map saves it and reloads. The Arrakis values were
  moved over unchanged.
- **Choosing**: MAP in the lobby opens a picker with a card for each map. In a session the host picks: the choice is
  sent as `{t:'map'}`, carried in the roster and in the race spec (`RaceSpec.map`), and other screens follow between
  races. The relay keeps a reloading display's seat for 20 s (it was 8 s), so the room, the host and attached phones
  survive the reload. Tested with two screens: both moved, same room and IDs, then raced.
- **The Shattered World** (`src/game/shattered.ts`), a dead world at dusk inspired by the user's brief (the battlefield
  planet where the sorcerer and the rest fought the Mad Titan), with original names and designs: the Great Arch (a
  ring girder standing over the road), a fallen ring lying in the central basin, ring arcs and colossal towers on the
  horizon, the Tower Graveyard (one tower bridging the road on stumps), a crashed starship fitted into the hairpin by a
  clearance search, ring girders across the Rift with the Fissure molten below, Moonfall craters with molten pools and
  heat haze, floating rock and ruin over the Gravity Well, colonnades and walls round the Citadel and the Last Hall, and
  a start gate with a floating lintel. The ancient alloy material carries panel coordinates in its vertex colours.
  Dusk sky: an amber sunset, violet climbing to deep blue with stars, underlit dust strata, a broken moon with a
  molten bite and a falling debris stream, plus meteors with impact flashes and dust plumes beyond the highlands. The
  ground gets cracked crust (a Voronoi crack pattern in the terrain shader).
- Render cost on the new map is in line with Arrakis (desktop high ~600–800 calls, ~1.2M tris per frame; phone low
  ~550–670 calls).
- **Dust on phones**: the particle shader's near fade is a uniform. Touch screens fade dust from 3.5 to 17 m (was 1.5
  to 9 m), with 10 % left at the lens (was 35 %), dust 62 % as opaque and 80 % the size, bursts trimmed to 55 %, other
  cars' and drift plumes reduced, and ambient blowing sand at 45 %. Glows are untouched.

### 2m. The Shattered World made its own (2026-12-07)
Arrakis is untouched: everything below is switched on by the map's data (`MAP.creature`, `MAP.words`, `MAP.hazards`,
`MAP.shard`) or lives in Shattered-only files.
- **Look**: bedrock plates (`plates()` Voronoi slabs in maps.ts, a `SHATTERED` branch in the terrain shader with
  molten cracks and basalt roads with cyan inlays), jagged far horizon, gold/teal sky with planetary rings, a second
  moon and a debris belt (env.ts `DUSK_MAIN`), grey alloy ruins, cyan chevrons.
- **Leviathan** replaces the worm (leviathan.ts, leviathanModel.ts): `Hunter` interface in worm.ts so game.ts holds
  either; same events (`hunt`/`tell`/`giveup`/`amb`) over the network. `RideLeviathans` and `BeaconTrials` have the
  same API as `RideWorms`/`MakerTrials`. Ride camera sits higher on this map.
- **Portals** (reworked after play-testing: the dead-end side roads and the decorative exit rings went, because
  driving into an exit ring did nothing): six rings in awkward spots (`PortalDef` = cp, lateral, height, turn,
  radius, exit). Every ring is a way in, from either side; `Game.passPortal` puts you on the road at the exit with
  speed ≥ 44 m/s and 3 s of turbo, sets idx/sector (no portal skips the start line) and sends `{t:'portal'}`; a
  ring flashes open at the exit on every screen. Tuned with a fixed-step test (pause the game, step the car at
  60 Hz): lanes −4/0/+4 at racing speed miss every ring; aiming at one gets through, boosted or not.
- **Moonfall**: leader-called strikes `{t:'meteor', x, z, d}`; every screen throws its own cars (`meteorImpact`).
- **Low gravity**: `Car.grav`, per-sample from `MAP.hazards.lowGrav`.
- **Words**: `MAP.words` drives the HUD, toasts, banners and (via the `track` message) the phone controller.
  Shattered section banners show the section tip (hazard warnings); Arrakis keeps its rock / open sand line.
- Verified headless: hunt/stalk/tell/dive, ride, beacon, portals (lap continues), meteors, low gravity, and a
  two-screen session (meteor, portal jump and hunt all mirrored). Not yet on real phones.

## 2n. Update (2026-12-10): simpler to read, and the player always drives; new race music
Feedback: features piled up and made the game hard to follow, and too often the game took over. Nothing was removed;
every system was made simpler to understand and to stay in the player's hands.
- **Three bars, plain words:** HEALTH (was ARMOR, and the old WATER folded into it: blue caches now heal), BOOST (was
  SPICE/AETHER), RIDE (was HONOUR/VALOR). The thirst drain on open sand is gone (open sand already fills the worm alert),
  and with it dehydration, which used to cut control for 2.2 s. WORMSIGN is WORM ALERT / LEVIATHAN ALERT and fades back
  when empty. THUMPER/BEACON is CALL WORM / CALL LEVIATHAN. Prompts say what to do ("RIDE READY! PRESS T TO CALL THE
  WORM", "WORM ATTACK! SWERVE OR GET TO ROCK", "TAP WHEN IT TURNS GREEN").
- **The player always drives:** a stun used to zero steering and throttle for up to 1.8 s with a 7 rad/s spin; it's now
  a wobble of at most 0.7 s with 40 % control and a spin your steering pulls round. Knockouts 2.2 → 1.5 s. Meteor
  hits are a jolt (5-10 m/s), not a throw. Solar Flare's white-out is a glare (half strength).
- **The worm follows one rule:** it hunts the player whose alert meter is full. The leader-at-65 % rule and the hungry
  worm picking on players are gone (a hungry worm still goes after AI racers now and then, so it's seen).
- **Riding is the player's call:** the trial never carries you on any more; untaken, the worm rears in front of you for
  4 s (WAIT_TIME), then sinks away and the meter stays full. Rides are 10 s (were 16), and BRAKE jumps off any time
  after the first 1.2 s.
- **Fewer toasts:** no "+12 HONOUR" numbers (the bar glows), no ARMOR %, no BACK ON WHEELS, no double toasts on escapes
  and big air.
- **? HOW TO PLAY** in the lobby: one line per bar and button, for the map you're on.
- **Music:** four CC0 tracks by MintoDog (OpenGameArt, "For Racing Game"): Sunny City, Joyful Jungle, Hot Roadway
  [Remake], Pure Raceway. A random one each race (a shuffle bag, never the same twice running), loudness-matched to
  -16 LUFS, streamed through an `<audio>` element into the music bus. The old `music.m4a` is gone.
- Net: the snapshot slot that carried water now carries health (same layout, same index).

## 3. Known edge cases (original list: most are fixed, see §2b; still open is marked ⏳)

**Race / lap logic**
- [ ] Lap counting relies on the nearest track point jumping across index 0. Driving far off-track (>45 m) across the line, or respawning right at the line, could miscount.
- [ ] Results appear as soon as *you* finish. Other cars show DNF instead of finishing or getting an estimated time.
- [ ] Positions are by progress only. There's no tie-break when cars are side by side at the start.
- [ ] Pressing reset repeatedly isn't rate-limited (possible exploit). There's no off-track auto-respawn for the player.
- [ ] Pausing doesn't pause the AI or the worm timers on the phone side, and the phone has no pause button yet.

**Physics**
- [ ] Car-vs-car push can shove a car into a rock collider, or through it on the same frame.
- [ ] When the ride height switches from one axle to the other, there's a tiny vertical-speed spike that can cause micro-hops on rough sand.
- [ ] Hitting the world edge (±470 m) has no feedback, and the steep edge dunes can launch cars.
- [ ] Some AI drive into the scattered desert rocks after the rubber-banding nudges them wide.

**Worm**
- [ ] Only one worm at a time. If an AI is being hunted, the player's full tremor waits (it doesn't stack up).
- [ ] The worm can target a car that just respawned or is stunned. It needs a grace period.
- [ ] A near miss is awarded even if you simply outran the breach far away. It needs a distance check.
- [ ] Ambient breaches can still happen near other racers' line (they only check the track).

**Controller / network**
- [ ] The QR code uses the *first* LAN IP. On a machine with a VPN or Docker network it may pick the wrong one. Add an IP picker.
- [ ] The phone must accept the self-signed certificate separately. First-time setup could be clearer, or use mkcert for a trusted local certificate.
- [ ] If the phone starts the race and you never clicked the desktop page, the desktop browser may block the sound.
- [ ] Tilt direction was worked out on paper. It needs testing on real iPhone and Android (INVERT is the fallback).
- [x] ~~Only the first phone drives~~ → every phone is a player now (split screen).
- [ ] ⏳ Late joiners wait in the lobby until the next race (no joining mid-race).
- [ ] ⏳ Pickups are per-screen (two screens may both collect the same crystal).
- [ ] ⏳ Online play outside the LAN needs the relay deployed somewhere public (currently it's in the Vite dev server).
- [ ] ⏳ Real-device test of tilt direction and of 3–4 player split-screen performance.

**Perf / platform**
- [ ] No quality presets. Bloom is off on touch devices but terrain resolution is fixed. Not yet profiled on a mid-range phone.
- [ ] HMR reload rebuilds the whole world (about 0.5–1 s).

---

## 4. Where we're going

### Next up (agreed)
1. **Logic hardening pass:** work through §3.
2. **Hero roster:** playable characters, each with a passive and an ability (see the IP note below).
3. **Multiplayer:** see below.

### Characters: IP note (read before we build)
The plan is **Avengers characters** as the racers. Marvel/Disney own those names, likenesses and logos. Combined with the Dune setting, which Legendary and the Herbert estate own, the game would sit on **two** big IPs. That's fine for a private toy. It's a real risk if it's ever published, monetised or put on an app store.

**Recommended approach:** design an **original superhero roster with similar archetypes**, so the gameplay is the same and the risk goes away. For example:
| Archetype | Original stand-in idea | Ability idea |
|---|---|---|
| Shield-bearer soldier | "Bulwark" | Throw a bouncing shield that knocks out the leader's boost |
| Armoured tech genius | "Alloy" | Repulsor dash + homing micro-missiles |
| Thunder god | "Stormcaller" | Chain lightning hits the 3 nearest racers |
| Green rage giant | "Ironhide"/"Rampart" | Smash: shockwave that flips nearby cars, immune to worms for 3 s |
| Spy | "Viper" | Goes invisible to homing items + drops sticky mines |
| Archer | "Fletch" | Trick arrows: smoke, net, explosive |
| Web-slinger | "Tangle" | Web line pulls you toward the car ahead |
| Sorcerer | "Arcanist" | Portal skip, a short teleport forward |

If you still want the real Avengers for a private build, keep the names in one data file (`src/game/roster.ts`) so they can be swapped out in one place before anything goes public.

### Roster system (engineering)
- [ ] `roster.ts`: data-driven heroes (name, colours, stats, passive, ability, cooldown, VFX hook).
- [ ] Ability system: charge meter, phone ABILITY button, cooldown, hit and immunity rules.
- [ ] Character select screen. You pick on the phone, and it previews on the big screen.
- [ ] Hero models: start procedural (a helmet or emblem on the buggy, coloured cape or wrap), then add glTF later.

### Multiplayer
- **Phase A: couch / local (lowest effort, the relay already supports up to 4 phones).**
  - [ ] Each phone = one player car. Split-screen on the big screen (2 players side by side, 3–4 players in a 2×2 grid).
  - [ ] Lobby: phones join, pick a hero, mark themselves ready, and the host starts.
- **Phase B: online.**
  - [ ] Authoritative server simulation (Node, reusing the same TypeScript sim) with client-side prediction.
  - [ ] Or a simpler option first: async **ghost races** plus leaderboards (Supabase).
  - [ ] Rooms and matchmaking, reconnecting, and lag compensation for item hits.
- Prep work in the current code: the sim is already a fixed 60 Hz step, inputs are plain data (`CarInput`), and the world is seeded and deterministic. Keep it that way.

### "Cool stuff" backlog
- [ ] Power-up items from crates (from notes.md §5): Thumper Drop, Lasgun, Hunter-Seeker, Holtzman Shield, Sandwalk, Water of Life ultimate.
- [ ] **Worm riding**: hook a worm and ride it briefly. This is the signature moment.
- [ ] Spice blows (geysers that launch cars and leave spice behind).
- [ ] Coriolis sandstorm weather (low visibility, sideways wind, scrambled minimap).
- [ ] More tracks: canyon, sietch caves, a brutalist city, a refinery.
- [ ] Modes: Worm Rush (endless survival), Spice Harvest, Time Trial with ghosts, Daily Challenge.
- [ ] Progression: currency, upgrades, unlocks, cosmetics.
- [ ] Replays and a photo mode (thopter camera).
- [ ] Original music.
- [ ] PWA offline install, then Capacitor builds for the app stores.

---

## 5. File map
```
notes/notes.md        research & design doc
notes/progress.md     this file
server/relay.ts       WebSocket relay + /api/lan (Vite plugin)
src/main.ts           bootstrap, phone link, debug params
src/net.ts            host side of the relay
src/controller.ts     phone controller page logic (controller.html + controller.css)
src/probe.ts          sinking-into-sand test (?probe)
src/game/world.ts     terrain, track, rock zones
src/game/car.ts       vehicle physics + model sync
src/game/worm.ts      sandworm AI
src/game/game.ts      race loop, AI, pickups, camera, FX orchestration
src/game/models.ts    procedural meshes + sky
src/game/fx.ts        particles + tyre tracks
src/game/hud.ts       HUD, minimap, menus, results
src/game/input.ts     keyboard / gamepad / touch / remote merge
src/game/audio.ts     synthesised sound
public/               manifests + icon
```
