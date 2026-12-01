# Dunesday

Desert combat kart racer for the browser. Three.js, all models generated in code, and your phone works as the controller.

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

## Mechanics (this build)
- **Spice** = boost fuel. Collect the orange crystals and hold boost to burn it.
- **Water** = health. Worm hits, crashes and open sand drain it. Blue caches refill it.
- **Tremor** = worm attention. Speed on open sand fills it, and rock lowers it. When it's full, a worm hunts you.
  Watch for the travelling mound, then the swirling vortex. Swerve, brake or boost to dodge, or reach rock to be safe.
- Drift (hold while turning) charges a mini-turbo. Clean landings give a small boost.

## Debug URLs
- `/?demo`: the player car drives itself
- `/?demo&ff=20`: fast-forward 20 s into the race
- `/?demo&ff=12&worm=3`: force a worm attack on you

## Layout
```
server/relay.ts      WebSocket relay that pairs the phone with the game screen (Vite plugin)
src/main.ts          bootstrap + phone link
src/controller.ts    phone controller page
src/game/world.ts    heightfield dunes, track spline, rock safe zones
src/game/car.ts      arcade buggy physics
src/game/worm.ts     sandworm AI (stalk → tell → breach)
src/game/game.ts     race loop, AI, pickups, camera, effects
src/game/models.ts   procedural buggy / worm / props / sky
src/game/fx.ts       particles + tyre tracks
src/game/hud.ts      HUD, minimap, menus
src/game/audio.ts    synthesised sound
```
