import * as THREE from 'three';
import { World, SECTIONS, type Collider } from './world';
import { Car, MAX_SPICE, MAX_WATER } from './car';
import { Worm } from './worm';
import { Particles, TireTracks } from './fx';
import { Hud, type Standing } from './hud';
import { InputManager, type Action } from './input';
import { Sfx } from './audio';
import { Environment } from './env';
import { Post } from './post';
import { buildDecor, type Decor, rockMaterial } from './props';
import { HEROES, buildStanding, capeTime, type HeroFigure } from './heroes';
import { flameTime } from './cars';
import { spiceGeometry, waterGroup } from './models';
import { buildDune, type DuneWorld } from './dune';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

export type Phase = 'menu' | 'select' | 'countdown' | 'race' | 'results';

const LAPS = 3;
const STEP = 1 / 60;
const RACERS = 8;

interface AI { lane: number; phase: number; skill: number; boostT: number; stuckT: number; padLover: boolean }
interface Shot { kind: 'chase' | 'side' | 'trackside' | 'drone'; car: Car; t: number; anchor: THREE.Vector3; side: number }

const SAND = new THREE.Color('#d9a467');
const SAND_DARK = new THREE.Color('#b07a45');
const SPICE_GLOW = new THREE.Color(2.6, 1.1, 0.25);
const BOOST_GLOW = new THREE.Color(3.0, 1.4, 0.4);
const WATER_GLOW = new THREE.Color(0.4, 1.4, 2.6);
const SPICE_DUST = new THREE.Color(0.86, 0.43, 0.19);
const BOLT = new THREE.Color(1.4, 2.4, 4.0);
const GOLD = new THREE.Color(3.0, 2.3, 0.9);
const CYAN = new THREE.Color(0.6, 3.0, 3.2);

export class Game {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(64, 1, 0.3, 6000);
  private post: Post | null = null;
  private env: Environment;
  readonly world: World;
  private decor: Decor;
  readonly worm: Worm;
  private colossus: Worm;
  private dune: DuneWorld;
  readonly fx = new Particles(9000);
  readonly tracks = new TireTracks(9000, 40);
  /** One car per hero, built once. `cars` is the subset racing right now. */
  readonly garage: Car[] = [];
  cars: Car[] = [];
  player: Car;
  private ai = new Map<Car, AI>();
  private spice!: { mesh: THREE.InstancedMesh; items: { pos: THREE.Vector3; respawn: number; spin: number }[] };
  private waters: { mesh: THREE.Object3D; pos: THREE.Vector3; respawn: number }[] = [];
  private colliders: Collider[] = [];
  readonly input = new InputManager();
  readonly hud: Hud;
  readonly sfx = new Sfx();

  phase: Phase = 'menu';
  autopilot = false;
  paused = false;
  private time = 0;
  private raceTime = 0;
  private countT = 0;
  private lastCount = -1;
  private acc = 0;
  private shake = 0;
  private flash = 0;
  private danger = 0;
  private fov = 64;
  private finishOrder: Car[] = [];
  private lastRear = new Map<Car, [THREE.Vector3, THREE.Vector3]>();
  private wasAir = new Map<Car, number>();
  private padCool = new Map<Car, number>();
  private geyserHit = new Map<Car, number>();
  private nearMissArmed = true;
  private huntedPlayer = false;
  private lastSection = -2;
  private colossusT = 25;
  private selIndex = 0;
  private selCool = 0;
  private shot: Shot | null = null;
  private showroom: { root: THREE.Group; spot: THREE.Vector3; yaw: number; figures: HeroFigure[]; light: THREE.SpotLight; pedestal: THREE.Group; top: number };
  private readonly isTouch = matchMedia('(pointer: coarse)').matches;
  private readonly hq: boolean;
  onHaptic: (ms: number | number[]) => void = () => {};
  onPhase: (p: Phase) => void = () => {};

  constructor(canvas: HTMLCanvasElement, uiRoot: HTMLElement) {
    const q = new URLSearchParams(location.search).get('q');
    this.hq = q ? q !== 'low' : !this.isTouch;
    const r = new THREE.WebGLRenderer({ canvas, antialias: !this.hq, powerPreference: 'high-performance' });
    r.setPixelRatio(Math.min(devicePixelRatio, this.hq ? 1.5 : 1.25));
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.0;
    this.renderer = r;

    this.env = new Environment(r, this.scene, this.hq);
    this.world = new World();
    const tu = this.world.material.userData.uniforms;
    tu.uTrackLen.value = this.world.track.length;
    tu.uSunDir.value = this.env.sunDir;
    this.scene.add(this.world.mesh, this.world.farMesh);
    this.decor = buildDecor(this.scene, this.world);
    this.colliders = this.decor.colliders;
    this.scene.add(this.tracks.mesh, this.fx.points);
    this.buildPickups();

    this.worm = new Worm(this.world, this.fx);
    this.colossus = new Worm(this.world, this.fx, true);
    this.scene.add(this.worm.model.root, this.worm.mound, this.colossus.model.root);
    this.worm.onHit = (c) => this.wormHit(c);
    this.worm.onBreach = (p) => this.wormBreach(p, false);
    this.colossus.onBreach = (p) => this.wormBreach(p, true);
    this.dune = buildDune(this.scene, this.world, this.fx, this.colossus, this.colliders);
    this.worm.onGiveUp = (c) => {
      if (c === this.player && this.phase === 'race') {
        this.hud.toast('SAFE ON ROCK', 'good');
        this.sfx.safe();
        c.score += 150;
        this.huntedPlayer = false;
      }
    };

    for (const h of HEROES) {
      const car = new Car(h, false);
      car.model.root.visible = false;
      this.garage.push(car);
      this.scene.add(car.model.root);
    }
    this.player = this.garage[0];
    this.showroom = this.buildShowroom();

    this.hud = new Hud(uiRoot, HEROES);
    this.hud.setTrack(this.world.track, this.world.rockZones);
    this.input.bindTouch(this.hud.touchRoot);
    this.input.onAction((a) => this.action(a));
    this.hud.goButton.addEventListener('click', () => { this.sfx.unlock(); this.mobileFullscreen(); this.action('start'); });
    this.hud.againButton.addEventListener('click', () => { this.sfx.unlock(); this.startRace(this.selIndex); });
    this.hud.changeButton.addEventListener('click', () => { this.sfx.unlock(); this.enterSelect(); });
    this.hud.onPick = (i) => { this.sfx.unlock(); this.select(i); };
    this.hud.onConfirm = () => { this.sfx.unlock(); this.mobileFullscreen(); this.startRace(this.selIndex); };
    this.hud.onBack = () => this.enterMenu();
    this.hud.muteButton.addEventListener('click', () => {
      this.sfx.unlock();
      this.sfx.setMuted(!this.sfx.muted);
      this.hud.muteButton.classList.toggle('off', this.sfx.muted);
    });
    addEventListener('pointerdown', () => this.sfx.unlock(), { once: true });
    addEventListener('keydown', () => this.sfx.unlock(), { once: true });
    addEventListener('keydown', (e) => {
      if (this.phase !== 'select' || e.repeat) return;
      if (e.code === 'ArrowLeft' || e.code === 'KeyA') this.select(this.selIndex - 1);
      if (e.code === 'ArrowRight' || e.code === 'KeyD') this.select(this.selIndex + 1);
      if (e.code === 'ArrowUp' || e.code === 'KeyW') this.select(this.selIndex - this.hud.selectColumns);
      if (e.code === 'ArrowDown' || e.code === 'KeyS') this.select(this.selIndex + this.hud.selectColumns);
    });

    if (this.hq) this.post = new Post(r, this.scene, this.camera);

    this.enterMenu();
    addEventListener('resize', () => this.resize());
    this.resize();
    // portraits for the driver cards (rendered from the real 3D heroes)
    setTimeout(() => this.renderPortraits(), 60);
  }

  // -------------------------------------------------------------------------
  // Setup
  // -------------------------------------------------------------------------

  private buildPickups() {
    const t = this.world.track;
    const items: { pos: THREE.Vector3; respawn: number; spin: number }[] = [];
    const place = (i: number, lat: number) => {
      const p = t.pointAt(i, lat);
      p.y = this.world.height(p.x, p.z) + 1.3;
      items.push({ pos: p, respawn: 0, spin: Math.random() * 6 });
    };
    for (let i = 30, k = 0; i < t.N - 20; i += 34, k++) {
      const hw = t.halfW[i];
      if (k % 3 === 0) for (const l of [-0.5, 0, 0.5]) place(i, l * hw);
      else for (let j = 0; j < 4; j++) place(i + j * 3, (k % 2 ? -1 : 1) * (-0.5 + j * 0.33) * hw);
    }
    const mat = new THREE.MeshStandardMaterial({ color: '#c2410c', emissive: '#ff3a00', emissiveIntensity: 2.6, roughness: 0.4, metalness: 0, flatShading: true });
    const mesh = new THREE.InstancedMesh(spiceGeometry(), mat, items.length);
    mesh.castShadow = true;
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    this.spice = { mesh, items };

    const glass = new THREE.MeshPhysicalMaterial({ color: '#bfe8ff', roughness: 0.05, metalness: 0, transparent: true, opacity: 0.35, clearcoat: 1 });
    const core = new THREE.MeshStandardMaterial({ color: '#3fb6ff', emissive: '#1e8fff', emissiveIntensity: 2.2 });
    const metal = new THREE.MeshStandardMaterial({ color: '#9aa0a8', metalness: 1, roughness: 0.3 });
    for (const c of [3.2, 9.8, 17.2, 21.6]) {
      const i = t.cpToSample(c);
      const p = t.pointAt(i, (Math.random() - 0.5) * t.halfW[i]);
      p.y = this.world.height(p.x, p.z) + 1.4;
      const g = waterGroup(glass, core, metal);
      g.position.copy(p);
      this.scene.add(g);
      this.waters.push({ mesh: g, pos: p, respawn: 0 });
    }
  }

  private buildShowroom() {
    const t = this.world.track;
    const i = t.cpToSample(0.75);
    const yawT = t.yawAt(i);
    const spot = t.pointAt(i, -(t.halfW[i] + 22));
    // sit the pedestal on the highest ground under it so the dunes never poke through
    let hi = -Infinity;
    for (let k = 0; k < 24; k++) for (const rr of [0, 3.5, 7]) {
      const a = (k / 24) * Math.PI * 2;
      hi = Math.max(hi, this.world.height(spot.x + Math.cos(a) * rr, spot.z + Math.sin(a) * rr));
    }
    spot.y = hi - 0.5;
    const root = new THREE.Group();
    root.position.copy(spot);
    this.scene.add(root);
    const pedestal = new THREE.Group();
    const stone = rockMaterial(1);
    const baseGeo = new THREE.CylinderGeometry(6.4, 7, 1.4, 48);
    baseGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(baseGeo.attributes.position.count * 3).fill(0.9), 3));
    const base = new THREE.Mesh(baseGeo, stone);
    base.position.y = 0.2;
    const skirt = new THREE.Mesh(new THREE.CylinderGeometry(7, 9, 6, 48), stone);
    skirt.geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(skirt.geometry.attributes.position.count * 3).fill(0.75), 3));
    skirt.position.y = -3.4;
    pedestal.add(skirt);
    base.receiveShadow = true;
    pedestal.add(base);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(6.45, 0.08, 8, 96), new THREE.MeshStandardMaterial({ color: '#000', emissive: '#ff8a2a', emissiveIntensity: 3 }));
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.9;
    pedestal.add(ring);
    root.add(pedestal);
    const light = new THREE.SpotLight('#ffd9a8', 0, 40, 0.5, 0.6, 1);
    light.position.set(6, 14, 8);
    light.target.position.set(0, 1, 0);
    root.add(light, light.target);
    const figures = HEROES.map((h) => {
      const f = buildStanding(h);
      f.root.visible = false;
      f.root.position.set(2.6, 0.9, 2.4);
      f.root.scale.setScalar(1.25);
      root.add(f.root);
      return f;
    });
    // an ornithopter parked behind the pedestal
    const ca = Math.atan2(this.env.sunDir.z, this.env.sunDir.x) + 0.55;
    const th = this.dune.showroomThopter.root;
    th.position.set(spot.x - Math.cos(ca) * 15 + Math.sin(ca) * 11, spot.y - 0.2, spot.z - Math.sin(ca) * 15 - Math.cos(ca) * 11);
    th.rotation.y = -ca + 2.4;
    th.scale.setScalar(1.15);
    return { root, spot, yaw: yawT, figures, light, pedestal, top: 0.9 };
  }

  /** Render a head-and-shoulders portrait of every hero for the select cards. */
  private renderPortraits() {
    const W = 240, H = 300;
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    let rr: THREE.WebGLRenderer;
    try { rr = new THREE.WebGLRenderer({ canvas: cv, antialias: true, alpha: true, preserveDrawingBuffer: true }); } catch { return; }
    rr.toneMapping = THREE.ACESFilmicToneMapping;
    rr.toneMappingExposure = 1.1;
    const sc = new THREE.Scene();
    const pm = new THREE.PMREMGenerator(rr);
    sc.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    sc.environmentIntensity = 0.6;
    const key = new THREE.DirectionalLight('#ffe0c0', 3.2); key.position.set(1.5, 2.5, 3);
    const rim = new THREE.DirectionalLight('#7fb4ff', 2.4); rim.position.set(-2.5, 1.5, -2);
    sc.add(key, rim, new THREE.HemisphereLight('#ffffff', '#6a4a30', 0.9));
    const cam = new THREE.PerspectiveCamera(26, W / H, 0.05, 20);
    const urls: string[] = [];
    HEROES.forEach((h) => {
      const f = buildStanding(h);
      sc.add(f.root);
      f.root.updateMatrixWorld(true);
      const head = new THREE.Vector3();
      f.rig.head.getWorldPosition(head);
      head.y += 0.11;
      cam.position.set(head.x + 0.3, head.y + 0.04, head.z + 1.25);
      cam.lookAt(head.x, head.y - 0.1, head.z);
      rr.setClearColor(0x000000, 0);
      rr.render(sc, cam);
      urls.push(cv.toDataURL('image/png'));
      sc.remove(f.root);
    });
    rr.dispose();
    this.hud.setPortraits(urls);
  }

  // -------------------------------------------------------------------------
  // Flow
  // -------------------------------------------------------------------------

  action(a: Action) {
    if (a === 'start') {
      if (this.phase === 'menu') this.enterSelect();
      else if (this.phase === 'select') this.startRace(this.selIndex);
      else if (this.phase === 'results') this.startRace(this.selIndex);
      else if (this.paused) { this.paused = false; this.hud.countdown(''); }
    } else if (a === 'reset' && this.phase === 'race') {
      this.respawn(this.player);
    } else if (a === 'pause') {
      if (this.phase === 'race' || this.phase === 'countdown') {
        this.paused = !this.paused;
        this.hud.countdown(this.paused ? 'PAUSED' : '');
      } else if (this.phase === 'select') this.enterMenu();
    }
  }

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

  /** Attract mode: eight heroes racing while the camera cuts between cinematic shots. */
  private enterMenu() {
    this.hud.showSelect(false);
    this.hud.hideResults();
    this.hud.showHud(false);
    this.hud.showMenu(true);
    this.showroom.light.intensity = 0;
    for (const f of this.showroom.figures) f.root.visible = false;
    const pool = [...this.garage].sort(() => Math.random() - 0.5).slice(0, RACERS);
    this.lineup(pool[0], pool.slice(1), false);
    this.gridCars();
    for (const c of this.cars) c.miniBoost = 0.6;
    this.shot = null;
    this.setPhase('menu');
  }

  private enterSelect() {
    this.hud.showMenu(false);
    this.hud.hideResults();
    this.hud.showHud(false);
    this.hud.showTouch(false);
    this.hud.showSelect(true);
    for (const c of this.garage) c.model.root.visible = false;
    this.showroom.light.intensity = 45;
    this.select(this.selIndex, true);
    this.setPhase('select');
  }

  private select(i: number, silent = false) {
    const n = HEROES.length;
    i = ((i % n) + n) % n;
    if (i !== this.selIndex && !silent) this.sfx.spice();
    this.selIndex = i;
    this.hud.setSelected(i);
    // car on the pedestal, hero striking a pose in front of it
    const sr = this.showroom;
    for (const c of this.garage) c.model.root.visible = false;
    const car = this.garage[i];
    car.model.root.visible = true;
    car.pos.set(sr.spot.x, sr.spot.y + 0.9, sr.spot.z);
    car.vel.set(0, 0, 0);
    car.up.set(0, 1, 0);
    car.grounded = false;
    sr.figures.forEach((f, k) => (f.root.visible = k === i));
  }

  private lineup(player: Car, rivals: Car[], human: boolean) {
    for (const c of this.garage) { c.model.root.visible = false; c.isPlayer = false; }
    this.player = player;
    player.isPlayer = human;
    this.cars = [player, ...rivals];
    this.ai.clear();
    for (const c of this.cars) {
      c.model.root.visible = true;
      if (c !== player || !human) this.ai.set(c, { lane: 0, phase: Math.random() * 10, skill: 1, boostT: 0, stuckT: 0, padLover: Math.random() < 0.6 });
    }
  }

  private startRace(heroIdx: number) {
    this.selIndex = heroIdx;
    const player = this.garage[heroIdx];
    const rivals = this.garage.filter((c) => c !== player).sort(() => Math.random() - 0.5).slice(0, RACERS - 1);
    this.lineup(player, rivals, true);
    this.showroom.light.intensity = 0;
    for (const f of this.showroom.figures) f.root.visible = false;
    this.hud.showSelect(false);
    this.hud.showMenu(false);
    this.hud.hideResults();
    this.hud.showHud(true);
    this.hud.setRacers(this.cars.map((c) => ({ name: c.hero.name, color: c.hero.ui.b, player: c === player })));
    this.gridCars();
    this.raceTime = 0;
    this.countT = 4.2;
    this.lastCount = -1;
    this.lastSection = -2;
    this.worm.cooldown = 12;
    this.huntedPlayer = false;
    this.camInit = false;
    for (const l of this.decor.startLights) l.emissiveIntensity = 0;
    this.setPhase('countdown');
  }

  private gridCars() {
    const t = this.world.track;
    // the player starts at the back — overtaking is the fun part
    const order = [...this.cars.slice(1), this.cars[0]];
    order.forEach((car, slot) => {
      const row = Math.floor(slot / 2), col = slot % 2;
      const i = t.wrap(-5 - row * 7);
      const p = t.pointAt(i, col ? 4.5 : -4.5);
      car.place(p, t.yawAt(i), this.world);
      car.lap = 0;
      car.idx = i;
      car.lastGoodIdx = i;
      car.progress = i / t.N - 1;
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
    for (const s of this.spice.items) s.respawn = 0;
    for (const w of this.waters) { w.respawn = 0; w.mesh.visible = true; }
    this.tracks.clear();
  }

  private finishRace() {
    this.setPhase('results');
    this.hud.showTouch(false);
    const order = [...this.finishOrder, ...this.cars.filter((c) => !c.finished).sort((a, b) => b.progress - a.progress)];
    const place = order.indexOf(this.player);
    this.player.score += [1000, 800, 650, 500, 400, 300, 200, 100][place] ?? 0;
    const list: Standing[] = order.map((c) => ({
      name: c.hero.name, color: c.hero.ui.b, time: c.finished ? c.finishTime : null, isPlayer: c === this.player, score: c.score,
    }));
    setTimeout(() => {
      this.hud.showHud(false);
      this.hud.showResults(list, this.portraitOf(this.player));
    }, 1800);
  }

  private portraitOf(c: Car) { return this.hud.portrait(HEROES.indexOf(c.hero)); }

  respawn(car: Car) {
    const t = this.world.track;
    const i = t.wrap(car.lastGoodIdx - 4);
    car.place(t.pointAt(i, 0), t.yawAt(i), this.world);
    car.idx = i;
    this.lastRear.delete(car);
  }

  // -------------------------------------------------------------------------
  // Simulation
  // -------------------------------------------------------------------------

  private stepSim(dt: number) {
    const racing = this.phase === 'race';
    const menu = this.phase === 'menu';
    const idle = { steer: 0, throttle: 0, brake: 1, drift: false, boost: false };
    if (this.phase === 'select') return;
    const pi = this.input.read();
    for (const car of this.cars) {
      const ai = this.ai.get(car);
      if (ai) car.input = (racing || menu) && !car.finished ? this.aiDrive(car, ai, dt) : idle;
    }
    if (this.player.isPlayer) {
      this.player.input = racing ? pi : idle;
      if (this.player.finished || (this.autopilot && racing)) this.player.input = this.aiDrive(this.player, { lane: 0, phase: 0, skill: 0.9, boostT: 0, stuckT: 0, padLover: true }, dt);
    }

    for (const car of this.cars) {
      const prevBoost = car.boosting;
      car.step(dt, this.world);
      if (car.isPlayer && car.boosting && !prevBoost && racing) this.sfx.boost();
      this.trackProgress(car);
      if (racing || menu) this.resources(car, dt, racing);
    }
    this.collide();
    this.pads(dt);
    this.geysers(dt);
    this.worm.update(dt, this.cars);
    this.colossus.update(dt, []);
    if (this.huntedPlayer && this.worm.state === 'idle') {
      if (this.nearMissArmed && racing) {
        this.player.score += 200;
        this.hud.toast('NEAR MISS +200', 'good');
      }
      this.huntedPlayer = false;
    }
    if (racing) {
      this.raceTime += dt;
      this.pickupCheck();
      this.wormDirector(dt);
      this.sectionBanner();
    } else if (menu) {
      this.wormDirector(dt);
    }
    this.colossusDirector(dt);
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
    if (n.dist < t.halfW[n.i] + 8) car.lastGoodIdx = n.i;
    car.offTrackTime = n.dist > t.halfW[n.i] + 25 ? car.offTrackTime + STEP : 0;
    car.progress = car.lap + car.idx / t.N;
  }

  private crossLine(car: Car) {
    car.lap++;
    if (this.phase !== 'race') return;
    if (car.lap > LAPS && !car.finished) {
      car.finished = true;
      car.finishTime = this.raceTime;
      this.finishOrder.push(car);
      if (car === this.player) {
        const pos = this.finishOrder.length;
        this.hud.countdown(pos === 1 ? 'VICTORY!' : `${pos}${pos === 2 ? 'ND' : pos === 3 ? 'RD' : 'TH'}`);
        this.sfx.lap();
        this.onHaptic([80, 60, 80]);
        this.flash = 0.6;
        this.finishRace();
      }
    } else if (car === this.player && car.lap > 1) {
      this.hud.toast(car.lap === LAPS ? 'FINAL LAP!' : `LAP ${car.lap}`, 'info');
      this.sfx.lap();
    }
  }

  private resources(car: Car, dt: number, racing: boolean) {
    const sp = car.speed / 38;
    if (car.surface === 'rock') car.heat -= 32 * dt;
    else {
      car.heat += (car.surface === 'sand' ? 11 : 3.4) * sp * dt;
      if (car.boosting) car.heat += 7 * dt;
      if (car.drifting) car.heat += 3 * dt;
      if (sp < 0.2) car.heat -= 8 * dt;
    }
    car.heat = Math.max(0, Math.min(100, car.heat));
    if (racing) {
      if (car.surface === 'sand') car.water -= 1.2 * dt;
      if (car.water <= 0 && car.dehydrated <= 0) {
        car.dehydrated = 2.2;
        car.water = 40;
        if (car === this.player) { this.hud.toast('DEHYDRATED', 'bad'); this.onHaptic(300); }
      }
    }
    if (car === this.player && car.isPlayer) {
      if (car.driftBoosted) {
        car.driftBoosted = false;
        if (car.miniBoost > 0.9) { this.hud.toast('DRIFT BOOST!', 'good'); car.score += 25; }
      }
    }
    const ai = this.ai.get(car);
    if (ai) {
      ai.stuckT = car.speed < 3 ? ai.stuckT + dt : 0;
      if (ai.stuckT > 3 || car.offTrackTime > 4) { this.respawn(car); ai.stuckT = 0; car.offTrackTime = 0; }
    }
  }

  private aiDrive(car: Car, ai: AI, dt: number) {
    const t = this.world.track;
    ai.phase += dt;
    const hw = t.halfW[car.idx];
    let lane = (ai.lane + Math.sin(ai.phase * 0.35) * 3.5) * (hw / 12);
    if (ai.padLover) {
      for (const pad of this.world.pads) {
        const ahead = (pad.i - car.idx + t.N) % t.N;
        if (ahead > 2 && ahead < 45) { lane = pad.lat; break; }
      }
    }
    if (t.wall[car.idx]) lane = Math.max(-hw + 3, Math.min(hw - 3, lane));
    const look = Math.round((10 + car.speed * 0.55) / 2);
    const target = t.pointAt(car.idx + look, lane);
    const f = car.forward;
    const dx = target.x - car.pos.x, dz = target.z - car.pos.z;
    const ang = Math.atan2(dx * -f.z + dz * f.x, dx * f.x + dz * f.z);
    const steer = Math.max(-1, Math.min(1, ang * 2.4));
    const t1 = t.tan[t.wrap(car.idx + 6)], t2 = t.tan[t.wrap(car.idx + 6 + look * 2)];
    const bend = Math.acos(Math.max(-1, Math.min(1, t1.x * t2.x + t1.z * t2.z)));
    let throttle = 1, brake = 0;
    if (bend > 0.75 && car.speed > 30) { throttle = 0; brake = 0.45; }
    else if (bend > 0.5 && car.speed > 34) throttle = 0.4;
    const gap = this.player.progress - car.progress;
    car.topMul = ai.skill * (this.phase === 'race' && this.player.isPlayer ? (gap > 0.08 ? 1.08 : gap < -0.12 ? 0.92 : 1) : 1);
    ai.boostT -= dt;
    if (ai.boostT <= -2 && car.spice > 40 && bend < 0.2 && Math.random() < 0.02) ai.boostT = 1 + Math.random();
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
            if (A === this.player || B === this.player) { this.shake = Math.max(this.shake, 0.35); this.onHaptic(40); this.sfx.hit(); this.player.score += 50; }
          }
        }
      }
    }
    const t = this.world.track;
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
            if (car === this.player) { this.shake = Math.max(this.shake, 0.5); this.onHaptic(60); this.sfx.hit(); }
          }
        }
      }
      // canyon walls are solid
      if (t.wall[car.idx]) {
        const pr = t.project(car.pos.x, car.pos.z, 30);
        if (pr) {
          const lim = pr.halfW + 0.5;
          if (Math.abs(pr.lateral) > lim) {
            const s = Math.sign(pr.lateral);
            const rgt = t.right(pr.i);
            const over = Math.abs(pr.lateral) - lim;
            car.pos.x -= rgt.x * s * over; car.pos.z -= rgt.z * s * over;
            const vn = (car.vel.x * rgt.x + car.vel.z * rgt.z) * s;
            if (vn > 0) {
              car.vel.x -= rgt.x * s * vn * 1.5; car.vel.z -= rgt.z * s * vn * 1.5;
              car.vel.x *= 0.96; car.vel.z *= 0.96;
              for (let k = 0; k < 6; k++) this.fx.emit(car.pos.x + rgt.x * s * 2, car.pos.y + 0.8, car.pos.z + rgt.z * s * 2, (Math.random() - 0.5) * 8, Math.random() * 5, (Math.random() - 0.5) * 8, SPICE_GLOW, 1, 0.25, 0.35, { gravity: 16 });
              if (vn > 10) { car.water -= 2; if (car === this.player) { this.shake = Math.max(this.shake, 0.4); this.sfx.hit(); this.onHaptic(50); } }
            }
          }
        }
      }
    }
  }

  private pads(dt: number) {
    const t = this.world.track;
    for (const car of this.cars) {
      const cool = (this.padCool.get(car) ?? 0) - dt;
      this.padCool.set(car, cool);
      if (cool > 0 || !car.grounded) continue;
      for (const pad of this.world.pads) {
        const d = Math.abs(((car.idx - pad.i + t.N + t.N / 2) % t.N) - t.N / 2);
        if (d > 3) continue;
        const n = t.nearest(car.pos.x, car.pos.z, 20);
        if (Math.abs(n.lateral - pad.lat) > pad.w + 0.8) continue;
        car.miniBoost = Math.max(car.miniBoost, 1.3);
        this.padCool.set(car, 1.2);
        if (car === this.player && this.phase === 'race') {
          this.hud.toast('SPICE RUSH!', 'good');
          this.sfx.boost();
          this.flash = 0.18;
          this.onHaptic(40);
          car.score += 10;
        }
      }
    }
  }

  /** Spice blows: the sand swells, then a pre-spice mass erupts in a column of melange. */
  private geysers(dt: number) {
    for (const [k, g] of this.world.geysers.entries()) {
      const ph = (this.time + g.phase) % g.period;
      const erupt = ph < 1.8;
      const warn = ph > g.period - 1.4;
      const y = this.world.height(g.x, g.z);
      const stain = this.decor.geyserVents[k];
      const mound = this.decor.geyserMounds[k];
      const swell = warn ? (ph - (g.period - 1.4)) / 1.4 : 0;
      mound.scale.set(1 + swell * 0.25, erupt ? 0.15 : 1 + swell * 1.6 + Math.sin(this.time * 40) * swell * 0.1, 1 + swell * 0.25);
      stain.emissiveIntensity = erupt ? 2.5 : 0.2 + swell * 1.5;
      if (warn && Math.random() < 0.6) this.fx.emit(g.x + (Math.random() - 0.5) * 4, y + 0.4, g.z + (Math.random() - 0.5) * 4, (Math.random() - 0.5) * 2, 1.5 + Math.random() * 2, (Math.random() - 0.5) * 2, SAND, 0.45, 1.6, 1, { grow: 2, gravity: 1 });
      if (erupt) {
        const near = this.focusCar().pos.distanceToSquared(new THREE.Vector3(g.x, y, g.z)) < 300 * 300;
        for (let n = 0; n < (near ? 5 : 2); n++) {
          this.fx.emit(g.x + (Math.random() - 0.5) * 2.5, y + 0.6, g.z + (Math.random() - 0.5) * 2.5,
            (Math.random() - 0.5) * 6, 14 + Math.random() * 16, (Math.random() - 0.5) * 6, SPICE_DUST, 0.7, 2.2 + Math.random() * 2.5, 2.4, { gravity: 6, grow: 2.6, drag: 0.7 });
        }
        if (near && Math.random() < 0.7) this.fx.emit(g.x, y + 1, g.z, (Math.random() - 0.5) * 5, 10 + Math.random() * 12, (Math.random() - 0.5) * 5, SPICE_GLOW, 1, 0.5, 1.4, { gravity: 8, grow: 0.8 });
        for (const car of this.cars) {
          const dx = car.pos.x - g.x, dz = car.pos.z - g.z;
          if (dx * dx + dz * dz > 4 * 4) continue;
          if ((this.geyserHit.get(car) ?? -9) > this.time - 2) continue;
          this.geyserHit.set(car, this.time);
          car.vy = 15;
          car.grounded = false;
          car.spice = Math.min(MAX_SPICE, car.spice + 18);
          if (car === this.player && this.phase === 'race') { this.hud.toast('SPICE BLOW!', 'good'); this.shake = 0.5; this.onHaptic([60, 40, 90]); car.score += 40; this.sfx.boost(); }
        }
      }
    }
    void dt;
  }

  private pickupCheck() {
    for (const s of this.spice.items) {
      if (s.respawn > 0) continue;
      for (const car of this.cars) {
        const dx = car.pos.x - s.pos.x, dz = car.pos.z - s.pos.z, dy = car.pos.y + 1 - s.pos.y;
        if (dx * dx + dz * dz + dy * dy > 10) continue;
        s.respawn = 7;
        car.spice = Math.min(MAX_SPICE, car.spice + 9);
        if (car === this.player) { this.sfx.spice(); car.score += 5; this.onHaptic(12); }
        for (let k = 0; k < 18; k++) this.fx.emit(s.pos.x, s.pos.y, s.pos.z, (Math.random() - 0.5) * 10, Math.random() * 8, (Math.random() - 0.5) * 10, SPICE_GLOW, 1, 0.5 + Math.random() * 0.5, 0.7, { gravity: 10, grow: 0.5 });
        break;
      }
    }
    for (const w of this.waters) {
      if (w.respawn > 0) continue;
      for (const car of this.cars) {
        const dx = car.pos.x - w.pos.x, dz = car.pos.z - w.pos.z;
        if (dx * dx + dz * dz > 12) continue;
        w.respawn = 14;
        w.mesh.visible = false;
        car.water = Math.min(MAX_WATER, car.water + 35);
        if (car === this.player) { this.sfx.water(); this.hud.toast('+WATER', 'info'); this.onHaptic(30); }
        for (let k = 0; k < 24; k++) this.fx.emit(w.pos.x, w.pos.y, w.pos.z, (Math.random() - 0.5) * 8, Math.random() * 10, (Math.random() - 0.5) * 8, WATER_GLOW, 1, 0.6, 0.9, { gravity: 14, grow: 0.6 });
        break;
      }
    }
  }

  private sectionBanner() {
    const s = this.world.track.section[this.player.idx];
    if (s === this.lastSection) return;
    const first = this.lastSection === -2;
    this.lastSection = s;
    if (s < 0 || first) return;
    const sec = SECTIONS[s];
    this.hud.banner(sec.name, sec.rock ? 'ROCK · SHAI-HULUD CANNOT FOLLOW' : 'OPEN SAND · WALK WITHOUT RHYTHM', !!sec.rock);
  }

  private wormDirector(dt: number) {
    if (this.worm.active || this.worm.cooldown > 0) return;
    const p = this.player;
    if (this.phase === 'race' && p.isPlayer) {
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
        if (car !== p && car.heat >= 100 && p.heat < 70) {
          car.heat = 40;
          if (Math.random() < 0.5) this.worm.hunt(car);
          return;
        }
      }
    }
    const focus = this.focusCar();
    if (Math.random() < dt * (this.phase === 'menu' ? 0.22 : 0.05)) {
      const f = focus.forward;
      const side = Math.random() < 0.5 ? -1 : 1;
      const d = this.phase === 'menu' ? 80 + Math.random() * 50 : 110 + Math.random() * 60;
      const at = new THREE.Vector3(focus.pos.x + f.x * d - f.z * side * 75, 0, focus.pos.z + f.z * d + f.x * side * 75);
      if (this.world.track.nearest(at.x, at.z, 32).i < 0) this.worm.ambientBreach(at);
    }
  }

  /** Every so often a colossal worm breaches on the horizon. Pure spectacle. */
  private colossusDirector(dt: number) {
    this.colossusT -= dt;
    if (this.colossusT > 0 || this.colossus.active) return;
    this.colossusT = 70 + Math.random() * 50;
    const focus = this.focusCar();
    const f = focus.forward;
    const a = Math.atan2(f.z, f.x) + (Math.random() - 0.5) * 1.2;
    const d = 480 + Math.random() * 200;
    const at = new THREE.Vector3(focus.pos.x + Math.cos(a) * d, 0, focus.pos.z + Math.sin(a) * d);
    const dir = new THREE.Vector3(-Math.sin(a), 0, Math.cos(a)).multiplyScalar(Math.random() < 0.5 ? 1 : -1);
    this.colossus.ambientBreach(at, dir);
  }

  private wormHit(car: Car) {
    car.water -= 35;
    car.heat = 0;
    if (car === this.player && car.isPlayer) {
      this.shake = 1.5;
      this.flash = 0.3;
      this.hud.toast('SWALLOWED… ALMOST', 'bad');
      this.sfx.hit();
      this.onHaptic([250, 60, 250]);
      this.nearMissArmed = false;
    }
  }

  private wormBreach(at: THREE.Vector3, colossal: boolean) {
    const d = at.distanceTo(this.focusCar().pos);
    if (colossal) {
      this.shake = Math.max(this.shake, 0.35);
      this.sfx.roar();
      this.onHaptic([200, 100, 400]);
      if (this.phase === 'race') this.hud.toast('SHAI-HULUD!', 'bad');
      return;
    }
    this.shake = Math.max(this.shake, Math.max(0, 1.3 - d / 150));
    if (d < 260) this.sfx.roar();
    if (d < 120) this.onHaptic(Math.round(300 * (1 - d / 120)) + 50);
  }

  private focusCar() { return this.phase === 'menu' && this.shot ? this.shot.car : this.player; }

  // -------------------------------------------------------------------------
  // Frame
  // -------------------------------------------------------------------------

  fastForward(seconds: number) { for (let t = 0; t < seconds; t += STEP) this.update(STEP); }

  frame(dtRaw: number) {
    const dt = Math.min(0.1, dtRaw);
    this.update(dt);
    if (this.post) {
      const sun = this.env.sunScreen(this.camera, (x, z) => this.world.height(x, z));
      this.post.render(dt, { time: this.time, sun, boost: this.player.boosting && this.phase !== 'select' ? 1 : 0, danger: this.danger, flash: this.flash });
    } else this.renderer.render(this.scene, this.camera);
  }

  private update(dt: number) {
    if (!this.paused) {
      this.time += dt;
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
      this.selectInput(dt);
    }
    this.flash = Math.max(0, this.flash - dt * 2.5);
    capeTime.value = this.time;
    flameTime.value = this.time;
    this.decor.update(this.time);
    let leader = this.cars[0];
    for (const c of this.cars) if (c.progress > leader.progress) leader = c;
    this.dune.update(this.paused ? 0 : dt, this.time, this.phase === 'select' ? this.showroom.spot : this.focusCar().pos, leader.pos);
    (this.world.material.userData.uniforms.uTime as { value: number }).value = this.time;
    for (const c of this.cars) c.syncModel(dt, this.world);
    if (this.phase === 'select') this.showroomFrame(dt);
    this.updateCamera(dt);
    this.env.update(this.camera, this.phase === 'select' ? this.showroom.spot : this.focusCar().pos, this.time);
    this.updateHud();
    const engineOn = this.phase === 'race' || this.phase === 'countdown';
    this.sfx.engine(this.player.speed, this.player.boosting, engineOn);
    this.sfx.rumble(this.danger);
  }

  /** Phone tilt / buttons, gamepad and held keys scroll the driver grid. */
  private selectInput(dt: number) {
    if (this.phase !== 'select') return;
    this.selCool -= dt;
    // keyboard is handled by keydown (one step per press); here: phone tilt/buttons and gamepad stick
    let s = 0;
    if (this.input.remoteActive) s = this.input.remote?.s ?? 0;
    else for (const pad of navigator.getGamepads ? navigator.getGamepads() : []) if (pad) { s = pad.axes[0] ?? 0; break; }
    if (Math.abs(s) > 0.55 && this.selCool <= 0) {
      this.select(this.selIndex + Math.sign(s));
      this.selCool = this.input.remoteActive ? 0.45 : 0.28;
    }
    if (Math.abs(s) < 0.3) this.selCool = Math.min(this.selCool, 0);
  }

  private showroomFrame(dt: number) {
    const sr = this.showroom;
    const car = this.garage[this.selIndex];
    const spin = this.time * 0.35;
    car.yaw = spin;
    car.pos.set(sr.spot.x, sr.spot.y + 0.9, sr.spot.z);
    car.syncModel(dt);
    car.model.root.position.y = sr.spot.y + 0.9;
    sr.pedestal.rotation.y = spin;
    // the hero poses in front of the car, toward the camera
    const fig = sr.figures[this.selIndex];
    const a = Math.atan2(this.env.sunDir.z, this.env.sunDir.x) + 0.55;
    // screen-right of the camera = (sin a, -cos a)
    fig.root.position.set(Math.cos(a) * 3.6 + Math.sin(a) * 2.3, sr.top, Math.sin(a) * 3.6 - Math.cos(a) * 2.3);
  }

  private tickCountdown(dt: number) {
    this.countT -= dt;
    // five pairs of start lights come on one by one, then go out: GO
    const stage = Math.floor((4.2 - this.countT) / 0.65);
    this.decor.startLights.forEach((l, k) => { l.emissiveIntensity = this.countT > 0.6 && Math.floor(k / 2) < stage ? 4 : 0; });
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
      this.flash = 0.25;
      this.setPhase('race');
      this.hud.showTouch(this.isTouch && !this.input.remoteActive);
      for (const car of this.cars) car.miniBoost = 0.7;
    }
  }

  private animatePickups(dt: number) {
    const now = this.time;
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
    const Y = new THREE.Vector3(0, 1, 0);
    const near = this.focusCar().pos;
    this.spice.items.forEach((it, k) => {
      if (it.respawn > 0) it.respawn -= dt;
      const show = it.respawn <= 0;
      q.setFromAxisAngle(Y, now * 1.6 + it.spin);
      p.copy(it.pos); p.y += Math.sin(now * 3 + it.spin) * 0.25;
      s.setScalar(show ? 1 : 0);
      m.compose(p, q, s);
      this.spice.mesh.setMatrixAt(k, m);
      if (show && Math.random() < 0.03 && it.pos.distanceToSquared(near) < 120 * 120) {
        this.fx.emit(it.pos.x, it.pos.y, it.pos.z, (Math.random() - 0.5) * 1.5, 1 + Math.random(), (Math.random() - 0.5) * 1.5, SPICE_GLOW, 0.8, 0.3, 1, { gravity: -0.5, grow: 0.6 });
      }
    });
    this.spice.mesh.instanceMatrix.needsUpdate = true;
    for (const w of this.waters) {
      if (w.respawn > 0) { w.respawn -= dt; if (w.respawn <= 0) w.mesh.visible = true; continue; }
      w.mesh.rotation.y = now * 1.2;
      w.mesh.position.y = w.pos.y + Math.sin(now * 2.5) * 0.25;
    }
  }

  private carEffects(dt: number) {
    if (this.phase === 'select') return;
    const tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3();
    const focus = this.focusCar().pos;
    for (const car of this.cars) {
      const f = car.forward.clone();
      const rx = -f.z, rz = f.x;
      const sp = car.speed;
      const close = car.pos.distanceToSquared(focus) < 160 * 160;
      if (car.grounded && sp > 2) {
        const rears: THREE.Vector3[] = [];
        for (const s of [-1, 1]) {
          const x = car.pos.x - f.x * 1.35 + rx * s * 1.3, z = car.pos.z - f.z * 1.35 + rz * s * 1.3;
          rears.push(new THREE.Vector3(x, this.world.height(x, z), z));
        }
        const prev = this.lastRear.get(car);
        if (!prev) this.lastRear.set(car, [rears[0], rears[1]]);
        else if (prev[0].distanceToSquared(rears[0]) > 1.4) {
          const w = car.drifting ? 0.62 : 0.46;
          this.tracks.add(prev[0], rears[0], w);
          this.tracks.add(prev[1], rears[1], w);
          this.lastRear.set(car, [rears[0], rears[1]]);
        }
      } else this.lastRear.delete(car);
      if (!close) continue;

      // sand rooster tails
      if (car.grounded && sp > 6) {
        const rate = (car.surface === 'sand' ? 38 : car.surface === 'track' ? 14 : 4) * Math.min(1.5, sp / 30) * (car.drifting ? 2.2 : 1) * (car === this.player ? 1 : 0.6);
        let count = rate * dt;
        while (count > 0) {
          if (Math.random() < count) {
            const s = Math.random() < 0.5 ? -1 : 1;
            tmpA.set(car.pos.x - f.x * 1.7 + rx * s * 1.3, car.pos.y + 0.4, car.pos.z - f.z * 1.7 + rz * s * 1.3);
            const kick = car.drifting ? 6 : 3;
            this.fx.emit(tmpA.x, tmpA.y, tmpA.z,
              -f.x * sp * 0.15 + rx * s * kick * Math.random() + (Math.random() - 0.5) * 2,
              2 + Math.random() * (car.surface === 'sand' ? 5 : 2.5),
              -f.z * sp * 0.15 + rz * s * kick * Math.random() + (Math.random() - 0.5) * 2,
              Math.random() < 0.5 ? SAND : SAND_DARK, car.surface === 'rock' ? 0.18 : 0.42,
              0.9 + Math.random() * 1.1, 0.7 + Math.random() * 0.7, { grow: 2.4, drag: 2, gravity: 3 });
          }
          count -= 1;
        }
      }
      // boost exhaust trail in the hero's colour
      if (car.boosting) {
        const glow = new THREE.Color(car.hero.livery.glow).multiplyScalar(1.6);
        for (let k = 0; k < 2; k++) {
          tmpB.set(car.pos.x - f.x * 2.6, car.pos.y + 0.9, car.pos.z - f.z * 2.6);
          this.fx.emit(tmpB.x + (Math.random() - 0.5) * 0.6, tmpB.y + (Math.random() - 0.5) * 0.4, tmpB.z + (Math.random() - 0.5) * 0.6,
            -f.x * 6 + (Math.random() - 0.5) * 2, 0.5 + Math.random(), -f.z * 6 + (Math.random() - 0.5) * 2,
            k ? glow : BOOST_GLOW, 0.35, 0.45 + Math.random() * 0.35, 0.4, { grow: 0.5, gravity: -1, drag: 3 });
        }
      }
      this.heroFx(car, f, dt);
      // drift sparks
      if (car.drifting && car.driftTime > 0.7 && car.grounded) {
        const s = car.driftDir > 0 ? -1 : 1;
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
          const big = car.hero.id === 'bulk' ? 2 : 1;
          for (let k = 0; k < 40 * big; k++) {
            const a = Math.random() * Math.PI * 2;
            this.fx.emit(car.pos.x, car.pos.y + 0.3, car.pos.z, Math.cos(a) * 9 * big, 1 + Math.random() * 3, Math.sin(a) * 9 * big, SAND, 0.6, 2 + Math.random() * 2, 1.2, { grow: 2, drag: 2.5, gravity: 2 });
          }
          if (car === this.player && car.isPlayer) {
            this.shake = Math.max(this.shake, Math.min(0.6, air * 0.4));
            this.onHaptic(Math.round(40 + air * 40));
            if (car.stunned <= 0 && this.phase === 'race') { car.score += 15; if (air > 0.8) this.hud.toast(air > 1.6 ? 'MEGA AIR!' : 'BIG AIR!', 'good'); }
          }
        }
      }
    }
  }

  /** Signature effects per hero. */
  private heroFx(car: Car, f: THREE.Vector3, _dt: number) {
    const id = car.hero.id;
    const p = car.pos;
    if (id === 'thorvald' && (car.boosting || Math.random() < 0.01)) {
      // forked lightning crackling over the rig
      let x = p.x + (Math.random() - 0.5) * 3, y = p.y + 3.5, z = p.z + (Math.random() - 0.5) * 3;
      for (let k = 0; k < 8; k++) {
        x += (Math.random() - 0.5) * 0.9; y -= 0.38; z += (Math.random() - 0.5) * 0.9;
        this.fx.emit(x, y, z, 0, 0, 0, BOLT, 1, 0.22, 0.12, { gravity: 0, grow: 1 });
      }
    } else if (id === 'sentinel' && Math.random() < (car.boosting ? 1 : 0.3)) {
      this.fx.emit(p.x + (Math.random() - 0.5) * 2.4, p.y + 1 + Math.random() * 1.6, p.z + (Math.random() - 0.5) * 2.4, -f.x * 3, 0.6, -f.z * 3, GOLD, 0.9, 0.3, 0.7, { gravity: -0.4, grow: 0.5 });
    } else if (id === 'glitch') {
      // flickers out of phase for a few frames every couple of seconds
      const ph = (this.time * 0.45 + car.idx * 0.001) % 1;
      const out = ph > 0.93 && ph < 0.965;
      car.model.root.visible = !out;
      if (out && Math.random() < 0.6) {
        for (let k = 0; k < 4; k++) this.fx.emit(p.x + (Math.random() - 0.5) * 3, p.y + Math.random() * 2, p.z + (Math.random() - 0.5) * 3, 0, 0, 0, CYAN, 1, 0.35, 0.18, { gravity: 0, grow: 0.8 });
      }
    } else if (id === 'maverick' && car.boosting) {
      if (Math.random() < 0.5) this.fx.emit(p.x - f.x * 2.4, p.y + 0.5, p.z - f.z * 2.4, -f.x * 8, -1, -f.z * 8, new THREE.Color(0.5, 1.6, 2.4), 0.4, 0.3, 0.3, { gravity: 0, grow: 0.3 });
    }
  }

  private ambientSand(dt: number) {
    const c = this.camera.position;
    const n = 50 * dt;
    for (let k = 0; k < n; k++) {
      if (Math.random() > n - k) break;
      const x = c.x + (Math.random() - 0.5) * 140, z = c.z + (Math.random() - 0.5) * 140;
      if (Math.abs(x) > 490 || Math.abs(z) > 490) continue;
      const y = this.world.height(x, z) + Math.random() * 2.5;
      this.fx.emit(x, y, z, 9 + Math.random() * 4, 0.3, 6 + Math.random() * 3, SAND, 0.2, 0.7 + Math.random() * 1.3, 2.5, { drag: 0, gravity: 0, grow: 1.4 });
    }
  }

  // -------------------------------------------------------------------------
  // Camera
  // -------------------------------------------------------------------------

  private camPos = new THREE.Vector3();
  private camLook = new THREE.Vector3();
  private camInit = false;

  private camHeight(c: Car) { return c.hero.car === 'mammoth' ? 4.1 : c.hero.car === 'raptor' ? 3.4 : 3.0; }

  /** Debug: pin the camera (set from the console). */
  debugView: { pos: THREE.Vector3; look: THREE.Vector3 } | null = null;

  private updateCamera(dt: number) {
    let desired: THREE.Vector3, look: THREE.Vector3;
    let rate = 6;
    if (this.debugView) {
      this.camera.position.copy(this.debugView.pos);
      this.camera.lookAt(this.debugView.look);
      return;
    }
    if (this.phase === 'select') {
      const sr = this.showroom;
      // stand on the sun side so the car is front-lit
      const a = Math.atan2(this.env.sunDir.z, this.env.sunDir.x) + 0.55 + Math.sin(this.time * 0.15) * 0.3;
      desired = new THREE.Vector3(sr.spot.x + Math.cos(a) * 14, sr.spot.y + 3.6, sr.spot.z + Math.sin(a) * 14);
      // aim left of centre so the car + hero sit right of the info panel
      const wide = innerWidth > innerHeight ? 2.4 : 0.6;
      look = new THREE.Vector3(sr.spot.x - Math.sin(a) * wide, sr.spot.y + 2.0, sr.spot.z + Math.cos(a) * wide);
      rate = 3;
      // keep the standing hero facing the camera
      const fig = sr.figures[this.selIndex];
      fig.root.lookAt(new THREE.Vector3(desired.x, fig.root.getWorldPosition(new THREE.Vector3()).y, desired.z));
      fig.root.rotation.x = 0; fig.root.rotation.z = 0;
    } else if (this.phase === 'menu') {
      ({ desired, look, rate } = this.cinematic(dt));
    } else if (this.phase === 'results') {
      const p = this.player;
      const a = this.time * 0.25;
      desired = new THREE.Vector3(p.pos.x + Math.cos(a) * 11, p.pos.y + 4, p.pos.z + Math.sin(a) * 11);
      look = new THREE.Vector3(p.pos.x, p.pos.y + 1.4, p.pos.z);
      rate = 2;
    } else {
      const p = this.player;
      const f = p.forward.clone();
      const sp = p.speed;
      const dist = 6.6 + Math.min(sp, 55) * 0.035;
      const height = this.camHeight(p) * 0.85 + (p.grounded ? 0 : 0.8);
      const sw = this.phase === 'countdown' ? Math.max(0, (this.countT - 0.6) / 3.6) : 0;
      const ang = sw * Math.PI * 1.1;
      const fx = f.x * Math.cos(ang) - f.z * Math.sin(ang), fz = f.z * Math.cos(ang) + f.x * Math.sin(ang);
      desired = new THREE.Vector3(p.pos.x - fx * (dist + sw * 5), p.pos.y + height + sw * 2.5, p.pos.z - fz * (dist + sw * 5));
      look = new THREE.Vector3(p.pos.x + f.x * 6, p.pos.y + 1.5 + (this.camHeight(p) - 3) * 0.4, p.pos.z + f.z * 6);
      rate = 7;
    }
    const g = this.world.height(desired.x, desired.z) + 1.5;
    if (desired.y < g) desired.y = g;
    if (!this.camInit) { this.camPos.copy(desired); this.camLook.copy(look); this.camInit = true; }
    const k = 1 - Math.exp(-rate * dt);
    this.camPos.lerp(desired, k);
    this.camLook.lerp(look, 1 - Math.exp(-10 * dt));

    let danger = 0;
    const fc = this.focusCar();
    if (this.worm.active) {
      const d = this.worm.dangerPos.distanceTo(fc.pos);
      danger = Math.max(0, 1 - d / (this.worm.state === 'breach' ? 140 : 100));
    }
    if (this.phase === 'select') danger = 0;
    this.danger += (danger - this.danger) * Math.min(1, 5 * dt);
    this.shake = Math.max(0, this.shake - dt * 1.4);
    const s = this.shake * 0.9 + this.danger * 0.35 + (fc.boosting && this.phase === 'race' ? 0.05 : 0);
    const cg = this.world.height(this.camPos.x, this.camPos.z) + 1.4;
    if (this.camPos.y < cg) this.camPos.y = cg;
    this.camera.position.copy(this.camPos).add(new THREE.Vector3((Math.random() - 0.5) * s, (Math.random() - 0.5) * s, (Math.random() - 0.5) * s));
    const cg2 = this.world.height(this.camera.position.x, this.camera.position.z) + 1.2;
    if (this.camera.position.y < cg2) this.camera.position.y = cg2;
    this.camera.lookAt(this.camLook);

    const sp = this.phase === 'select' ? 0 : fc.speed;
    const fovTarget = (this.phase === 'select' ? 38 : 64) + Math.min(sp, 60) * 0.22 + (fc.boosting && this.phase !== 'select' ? 10 : 0);
    this.fov += (fovTarget - this.fov) * Math.min(1, 4 * dt);
    if (Math.abs(this.camera.fov - this.fov) > 0.01) {
      this.camera.fov = this.fov;
      this.camera.updateProjectionMatrix();
      this.fx.setViewportHeight(this.renderer.domElement.height, this.fov);
    }
  }

  /** Attract-mode director: chase, side tracking, trackside and drone shots. */
  private cinematic(dt: number) {
    const t = this.world.track;
    if (!this.shot || this.time - this.shot.t > 7) {
      const kinds: Shot['kind'][] = ['chase', 'side', 'trackside', 'drone'];
      const car = this.cars[Math.floor(Math.random() * this.cars.length)];
      const kind = kinds[Math.floor(Math.random() * kinds.length)];
      const ahead = t.pointAt(car.idx + 40, (Math.random() < 0.5 ? -1 : 1) * (t.halfW[car.idx] + 6));
      ahead.y = this.world.height(ahead.x, ahead.z) + 1.6;
      this.shot = { kind, car, t: this.time, anchor: ahead, side: Math.random() < 0.5 ? -1 : 1 };
      this.camInit = false;
    }
    const s = this.shot, c = s.car, f = c.forward;
    const rx = -f.z, rz = f.x;
    void dt;
    switch (s.kind) {
      case 'chase':
        return { desired: new THREE.Vector3(c.pos.x - f.x * 9, c.pos.y + 3.2, c.pos.z - f.z * 9), look: c.pos.clone().add(new THREE.Vector3(f.x * 6, 1.6, f.z * 6)), rate: 6 };
      case 'side':
        return { desired: new THREE.Vector3(c.pos.x + rx * 9 * s.side + f.x * 3, c.pos.y + 1.6, c.pos.z + rz * 9 * s.side + f.z * 3), look: c.pos.clone().add(new THREE.Vector3(0, 1.2, 0)), rate: 8 };
      case 'trackside':
        return { desired: s.anchor.clone(), look: c.pos.clone().add(new THREE.Vector3(0, 1.0, 0)), rate: 20 };
      default:
        return { desired: new THREE.Vector3(c.pos.x - f.x * 26 + rx * 14, c.pos.y + 22, c.pos.z - f.z * 26 + rz * 14), look: c.pos.clone().add(new THREE.Vector3(f.x * 18, 0, f.z * 18)), rate: 3 };
    }
  }

  private updateHud() {
    if (this.phase === 'menu' || this.phase === 'select') return;
    const p = this.player;
    const ranked = [...this.cars].sort((a, b) => {
      if (a.finished && b.finished) return a.finishTime - b.finishTime;
      if (a.finished !== b.finished) return a.finished ? -1 : 1;
      return b.progress - a.progress;
    });
    const pos = ranked.indexOf(p) + 1;
    this.hud.update({
      pos, total: this.cars.length, lap: Math.max(1, p.lap), laps: LAPS, time: this.raceTime,
      speed: p.speed, spice: p.spice, water: Math.max(0, p.water), heat: p.heat, boosting: p.boosting,
      danger: this.danger, order: ranked.map((c) => this.cars.indexOf(c)),
    });
    this.hud.drawMinimap(
      this.cars.map((c) => ({ x: c.pos.x, z: c.pos.z, color: c.hero.ui.b, player: c === p })),
      this.worm.active ? { x: this.worm.dangerPos.x, z: this.worm.dangerPos.z, r: 1 } : null,
    );
    this.lastHudState = { pos, total: this.cars.length, lap: Math.max(1, Math.min(p.lap, LAPS)), laps: LAPS };
  }

  lastHudState = { pos: 8, total: 8, lap: 1, laps: LAPS };
  get dangerLevel() { return this.danger; }

  resize() {
    const w = innerWidth, h = innerHeight;
    this.renderer.setSize(w, h, false);
    this.post?.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.fx.setViewportHeight(this.renderer.domElement.height, this.camera.fov);
  }
}
