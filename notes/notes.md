# Dunesday: Game Design Notes

A desert combat kart racer in the style of Beach Buggy Racing (arcade off-road racing with power-ups and drivers who each have an ability), set in a world like Dune. It runs in the browser and is built mobile-first, with the layout adapting to phones, tablets and desktop.

*Research date: 2026-12-01. Sources are at the bottom.*

---

## 0. Read this first: rights to the Dune name

- **Legendary owns the "DUNE" trademark**, and it has licensed the games rights for the new films exclusively to Funcom (Dune: Awakening, Spice Wars). The Herbert estate also has a say in how the property is used.
- Rights in this area are messy. GOG has spent years trying to re-release *Dune II* and describes being stuck between five rights holders, including EA, Universal, Legendary and Funcom.
- I found **no public policy on fan games**. That means there is no guarantee either way.

**Recommendation:** build the game around an **original setting inspired by Dune**, with its own names, and keep the Dune details out of anything public. If it stays a personal or portfolio project that you never sell, the risk is lower, but it isn't zero. Possible stand-in names:

| Dune term | Original stand-in idea |
|---|---|
| Arrakis | "Dunesday" / "Khaldar" / "the Ochre Expanse" |
| Spice / melange | "Glimmer", "Ember Dust", "Sandfire" |
| Sandworm / Shai-Hulud | "Deepmaw", "Burrower", "the Old Man of the Sand" |
| Water of Life | "Aqua Vitae", "Wellspring", "Blue Draught" |
| Fremen | "Dunewalkers", "Sietch-kin" → "Sandkin" |
| Thumper | "Drummer", "Pulse Stake" |
| Ornithopter | "Dragonfly", "Flapcraft" |

The rest of these notes use the Dune terms so the ideas are easy to follow. Swap the names before shipping.

---

## 1. Lore that turns into mechanics

The research says the worldbuilding lines up well with racing systems:

| Lore fact | Game mechanic |
|---|---|
| **Sandworms hear rhythmic vibration from miles away.** That is why the Fremen "sandwalk" with an uneven step and plant **thumpers** to call worms. | **Worm Heat meter.** Driving fast, drifting and boosting make vibration and fill a "tremor" meter. When it's full, a worm surfaces near you. Driving smoothly or crossing rock lowers it. |
| **A worm can't cross rock.** The Fremen shelter on rock outcrops and the Shield Wall. | **Rock = safe ground.** The track has rock sections where worms can't reach you, so the race has a rhythm of danger and safety. |
| **Spice drives everything.** It shows up in "spice blows" that erupt from the sand. | **Spice = fuel (boost/nitro).** Collect spice to fill the boost bar. Spice blows are random geysers along the track that launch cars and leave piles of spice behind. |
| **Water of Life**: a worm is drowned to make it. It's rare, concentrated spice, and deadly or transformative to whoever drinks it. | **Ultimate power-up.** It's rare and only appears on risky lines. Using it gives a few seconds of "prescience": you see where worms will surface and where the next power-ups are, and you get a huge boost. A risk mechanic could make you swerve if you use it while low on water. |
| **Water is the most valuable thing on Arrakis** (stillsuits, water rings, water debts). | **Water = hit points / shield.** Damage drains water. Run out and you spin out or "dehydrate", which costs you time. Water caches on the track refill it. |
| **Fremen ride worms** with maker hooks and steer by pulling up the edge of a segment. | **Worm Ride event or power-up:** hook a worm and ride it for a short stretch at very high speed, crushing other cars in your way. This is the game's signature moment. |
| **Harvesters get airlifted out by carryalls when a worm comes.** | **Track hazard:** a giant harvester sits mid-track. A carryall lifts it out when a worm comes and drops sand and debris. |
| **Ornithopters** | Cosmetic flyovers, a "Thopter Strike" power-up, and the camera drone used in replays. |
| **Sandstorms (Coriolis storms)** | Weather modifier: lower visibility, sideways wind on steering, and static that scrambles the minimap. |

---

## 2. Core game loop

```
Pick driver + vehicle → Race (3 laps / ~2–3 min) → Results + rewards
     ↑                                                     ↓
 Upgrade / unlock  ←  currency (Solari) + spice shards + XP
```

- **Session length:** 2–3 minutes per race, which suits mobile.
- **Racers per race:** 1 player plus 5–7 AI. Leave async ghost multiplayer for later (see §8).
- **Win condition:** finishing position. Bonus objectives include "collect 50 spice", "survive a worm with low water" and "hit 3 spice blows".

---

## 3. Driving model (arcade, not sim)

The game should feel like an arcade buggy racer: loose, drifty and forgiving.

- **Arcade raycast vehicle:** 4 wheel raycasts with spring/damper suspension, plus forces you tune by hand. This is what Rapier's `RayCastVehicleController` provides.
- **Surfaces:**
  - *Soft sand:* more drag, more drift, deep tyre tracks, high vibration (worms notice it).
  - *Packed sand/salt flats:* fast and grippy.
  - *Rock:* fastest, quiet, worms can't reach you.
  - *Spice fields:* slower, but you collect spice as you drive.
- **Drift → boost:** drifting longer charges a mini-boost, the standard kart-racer trick.
- **Air control:** jumps off dune crests let you rotate a little in the air. Landing cleanly gives a small boost.
- **Auto-accelerate is on by default on mobile.** Players only steer, drift and use items.
- **Rubber-banding:** AI near the back gets slightly better power-up odds. This is standard in kart racers.

---

## 4. Resources and meters

| Meter | Fills by | Spent on | Notes |
|---|---|---|---|
| **Spice (fuel/boost)** | Spice pickups, spice blows, drift boosts | Boost (hold) | The main thing players manage |
| **Water (health)** | Water caches, stillsuit perk | Lost when hit or crashing; slowly in storms | At 0: 2-second "dehydrated" stall |
| **Worm Heat (tremor)** | Speed on soft sand, boosting, explosions | Falls on rock and while coasting | Full: a worm surfaces near you |
| **Water of Life charge** | Rare pickup only | One-shot ultimate | Maximum one per lap |

---

## 5. Power-ups ("Spice Deck")

Players hold **2 slots**. They come from item crates (call them "cache pods"). Later, players can build a deck of the power-ups that are allowed to drop.

**Attack**
- **Thumper Drop**: drops a thumper behind you, and a worm erupts there 1.5 s later. Think of it as a worm-powered banana or mine.
- **Lasgun Bolt**: forward hitscan shot that drains the target's water.
- **Hunter-Seeker**: homing dart aimed at the car ahead. This is the "blue shell" type of item.
- **Thopter Strike**: an ornithopter drops a sand bomb on 1st place.
- **Sand Blast**: a cone that throws sand at cars behind you and blurs their screens.

**Defence / utility**
- **Holtzman Shield**: blocks one hit. In the lore a lasgun hitting a shield causes a huge explosion, so make that a fun interaction where shield + lasgun = a big AoE explosion.
- **Stillsuit Seal**: you stop losing water for 8 s.
- **Sandwalk**: sets your Worm Heat to 0 and keeps you quiet for 5 s.
- **Spice Burst**: instant short boost.

**Rare**
- **Water of Life**: the ultimate described in §1.
- **Maker Hook**: if a worm is near you, you ride it for 4 s.

---

## 6. Drivers (each has a passive and an ability)

These should be original characters loosely based on the factions. Don't use film characters or actors' faces.

| Archetype | Faction feel | Passive | Ability (charges over time) |
|---|---|---|---|
| Desert Scout | Fremen-like | Less Worm Heat buildup | **Sandride**: calls a worm and rides it briefly |
| Noble Heir | Atreides-like | Bonus water capacity | **Prescience**: shows hazards ahead for 5 s |
| Brute Enforcer | Harkonnen-like | Rams do more damage | **Flamer Trail**: leaves a fire track behind you |
| Spice Smuggler | Smuggler | +20% spice pickups | **Smoke Run**: goes invisible to homing items |
| Guild Navigator | Spacing Guild-like | Faster item roll | **Fold**: short teleport forward |
| Witch Sister | Bene Gesserit-like | Resists confusion | **The Voice**: reverses nearby rivals' steering for 2 s |
| Sardaukar Trooper | Imperial | Tankier | **Drop Assault**: smashes down from the air |
| Planetologist | Ecologist | Water regenerates slowly | **Rain Cell**: a small rain patch that stops worms in an area |

---

## 7. Vehicles

| Class | Speed | Handling | Durability | Vibe |
|---|---|---|---|---|
| Sand Buggy | ●●● | ●●●● | ●● | Starter, nimble |
| Crawler | ●● | ●● | ●●●●● | Tank, ignores small hits |
| Dune Skimmer (hover) | ●●●● | ●●● | ●● | Floats over soft sand |
| Spice Runner | ●●●●● | ●● | ●● | Fast but slides around |
| Thopter-Glider | ●●● | ●●● | ●● | Glides further off jumps |

Each vehicle has upgrade tracks for Engine, Tyres/Treads, Water Tank and Spice Tank, using parts and currency. Cosmetics: paint, banners, rims, trails.

---

## 8. Modes and progression

**Modes**
1. **Championship / Tour**: a series of 4 races scored on points (10/8/6/5/4/3/2/1).
2. **Quick Race**: single race.
3. **Worm Rush (survival)**: an endless desert where you outrun a worm chasing you. Score = distance. Works well on a leaderboard.
4. **Spice Harvest**: collect the most spice in 2 minutes while worms roam.
5. **Time Trial / Ghost**: race your best lap or someone else's ghost. Leaderboards are cheap to build this way.
6. **Daily Challenge**: the same seed and conditions for everyone, with one leaderboard per day.
7. *(Later)* Live multiplayer with 4–6 players over WebSocket/WebRTC.

**Progression**
- **Currencies:** Solari (soft, earned from races) and Spice Shards (rare, for upgrades and unlocks).
- **XP / Rank:** Wanderer → Scout → Sandrider → Naib → Legend.
- **Reputation per driver:** drivers unlock when you beat them, or when your rank is high enough.

---

## 9. Scoring and leaderboards

**Score in a race (for the results screen and Worm Rush/Daily)**

| Action | Points |
|---|---|
| Finishing position | 1st 1000 / 2nd 800 / 3rd 650 / ... |
| Spice collected | +5 each |
| Drift boost | +25 |
| Clean landing | +15 |
| Hitting a rival | +50 |
| **Near miss with a worm** (within X m of a worm's mouth) | +200 |
| **Worm ride** | +300 |
| Using Water of Life | +150 |
| No damage taken in a lap | +250 |
| Combo multiplier | Chaining actions within 3 s gives ×1.5, then ×2, then ×3 |

**Leaderboard tables**
- Global / Weekly / Daily (Daily Challenge seed)
- Per track: best lap, best total time
- Worm Rush: best distance
- Friends (later)

**Backend options**
- *MVP:* Supabase (Postgres with row-level security), or Firebase/Firestore.
- *Anti-cheat basics:* the server checks submitted times against a minimum plausible time per track, signs run payloads, and optionally stores ghost input replays for spot checks.

**Suggested schema (sketch)**
```
players(id, display_name, created_at, rank, xp)
runs(id, player_id, mode, track_id, seed, time_ms, score, spice, replay_url, created_at)
leaderboard views: best per (player, track, mode) per period
```

---

## 10. HUD (mobile first)

Epic's mobile guidance for Fortnite: design the HUD from scratch for mobile and keep roughly **5–6 controls** on screen at once. For racing, the core HUD is steering, boost/brake and speed.

```
┌─────────────────────────────────────────────────────────┐
│ [Pos 3/8]  [Lap 2/3]   [⏱ 1:24.33]          [⏸]        │
│ [Minimap (top-left, worms shown as red pulse rings)]   │
│                                                         │
│                 WORM HEAT ▓▓▓▓▓░░░ (top-center,        │
│                 shakes/pulses as it fills)              │
│                                                         │
│                     (track view)                        │
│                                                         │
│ [Water 💧▓▓▓▓░]                    [Item1][Item2]      │
│ [Spice ✦▓▓▓▓▓▓░]                                        │
│  ◀  ▶  (steer zones)          [DRIFT]  [BOOST]  [ABILITY]│
└─────────────────────────────────────────────────────────┘
```

**Control schemes** (let the player choose, because research doesn't settle which is best)
1. **Touch zones (default):** tap or hold the left/right halves of the screen to steer. Buttons on the right.
2. **Tilt:** gyroscope steering. iOS needs a permission prompt for `DeviceOrientationEvent`.
3. **Virtual stick:** a floating joystick that appears wherever the thumb lands.
4. **Desktop:** WASD/arrows, Space = drift, Shift = boost, E/Q = items, R = ability. **Gamepad** through the Gamepad API.

Studies found touch controls performed best and tilt was comparable for movement, but tilt hurt camera or orientation control. Asphalt 9's developers went the other way and simplified controls. Offering options is the safe choice.

**HUD rules**
- Keep critical information away from where thumbs rest.
- Respect safe areas with `env(safe-area-inset-*)`, for notches.
- Force or encourage **landscape** on phones. Show a "rotate device" screen in portrait.
- Haptics through `navigator.vibrate()` on Android (iOS Safari doesn't support it) for worm tremors and hits.
- Large hit targets of at least ~48 px, and a semi-transparent HUD.
- **Worm warning:** directional red arcs at the screen edges, the screen shaking more as the worm gets closer, and a low rumbling sound.

---

## 11. Tech stack (web plus mobile responsive)

| Layer | Recommendation | Why |
|---|---|---|
| Rendering | **Three.js** (or Babylon.js) | Three.js is lean and has a huge ecosystem. Babylon is a full engine with physics included and is good for mobile. PlayCanvas is another option for browser-first 3D. All support WebGPU in 2026. |
| React option | React Three Fiber + `@react-three/rapier` (+ `ecctrl` for vehicle controllers) | Faster UI and HUD work in React. Watch the version pairing: R3F v9 needs rapier v2. |
| Physics | **Rapier** (`@dimforge/rapier3d-compat`) | WASM, fast, includes a `RayCastVehicleController` |
| Build | Vite + TypeScript | |
| Audio | Howler.js or the Web Audio API directly | Spatial worm rumble and engine pitch |
| UI/HUD | HTML/CSS overlay (or React) on top of the canvas | Easier to make responsive than drawing the HUD in-canvas |
| Packaging for mobile | PWA first (installable, works offline). Capacitor later for the App Store and Play Store | |
| Backend | Supabase / Firebase | Auth, leaderboards, ghosts |

**Mobile performance budget**
- Aim for **60 fps on mid-range phones**, with a fallback to 30 fps and lower DPR (`renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5))`).
- Under 100k triangles visible, under 100 draw calls. Use instancing for rocks and spice particles.
- Use **KTX2/Basis** compressed textures and **Draco/Meshopt** compressed glTF.
- Run physics at a fixed 60 Hz step, with an interpolated render.
- Use a heightmap terrain for the dunes, made of chunks with LOD. Use a simple sand shader rather than PBR everywhere.
- Quality presets: Low/Med/High (shadows, particles, post-processing such as heat haze or bloom).

**Sandworm tech**
- Animate the body as a **spline/chain of segments** (procedural, follows a path), with a skinned head mesh that opens into a petal-shaped mouth.
- Underground: a moving **displaced bulge** in the terrain plus a particle trail. That's cheap and looks good.
- Eruption: a vertex shader pushes the sand up, with a particle burst, camera shake and a sub-bass sound.
- The worm's AI follows the strongest vibration source (the Worm Heat meter), and it can't enter rock zones.

---

## 12. Asset list

**3D models (glTF/GLB, low-poly or stylized)**
- [ ] 5 vehicles (buggy, crawler, skimmer, runner, glider), plus wheel/tread variants
- [ ] 8 driver busts or seated figures (stylized, original designs)
- [ ] Sandworm: head with petal mouth, body segments, baby worm/sandtrout
- [ ] Props: thumpers, spice harvester, carryall, ornithopter (flyover), rock arches, sietch entrances, wrecked machinery, water caches, item crates, banners, palm groves (for an ecology track)
- [ ] Track kits: dune terrain chunks, rock canyons, salt flats, city outskirts (brutalist walls), sietch caves

**Tracks (6–8 to start)**
1. **The Shield Wall Pass**: rocky canyon (tutorial, few worms)
2. **Open Erg**: huge dunes, lots of worms
3. **Spice Field Blow**: field of erupting geysers
4. **Arrakeen-style city**: brutalist streets, no worms, turret hazards
5. **Sietch Caves**: underground racing, dark with a blue glow
6. **Coriolis Storm**: storm weather track
7. **Harkonnen Refinery**: industrial, black and white, flamethrowers
8. **Polar Ice Cap** (bonus): ice and water reservoirs

**Textures and VFX**
- [ ] Sand (rippled, packed, wet), rock, metal, fabric
- [ ] Particles: sand spray, spice sparkles (orange), Water of Life glow (blue), explosions, shield shimmer, heat haze shader, sandstorm volume

**UI**
- [ ] Icons: spice, water, worm heat, every power-up, every ability
- [ ] Driver portraits, vehicle cards, rank badges
- [ ] Fonts: a geometric or brutalist display font (e.g. free fonts in the style of "Rajdhani", "Orbitron" or "Michroma") plus a readable UI font

**Audio**
- [ ] Engine loops for each vehicle class (pitch-shifted)
- [ ] Worm: distant rumble, approach, eruption roar, "dive" whoosh
- [ ] Thumper rhythm (a gameplay cue as well as a sound)
- [ ] Item SFX, UI clicks, countdown
- [ ] Music: original ambient desert sound with throat singing, drums and synths. **Don't** use the Hans Zimmer score.

**Free and cheap asset sources to check:** Kenney (racing kits, CC0), Quaternius (CC0 models), Poly Pizza, Sketchfab (check licences), Freesound (SFX), Mixamo (character rigs), Polyhaven (textures/HDRIs, CC0).

---

## 13. Art direction

- **Palette:** ochre, burnt orange, bone white sky, deep shadow browns. **Spice = glowing orange-gold. Water of Life = electric blue.** That contrast matches the films (blue-within-blue eyes) and is easy to read in-game.
- **Style:** stylized low-poly or semi-realistic with strong silhouettes and big scale contrast, with tiny buggies next to huge worms and monoliths.
- **Camera:** chase cam with FOV kick on boost. When a worm is near, the camera pulls back to show how big it is.
- **References:** the film's brutalist architecture and wide desert compositions. The Dune Part Two worm-riding scenes were modelled on surfing and avalanche footage, which is good inspiration for the worm-ride camera.

---

## 14. Build plan (milestones)

1. **M0: Prototype (1–2 wks):** Vite + Three.js + Rapier, a buggy driving on heightmap dunes, touch and keyboard controls, chase cam.
2. **M1: Core loop:** 1 track with checkpoints and laps, 3 AI racers following splines, spice pickups → boost, water health.
3. **M2: Worms:** Worm Heat meter, underground bulge, eruption, rock safe zones, thumper item.
4. **M3: Items and drivers:** 8 power-ups, 4 drivers with abilities, results screen with scoring.
5. **M4: HUD polish and mobile:** responsive HUD, control options, quality presets, PWA.
6. **M5: Meta:** progression, upgrades, Supabase leaderboards, Daily Challenge, Worm Rush mode.
7. **M6: Content:** 6+ tracks, cosmetics, audio pass, ghost replays.

---

## 15. Open questions for you

- Will this be an original "Dune-inspired" game, or a personal fan game that's never released? This decides all the names and art (§0).
- Low-poly stylized like Beach Buggy, or a darker, more realistic look like the films?
- Plain Three.js, or React Three Fiber? (R3F makes the HUD and menus easier if you already know React.)
- Do you need multiplayer at launch, or are AI, ghosts and leaderboards enough at first?
- Monetization: none, ads, or cosmetics only?

---

## Sources

**Dune lore (sandworms, spice, Water of Life, thumpers)**
- [Sandworm (Dune) – Wikipedia](https://en.wikipedia.org/wiki/Sandworm_(Dune))
- [Sandworm – Dune Wiki (Fandom)](https://dune.fandom.com/wiki/Sandworm)
- [How Thumpers Actually Work in the Dune Universe – SlashFilm](https://www.slashfilm.com/1772468/dune-how-thumpers-work)
- [The Complete History of Dune's Sandworms – Looper](https://www.looper.com/2267155/dune-sandworms-history-explained/)
- [The science of Dune's sandworms – Popular Science](https://www.popsci.com/science/the-science-of-dunes-magnificent-merciless-sandworms)
- [The spice in Dune is more real than you think – National Geographic](https://www.nationalgeographic.com/science/article/psychedelic-animals-dune-spice-melange)
- [Dune sandworms explained – WatchMojo](https://www.watchmojo.com/articles/dunes-sandworms-explained)
- [What do sandworms eat – Collider](https://collider.com/dune-what-do-sandworms-eat/)
- [List of vehicles – Dune Wiki (Fandom)](https://dune.fandom.com/wiki/List_of_vehicles)
- [Dune: Awakening vehicles – Kotaku](https://kotaku.com/dune-awakening-ornithopter-buggy-sandcrawler-scout-1851785736)
- [Dune 2 worm-riding shots modelled on surfing and avalanche videos – AOL/IndieWire](https://www.aol.com/entertainment/dune-2-cinematographer-greig-fraser-193522152.html)
- [How Fremen get off sandworms – CinemaBlend](https://www.cinemablend.com/movies/how-do-the-fremen-get-off-sandworms-riding-dune-part-two-denis-villeneuve)
- [Dune Part Two production design – Dezeen](https://www.dezeen.com/2024/03/19/dune-part-two-production-design-patrice-vermette-interview/amp/)

**Rights and licensing**
- [Funcom open-world Dune game (Legendary deal) – PC Gamer](https://www.pcgamer.com/funcom-is-making-an-open-world-multiplayer-dune-game)
- [Dune: Awakening trademark notice – Bandai Namco](https://en.bandainamcoent.eu/dune/dune-awakening)
- [Dune II five-way licensing problem – GamesRadar](https://www.gamesradar.com/games/real-time-strategy/rts-games-wouldnt-exist-without-this-classic-dune-game-but-despite-gogs-best-efforts-its-trapped-in-5-way-licensing-hell-that-reaches-all-the-way-to-dune-awakening/)
- [Herbert estate restrictions – PC Gamer](https://pcgamer.com/games/mmo/dune-awakening-says-no-to-david-lynch-and-sting-in-his-underwear-because-the-herbert-estate-hates-fun)

**Reference genre (Beach Buggy Racing)**
- [Beach Buggy Racing – Xbox Store](https://www.xbox.com/en-us/games/store/beach-buggy-racing/C17DJVSST02N)
- [Beach Buggy Racing – Nintendo](https://www.nintendo.com/US/store/products/beach-buggy-racing-switch/)
- [Beach Buggy Racing 2 – App Store](https://apps.apple.com/app/id1399253988)

**Tech**
- [Web game engines in 2026 – Cinevva](https://app.cinevva.com/blog/2026-06-09-web-game-engines-2026-comparison)
- [Three.js vs Babylon.js vs PlayCanvas 2026 – Utsubo](https://www.utsubo.com/blog/threejs-vs-babylonjs-vs-playcanvas-comparison)
- [Rapier RayCastVehicleController type defs](https://cdn.jsdelivr.net/npm/@dimforge/rapier3d@0.19.3/control/ray_cast_vehicle_controller.d.ts)
- [react-three-rapier – GitHub](https://github.com/pmndrs/react-three-rapier)
- [ecctrl README](https://cdn.jsdelivr.net/npm/ecctrl@2.0.0/README.md)
- [Three.js RapierPhysics docs](https://threejs.org/docs/pages/RapierPhysics.html)
- [Open-world racing setup with Three.js + Cannon.js – three.js forum](https://discourse.threejs.org/t/open-world-racing-setup-with-three-js-and-cannon-js/90085)

**Mobile controls and HUD**
- [Designing for mobile in Fortnite – Epic](https://dev.epicgames.com/documentation/fortnite/designing-for-mobile-in-fortnite)
- [Touch vs tilt control study – York/Carleton](https://www.csit.carleton.ca/~rteather/pdfs/ec2017.pdf)
- [Game controls – Apple HIG](https://developer.apple.com/design/human-interface-guidelines/game-controls.md)
- [Asphalt 9's stripped-back controls – PocketGamer](https://www.pocketgamer.com/asphalt-9-legends/asphalt-9s-stripped-back-controls-are-the-best-way-to-play-the-game-heres-five-r/)
- [Designing better touchscreen controls – Game Developer](https://www.gamedeveloper.com/game-platforms/designing-better-controls-for-the-touchscreen-experience)
- [F1 Mobile Racing control options – Codemasters](https://codemasters.helpshift.com/hc/en/3-f1-mobile-racing/faq/64-what-driving-controls-are-available)
