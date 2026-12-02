# Dunesday

Desert combat kart racer for the browser. Three.js, everything (terrain, cars, drivers, worms) generated in code, and your phone works as the controller.

## Run

```bash
npm install
npm run dev
```

Open **https://localhost:5173** and accept the self-signed certificate warning. HTTPS is required for phone gyro steering.

### Phone controller
1. Make sure the phone is on the same Wi-Fi as the computer.
2. Scan the QR code on the game screen, or open `https://<your-LAN-IP>:5173/controller.html` and type the 4-letter code.
3. Accept the certificate warning on the phone, pick a steering mode (**Tilt**, **Buttons** or **Joystick**), then tap **Connect**.
4. Press **START** on the phone.

Reloading the game screen keeps the same code, and the phone reconnects by itself.

### Other controls
- Keyboard: WASD/arrows, Space drift, Shift boost, R reset, Enter start, P pause
- Gamepad: left stick, RT gas, LT brake, RB drift, X boost, Start
- Touch: on-screen buttons appear when you play directly on a phone

## The game
- **Title → driver select → race → results.** Pick a driver with arrows / tilt / phone buttons, START to race.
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

## Mechanics
- **Spice** = boost fuel. Collect the glowing melange motes and hold boost to burn it.
- **Spice seams** (glowing veins in the sand) give a free rush. **Spice blows** erupt under you, launch you and top up spice.
- **Water** = health. Worm hits, crashes and open sand drain it. Three Fremen water caches per lap (+35) refill it.
- **Hero abilities:** every driver has an ATTACK and a DEFEND that share one charge dial (left of the screen, fills over ~18 s).
  Keys **Q** / **E**, gamepad d-pad up / down, or tap the buttons under the dial. AI racers use theirs too.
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
  | Sentinel | Solar flare (blinds) | Golden aura |
- **The Water of Life is earned, by real players only, through the Maker Trial:**
  1. **Honour** (the blue bar under armour) fills from daring driving: big air off the ramps, clearing the Red Chasm, a clean
     run through a hard section (False Wall, Broken Land, Habbanya Ridge, Shield Wall Pass) without touching rock, walls or
     sand, escaping a worm hunt, near misses, knocking someone out, and a little from spice. Getting knocked out costs 20.
  2. **At full honour, plant the thumper when you're ready:** press **T** (gamepad d-pad left/right, or tap the THUMPER button).
     Shai-Hulud surges toward you across the sand. Stay on open sand (run to rock and the trial ends).
  3. **Hook it:** as it arrives a gold ring closes on a blue one. Once it rears up in front of you, one tap or click anywhere
     hooks it (or Q/E, the d-pad, or HOOK on a phone controller). Tapping too early does nothing; wait too long and it takes you. Hooked: your hero rides a sandworm for 12 s (much faster, eats any car in front of it, the worm
     won't hunt you, its own music), then you're straight back in the car at full speed.
  A good driver fills the bar once a race. AI racers never earn honour.
- **Ride music:** put your own track at `public/sfx/worm-ride.mp3` (or `.m4a`/`.ogg`/`.wav`) and, optionally,
  `public/sfx/worm-ride.json` with `{ "start": 95, "volume": 1.5 }` to jump to the part you want. Both are gitignored, so
  they stay on your machine. Without them an original synthesised piece plays. Keep the clip short (under a minute):
  every screen, phones included, decodes the whole file into memory.
- **Wormsign** = worm attention. Speed on open sand fills it, and rock lowers it. When it's full, a worm hunts you.
  Watch for the travelling sand bulge, then the swirling vortex. Swerve, brake or boost to dodge, or reach rock to be safe.
  Rock sections (straight, graveyard, canyon, ruins) are marked as SAFE GROUND when you enter them.
- Drift (hold while turning) charges a mini-turbo. Clean landings give a small boost.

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
src/game/world.ts    track layout, sections, banking, heightfield dunes, rock safe zones
src/game/terrain.ts  procedural sand / road / rock shader
src/game/env.ts      sky, height fog, sun, image-based lighting
src/game/post.ts     bloom, sun glare, grading, speed blur
src/game/props.ts    canyon walls, jebels, Sietch Tabr, harvester wreck, testing station, Arrakeen gate, cairns, spice seams/blows
src/game/dune.ts     Shield Wall, Arrakeen Keep, spaceport, ornithopters, harvester + carryall, worm riders, thumpers, storm
src/game/cars.ts     the four car classes, wheels, liveries
src/game/heroes.ts   driver roster, rig, costumes, poses (incl. the worm-riding pose)
src/game/abilities.ts hero abilities: definitions, projectiles, hazards, effects, AI use
src/game/ride.ts     riding a sandworm (and the water cache model)
src/game/trial.ts    the Maker Trial: thumper, wormsign bulge, timing constants
src/game/wormModel.ts sandworm model (armoured body, three-petal maw, teeth, skin shader), shared by every worm
src/game/car.ts      arcade buggy physics
src/game/worm.ts     sandworm model + AI (stalk → tell → breach), and the colossal background worm
src/game/game.ts     flow, race loop, AI, pickups, pads, geysers, camera, effects
src/game/fx.ts       particles + tyre tracks
src/game/hud.ts      HUD, driver select, minimap, menus
src/game/audio.ts    synthesised sound
```
