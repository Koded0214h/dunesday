import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { World, HALF_TRACK, type Collider, mulberry32 } from './world';
import { Car, MAX_SPICE, MAX_WATER, type CarStyle } from './car';
import { Worm } from './worm';
import { Particles, TireTracks } from './fx';
import { Hud, type Standing } from './hud';
import { InputManager, type Action } from './input';
import { Sfx } from './audio';
import { buildSky, buildArch, buildHarvester, buildMesa, rockGeometry, mat, spiceGeometry, waterGeometry } from './models';

export type Phase = 'menu' | 'countdown' | 'race' | 'results';

const LAPS = 3;
const STEP = 1 / 60;

const DRIVERS: CarStyle[] = [
  { name: 'You', primary: '#2f7fa8', secondary: '#f2c14e', helmet: '#e9e2d4' },
  { name: 'Kael Varro', primary: '#b33a2a', secondary: '#2b2b2b', helmet: '#d9d0c0' },
  { name: 'Ysra of the Deep', primary: '#c8a46a', secondary: '#4a6b3a', helmet: '#7a5a3a' },
  { name: 'Vorn the Brute', primary: '#3a3a3a', secondary: '#c9c9c9', helmet: '#111111' },
  { name: 'Tamsin Rook', primary: '#7d4bb0', secondary: '#f0e0ff', helmet: '#f2f2f2' },
  { name: 'Oduya Spicehand', primary: '#e07a1f', secondary: '#1f3a4a', helmet: '#ffd27a' },
];

interface Pickup { kind: 'spice' | 'water'; mesh: THREE.Object3D; pos: THREE.Vector3; respawn: number; spin: number }
interface AI { lane: number; phase: number; skill: number; boostT: number; stuckT: number }

const SAND = new THREE.Color('#d9a467');
const SAND_DARK = new THREE.Color('#b07a45');
const SPICE_GLOW = new THREE.Color(2.6, 1.1, 0.25); // HDR so it blooms
const BOOST_GLOW = new THREE.Color(3.0, 1.4, 0.4);
const WATER_GLOW = new THREE.Color(0.4, 1.4, 2.6);

export class Game {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(62, 1, 0.3, 4000);
  private composer: EffectComposer | null = null;
  private sky: THREE.Mesh;
  private sun: THREE.DirectionalLight;
  readonly world: World;
  readonly worm: Worm;
  readonly fx = new Particles(5000);
  readonly tracks = new TireTracks(7000, 35);
  readonly cars: Car[] = [];
  readonly player: Car;
  private ai = new Map<Car, AI>();
  private pickups: Pickup[] = [];
  private colliders: Collider[] = [];
  readonly input = new InputManager();
  readonly hud: Hud;
  readonly sfx = new Sfx();

  phase: Phase = 'menu';
  /** ?demo — the player car drives itself (for testing / attract mode). */
  autopilot = false;
  paused = false;
  private raceTime = 0;
  private countT = 0;
  private lastCount = -1;
  private acc = 0;
  private shake = 0;
  private danger = 0;
  private fov = 62;
  private menuT = 0;
  private finishOrder: Car[] = [];
  private lastRear = new Map<Car, [THREE.Vector3, THREE.Vector3]>();
  private wasAir = new Map<Car, number>();
  private nearMissArmed = true;
  private huntedPlayer = false;
  private boostToastShown = false;
  private readonly isTouch = matchMedia('(pointer: coarse)').matches;
  /** Hooks for the phone link. */
  onHaptic: (ms: number | number[]) => void = () => {};
  onPhase: (p: Phase) => void = () => {};

  constructor(canvas: HTMLCanvasElement, uiRoot: HTMLElement) {
    const r = new THREE.WebGLRenderer({ canvas, antialias: !this.isTouch, powerPreference: 'high-performance' });
    r.setPixelRatio(Math.min(devicePixelRatio, this.isTouch ? 1.5 : 1.75));
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.05;
    this.renderer = r;

    // Lighting: low warm sun, sky/sand bounce
    const sunDir = new THREE.Vector3(-0.55, 0.42, 0.4).normalize();
    this.scene.fog = new THREE.Fog('#efcfa3', 140, 980);
    this.sky = buildSky(sunDir);
    this.scene.add(this.sky);
    this.scene.add(new THREE.HemisphereLight('#ffe9cc', '#b06a38', 1.15));
    const sun = new THREE.DirectionalLight('#ffdcab', 2.8);
    sun.castShadow = true;
    sun.shadow.mapSize.set(this.isTouch ? 1024 : 2048, this.isTouch ? 1024 : 2048);
    const sc = sun.shadow.camera;
    sc.left = sc.bottom = -70; sc.right = sc.top = 70; sc.near = 1; sc.far = 400;
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.6;
    sun.userData.dir = sunDir;
    this.sun = sun;
    this.scene.add(sun, sun.target);

    this.world = new World();
    this.scene.add(this.world.mesh);
    this.scene.add(this.tracks.mesh);
    this.scene.add(this.fx.points);
    this.buildDecor();
    this.buildPickups();

    this.worm = new Worm(this.world, this.fx);
    this.scene.add(this.worm.model.root, this.worm.mound);
    this.worm.onHit = (c) => this.wormHit(c);
    this.worm.onBreach = (p) => this.wormBreach(p);
    this.worm.onGiveUp = (c) => {
      if (c === this.player && this.phase === 'race') {
        this.hud.toast('SAFE ON ROCK', 'good');
        this.sfx.safe();
        c.score += 150;
        this.huntedPlayer = false;
      }
    };

    for (const style of DRIVERS) {
      const car = new Car(style, style.name === 'You');
      this.cars.push(car);
      this.scene.add(car.model.root);
      if (!car.isPlayer) this.ai.set(car, { lane: 0, phase: Math.random() * 10, skill: 1, boostT: 0, stuckT: 0 });
    }
    this.player = this.cars[0];

    this.hud = new Hud(uiRoot);
    this.hud.setTrack(this.world.track, this.world.rockZones);
    this.input.bindTouch(this.hud.touchRoot);
    this.input.onAction((a) => this.action(a));
    this.hud.goButton.addEventListener('click', () => { this.sfx.unlock(); this.mobileFullscreen(); this.action('start'); });
    this.hud.againButton.addEventListener('click', () => { this.sfx.unlock(); this.action('start'); });
    this.hud.muteButton.addEventListener('click', () => {
      this.sfx.unlock();
      this.sfx.setMuted(!this.sfx.muted);
      this.hud.muteButton.classList.toggle('off', this.sfx.muted);
    });
    addEventListener('pointerdown', () => this.sfx.unlock(), { once: true });
    addEventListener('keydown', () => this.sfx.unlock(), { once: true });

    if (!this.isTouch) {
      const composer = new EffectComposer(r);
      composer.addPass(new RenderPass(this.scene, this.camera));
      composer.addPass(new UnrealBloomPass(new THREE.Vector2(256, 256), 0.55, 0.5, 0.9));
      composer.addPass(new OutputPass());
      this.composer = composer;
    }

    this.gridCars();
    addEventListener('resize', () => this.resize());
    this.resize();
  }

  // -------------------------------------------------------------------------
  // Setup
  // -------------------------------------------------------------------------

  private buildDecor() {
    const w = this.world, t = w.track, rng = mulberry32(42);

    // Start/finish arch
    const arch = buildArch(24);
    const p0 = t.pts[0];
    arch.position.set(p0.x, p0.y, p0.z);
    arch.rotation.y = Math.atan2(t.tan[0].x, t.tan[0].z);
    this.scene.add(arch);

    // Track-side marker poles with pennants (instanced)
    const poleGeo = new THREE.CylinderGeometry(0.12, 0.16, 3.6, 5);
    poleGeo.translate(0, 1.8, 0);
    const flagGeo = new THREE.PlaneGeometry(1.1, 0.7);
    flagGeo.translate(0.55, 3.2, 0);
    const markers: THREE.Matrix4[] = [];
    for (let i = 0; i < t.N; i += 11) {
      for (const side of [-1, 1]) {
        if (w.inRock(t.pts[i].x, t.pts[i].z, -6)) continue;
        const p = t.pointAt(i, side * (HALF_TRACK + 1.8));
        p.y = w.height(p.x, p.z);
        const m = new THREE.Matrix4().compose(p, new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(t.tan[i].x, t.tan[i].z) + (side > 0 ? Math.PI : 0)), new THREE.Vector3(1, 1, 1));
        markers.push(m);
      }
    }
    const poles = new THREE.InstancedMesh(poleGeo, mat('#3b302a'), markers.length);
    const flags = new THREE.InstancedMesh(flagGeo, new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.8 }), markers.length);
    const cA = new THREE.Color('#ff7a1e'), cB = new THREE.Color('#f4ead8');
    markers.forEach((m, k) => { poles.setMatrixAt(k, m); flags.setMatrixAt(k, m); flags.setColorAt(k, k % 4 < 2 ? cA : cB); });
    poles.castShadow = flags.castShadow = true;
    this.scene.add(poles, flags);

    // Rock outcrops: rock zones get walls of boulders + tall spires; scatter more across the erg
    const rocks: THREE.Matrix4[] = [];
    const addRock = (x: number, z: number, s: number, tall = 1, collide = true) => {
      const y = w.height(x, z) - s * 0.25;
      rocks.push(new THREE.Matrix4().compose(
        new THREE.Vector3(x, y, z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(rng() * 0.4, rng() * 6.28, rng() * 0.4)),
        new THREE.Vector3(s * (0.8 + rng() * 0.5), s * tall, s * (0.8 + rng() * 0.5)),
      ));
      if (collide) this.colliders.push({ x, z, r: s * 0.85 });
    };
    for (const zone of w.rockZones) {
      for (let k = 0; k < 46; k++) {
        const i = t.wrap(Math.floor(zone.s * t.N) + Math.floor((rng() - 0.5) * 44));
        const side = rng() < 0.5 ? -1 : 1;
        const lat = side * (HALF_TRACK + 3 + rng() * 22);
        const p = t.pointAt(i, lat);
        const s = 1.5 + rng() * 3.5;
        addRock(p.x, p.z, s, 0.7 + rng() * 0.8);
      }
      for (let k = 0; k < 6; k++) {
        const i = t.wrap(Math.floor(zone.s * t.N) + Math.floor((rng() - 0.5) * 40));
        const lat = (rng() < 0.5 ? -1 : 1) * (HALF_TRACK + 18 + rng() * 14);
        const p = t.pointAt(i, lat);
        addRock(p.x, p.z, 4 + rng() * 3, 2.6 + rng() * 2);
      }
    }
    for (let k = 0; k < 160; k++) {
      const x = (rng() - 0.5) * 900, z = (rng() - 0.5) * 900;
      const n = t.nearest(x, z, 30);
      if (n.i >= 0) continue;
      addRock(x, z, 1.5 + rng() * 5, 0.6 + rng() * 1.2);
    }
    const rockMesh = new THREE.InstancedMesh(rockGeometry(7), mat('#ffffff', { roughness: 1 }), rocks.length);
    const rc = new THREE.Color();
    rocks.forEach((m, k) => { rockMesh.setMatrixAt(k, m); rockMesh.setColorAt(k, rc.setHSL(0.065 + rng() * 0.03, 0.38 + rng() * 0.12, 0.42 + rng() * 0.12)); });
    rockMesh.castShadow = rockMesh.receiveShadow = true;
    this.scene.add(rockMesh);

    // Far horizon: distant sand floor + mesas
    const floor = new THREE.Mesh(new THREE.CircleGeometry(3500, 48), new THREE.MeshStandardMaterial({ color: '#d9a46c', roughness: 1 }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = 6;
    this.scene.add(floor);
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2 + rng() * 0.3;
      const d = 620 + rng() * 380;
      const mesa = buildMesa(rng);
      mesa.position.set(Math.cos(a) * d, 4, Math.sin(a) * d);
      mesa.scale.setScalar(1 + rng());
      this.scene.add(mesa);
    }

    // Abandoned harvesters for scale
    for (const s of [0.28, 0.72]) {
      const i = Math.floor(s * t.N);
      const p = t.pointAt(i, 62);
      const h = buildHarvester();
      h.position.set(p.x, w.height(p.x, p.z) - 1.5, p.z);
      h.rotation.set(0.05, rng() * 6, -0.08);
      this.scene.add(h);
      this.colliders.push({ x: p.x, z: p.z, r: 15 });
    }
  }

  private buildPickups() {
    const t = this.world.track;
    const spiceMat = new THREE.MeshStandardMaterial({ color: '#ff9a3a', emissive: '#ff6a00', emissiveIntensity: 2.4, roughness: 0.25, flatShading: true });
    const waterMat = new THREE.MeshStandardMaterial({ color: '#7fd4ff', emissive: '#1e8fff', emissiveIntensity: 1.8, roughness: 0.15, transparent: true, opacity: 0.9 });
    const sg = spiceGeometry(), wg = waterGeometry();
    const ringGeo = new THREE.TorusGeometry(1.1, 0.12, 6, 18);
    ringGeo.rotateX(Math.PI / 2);
    const place = (kind: Pickup['kind'], i: number, lat: number) => {
      const p = t.pointAt(i, lat);
      p.y = this.world.height(p.x, p.z) + 1.3;
      let mesh: THREE.Object3D;
      if (kind === 'spice') {
        mesh = new THREE.Mesh(sg, spiceMat);
      } else {
        const g = new THREE.Group();
        g.add(new THREE.Mesh(wg, waterMat));
        g.add(new THREE.Mesh(ringGeo, waterMat));
        mesh = g;
      }
      mesh.position.copy(p);
      this.scene.add(mesh);
      this.pickups.push({ kind, mesh, pos: p, respawn: 0, spin: Math.random() * 6 });
    };
    // Spice: rows across the road, and diagonal lines rewarding a racing line
    for (let i = 40, k = 0; i < t.N - 20; i += 38, k++) {
      if (k % 3 === 0) for (const l of [-6, 0, 6]) place('spice', i, l);
      else for (let j = 0; j < 4; j++) place('spice', i + j * 3, (k % 2 ? -1 : 1) * (-6 + j * 4));
    }
    for (const s of [0.27, 0.55, 0.84]) place('water', Math.floor(s * t.N), (Math.random() - 0.5) * 10);
  }

  private gridCars() {
    const t = this.world.track;
    // player starts at the back — overtaking is the fun part
    const order = [1, 2, 3, 4, 5, 0];
    order.forEach((ci, slot) => {
      const car = this.cars[ci];
      const row = Math.floor(slot / 2), col = slot % 2;
      const i = t.wrap(-6 - row * 7);
      const p = t.pointAt(i, col ? 4.5 : -4.5);
      car.place(p, Math.atan2(t.tan[i].x, t.tan[i].z), this.world);
      car.lap = 0;
      car.idx = i;
      car.lastGoodIdx = i;
      car.progress = i / t.N;
      car.finished = false;
      car.finishTime = 0;
      car.spice = 35;
      car.water = MAX_WATER;
      car.heat = 0;
      car.score = 0;
      car.miniBoost = 0;
      car.dehydrated = 0;
      this.lastRear.delete(car);
      const a = this.ai.get(car);
      if (a) {
        a.skill = 0.9 + Math.random() * 0.1;
        a.lane = (Math.random() - 0.5) * 8;
        a.stuckT = 0;
      }
    });
    this.finishOrder = [];
    for (const p of this.pickups) { p.respawn = 0; p.mesh.visible = true; }
    this.tracks.clear();
  }

  // -------------------------------------------------------------------------
  // Flow
  // -------------------------------------------------------------------------

  action(a: Action) {
    if (a === 'start') {
      if (this.phase === 'menu' || this.phase === 'results') this.startCountdown();
      else if (this.paused) this.paused = false;
    } else if (a === 'reset' && this.phase === 'race') {
      this.respawn(this.player);
    } else if (a === 'pause' && (this.phase === 'race' || this.phase === 'countdown')) {
      this.paused = !this.paused;
      this.hud.countdown(this.paused ? 'PAUSED' : '');
    }
  }

  /** On phones playing directly, go fullscreen + landscape when the race starts (needs a tap). */
  private mobileFullscreen() {
    if (!this.isTouch) return;
    const el = document.documentElement;
    if (el.requestFullscreen && !document.fullscreenElement) {
      el.requestFullscreen({ navigationUI: 'hide' })
        .then(() => (screen.orientation as unknown as { lock: (o: string) => Promise<void> }).lock('landscape'))
        .catch(() => { /* not allowed / unsupported (iPhone) */ });
    }
  }

  private setPhase(p: Phase) { this.phase = p; this.onPhase(p); }

  private startCountdown() {
    this.gridCars();
    this.hud.showMenu(false);
    this.hud.hideResults();
    this.hud.showHud(true);
    this.raceTime = 0;
    this.countT = 3.6;
    this.lastCount = -1;
    this.worm.cooldown = 12;
    this.setPhase('countdown');
  }

  private finishRace() {
    this.setPhase('results');
    this.hud.showTouch(false);
    const order = [...this.finishOrder, ...this.cars.filter((c) => !c.finished).sort((a, b) => b.progress - a.progress)];
    const place = order.indexOf(this.player);
    this.player.score += [1000, 800, 650, 500, 400, 300][place] ?? 0;
    const list: Standing[] = order.map((c) => ({
      name: c.style.name, color: c.style.primary, time: c.finished ? c.finishTime : null, isPlayer: c.isPlayer, score: c.score,
    }));
    setTimeout(() => {
      this.hud.showHud(false);
      this.hud.showResults(list);
    }, 1600);
  }

  respawn(car: Car) {
    const t = this.world.track;
    const i = t.wrap(car.lastGoodIdx - 4);
    car.place(t.pointAt(i, 0), Math.atan2(t.tan[i].x, t.tan[i].z), this.world);
    car.idx = i;
    this.lastRear.delete(car);
  }

  // -------------------------------------------------------------------------
  // Simulation
  // -------------------------------------------------------------------------

  private stepSim(dt: number) {
    const racing = this.phase === 'race';
    const pi = this.input.read();
    this.player.input = racing ? pi : { steer: 0, throttle: 0, brake: 1, drift: false, boost: false };
    for (const [car, ai] of this.ai) car.input = racing && !car.finished ? this.aiDrive(car, ai, dt) : { steer: 0, throttle: 0, brake: 1, drift: false, boost: false };
    if (this.player.finished || (this.autopilot && racing)) this.player.input = this.aiDrive(this.player, { lane: 0, phase: 0, skill: 0.9, boostT: 0, stuckT: 0 }, dt);

    for (const car of this.cars) {
      const prevBoost = car.boosting;
      car.step(dt, this.world);
      if (car.isPlayer && car.boosting && !prevBoost && racing) this.sfx.boost();
      this.trackProgress(car);
      if (racing) this.resources(car, dt);
    }
    this.collide();
    this.worm.update(dt, this.cars);
    if (this.huntedPlayer && this.worm.state === 'idle') {
      // the worm hunted us, breached, and we got away
      if (this.nearMissArmed && this.phase === 'race') {
        this.player.score += 200;
        this.hud.toast('NEAR MISS +200', 'good');
      }
      this.huntedPlayer = false;
    }
    if (racing) {
      this.raceTime += dt;
      this.pickupCheck();
      this.wormDirector(dt);
    } else if (this.phase === 'menu') {
      this.wormDirector(dt);
    }
  }

  private trackProgress(car: Car) {
    const t = this.world.track;
    const n = t.nearest(car.pos.x, car.pos.z, 45);
    if (n.i < 0) { car.offTrackTime += STEP; return; }
    let d = n.i - car.idx;
    if (d < -t.N / 2) d += t.N;
    else if (d > t.N / 2) d -= t.N;
    if (Math.abs(d) > t.N / 5) return; // ignore teleports / shortcuts across the map
    const before = car.idx;
    car.idx = n.i;
    if (d > 0 && before > t.N * 0.8 && n.i < t.N * 0.2) this.crossLine(car);
    else if (d < 0 && before < t.N * 0.2 && n.i > t.N * 0.8) car.lap--;
    if (n.dist < HALF_TRACK + 8) car.lastGoodIdx = n.i;
    car.offTrackTime = n.dist > HALF_TRACK + 25 ? car.offTrackTime + STEP : 0;
    car.progress = car.lap + car.idx / t.N;
  }

  private crossLine(car: Car) {
    car.lap++;
    if (this.phase !== 'race') return;
    if (car.lap > LAPS && !car.finished) {
      car.finished = true;
      car.finishTime = this.raceTime;
      this.finishOrder.push(car);
      if (car.isPlayer) {
        const pos = this.finishOrder.length;
        this.hud.countdown(pos === 1 ? 'VICTORY' : `${pos}${pos === 2 ? 'ND' : pos === 3 ? 'RD' : 'TH'}`);
        this.sfx.lap();
        this.onHaptic([80, 60, 80]);
        this.finishRace();
      }
    } else if (car.isPlayer && car.lap > 1) {
      this.hud.toast(car.lap === LAPS ? 'FINAL LAP' : `LAP ${car.lap}`, 'info');
      this.sfx.lap();
    }
  }

  private resources(car: Car, dt: number) {
    // Worm heat: vibration from speed, worse on open sand, gone on rock
    const sp = car.speed / 38;
    if (car.surface === 'rock') car.heat -= 32 * dt;
    else {
      car.heat += (car.surface === 'sand' ? 11 : 3.4) * sp * dt;
      if (car.boosting) car.heat += 7 * dt;
      if (car.drifting) car.heat += 3 * dt;
      if (sp < 0.2) car.heat -= 8 * dt;
    }
    car.heat = Math.max(0, Math.min(100, car.heat));

    // Water: stillsuit leaks slowly in open desert
    if (car.surface === 'sand') car.water -= 1.2 * dt;
    if (car.water <= 0 && car.dehydrated <= 0) {
      car.dehydrated = 2.2;
      car.water = 40;
      if (car.isPlayer) { this.hud.toast('DEHYDRATED', 'bad'); this.onHaptic(300); }
    }

    // Drift mini-turbo feedback
    if (car.isPlayer) {
      if (car.miniBoost > 0.9 && !this.boostToastShown) {
        this.boostToastShown = true;
        this.hud.toast('DRIFT BOOST', 'good');
        car.score += 25;
      }
      if (car.miniBoost <= 0) this.boostToastShown = false;
    }

    // AI stuck recovery
    const ai = this.ai.get(car);
    if (ai) {
      ai.stuckT = car.speed < 3 ? ai.stuckT + dt : 0;
      if (ai.stuckT > 3 || car.offTrackTime > 4) { this.respawn(car); ai.stuckT = 0; car.offTrackTime = 0; }
    }
  }

  private aiDrive(car: Car, ai: AI, dt: number) {
    const t = this.world.track;
    ai.phase += dt;
    const lane = ai.lane + Math.sin(ai.phase * 0.35) * 4;
    const look = Math.round((10 + car.speed * 0.55) / 2);
    const target = t.pointAt(car.idx + look, lane);
    const f = car.forward;
    const dx = target.x - car.pos.x, dz = target.z - car.pos.z;
    const ang = Math.atan2(dx * -f.z + dz * f.x, dx * f.x + dz * f.z);
    const steer = Math.max(-1, Math.min(1, ang * 2.4));
    // slow for hairpins
    const t1 = t.tan[t.wrap(car.idx + 6)], t2 = t.tan[t.wrap(car.idx + 6 + look * 2)];
    const bend = Math.acos(Math.max(-1, Math.min(1, t1.x * t2.x + t1.z * t2.z)));
    let throttle = 1, brake = 0;
    if (bend > 0.7 && car.speed > 30) { throttle = 0; brake = 0.4; }
    else if (bend > 0.45 && car.speed > 34) throttle = 0.4;
    // rubber band against the player
    const gap = this.player.progress - car.progress;
    car.topMul = ai.skill * (gap > 0.08 ? 1.08 : gap < -0.12 ? 0.92 : 1);
    // boost on straights
    ai.boostT -= dt;
    if (ai.boostT <= -2 && car.spice > 40 && bend < 0.2 && Math.random() < 0.02) ai.boostT = 1 + Math.random();
    // dodge toward rock when a worm is stalking them
    if (this.worm.target === car && this.worm.state === 'stalk') throttle = 1;
    if (this.worm.target === car && this.worm.state === 'tell' && Math.random() < 0.6) { throttle = 0; brake = 1; }
    return { steer, throttle, brake, drift: false, boost: ai.boostT > 0 };
  }

  private collide() {
    const cars = this.cars;
    for (let a = 0; a < cars.length; a++) {
      for (let b = a + 1; b < cars.length; b++) {
        const A = cars[a], B = cars[b];
        const dx = B.pos.x - A.pos.x, dz = B.pos.z - A.pos.z, dy = B.pos.y - A.pos.y;
        const d2 = dx * dx + dz * dz;
        const r = A.radius + B.radius;
        if (d2 > r * r || Math.abs(dy) > 2.5 || d2 < 1e-6) continue;
        const d = Math.sqrt(d2), nx = dx / d, nz = dz / d, push = (r - d) / 2;
        A.pos.x -= nx * push; A.pos.z -= nz * push;
        B.pos.x += nx * push; B.pos.z += nz * push;
        const rel = (B.vel.x - A.vel.x) * nx + (B.vel.z - A.vel.z) * nz;
        if (rel < 0) {
          const j = -rel * 0.8;
          A.vel.x -= nx * j * 0.5; A.vel.z -= nz * j * 0.5;
          B.vel.x += nx * j * 0.5; B.vel.z += nz * j * 0.5;
          if (-rel > 8) {
            A.water -= 2; B.water -= 2;
            if (A.isPlayer || B.isPlayer) { this.shake = Math.max(this.shake, 0.35); this.onHaptic(40); this.sfx.hit(); this.player.score += 50; }
          }
        }
      }
    }
    for (const car of cars) {
      for (const c of this.colliders) {
        const dx = car.pos.x - c.x, dz = car.pos.z - c.z;
        const r = c.r + car.radius * 0.8;
        const d2 = dx * dx + dz * dz;
        if (d2 > r * r) continue;
        const d = Math.sqrt(d2) || 1, nx = dx / d, nz = dz / d;
        car.pos.x = c.x + nx * r; car.pos.z = c.z + nz * r;
        const vn = car.vel.x * nx + car.vel.z * nz;
        if (vn < 0) {
          car.vel.x -= nx * vn * 1.4; car.vel.z -= nz * vn * 1.4;
          if (vn < -12) {
            car.water -= 3;
            if (car.isPlayer) { this.shake = Math.max(this.shake, 0.5); this.onHaptic(60); this.sfx.hit(); }
          }
        }
      }
    }
  }

  private pickupCheck() {
    for (const p of this.pickups) {
      if (p.respawn > 0) continue;
      for (const car of this.cars) {
        const dx = car.pos.x - p.pos.x, dz = car.pos.z - p.pos.z, dy = car.pos.y + 1 - p.pos.y;
        if (dx * dx + dz * dz + dy * dy > 10) continue;
        p.respawn = p.kind === 'spice' ? 7 : 14;
        p.mesh.visible = false;
        if (p.kind === 'spice') {
          car.spice = Math.min(MAX_SPICE, car.spice + 9);
          if (car.isPlayer) { this.sfx.spice(); car.score += 5; this.onHaptic(12); }
          for (let k = 0; k < 18; k++) {
            this.fx.emit(p.pos.x, p.pos.y, p.pos.z, (Math.random() - 0.5) * 10, Math.random() * 8, (Math.random() - 0.5) * 10, SPICE_GLOW, 1, 0.5 + Math.random() * 0.5, 0.7, { gravity: 10, grow: 0.5 });
          }
        } else {
          car.water = Math.min(MAX_WATER, car.water + 35);
          if (car.isPlayer) { this.sfx.water(); this.hud.toast('+WATER', 'info'); this.onHaptic(30); }
          for (let k = 0; k < 24; k++) {
            this.fx.emit(p.pos.x, p.pos.y, p.pos.z, (Math.random() - 0.5) * 8, Math.random() * 10, (Math.random() - 0.5) * 8, WATER_GLOW, 1, 0.6, 0.9, { gravity: 14, grow: 0.6 });
          }
        }
        break;
      }
    }
  }

  private wormDirector(dt: number) {
    if (this.worm.active || this.worm.cooldown > 0) return;
    const p = this.player;
    if (this.phase === 'race') {
      if (p.heat >= 100) {
        if (this.worm.hunt(p)) {
          p.heat = 45;
          this.hud.toast('WORMSIGN!', 'bad');
          this.onHaptic([120, 80, 120, 80, 200]);
          this.nearMissArmed = true;
          this.huntedPlayer = true;
        }
        return;
      }
      for (const car of this.cars) {
        if (!car.isPlayer && car.heat >= 100 && p.heat < 70) {
          car.heat = 40;
          if (Math.random() < 0.5) this.worm.hunt(car);
          return;
        }
      }
    }
    // Occasional breach in view for spectacle
    if (Math.random() < dt * (this.phase === 'menu' ? 0.25 : 0.05)) {
      const f = p.forward;
      const side = Math.random() < 0.5 ? -1 : 1;
      const d = this.phase === 'menu' ? 70 + Math.random() * 40 : 110 + Math.random() * 60;
      const at = new THREE.Vector3(p.pos.x + f.x * d - f.z * side * 70, 0, p.pos.z + f.z * d + f.x * side * 70);
      if (this.world.track.nearest(at.x, at.z, 30).i < 0) this.worm.ambientBreach(at);
    }
  }

  private wormHit(car: Car) {
    car.water -= 35;
    car.heat = 0;
    if (car.isPlayer) {
      this.shake = 1.4;
      this.hud.toast('SWALLOWED… ALMOST', 'bad');
      this.sfx.hit();
      this.onHaptic([250, 60, 250]);
      this.nearMissArmed = false;
    }
  }

  private wormBreach(at: THREE.Vector3) {
    const d = at.distanceTo(this.player.pos);
    this.shake = Math.max(this.shake, Math.max(0, 1.2 - d / 150));
    if (d < 260) this.sfx.roar();
    if (d < 120) this.onHaptic(Math.round(300 * (1 - d / 120)) + 50);
  }

  // -------------------------------------------------------------------------
  // Frame
  // -------------------------------------------------------------------------

  /** Run the simulation without rendering (debug: ?demo&ff=SECONDS). */
  fastForward(seconds: number) {
    for (let t = 0; t < seconds; t += STEP) this.update(STEP);
  }

  frame(dtRaw: number) {
    const dt = Math.min(0.1, dtRaw);
    this.update(dt);
    if (this.composer) this.composer.render(dt);
    else this.renderer.render(this.scene, this.camera);
  }

  private update(dt: number) {
    if (!this.paused) {
      if (this.phase === 'countdown') this.tickCountdown(dt);
      this.acc += dt;
      let n = 0;
      while (this.acc >= STEP && n < 6) { this.stepSim(STEP); this.acc -= STEP; n++; }
      if (n === 6) this.acc = 0;
      this.animatePickups(dt);
      this.carEffects(dt);
      this.ambientSand(dt);
      this.fx.update(dt);
      this.tracks.update(dt);
    }
    for (const c of this.cars) c.syncModel(dt, this.world);
    this.updateCamera(dt);
    this.updateHud();
    this.sfx.engine(this.player.speed, this.player.boosting, this.phase === 'race' || this.phase === 'countdown');
    this.sfx.rumble(this.danger);
  }

  private tickCountdown(dt: number) {
    this.countT -= dt;
    const c = Math.ceil(this.countT - 0.6);
    if (c !== this.lastCount && this.countT > 0.6 && c <= 3 && c >= 1) {
      this.lastCount = c;
      this.hud.countdown(String(c));
      this.sfx.count(false);
      this.onHaptic(40);
    }
    if (this.countT <= 0.6) {
      this.hud.countdown('GO!');
      this.sfx.count(true);
      this.onHaptic(120);
      this.setPhase('race');
      this.hud.showTouch(this.isTouch && !this.input.remoteActive);
      // launch boost for a good start
      for (const car of this.cars) car.miniBoost = 0.6;
    }
  }

  private animatePickups(dt: number) {
    const now = performance.now() / 1000;
    for (const p of this.pickups) {
      if (p.respawn > 0) {
        p.respawn -= dt;
        if (p.respawn <= 0) p.mesh.visible = true;
        continue;
      }
      p.mesh.rotation.y = now * 2 + p.spin;
      p.mesh.position.y = p.pos.y + Math.sin(now * 3 + p.spin) * 0.3;
      if (p.kind === 'spice' && Math.random() < 0.04) {
        this.fx.emit(p.pos.x, p.pos.y, p.pos.z, (Math.random() - 0.5) * 1.5, 1 + Math.random(), (Math.random() - 0.5) * 1.5, SPICE_GLOW, 0.8, 0.3, 1, { gravity: -0.5, grow: 0.6 });
      }
    }
  }

  private carEffects(dt: number) {
    const tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3();
    for (const car of this.cars) {
      const f = car.forward.clone();
      const rx = -f.z, rz = f.x;
      const sp = car.speed;
      // tyre tracks from rear wheels
      if (car.grounded && sp > 2) {
        const rears: THREE.Vector3[] = [];
        for (const s of [-1, 1]) {
          const x = car.pos.x - f.x * 1.35 + rx * s * 1.3, z = car.pos.z - f.z * 1.35 + rz * s * 1.3;
          rears.push(new THREE.Vector3(x, this.world.height(x, z), z));
        }
        const prev = this.lastRear.get(car);
        if (!prev) this.lastRear.set(car, [rears[0], rears[1]]);
        else if (prev[0].distanceToSquared(rears[0]) > 1.4) {
          const w = car.drifting ? 0.6 : 0.42;
          this.tracks.add(prev[0], rears[0], w);
          this.tracks.add(prev[1], rears[1], w);
          this.lastRear.set(car, [rears[0], rears[1]]);
        }
      } else {
        this.lastRear.delete(car);
      }

      // sand rooster tails from the wheels
      if (car.grounded && sp > 6) {
        const rate = (car.surface === 'sand' ? 34 : car.surface === 'track' ? 12 : 4) * Math.min(1.5, sp / 30) * (car.drifting ? 2.2 : 1) * (car.isPlayer ? 1 : 0.6);
        let count = rate * dt;
        while (count > 0) {
          if (Math.random() < count) {
            const s = Math.random() < 0.5 ? -1 : 1;
            tmpA.set(car.pos.x - f.x * 1.6 + rx * s * 1.3, car.pos.y + 0.4, car.pos.z - f.z * 1.6 + rz * s * 1.3);
            const kick = car.drifting ? 6 : 3;
            this.fx.emit(tmpA.x, tmpA.y, tmpA.z,
              -f.x * sp * 0.15 + rx * s * kick * Math.random() + (Math.random() - 0.5) * 2,
              2 + Math.random() * (car.surface === 'sand' ? 5 : 2.5),
              -f.z * sp * 0.15 + rz * s * kick * Math.random() + (Math.random() - 0.5) * 2,
              Math.random() < 0.5 ? SAND : SAND_DARK, car.surface === 'rock' ? 0.18 : 0.4,
              0.8 + Math.random() * 1.0, 0.6 + Math.random() * 0.6, { grow: 2.2, drag: 2, gravity: 3 });
          }
          count -= 1;
        }
      }

      // boost: glowing spice exhaust trail
      if (car.boosting) {
        for (let k = 0; k < 3; k++) {
          tmpB.set(car.pos.x - f.x * 2.4, car.pos.y + 1.05, car.pos.z - f.z * 2.4);
          this.fx.emit(tmpB.x + (Math.random() - 0.5) * 0.6, tmpB.y + (Math.random() - 0.5) * 0.4, tmpB.z + (Math.random() - 0.5) * 0.6,
            -f.x * 6 + (Math.random() - 0.5) * 2, 0.5 + Math.random(), -f.z * 6 + (Math.random() - 0.5) * 2,
            BOOST_GLOW, 0.9, 0.7 + Math.random() * 0.5, 0.45, { grow: 0.4, gravity: -1, drag: 3 });
        }
      }

      // drift sparks (spice-tinted grit) when the drift is charged
      if (car.drifting && car.driftTime > 0.7 && car.grounded) {
        const s = car.driftDir > 0 ? -1 : 1; // outer rear wheel
        for (let k = 0; k < 2; k++) {
          this.fx.emit(car.pos.x - f.x * 1.4 + rx * s * 1.4, car.pos.y + 0.3, car.pos.z - f.z * 1.4 + rz * s * 1.4,
            (Math.random() - 0.5) * 6, 2 + Math.random() * 4, (Math.random() - 0.5) * 6,
            car.driftTime > 1.6 ? WATER_GLOW : SPICE_GLOW, 1, 0.25 + Math.random() * 0.2, 0.35, { gravity: 18, grow: 0.3 });
        }
      }

      // landing puff
      const air = this.wasAir.get(car) ?? 0;
      if (!car.grounded) this.wasAir.set(car, air + dt);
      else if (air > 0) {
        this.wasAir.delete(car);
        if (air > 0.35) {
          for (let k = 0; k < 40; k++) {
            const a = Math.random() * Math.PI * 2;
            this.fx.emit(car.pos.x, car.pos.y + 0.3, car.pos.z, Math.cos(a) * 9, 1 + Math.random() * 3, Math.sin(a) * 9, SAND, 0.6, 2 + Math.random() * 2, 1.2, { grow: 2, drag: 2.5, gravity: 2 });
          }
          if (car.isPlayer) {
            this.shake = Math.max(this.shake, Math.min(0.6, air * 0.4));
            this.onHaptic(Math.round(40 + air * 40));
            if (car.stunned <= 0 && this.phase === 'race') { car.score += 15; if (air > 0.8) this.hud.toast('BIG AIR', 'good'); }
          }
        }
      }
    }
  }

  private ambientSand(dt: number) {
    // wind-blown grains drifting across the view
    const c = this.camera.position;
    const n = 40 * dt;
    for (let k = 0; k < n; k++) {
      if (Math.random() > n - k) break;
      const x = c.x + (Math.random() - 0.5) * 120, z = c.z + (Math.random() - 0.5) * 120;
      const y = this.world.height(x, z) + Math.random() * 3;
      this.fx.emit(x, y, z, 9 + Math.random() * 4, 0.3, 4 + Math.random() * 3, SAND, 0.22, 0.6 + Math.random() * 1.2, 2.5, { drag: 0, gravity: 0, grow: 1.3 });
    }
  }

  private camPos = new THREE.Vector3();
  private camLook = new THREE.Vector3();
  private camInit = false;

  private updateCamera(dt: number) {
    const p = this.player;
    const f = p.forward.clone();
    const sp = p.speed;
    let desired: THREE.Vector3, look: THREE.Vector3;
    if (this.phase === 'menu') {
      this.menuT += dt;
      const a = this.menuT * 0.12;
      const cx = p.pos.x, cz = p.pos.z;
      desired = new THREE.Vector3(cx + Math.cos(a) * 26, 0, cz + Math.sin(a) * 26);
      desired.y = Math.max(this.world.height(desired.x, desired.z) + 3, p.pos.y + 7);
      look = new THREE.Vector3(cx, p.pos.y + 2, cz);
    } else {
      const dist = 9.5 + Math.min(sp, 55) * 0.05;
      const height = 3.8 + (p.grounded ? 0 : 1.2);
      // during the countdown, swoop in from the front
      const sw = this.phase === 'countdown' ? Math.max(0, (this.countT - 0.6) / 3) : 0;
      const ang = sw * Math.PI;
      const fx = f.x * Math.cos(ang) - f.z * Math.sin(ang), fz = f.z * Math.cos(ang) + f.x * Math.sin(ang);
      desired = new THREE.Vector3(p.pos.x - fx * (dist + sw * 6), p.pos.y + height + sw * 3, p.pos.z - fz * (dist + sw * 6));
      const g = this.world.height(desired.x, desired.z) + 1.5;
      if (desired.y < g) desired.y = g;
      look = new THREE.Vector3(p.pos.x + f.x * 7, p.pos.y + 1.6, p.pos.z + f.z * 7);
    }
    if (!this.camInit) { this.camPos.copy(desired); this.camLook.copy(look); this.camInit = true; }
    const k = 1 - Math.exp(-(this.phase === 'menu' ? 2 : 6) * dt);
    this.camPos.lerp(desired, k);
    this.camLook.lerp(look, 1 - Math.exp(-10 * dt));

    // danger proximity drives rumble, shake and the HUD vignette
    let danger = 0;
    if (this.worm.active) {
      const d = this.worm.dangerPos.distanceTo(p.pos);
      danger = Math.max(0, 1 - d / (this.worm.state === 'breach' ? 140 : 100));
    }
    this.danger += (danger - this.danger) * Math.min(1, 5 * dt);
    this.shake = Math.max(0, this.shake - dt * 1.4);
    const s = this.shake * 0.9 + this.danger * 0.35 + (p.boosting ? 0.06 : 0);
    // never let the camera dip into a dune
    const cg = this.world.height(this.camPos.x, this.camPos.z) + 1.4;
    if (this.camPos.y < cg) this.camPos.y = cg;
    this.camera.position.copy(this.camPos).add(new THREE.Vector3((Math.random() - 0.5) * s, (Math.random() - 0.5) * s, (Math.random() - 0.5) * s));
    const cg2 = this.world.height(this.camera.position.x, this.camera.position.z) + 1.2;
    if (this.camera.position.y < cg2) this.camera.position.y = cg2;
    this.camera.lookAt(this.camLook);

    const fovTarget = 62 + Math.min(sp, 60) * 0.22 + (p.boosting ? 9 : 0);
    this.fov += (fovTarget - this.fov) * Math.min(1, 4 * dt);
    if (Math.abs(this.camera.fov - this.fov) > 0.01) {
      this.camera.fov = this.fov;
      this.camera.updateProjectionMatrix();
      this.fx.setViewportHeight(this.renderer.domElement.height, this.fov);
    }
    this.sky.position.copy(this.camera.position);

    // shadow camera follows the player
    const sd = this.sun.userData.dir as THREE.Vector3;
    this.sun.target.position.copy(p.pos);
    this.sun.position.copy(p.pos).addScaledVector(sd, 200);
  }

  private updateHud() {
    if (this.phase === 'menu') return;
    const p = this.player;
    const ranked = [...this.cars].sort((a, b) => {
      if (a.finished && b.finished) return a.finishTime - b.finishTime;
      if (a.finished !== b.finished) return a.finished ? -1 : 1;
      return b.progress - a.progress;
    });
    this.hud.update({
      pos: ranked.indexOf(p) + 1, total: this.cars.length, lap: Math.max(1, p.lap), laps: LAPS, time: this.raceTime,
      speed: p.speed, spice: p.spice, water: Math.max(0, p.water), heat: p.heat, boosting: p.boosting,
      danger: this.danger,
    });
    this.hud.drawMinimap(
      this.cars.map((c) => ({ x: c.pos.x, z: c.pos.z, color: c.style.primary, player: c.isPlayer })),
      this.worm.active ? { x: this.worm.dangerPos.x, z: this.worm.dangerPos.z, r: 1 } : null,
    );
    this.lastHudState = { pos: ranked.indexOf(p) + 1, total: this.cars.length, lap: Math.max(1, Math.min(p.lap, LAPS)), laps: LAPS };
  }

  lastHudState = { pos: 6, total: 6, lap: 1, laps: LAPS };
  get dangerLevel() { return this.danger; }

  resize() {
    const w = innerWidth, h = innerHeight;
    this.renderer.setSize(w, h, false);
    this.composer?.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.fx.setViewportHeight(this.renderer.domElement.height, this.camera.fov);
  }
}
