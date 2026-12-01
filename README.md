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
- **The Arrakeen Run** (~2.2 km), from the spaceport out into the deep desert and back:
  Arrakeen Spaceport → the Minor Erg (dune climb and jump) → the Broken Land (through the ribs of a wrecked harvester)
  → Sietch Tabr (hairpin round the Fremen mesa: hidden entrance, windtraps, watchers) → Shield Wall Pass (a sheer sandstone
  slot with a natural arch) → the Bled (spice blows, spice seams, a working harvester) → Tanzerouft (open dunes)
  → the Old Testing Station (brutalist ruins, jump through the gate). Banked bends throughout.
- **Arrakis around you:** the Shield Wall across the northern horizon with the Arrakeen Keep at its foot, two moons,
  a Coriolis storm building in the east, Wadi Rum-style jebels, ornithopters on patrol, a carryall that lifts the harvester
  clear when a worm comes, thumpers drumming in the deep desert, and a worm cruising the dunes with Fremen riders.
- 8 racers per race. When nobody is playing, the title screen runs an attract race with cinematic cameras.

## Mechanics
- **Spice** = boost fuel. Collect the glowing melange motes and hold boost to burn it.
- **Spice seams** (glowing veins in the sand) give a free rush. **Spice blows** erupt under you, launch you and top up spice.
- **Water** = health. Worm hits, crashes and open sand drain it. Blue canisters refill it.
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
src/game/heroes.ts   driver roster, rig, costumes, poses
src/game/car.ts      arcade buggy physics
src/game/worm.ts     sandworm model + AI (stalk → tell → breach), and the colossal background worm
src/game/game.ts     flow, race loop, AI, pickups, pads, geysers, camera, effects
src/game/fx.ts       particles + tyre tracks
src/game/hud.ts      HUD, driver select, minimap, menus
src/game/audio.ts    synthesised sound
```
