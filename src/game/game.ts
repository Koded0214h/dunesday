import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { World, HALF_TRACK, type Collider, mulberry32 } from './world';
import { Car, MAX_SPICE, MAX_WATER, MAX_ARMOR, KO_TIME, SHIELD_TIME, emptyInput, type CarInput, type CarStyle } from './car';
import { Worm, type WormEvent } from './worm';
import { Particles, TireTracks } from './fx';
import { Hud, type Standing, type Viewport, type LobbyPlayer } from './hud';
import { InputManager, type Action, type InputSource } from './input';
import { ChaseCam } from './camera';
import { Sfx } from './audio';
import { buildSky, buildArch, buildHarvester, buildMesa, rockGeometry, mat, spiceGeometry, waterGeometry } from './models';
import type { Session } from '../net';

export type Phase = 'lobby' | 'countdown' | 'race' | 'results';

export const LAPS = 3;
const STEP = 1 / 60;
const SECTORS = 10;
const MIN_FIELD = 6; // AI fill the grid up to this many cars
const MAX_LOCAL = 4;
const FINISH_GRACE = 30; // seconds the race waits for others after the first human finishes

/** Distinct liveries, assigned by grid slot. */
const LIVERIES: Omit<CarStyle, 'name'>[] = [
  { primary: '#2f7fa8', secondary: '#f2c14e', helmet: '#e9e2d4' },
  { primary: '#b33a2a', secondary: '#2b2b2b', helmet: '#d9d0c0' },
  { primary: '#3f9b4f', secondary: '#f0e6c8', helmet: '#20301f' },
  { primary: '#7d4bb0', secondary: '#f0e0ff', helmet: '#f2f2f2' },
  { primary: '#e07a1f', secondary: '#1f3a4a', helmet: '#ffd27a' },
  { primary: '#c8a46a', secondary: '#4a6b3a', helmet: '#7a5a3a' },
  { primary: '#d64f8a', secondary: '#1d1d1d', helmet: '#ffe0f0' },
  { primary: '#3a3a3a', secondary: '#c9c9c9', helmet: '#111111' },
];
const AI_NAMES = ['Kael Varro', 'Ysra of the Deep', 'Vorn the Brute', 'Tamsin Rook', 'Oduya Spicehand', 'Hesk Marrow', 'Liet Sand'];

export interface RaceSpecCar { id: string; owner: number; slot: number; name: string; ai: boolean; livery: number }
export interface RaceSpec { laps: number; cars: RaceSpecCar[]; seed: number }
interface RosterEntry { slot: number; name: string; device: string }

interface Pickup { kind: 'spice' | 'water'; mesh: THREE.Object3D; pos: THREE.Vector3; respawn: number; spin: number }
interface AI {
  lane: number; phase: number; skill: number; boostT: number;
  // human-ish imperfection (AI cars only)
  wob?: number; wobTarget?: number; wobT?: number; // wandering steering error
  steerOut?: number; // steering after reaction lag
  oopsT?: number; oopsKind?: number; oopsDir?: number; // a short mistake in progress
}

export interface LocalPlayer {
  slot: number;
  source: InputSource;
  name: string;
  car: Car | null;
  cam: ChaseCam;
  vp: Viewport;
  hunted: boolean; // a worm is (or was) hunting us
  breachDist: number; // how close the breach erupted to us
  wasHit: boolean;
  boostToast: boolean;
  wrongWayT: number;
  edgeWarned: boolean;
}

const SAND = new THREE.Color('#d9a467');
const SAND_DARK = new THREE.Color('#b07a45');
const SPICE_GLOW = new THREE.Color(2.6, 1.1, 0.25); // HDR so it blooms
const BOOST_GLOW = new THREE.Color(3.0, 1.4, 0.4);
const WATER_GLOW = new THREE.Color(0.4, 1.4, 2.6);
/** Held on the grid / in the lobby: brake to a stop without rolling backwards. */
const HOLD: CarInput = { steer: 0, throttle: 0, brake: 1, drift: false, boost: false, hold: true };
const KO_FLASH = new THREE.Color('#ffb347');

export class Game {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  private composer: EffectComposer | null = null;
  private renderPass: RenderPass | null = null;
  private sky: THREE.Mesh;
  private sun: THREE.DirectionalLight;
  readonly world: World;
  readonly worm: Worm;
  readonly fx = new Particles(5000);
  readonly tracks = new TireTracks(7000, 35);
  cars: Car[] = [];
  private carById = new Map<string, Car>();
  private ai = new Map<Car, AI>();
  private pickups: Pickup[] = [];
  private colliders: Collider[] = [];
  readonly input = new InputManager();
  readonly hud: Hud;
  readonly sfx = new Sfx();
  readonly locals: LocalPlayer[] = [];
  private rosters = new Map<number, RosterEntry[]>();
  session: Session | null = null;

  phase: Phase = 'lobby';
  spec: RaceSpec | null = null;
  /** ?demo — local cars drive themselves (testing / attract). */
  autopilot = false;
  paused = false;
  raceTime = 0;
  private countT = 0;
  /** Seconds until the worm goes looking for a player on its own (leader only). */
  private wormHunger = 30;
  private lastCount = -1;
  private acc = 0;
  private firstHumanFinish = -1;
  private lastSend = 0;
  private lastRear = new Map<Car, [THREE.Vector3, THREE.Vector3]>();
  private wasAir = new Map<Car, number>();
  private startProgress = new Map<Car, number>();
  readonly isTouch = matchMedia('(pointer: coarse)').matches;
  /** Hooks the app layer (main.ts) uses to talk to phones. */
  onHaptic: (lp: LocalPlayer, ms: number | number[]) => void = () => {};
  onPhase: (p: Phase) => void = () => {};
  onLobbyChange: () => void = () => {};

  constructor(canvas: HTMLCanvasElement, uiRoot: HTMLElement) {
    const r = new THREE.WebGLRenderer({ canvas, antialias: !this.isTouch, powerPreference: 'high-performance' });
    r.setPixelRatio(Math.min(devicePixelRatio, this.isTouch ? 1.5 : 1.75));
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.05;
    r.autoClear = false;
    this.renderer = r;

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
    this.scene.add(this.world.mesh, this.tracks.mesh, this.fx.points);
    this.buildDecor();
    this.buildPickups();

    this.worm = new Worm(this.world, this.fx);
    this.scene.add(this.worm.model.root, this.worm.mound);
    this.worm.onHit = (c) => this.wormHit(c);
    this.worm.onBreach = (p) => this.wormBreach(p);
    this.worm.onGiveUp = (c) => this.wormGaveUp(c);
    this.worm.onEvent = (e) => this.netSend({ t: 'worm', ev: e });

    this.hud = new Hud(uiRoot);
    this.hud.setTrack(this.world.track, this.world.rockZones);
    this.input.bindTouch(this.hud.touchRoot);
    this.input.autoGas = this.isTouch;
    this.input.onAction((a, src) => this.action(a, src));
    this.hud.goButton.addEventListener('click', () => { this.unlockAudio(); this.mobileFullscreen(); this.action('start', { type: 'local' }); });
    this.hud.againButton.addEventListener('click', () => { this.unlockAudio(); this.action('start', { type: 'local' }); });
    this.hud.muteButton.addEventListener('click', () => {
      this.unlockAudio();
      this.sfx.setMuted(!this.sfx.muted);
      this.hud.muteButton.classList.toggle('off', this.sfx.muted);
    });
    this.hud.tiltToggle.addEventListener('click', async () => {
      if (this.input.useTilt) { this.input.useTilt = false; }
      else {
        const ok = await this.input.tilt.enable();
        this.input.useTilt = ok;
        if (ok) this.input.tilt.center();
        else this.hud.toast('No motion sensor — use the buttons', 'info');
      }
      this.hud.tiltToggle.classList.toggle('on', this.input.useTilt);
      this.hud.touchRoot.classList.toggle('tilting', this.input.useTilt);
    });
    addEventListener('pointerdown', () => this.unlockAudio());
    addEventListener('keydown', () => this.unlockAudio(), { once: true });

    if (!this.isTouch) {
      const composer = new EffectComposer(r);
      this.renderPass = new RenderPass(this.scene, new THREE.PerspectiveCamera());
      composer.addPass(this.renderPass);
      composer.addPass(new UnrealBloomPass(new THREE.Vector2(256, 256), 0.55, 0.5, 0.9));
      composer.addPass(new OutputPass());
      this.composer = composer;
    }

    this.refreshLocalPlayers();
    this.buildPreview();
    addEventListener('resize', () => this.resize());
    this.resize();
  }

  get player(): Car { return this.locals[0]?.car ?? this.cars[0]; }
  get myId() { return this.session?.open ? this.session.id : 0; }
  get isLeader() { return this.session ? this.session.isLeader : true; }
  get multiDisplay() { return !!this.session?.open && this.session.displays.filter((d) => d.online).length > 1; }

  private unlockAudio() {
    this.sfx.unlock();
    this.hud.soundHint(false);
  }

  // -------------------------------------------------------------------------
  // Setup
  // -------------------------------------------------------------------------

  private buildDecor() {
    const w = this.world, t = w.track, rng = mulberry32(42);

    const arch = buildArch(24);
    const p0 = t.pts[0];
    arch.position.set(p0.x, p0.y, p0.z);
    arch.rotation.y = Math.atan2(t.tan[0].x, t.tan[0].z);
    this.scene.add(arch);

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
        markers.push(new THREE.Matrix4().compose(p, new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(t.tan[i].x, t.tan[i].z) + (side > 0 ? Math.PI : 0)), new THREE.Vector3(1, 1, 1)));
      }
    }
    const poles = new THREE.InstancedMesh(poleGeo, mat('#3b302a'), markers.length);
    const flags = new THREE.InstancedMesh(flagGeo, new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.8 }), markers.length);
    const cA = new THREE.Color('#ff7a1e'), cB = new THREE.Color('#f4ead8');
    markers.forEach((m, k) => { poles.setMatrixAt(k, m); flags.setMatrixAt(k, m); flags.setColorAt(k, k % 4 < 2 ? cA : cB); });
    poles.castShadow = flags.castShadow = true;
    this.scene.add(poles, flags);

    const rocks: THREE.Matrix4[] = [];
    const addRock = (x: number, z: number, s: number, tall = 1) => {
      const y = w.height(x, z) - s * 0.25;
      rocks.push(new THREE.Matrix4().compose(
        new THREE.Vector3(x, y, z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(rng() * 0.4, rng() * 6.28, rng() * 0.4)),
        new THREE.Vector3(s * (0.8 + rng() * 0.5), s * tall, s * (0.8 + rng() * 0.5)),
      ));
      this.colliders.push({ x, z, r: s * 0.85 });
    };
    for (const zone of w.rockZones) {
      for (let k = 0; k < 46; k++) {
        const i = t.wrap(Math.floor(zone.s * t.N) + Math.floor((rng() - 0.5) * 44));
        const lat = (rng() < 0.5 ? -1 : 1) * (HALF_TRACK + 3 + rng() * 22);
        const p = t.pointAt(i, lat);
        addRock(p.x, p.z, 1.5 + rng() * 3.5, 0.7 + rng() * 0.8);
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
      if (t.nearest(x, z, 30).i >= 0) continue;
      addRock(x, z, 1.5 + rng() * 5, 0.6 + rng() * 1.2);
    }
    const rockMesh = new THREE.InstancedMesh(rockGeometry(7), mat('#ffffff', { roughness: 1 }), rocks.length);
    const rc = new THREE.Color();
    rocks.forEach((m, k) => { rockMesh.setMatrixAt(k, m); rockMesh.setColorAt(k, rc.setHSL(0.065 + rng() * 0.03, 0.38 + rng() * 0.12, 0.42 + rng() * 0.12)); });
    rockMesh.castShadow = rockMesh.receiveShadow = true;
    this.scene.add(rockMesh);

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
    const t = this.world.track, rng = mulberry32(99);
    const spiceMat = new THREE.MeshStandardMaterial({ color: '#ff9a3a', emissive: '#ff6a00', emissiveIntensity: 2.4, roughness: 0.25, flatShading: true });
    const waterMat = new THREE.MeshStandardMaterial({ color: '#7fd4ff', emissive: '#1e8fff', emissiveIntensity: 1.8, roughness: 0.15, transparent: true, opacity: 0.9 });
    const sg = spiceGeometry(), wg = waterGeometry();
    const ringGeo = new THREE.TorusGeometry(1.1, 0.12, 6, 18);
    ringGeo.rotateX(Math.PI / 2);
    const place = (kind: Pickup['kind'], i: number, lat: number) => {
      const p = t.pointAt(i, lat);
      p.y = this.world.height(p.x, p.z) + 1.3;
      let mesh: THREE.Object3D;
      if (kind === 'spice') mesh = new THREE.Mesh(sg, spiceMat);
      else {
        const g = new THREE.Group();
        g.add(new THREE.Mesh(wg, waterMat), new THREE.Mesh(ringGeo, waterMat));
        mesh = g;
      }
      mesh.position.copy(p);
      this.scene.add(mesh);
      this.pickups.push({ kind, mesh, pos: p, respawn: 0, spin: rng() * 6 });
    };
    for (let i = 40, k = 0; i < t.N - 20; i += 38, k++) {
      if (k % 3 === 0) for (const l of [-6, 0, 6]) place('spice', i, l);
      else for (let j = 0; j < 4; j++) place('spice', i + j * 3, (k % 2 ? -1 : 1) * (-6 + j * 4));
    }
    for (const s of [0.27, 0.55, 0.84]) place('water', Math.floor(s * t.N), (rng() - 0.5) * 10);
  }

  // -------------------------------------------------------------------------
  // Players, roster & session
  // -------------------------------------------------------------------------

  /** Decide who plays on this screen: one player per attached phone controller, else one local player. */
  refreshLocalPlayers() {
    if (this.phase !== 'lobby' && this.phase !== 'results') { this.rebindPads(); return; } // keep players fixed mid-race
    const pads = this.session?.open ? this.session.padsOf(this.session.id).slice(0, MAX_LOCAL) : [];
    const want: { source: InputSource; name: string }[] = pads.length
      ? pads.map((p, k) => ({ source: { type: 'pad', id: p.id } as InputSource, name: p.name || `Phone ${k + 1}` }))
      : [{ source: { type: 'local' }, name: this.localName() }];
    const same = want.length === this.locals.length && want.every((w, i) => {
      const l = this.locals[i];
      return l.name === w.name && JSON.stringify(l.source) === JSON.stringify(w.source);
    });
    if (same) return;
    this.locals.length = 0;
    want.forEach((w, slot) => this.locals.push({
      slot, source: w.source, name: w.name, car: null, cam: new ChaseCam(), vp: { x: 0, y: 0, w: 1, h: 1 },
      hunted: false, breachDist: 999, wasHit: false, boostToast: false, wrongWayT: 0, edgeWarned: false,
    }));
    this.layoutViewports();
    this.announceRoster();
    this.buildPreview();
  }

  /**
   * Mid-race: if a player's phone dropped and a phone (re)appears on this screen, hand that car to it.
   * Returns pad ids attached here that have no car (they wait for the next race).
   */
  rebindPads(): number[] {
    if (!this.session?.open) return [];
    const online = this.session.padsOf(this.session.id).map((p) => p.id);
    const assigned = new Set(this.locals.flatMap((l) => (l.source.type === 'pad' ? [l.source.id] : [])));
    const free = online.filter((id) => !assigned.has(id));
    for (const lp of this.locals) {
      if (!free.length) break;
      if (lp.source.type !== 'pad') continue;
      if (online.includes(lp.source.id) && this.input.padActive(lp.source.id)) continue;
      const id = free.shift()!;
      lp.source = { type: 'pad', id };
      this.onPadBound(lp, id);
    }
    // a screen with no phones yet (keyboard player) can be taken over by the first phone that arrives
    if (free.length && this.locals.length === 1 && this.locals[0].source.type === 'local' && !this.isTouch) {
      const id = free.shift()!;
      this.locals[0].source = { type: 'pad', id };
      this.onPadBound(this.locals[0], id);
    }
    return free;
  }
  onPadBound: (lp: LocalPlayer, padId: number) => void = () => {};

  localName() {
    const saved = localStorage.getItem('dunesday-name');
    if (saved) return saved;
    return this.isTouch ? 'Phone' : 'Player';
  }

  setName(name: string) {
    localStorage.setItem('dunesday-name', name.slice(0, 16));
    if (this.locals.length === 1 && this.locals[0].source.type === 'local') this.locals[0].name = name.slice(0, 16);
    this.announceRoster();
    this.onLobbyChange();
  }

  private myRoster(): RosterEntry[] {
    return this.locals.map((l) => ({ slot: l.slot, name: l.name, device: l.source.type === 'pad' ? 'phone pad' : this.isTouch ? 'phone' : 'screen' }));
  }

  announceRoster() {
    this.rosters.set(this.myId, this.myRoster());
    this.netSend({ t: 'roster', players: this.myRoster() });
    this.onLobbyChange();
  }

  /** Everyone in the session who will race (for the lobby list and the grid). */
  lobbyPlayers(): (LobbyPlayer & { owner: number; slot: number })[] {
    const out: (LobbyPlayer & { owner: number; slot: number })[] = [];
    const displays = this.session?.open ? this.session.displays.filter((d) => d.online).map((d) => d.id) : [this.myId];
    if (!displays.includes(this.myId)) displays.unshift(this.myId);
    displays.sort((a, b) => a - b);
    let n = 0;
    for (const id of displays) {
      const list = id === this.myId ? this.myRoster() : this.rosters.get(id) ?? [];
      for (const e of list) {
        out.push({ name: e.name, color: LIVERIES[n % LIVERIES.length].primary, device: e.device, mine: id === this.myId, host: id === (this.session?.leader ?? this.myId), owner: id, slot: e.slot });
        n++;
      }
    }
    return out;
  }

  /** Session events from main.ts */
  onSessionMembers() {
    if (!this.session) return;
    this.worm.authority = this.isLeader;
    // forget rosters of displays that left
    const ids = new Set(this.session.members.map((m) => m.id));
    for (const k of [...this.rosters.keys()]) if (k !== this.myId && !ids.has(k)) this.rosters.delete(k);
    // if we just became leader mid-race, take over the AI
    for (const car of this.cars) {
      if (!car.human && this.ai.has(car)) car.local = this.isLeader;
    }
    this.refreshLocalPlayers();
    this.announceRoster();
    if (this.isLeader && this.phase !== 'lobby') this.netSend({ t: 'phase', phase: this.phase });
  }

  onSessionMessage(from: number, m: any) {
    switch (m?.t) {
      case 'roster':
        this.rosters.set(from, m.players);
        this.onLobbyChange();
        break;
      case 'start':
        if (from === this.session?.leader) this.applyStart(m.spec);
        break;
      case 'cs':
        for (const a of m.c) {
          const { id, s } = Car.parseSnapshot(a);
          const car = this.carById.get(id);
          if (car && !car.local) car.net = s;
        }
        break;
      case 'worm':
        if (!this.isLeader) this.worm.apply(m.ev as WormEvent, (id) => this.carById.get(id));
        if (m.ev.e === 'hunt') {
          const car = this.carById.get(m.ev.id);
          if (car?.local) car.heat = 45;
          this.markHunted(car);
        }
        break;
      case 'ko': {
        const car = this.carById.get(m.id);
        if (car) this.onKnockout(car, (m.by && this.carById.get(m.by)) || null, m.cause === 'worm' ? 'worm' : 'ram');
        break;
      }
      case 'end':
        if (from === this.session?.leader) this.applyEnd();
        break;
      case 'req-start':
        if (this.isLeader) this.startRace();
        break;
      case 'phase':
        // the leader said GO: don't keep counting on a slower screen
        if (m.phase === 'race' && this.phase === 'countdown' && from === this.session?.leader) this.countT = Math.min(this.countT, 0.6);
        if (m.phase === 'race' && this.phase === 'lobby') this.hud.toast('Race in progress — you\'ll join the next one', 'info');
        break;
    }
  }

  private netSend(m: unknown) {
    if (this.session?.open) this.session.send(m, 'displays');
  }

  // -------------------------------------------------------------------------
  // Race setup
  // -------------------------------------------------------------------------

  private composeSpec(): RaceSpec {
    const humans = this.lobbyPlayers();
    const cars: RaceSpecCar[] = [];
    const aiCount = Math.max(0, MIN_FIELD - humans.length);
    // AI start at the front, humans behind them — overtaking is the fun part
    for (let k = 0; k < aiCount; k++) cars.push({ id: `ai:${k}`, owner: this.myId, slot: k, name: AI_NAMES[k % AI_NAMES.length], ai: true, livery: 0 });
    for (const h of humans) cars.push({ id: `${h.owner}:${h.slot}`, owner: h.owner, slot: h.slot, name: h.name, ai: false, livery: 0 });
    // liveries: humans keep the colour shown in the lobby, AI take the rest
    const used = new Set<number>();
    humans.forEach((_, i) => { cars[aiCount + i].livery = i % LIVERIES.length; used.add(i % LIVERIES.length); });
    let next = 0;
    for (let k = 0; k < aiCount; k++) {
      while (used.has(next % LIVERIES.length) && used.size < LIVERIES.length) next++;
      cars[k].livery = next % LIVERIES.length;
      used.add(cars[k].livery);
      next++;
    }
    return { laps: LAPS, cars, seed: Math.floor(Math.random() * 1e9) };
  }

  /** Cars on the grid for the lobby backdrop (not networked). */
  private buildPreview() {
    if (this.phase !== 'lobby') return;
    this.applySpec(this.composeSpec());
  }

  private applySpec(spec: RaceSpec) {
    this.spec = spec;
    for (const c of this.cars) { this.scene.remove(c.model.root); c.tag.material.map?.dispose(); c.tag.material.dispose(); }
    this.cars = [];
    this.carById.clear();
    this.ai.clear();
    this.startProgress.clear();
    const rng = mulberry32(spec.seed);
    for (const sc of spec.cars) {
      const style: CarStyle = { name: sc.name, ...LIVERIES[sc.livery] };
      const local = sc.ai ? this.isLeader : sc.owner === this.myId;
      const car = new Car(sc.id, style, !sc.ai, local);
      this.cars.push(car);
      this.carById.set(car.id, car);
      this.scene.add(car.model.root);
      if (sc.ai) this.ai.set(car, { lane: (rng() - 0.5) * 8, phase: rng() * 10, skill: 0.86 + rng() * 0.11, boostT: 0 });
    }
    for (const lp of this.locals) {
      lp.car = this.carById.get(`${this.myId}:${lp.slot}`) ?? null;
      lp.cam.snap();
      lp.hunted = false; lp.wasHit = false; lp.breachDist = 999; lp.wrongWayT = 0; lp.edgeWarned = false;
    }
    this.gridCars();
    this.layoutViewports();
  }

  private gridCars() {
    const t = this.world.track;
    this.cars.forEach((car, slot) => {
      const row = Math.floor(slot / 2), col = slot % 2;
      const i = t.wrap(-6 - row * 7);
      const p = t.pointAt(i, col ? 4.5 : -4.5);
      car.place(p, Math.atan2(t.tan[i].x, t.tan[i].z), this.world);
      car.lap = 0;
      car.idx = i;
      car.lastGoodIdx = i;
      car.sector = Math.floor((i / t.N) * SECTORS);
      car.nextSector = 0;
      car.progress = i / t.N;
      car.finished = false;
      car.finishTime = 0;
      car.spice = 35;
      car.water = MAX_WATER;
      car.heat = 0;
      car.score = 0;
      car.miniBoost = 0;
      car.dehydrated = 0;
      car.wormImmune = 0;
      car.resetCooldown = 0;
      car.stuckT = 0;
      car.edgeT = 0;
      car.offTrackTime = 0;
      car.net = null;
      this.lastRear.delete(car);
      this.startProgress.set(car, car.progress - car.lap);
    });
    for (const p of this.pickups) { p.respawn = 0; p.mesh.visible = true; }
    this.tracks.clear();
  }

  // -------------------------------------------------------------------------
  // Flow
  // -------------------------------------------------------------------------

  action(a: Action, src: InputSource) {
    if (a === 'start') {
      if (this.paused) { this.paused = false; this.hud.countdown(''); return; }
      if (this.session?.joining) { this.hud.toast('Joining the session…', 'info'); return; }
      if (this.phase === 'lobby' || (this.phase === 'results' && this.resultsFinal)) {
        if (this.isLeader) this.startRace();
        else this.session?.send({ t: 'req-start' }, this.session.leader ?? 'displays');
      }
    } else if (a === 'reset' && this.phase === 'race') {
      const lp = this.locals.find((l) => JSON.stringify(l.source) === JSON.stringify(src)) ?? (src.type === 'local' ? this.locals[0] : undefined);
      if (lp?.car) this.tryReset(lp.car, lp);
    } else if (a === 'pause' && (this.phase === 'race' || this.phase === 'countdown')) {
      if (this.multiDisplay) { this.hud.toast('Can\'t pause a session race', 'info'); return; }
      this.paused = !this.paused;
      this.hud.countdown(this.paused ? 'PAUSED' : '');
    }
  }

  startRace() {
    if (!this.isLeader || this.session?.joining) return;
    const spec = this.composeSpec();
    this.netSend({ t: 'start', spec });
    this.applyStart(spec);
  }

  private applyStart(spec: RaceSpec) {
    this.phase = 'lobby'; // allow re-layout
    this.refreshLocalPlayers();
    this.applySpec(spec);
    this.worm.forceIdle();
    this.worm.cooldown = 12;
    this.worm.authority = this.isLeader;
    this.hud.showMenu(false);
    this.hud.hideResults();
    this.hud.showHud(true);
    this.raceTime = 0;
    this.countT = 3.6;
    this.wormHunger = 22 + Math.random() * 10;
    this.lastCount = -1;
    this.firstHumanFinish = -1;
    this.resultsShown = false;
    this.resultsFinal = false;
    this.paused = false;
    this.setPhase('countdown');
    if (!this.isTouch && (!this.sfx.ctx || this.sfx.ctx.state !== 'running')) this.hud.soundHint(true);
  }

  private setPhase(p: Phase) {
    this.phase = p;
    this.onPhase(p);
    if (this.isLeader) this.netSend({ t: 'phase', phase: p });
  }

  /** On phones playing directly, go fullscreen + landscape when the race starts (needs a tap). */
  mobileFullscreen() {
    if (!this.isTouch) return;
    const el = document.documentElement;
    if (el.requestFullscreen && !document.fullscreenElement) {
      el.requestFullscreen({ navigationUI: 'hide' })
        .then(() => (screen.orientation as unknown as { lock: (o: string) => Promise<void> }).lock('landscape'))
        .catch(() => { /* not allowed / unsupported (iPhone) */ });
    }
  }

  backToLobby() {
    this.phase = 'lobby';
    this.onPhase('lobby');
    this.hud.hideResults();
    this.hud.showHud(false);
    this.hud.showTouch(false);
    this.hud.showMenu(true);
    this.hud.clearEffects();
    this.refreshLocalPlayers();
    this.buildPreview();
  }

  // -------------------------------------------------------------------------
  // Results
  // -------------------------------------------------------------------------

  private resultsShown = false;
  resultsFinal = false;

  private standings(final: boolean): Standing[] {
    const est = (c: Car) => {
      if (c.finished) return c.finishTime;
      const start = this.startProgress.get(c) ?? 0;
      const done = c.progress - start;
      const total = LAPS + 1 - start; // finish = reaching lap LAPS+1 at idx 0
      if (done <= 0.05 || this.raceTime <= 0) return null;
      return (this.raceTime / done) * total;
    };
    const rows = this.cars.map((c) => ({ c, t: est(c) }));
    rows.sort((a, b) => {
      if (a.c.finished !== b.c.finished) return a.c.finished ? -1 : 1;
      if (a.c.finished) return a.c.finishTime - b.c.finishTime;
      if (final) return (a.t ?? 1e9) - (b.t ?? 1e9);
      return b.c.progress - a.c.progress;
    });
    const mine = new Set(this.locals.map((l) => l.car));
    return rows.map(({ c, t }) => ({
      name: c.style.name, color: c.style.primary,
      time: c.finished ? c.finishTime : final ? t : null,
      estimate: !c.finished && final && t !== null,
      mine: mine.has(c), score: mine.has(c) ? c.score : null,
      racing: !c.finished && !final,
    }));
  }

  private showResults(final: boolean) {
    this.resultsShown = true;
    this.hud.showTouch(false);
    this.hud.showResults(this.standings(final), final);
    this.hud.setLobby(this.lobbyPlayers(), this.isLeader, !!this.session?.open);
  }

  /** Leader: is the race over? */
  private checkRaceEnd() {
    if (!this.isLeader || this.phase !== 'race') return;
    const humans = this.cars.filter((c) => c.human && !this.isStale(c));
    const allHumansDone = humans.length > 0 && humans.every((c) => c.finished);
    const allDone = this.cars.every((c) => c.finished || this.isStale(c));
    const grace = this.firstHumanFinish >= 0 && this.raceTime - this.firstHumanFinish > FINISH_GRACE;
    if (allDone || (allHumansDone && this.cars.filter((c) => !c.human).every((c) => c.finished || c.progress > LAPS + 0.6)) || grace || (allHumansDone && this.raceTime - this.firstHumanFinish > 8)) {
      this.netSend({ t: 'end' });
      this.applyEnd();
    }
  }

  private applyEnd() {
    if (this.phase === 'results' && this.resultsFinal) return;
    // award finishing points to my players using final standings
    const st = this.standings(true);
    for (const lp of this.locals) {
      if (!lp.car) continue;
      const place = st.findIndex((s) => s.name === lp.car!.style.name && s.color === lp.car!.style.primary);
      lp.car.score += [1000, 800, 650, 500, 400, 300, 200, 100][place] ?? 0;
    }
    this.resultsFinal = true;
    this.phase = 'results';
    this.onPhase('results');
    if (this.isLeader) this.netSend({ t: 'phase', phase: 'results' });
    this.hud.showHud(false);
    this.hud.clearEffects();
    this.showResults(true);
  }

  private isStale(c: Car) {
    return !c.local && (!c.net || performance.now() - c.net.at > 5000);
  }

  respawn(car: Car) {
    const t = this.world.track;
    const i = t.wrap(car.lastGoodIdx - 4);
    car.place(t.pointAt(i, 0), Math.atan2(t.tan[i].x, t.tan[i].z), this.world);
    car.idx = i;
    car.wormImmune = 4;
    car.offTrackTime = 0;
    car.edgeT = 0;
    car.stuckT = 0;
    this.lastRear.delete(car);
    if (this.worm.target === car && this.worm.state === 'stalk' && this.isLeader) {
      // the worm loses the scent of a respawned car
      this.worm.apply({ e: 'giveup' }, () => undefined);
      this.netSend({ t: 'worm', ev: { e: 'giveup' } });
    }
  }

  private tryReset(car: Car, lp?: LocalPlayer) {
    if (car.resetCooldown > 0 || car.finished) return;
    car.resetCooldown = 3;
    this.respawn(car);
    if (lp) this.toast(lp, 'RESET', 'info');
  }

  // -------------------------------------------------------------------------
  // Simulation
  // -------------------------------------------------------------------------

  private stepSim(dt: number) {
    const racing = this.phase === 'race';
    for (const lp of this.locals) {
      if (!lp.car) continue;
      let inp = this.input.read(lp.source);
      // first player can always fall back to the keyboard/gamepad (handy for testing)
      if (lp.slot === 0 && lp.source.type === 'pad' && !this.input.padActive(lp.source.id)) inp = this.input.read({ type: 'local' });
      if (!racing || lp.car.finished && this.phase !== 'results') inp = racing ? inp : HOLD;
      if (this.autopilot && racing) inp = this.aiDrive(lp.car, { lane: 0, phase: 0, skill: 0.95, boostT: 0 }, dt);
      if (lp.car.finished || this.phase === 'results') inp = this.aiDrive(lp.car, { lane: 0, phase: 0, skill: 0.85, boostT: 0 }, dt); // cruise after the flag
      lp.car.input = inp;
    }
    for (const [car, ai] of this.ai) if (car.local) car.input = racing || this.phase === 'results' ? this.aiDrive(car, ai, dt) : HOLD;

    for (const car of this.cars) if (car.local && car.koT > 0) car.input = emptyInput(); // knocked out: no control

    for (const car of this.cars) {
      if (!car.local) continue;
      this.tickKnockout(car, dt, racing);
      const prevBoost = car.boosting;
      car.step(dt, this.world);
      car.resetCooldown = Math.max(0, car.resetCooldown - dt);
      car.wormImmune = Math.max(0, car.wormImmune - dt);
      const lp = this.lpOf(car);
      if (lp && car.boosting && !prevBoost && racing && lp.slot === 0) this.sfx.boost();
      this.trackProgress(car, dt);
      if (racing) this.resources(car, dt);
    }
    for (const car of this.cars) if (!car.local) car.applyNet(dt, this.world);
    this.collide();
    this.worm.update(dt, this.cars.filter((c) => c.local));
    if (racing) {
      this.raceTime += dt;
      this.pickupCheck();
      this.wormDirector(dt);
      this.checkRaceEnd();
    } else if (this.phase === 'lobby' || this.phase === 'results') {
      if (this.isLeader) this.wormDirector(dt);
      if (this.phase === 'results') this.raceTime += dt;
    }
  }

  private lpOf(car: Car) { return this.locals.find((l) => l.car === car); }

  private toast(lp: LocalPlayer, text: string, kind: 'good' | 'bad' | 'info') {
    this.hud.toast(text, kind, this.locals.indexOf(lp));
  }

  private haptic(car: Car, ms: number | number[]) {
    const lp = this.lpOf(car);
    if (lp) this.onHaptic(lp, ms);
  }

  private trackProgress(car: Car, dt: number) {
    const t = this.world.track;
    const n = t.nearest(car.pos.x, car.pos.z, 45);
    if (n.i < 0) { car.offTrackTime += dt; return; }
    let d = n.i - car.idx;
    if (d < -t.N / 2) d += t.N;
    else if (d > t.N / 2) d -= t.N;
    if (Math.abs(d) > t.N / 5) { car.offTrackTime += dt; return; } // ignore jumps across the map
    car.idx = n.i;
    // checkpoint sectors: count a lap only after passing the sectors in order (one may be skipped)
    const sec = Math.floor((n.i / t.N) * SECTORS);
    if (sec !== car.sector) {
      car.sector = sec;
      const k = car.nextSector;
      const steps = (sec - k + SECTORS) % SECTORS;
      if (steps <= 1) {
        const crossed = k === 0 || k + steps >= SECTORS;
        car.nextSector = (sec + 1) % SECTORS;
        if (crossed) this.crossLine(car);
      }
    }
    if (n.dist < HALF_TRACK + 8) car.lastGoodIdx = n.i;
    car.offTrackTime = n.dist > HALF_TRACK + 30 ? car.offTrackTime + dt : 0;
    car.progress = car.lap + car.idx / t.N;

    // wrong-way warning for my players
    const lp = this.lpOf(car);
    if (lp && this.phase === 'race' && car.speed > 8) {
      const tg = t.tan[n.i];
      const along = (car.vel.x * tg.x + car.vel.z * tg.z) / car.speed;
      lp.wrongWayT = along < -0.5 ? lp.wrongWayT + dt : 0;
      if (lp.wrongWayT > 1.5) { this.toast(lp, 'WRONG WAY', 'bad'); lp.wrongWayT = -2; }
    }
  }

  private crossLine(car: Car) {
    car.lap++;
    if (this.phase !== 'race') return;
    const lp = this.lpOf(car);
    if (car.lap > LAPS && !car.finished) {
      car.finished = true;
      car.finishTime = this.raceTime;
      if (car.human && this.firstHumanFinish < 0) this.firstHumanFinish = this.raceTime;
      if (lp) {
        const place = this.cars.filter((c) => c.finished).length;
        this.toast(lp, place === 1 ? 'VICTORY' : `FINISHED ${place}${place === 2 ? 'ND' : place === 3 ? 'RD' : 'TH'}`, 'good');
        if (this.locals.length === 1) this.hud.countdown(place === 1 ? 'VICTORY' : `${place}${place === 2 ? 'ND' : place === 3 ? 'RD' : 'TH'}`);
        this.sfx.lap();
        this.haptic(car, [80, 60, 80]);
        // when all of this screen's players are done, show live results while others finish
        if (this.locals.every((l) => !l.car || l.car.finished)) setTimeout(() => { if (!this.resultsFinal) this.showResults(false); }, 1800);
      }
    } else if (lp && car.lap > 1) {
      this.toast(lp, car.lap === LAPS ? 'FINAL LAP' : `LAP ${car.lap}`, 'info');
      this.sfx.lap();
    }
  }

  private resources(car: Car, dt: number) {
    const sp = car.speed / 38;
    if (car.surface === 'rock') car.heat -= 32 * dt;
    else {
      car.heat += (car.surface === 'sand' ? 11 : 3.4) * sp * dt;
      if (car.boosting) car.heat += 7 * dt;
      if (car.drifting) car.heat += 3 * dt;
      if (sp < 0.2) car.heat -= 8 * dt;
    }
    car.heat = Math.max(0, Math.min(100, car.heat));

    if (car.surface === 'sand') car.water -= 1.2 * dt;
    const lp = this.lpOf(car);
    if (car.water <= 0 && car.dehydrated <= 0) {
      car.dehydrated = 2.2;
      car.water = 40;
      if (lp) { this.toast(lp, 'DEHYDRATED', 'bad'); this.haptic(car, 300); }
    }

    if (lp) {
      if (car.miniBoost > 0.9 && !lp.boostToast) {
        lp.boostToast = true;
        this.toast(lp, 'DRIFT BOOST', 'good');
        car.score += 25;
      }
      if (car.miniBoost <= 0) lp.boostToast = false;
    }

    // World edge: warn, then bring them back
    const edge = Math.max(Math.abs(car.pos.x), Math.abs(car.pos.z));
    if (edge > 430) {
      car.edgeT += dt;
      if (lp && !lp.edgeWarned) { this.toast(lp, 'TURN BACK', 'bad'); lp.edgeWarned = true; }
      // gentle push back towards the middle
      car.vel.x -= Math.sign(car.pos.x) * (Math.abs(car.pos.x) > 430 ? 14 : 0) * dt;
      car.vel.z -= Math.sign(car.pos.z) * (Math.abs(car.pos.z) > 430 ? 14 : 0) * dt;
    } else { car.edgeT = 0; if (lp) lp.edgeWarned = false; }

    // Auto-recover: stuck, lost in the desert, or off the edge
    const pushing = car.input.throttle > 0.5 || car.input.brake > 0.5;
    car.stuckT = car.speed < 1.5 && pushing && car.stunned <= 0 && car.dehydrated <= 0 ? car.stuckT + dt : 0;
    const lost = car.offTrackTime > (car.human ? 8 : 4);
    if (car.stuckT > (car.human ? 4 : 3) || lost || car.edgeT > 3) {
      this.respawn(car);
      if (lp) this.toast(lp, 'RECOVERED', 'info');
    }
  }

  private aiDrive(car: Car, ai: AI, dt: number): CarInput {
    const t = this.world.track;
    ai.phase += dt;
    let lane = ai.lane + Math.sin(ai.phase * 0.35) * 4;
    const look = Math.round((10 + car.speed * 0.55) / 2);
    // steer around rocks/harvesters in the way
    const ahead = t.pointAt(car.idx + look, lane);
    for (const c of this.colliders) {
      const dx = c.x - ahead.x, dz = c.z - ahead.z;
      if (dx * dx + dz * dz < (c.r + 4) ** 2) {
        const n = t.nearest(c.x, c.z, 60);
        if (n.i >= 0) lane = n.lateral > lane ? n.lateral - c.r - 4 : n.lateral + c.r + 4;
      }
    }
    lane = Math.max(-HALF_TRACK + 2, Math.min(HALF_TRACK - 2, lane));
    const target = t.pointAt(car.idx + look, lane);
    const f = car.forward;
    const dx = target.x - car.pos.x, dz = target.z - car.pos.z;
    const ang = Math.atan2(dx * -f.z + dz * f.x, dx * f.x + dz * f.z);
    const steer = Math.max(-1, Math.min(1, ang * 2.4));
    const t1 = t.tan[t.wrap(car.idx + 6)], t2 = t.tan[t.wrap(car.idx + 6 + look * 2)];
    const bend = Math.acos(Math.max(-1, Math.min(1, t1.x * t2.x + t1.z * t2.z)));
    let throttle = 1, brake = 0;
    if (bend > 0.7 && car.speed > 30) { throttle = 0; brake = 0.4; }
    else if (bend > 0.45 && car.speed > 34) throttle = 0.4;
    // rubber band against the leading human
    if (!car.human) {
      const humans = this.cars.filter((c) => c.human);
      const lead = humans.length ? Math.max(...humans.map((c) => c.progress)) : car.progress;
      const gap = lead - car.progress;
      car.topMul = ai.skill * (gap > 0.08 ? 1.08 : gap < -0.12 ? 0.92 : 1);
    } else car.topMul = 1;
    ai.boostT -= dt;
    if (ai.boostT <= -2 && car.spice > 40 && bend < 0.2 && Math.random() < 0.02) ai.boostT = 1 + Math.random();
    if (this.worm.target === car && this.worm.state === 'tell' && Math.random() < 0.6) { throttle = 0; brake = 1; }
    if (car.human) return { steer, throttle, brake, drift: false, boost: ai.boostT > 0 }; // autopilot / cruise: clean
    return this.aiJitter(ai, dt, steer, throttle, brake, ai.boostT > 0);
  }

  /** Make an AI driver imperfect: a wandering hand, slow reactions and the odd mistake. */
  private aiJitter(ai: AI, dt: number, steer: number, throttle: number, brake: number, boost: boolean): CarInput {
    const sloppy = Math.max(0.2, 1.1 - ai.skill) * 5; // ~0.65 (best) .. ~1.2 (worst)
    // 1) wandering steering error, a new target every so often
    ai.wobT = (ai.wobT ?? 0) - dt;
    if (ai.wobT <= 0) { ai.wobT = 0.25 + Math.random() * 0.5; ai.wobTarget = (Math.random() * 2 - 1) * 0.22 * sloppy; }
    ai.wob = (ai.wob ?? 0) + ((ai.wobTarget ?? 0) - (ai.wob ?? 0)) * Math.min(1, 4 * dt);
    steer += ai.wob;
    // 2) the odd mistake: run wide, lift off, or brake too early
    if ((ai.oopsT ?? 0) > 0) ai.oopsT! -= dt;
    else if (this.phase === 'race' && Math.random() < dt * 0.09 * sloppy) {
      ai.oopsT = 0.35 + Math.random() * 0.6;
      ai.oopsKind = Math.floor(Math.random() * 3);
      ai.oopsDir = Math.random() < 0.5 ? -1 : 1;
    }
    if ((ai.oopsT ?? 0) > 0) {
      if (ai.oopsKind === 0) steer += ai.oopsDir! * 0.7; // runs wide
      else if (ai.oopsKind === 1) { throttle = 0.2; boost = false; } // lifts
      else { throttle = 0; brake = 0.6; } // brakes for nothing
    }
    // 3) reaction lag: hands follow the intended steering a beat late
    ai.steerOut = (ai.steerOut ?? 0) + (steer - (ai.steerOut ?? 0)) * Math.min(1, (9 - sloppy * 3) * dt);
    return { steer: Math.max(-1, Math.min(1, ai.steerOut)), throttle, brake, drift: false, boost };
  }

  // -------------------------------------------------------------------------
  // Knockouts: ram someone hard enough to break their armour and they're out for a moment.
  // Each screen only damages its own cars, then tells everyone ("ko" message).
  // -------------------------------------------------------------------------

  /** A closing impact between A and B (n points from A to B). Damages whichever of them is local. */
  private ram(A: Car, B: Car, nx: number, nz: number, impact: number) {
    if (impact < 7) return; // rubbing, not ramming
    const aIn = A.vel.x * nx + A.vel.z * nz; // A's speed toward B
    const bIn = -(B.vel.x * nx + B.vel.z * nz); // B's speed toward A
    for (const [me, other, myIn, theirIn] of [[A, B, aIn, bIn], [B, A, bIn, aIn]] as const) {
      if (!me.local || me.finished || me.hitCd > 0 || me.koT > 0 || me.shield > 0) continue;
      // the car doing the hitting takes less of it
      const share = Math.min(1, Math.max(0.15, (Math.max(0, theirIn) + 1) / (Math.max(0, myIn) + Math.max(0, theirIn) + 2)));
      const dmg = (impact - 7) * 4.5 * share * (other.boosting ? 1.6 : 1);
      me.armor -= dmg;
      me.hitCd = 0.35;
      me.lastHitBy = other.id;
      const lp = this.lpOf(me);
      if (me.armor <= 0) {
        const away = me === A ? -1 : 1; // fly away from the other car
        this.knockOut(me, other, nx * away, nz * away);
      } else if (lp && dmg > 15) this.toast(lp, `ARMOR ${Math.round(me.armor)}%`, 'bad');
    }
  }

  private knockOut(car: Car, by: Car | null, dx: number, dz: number, cause: 'ram' | 'worm' = 'ram') {
    car.armor = 0;
    car.koT = KO_TIME;
    if (cause === 'ram') car.knock(new THREE.Vector3(dx, 0, dz).normalize(), 17); // the worm already threw it
    this.netSend({ t: 'ko', id: car.id, by: by?.id ?? null, cause });
    this.onKnockout(car, by, cause);
  }

  /** Runs on every screen when any car is knocked out. */
  private onKnockout(car: Car, by: Car | null, cause: 'ram' | 'worm' = 'ram') {
    this.sfx.clip('knockout');
    for (let k = 0; k < 40; k++) {
      const a = Math.random() * Math.PI * 2, v = 6 + Math.random() * 12;
      this.fx.emit(car.pos.x, car.pos.y + 1, car.pos.z, Math.cos(a) * v, 4 + Math.random() * 10, Math.sin(a) * v,
        k % 3 ? SAND : KO_FLASH, 1, 0.8 + Math.random() * 1.2, 1.1, { gravity: 12, grow: 1.2, drag: 1.5 });
    }
    const victim = this.lpOf(car), hitter = by && this.lpOf(by);
    if (victim) {
      victim.cam.shake = 1.2;
      this.toast(victim, cause === 'worm' ? 'THE WORM GOT YOU' : by ? `KNOCKED OUT BY ${by.style.name.toUpperCase()}` : 'KNOCKED OUT', 'bad');
      this.haptic(car, [200, 60, 300]);
    }
    if (hitter && by) {
      by.score += 300;
      this.toast(hitter, `KNOCKOUT! ${car.style.name.toUpperCase()} IS OUT`, 'good');
      this.haptic(by, [60, 40, 60]);
    }
    if (!victim && !hitter) this.hud.toast(cause === 'worm' ? `The worm got ${car.style.name}` : `${by ? by.style.name : 'Someone'} knocked out ${car.style.name}`, 'info');
  }

  /** Per-step knockout bookkeeping for a car this screen simulates. */
  private tickKnockout(car: Car, dt: number, racing: boolean) {
    car.hitCd = Math.max(0, car.hitCd - dt);
    car.shield = Math.max(0, car.shield - dt);
    if (car.koT > 0) {
      car.koT -= dt;
      if (car.koT <= 0) {
        car.koT = 0;
        this.respawn(car);
        car.armor = MAX_ARMOR;
        car.shield = SHIELD_TIME;
      }
    } else if (racing && car.armor < MAX_ARMOR) car.armor = Math.min(MAX_ARMOR, car.armor + 2.5 * dt); // slow repair
  }

  private collide() {
    const cars = this.cars;
    for (let a = 0; a < cars.length; a++) {
      for (let b = a + 1; b < cars.length; b++) {
        const A = cars[a], B = cars[b];
        if (!A.local && !B.local) continue;
        if (A.koT > 0 || B.koT > 0 || A.shield > 0 || B.shield > 0) continue; // ghosts: no hits, no pushing
        const dx = B.pos.x - A.pos.x, dz = B.pos.z - A.pos.z, dy = B.pos.y - A.pos.y;
        const d2 = dx * dx + dz * dz;
        const r = A.radius + B.radius;
        if (d2 > r * r || Math.abs(dy) > 2.5 || d2 < 1e-6) continue;
        const d = Math.sqrt(d2), nx = dx / d, nz = dz / d;
        const overlap = Math.min(r - d, 1.5); // cap the shove so nobody gets launched into rocks
        // remote cars are moved by their own owner — only push our side
        const shareA = A.local ? (B.local ? 0.5 : 1) : 0, shareB = B.local ? (A.local ? 0.5 : 1) : 0;
        A.pos.x -= nx * overlap * shareA; A.pos.z -= nz * overlap * shareA;
        B.pos.x += nx * overlap * shareB; B.pos.z += nz * overlap * shareB;
        const rel = (B.vel.x - A.vel.x) * nx + (B.vel.z - A.vel.z) * nz;
        if (rel < 0 && this.phase === 'race') this.ram(A, B, nx, nz, -rel);
        if (rel < 0) {
          const j = -rel * 0.8;
          A.vel.x -= nx * j * shareA; A.vel.z -= nz * j * shareA;
          B.vel.x += nx * j * shareB; B.vel.z += nz * j * shareB;
          if (-rel > 8) {
            for (const c of [A, B]) {
              if (!c.local) continue;
              c.water -= 2;
              const lp = this.lpOf(c);
              if (lp) { lp.cam.shake = Math.max(lp.cam.shake, 0.35); this.haptic(c, 40); this.sfx.hit(); c.score += 50; }
            }
          }
        }
      }
    }
    // rocks last, so a car shoved by another car can't end up inside a rock
    for (const car of cars) {
      if (!car.local) continue;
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
            const lp = this.lpOf(car);
            if (lp) { lp.cam.shake = Math.max(lp.cam.shake, 0.5); this.haptic(car, 60); this.sfx.hit(); }
          }
        }
      }
    }
  }

  private pickupCheck() {
    for (const p of this.pickups) {
      if (p.respawn > 0) continue;
      for (const car of this.cars) {
        if (!car.local) continue;
        const dx = car.pos.x - p.pos.x, dz = car.pos.z - p.pos.z, dy = car.pos.y + 1 - p.pos.y;
        if (dx * dx + dz * dz + dy * dy > 10) continue;
        p.respawn = p.kind === 'spice' ? 7 : 14;
        p.mesh.visible = false;
        const lp = this.lpOf(car);
        if (p.kind === 'spice') {
          car.spice = Math.min(MAX_SPICE, car.spice + 9);
          if (lp) { this.sfx.spice(); car.score += 5; this.haptic(car, 12); }
          for (let k = 0; k < 18; k++) this.fx.emit(p.pos.x, p.pos.y, p.pos.z, (Math.random() - 0.5) * 10, Math.random() * 8, (Math.random() - 0.5) * 10, SPICE_GLOW, 1, 0.5 + Math.random() * 0.5, 0.7, { gravity: 10, grow: 0.5 });
        } else {
          car.water = Math.min(MAX_WATER, car.water + 35);
          if (lp) { this.sfx.water(); this.toast(lp, '+WATER', 'info'); this.haptic(car, 30); }
          for (let k = 0; k < 24; k++) this.fx.emit(p.pos.x, p.pos.y, p.pos.z, (Math.random() - 0.5) * 8, Math.random() * 10, (Math.random() - 0.5) * 8, WATER_GLOW, 1, 0.6, 0.9, { gravity: 14, grow: 0.6 });
        }
        break;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Worm
  // -------------------------------------------------------------------------

  /** Leader only: decide who the worm hunts, and spectacle breaches. */
  private wormDirector(dt: number) {
    if (!this.isLeader || this.worm.active || this.worm.cooldown > 0) return;
    if (this.phase === 'race') {
      const candidates = this.cars
        .filter((c) => c.heat >= 100 && c.wormImmune <= 0 && !c.finished && !this.isStale(c))
        .sort((a, b) => Number(b.human) - Number(a.human));
      let target = candidates[0];
      // a hungry worm doesn't wait for anyone to make noise: it picks a player, usually the leader
      this.wormHunger -= dt;
      if (!target && this.wormHunger <= 0) {
        const prey = this.cars.filter((c) => c.human && !c.finished && c.koT <= 0 && c.shield <= 0 && c.wormImmune <= 0
          && c.surface !== 'rock' && !this.isStale(c)).sort((a, b) => b.progress - a.progress);
        target = Math.random() < 0.6 ? prey[0] : prey[Math.floor(Math.random() * prey.length)];
        if (!target) this.wormHunger = 3; // nobody huntable right now: look again soon
      }
      if (target) {
        this.wormHunger = 25 + Math.random() * 15;
        if (!target.human && Math.random() < 0.5) { if (target.local) target.heat = 40; return; }
        if (this.worm.hunt(target)) {
          if (target.local) target.heat = 45;
          this.markHunted(target);
        }
        return;
      }
    }
    // occasional breach in view of someone, but never near any car
    if (Math.random() < dt * (this.phase === 'race' ? 0.05 : 0.25)) {
      const ref = this.player;
      if (!ref) return;
      const f = ref.forward;
      const side = Math.random() < 0.5 ? -1 : 1;
      const d = this.phase === 'race' ? 110 + Math.random() * 60 : 70 + Math.random() * 40;
      const at = new THREE.Vector3(ref.pos.x + f.x * d - f.z * side * 70, 0, ref.pos.z + f.z * d + f.x * side * 70);
      const clear = this.cars.every((c) => (c.pos.x - at.x) ** 2 + (c.pos.z - at.z) ** 2 > 60 * 60);
      if (clear && this.world.track.nearest(at.x, at.z, 30).i < 0) this.worm.ambientBreach(at);
    }
  }

  private markHunted(car: Car | undefined) {
    const lp = car && this.lpOf(car);
    if (!lp) return;
    lp.hunted = true;
    lp.wasHit = false;
    lp.breachDist = 999;
    if (this.phase === 'race') {
      this.toast(lp, 'WORMSIGN!', 'bad');
      this.haptic(car!, [120, 80, 120, 80, 200]);
    }
  }

  private wormHit(car: Car) {
    car.heat = 0;
    car.wormImmune = 3;
    const lp = this.lpOf(car);
    if (this.phase === 'race' && !car.finished && car.koT <= 0) {
      if (lp) { lp.cam.shake = 1.4; lp.wasHit = true; }
      this.knockOut(car, null, 0, 0, 'worm');
      return;
    }
    car.water -= 35;
    if (lp) {
      lp.cam.shake = 1.4;
      lp.wasHit = true;
      this.toast(lp, 'SWALLOWED… ALMOST', 'bad');
      this.sfx.hit();
      this.haptic(car, [250, 60, 250]);
    }
  }

  private wormGaveUp(car: Car) {
    const lp = this.lpOf(car);
    if (lp && this.phase === 'race') {
      this.toast(lp, 'SAFE ON ROCK', 'good');
      this.sfx.safe();
      car.score += 150;
      lp.hunted = false;
    }
  }

  private wormBreach(at: THREE.Vector3) {
    for (const lp of this.locals) {
      if (!lp.car) continue;
      const d = at.distanceTo(lp.car.pos);
      if (lp.hunted && !this.worm.ambient) lp.breachDist = d;
      lp.cam.shake = Math.max(lp.cam.shake, Math.max(0, 1.2 - d / 150));
      if (d < 120) this.haptic(lp.car, Math.round(300 * (1 - d / 120)) + 50);
    }
    const d0 = this.player ? at.distanceTo(this.player.pos) : 999;
    if (d0 < 260) this.sfx.roar();
  }

  /** After a hunt ends: a real near miss = it erupted close to you and you weren't hit. */
  private settleHunts() {
    if (this.worm.state !== 'idle') return;
    for (const lp of this.locals) {
      if (!lp.hunted) continue;
      if (lp.car && !lp.wasHit && lp.breachDist < 35 && this.phase === 'race') {
        lp.car.score += 200;
        this.toast(lp, 'NEAR MISS +200', 'good');
      }
      lp.hunted = false;
    }
  }

  // -------------------------------------------------------------------------
  // Frame
  // -------------------------------------------------------------------------

  fastForward(seconds: number) {
    for (let t = 0; t < seconds; t += STEP) this.update(STEP);
  }

  frame(dtRaw: number) {
    const dt = Math.min(0.1, dtRaw);
    this.update(dt, Math.min(1, dtRaw)); // countdown follows the real clock even on a slow screen
    this.render(dt);
  }

  private update(dt: number, clockDt = dt) {
    if (!this.paused) {
      if (this.phase === 'countdown') this.tickCountdown(clockDt);
      this.acc += dt;
      let n = 0;
      while (this.acc >= STEP && n < 6) { this.stepSim(STEP); this.acc -= STEP; n++; }
      if (n === 6) this.acc = 0;
      this.settleHunts();
      this.animatePickups(dt);
      this.carEffects(dt);
      this.ambientSand(dt);
      this.fx.update(dt);
      this.tracks.update(dt);
    }
    for (const c of this.cars) c.syncModel(dt, this.world);
    for (const lp of this.locals) {
      const car = lp.car ?? this.cars[0];
      if (!car) continue;
      let danger = 0;
      if (this.worm.active) {
        const d = this.worm.dangerPos.distanceTo(car.pos);
        danger = Math.max(0, 1 - d / (this.worm.state === 'breach' ? 140 : 100));
      }
      lp.cam.danger += (danger - lp.cam.danger) * Math.min(1, 5 * dt);
      const mode = this.phase === 'lobby' ? 'orbit' : this.phase === 'countdown' ? 'swoop' : 'chase';
      lp.cam.update(dt, car, this.world, mode, Math.max(0, (this.countT - 0.6) / 3));
    }
    this.updateHud();
    const p = this.player;
    this.sfx.engine(p?.speed ?? 0, !!p?.boosting, this.phase === 'race' || this.phase === 'countdown');
    this.sfx.rumble(this.locals[0]?.cam.danger ?? 0);
    // broadcast my cars ~20x/s
    const now = performance.now();
    if (this.multiDisplay && now - this.lastSend > 50 && this.phase !== 'lobby') {
      this.lastSend = now;
      const mine = this.cars.filter((c) => c.local);
      if (mine.length) this.netSend({ t: 'cs', c: mine.map((c) => c.snapshot()) });
    }
  }

  private tickCountdown(dt: number) {
    this.countT -= dt;
    const c = Math.ceil(this.countT - 0.6);
    if (c !== this.lastCount && this.countT > 0.6 && c <= 3 && c >= 1) {
      this.lastCount = c;
      this.hud.countdown(String(c));
      this.sfx.count(false);
      for (const lp of this.locals) this.onHaptic(lp, 40);
    }
    if (this.countT <= 0.6) {
      this.hud.countdown('GO!');
      this.sfx.count(true);
      for (const lp of this.locals) this.onHaptic(lp, 120);
      this.setPhase('race');
      this.hud.showTouch(this.isTouch && this.locals.some((l) => l.source.type === 'local'));
      for (const car of this.cars) if (car.local) car.miniBoost = 0.6; // launch boost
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
    const mine = new Set(this.locals.map((l) => l.car));
    for (const car of this.cars) {
      const f = car.forward.clone();
      const rx = -f.z, rz = f.x;
      const sp = car.speed;
      if (car.grounded && sp > 2) {
        const rears: THREE.Vector3[] = [];
        for (const s of [-1, 1]) {
          const x = car.pos.x - f.x * 1.35 + rx * s * 1.3, z = car.pos.z - f.z * 1.35 + rz * s * 1.3;
          rears.push(new THREE.Vector3(x, this.world.height(x, z), z));
        }
        const prev = this.lastRear.get(car);
        if (!prev || prev[0].distanceToSquared(rears[0]) > 25) this.lastRear.set(car, [rears[0], rears[1]]);
        else if (prev[0].distanceToSquared(rears[0]) > 1.4) {
          const w = car.drifting ? 0.6 : 0.42;
          this.tracks.add(prev[0], rears[0], w);
          this.tracks.add(prev[1], rears[1], w);
          this.lastRear.set(car, [rears[0], rears[1]]);
        }
      } else this.lastRear.delete(car);

      if (car.grounded && sp > 6) {
        const rate = (car.surface === 'sand' ? 34 : car.surface === 'track' ? 12 : 4) * Math.min(1.5, sp / 30) * (car.drifting ? 2.2 : 1) * (mine.has(car) ? 1 : 0.6);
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
      if (car.boosting) {
        for (let k = 0; k < 3; k++) {
          tmpB.set(car.pos.x - f.x * 2.4, car.pos.y + 1.05, car.pos.z - f.z * 2.4);
          this.fx.emit(tmpB.x + (Math.random() - 0.5) * 0.6, tmpB.y + (Math.random() - 0.5) * 0.4, tmpB.z + (Math.random() - 0.5) * 0.6,
            -f.x * 6 + (Math.random() - 0.5) * 2, 0.5 + Math.random(), -f.z * 6 + (Math.random() - 0.5) * 2,
            BOOST_GLOW, 0.9, 0.7 + Math.random() * 0.5, 0.45, { grow: 0.4, gravity: -1, drag: 3 });
        }
      }
      if (car.drifting && car.driftTime > 0.7 && car.grounded) {
        const s = car.driftDir > 0 ? -1 : 1;
        for (let k = 0; k < 2; k++) {
          this.fx.emit(car.pos.x - f.x * 1.4 + rx * s * 1.4, car.pos.y + 0.3, car.pos.z - f.z * 1.4 + rz * s * 1.4,
            (Math.random() - 0.5) * 6, 2 + Math.random() * 4, (Math.random() - 0.5) * 6,
            car.driftTime > 1.6 ? WATER_GLOW : SPICE_GLOW, 1, 0.25 + Math.random() * 0.2, 0.35, { gravity: 18, grow: 0.3 });
        }
      }
      const air = this.wasAir.get(car) ?? 0;
      if (!car.grounded) this.wasAir.set(car, air + dt);
      else if (air > 0) {
        this.wasAir.delete(car);
        if (air > 0.35) {
          for (let k = 0; k < 40; k++) {
            const a = Math.random() * Math.PI * 2;
            this.fx.emit(car.pos.x, car.pos.y + 0.3, car.pos.z, Math.cos(a) * 9, 1 + Math.random() * 3, Math.sin(a) * 9, SAND, 0.6, 2 + Math.random() * 2, 1.2, { grow: 2, drag: 2.5, gravity: 2 });
          }
          const lp = this.lpOf(car);
          if (lp) {
            lp.cam.shake = Math.max(lp.cam.shake, Math.min(0.6, air * 0.4));
            this.haptic(car, Math.round(40 + air * 40));
            if (car.stunned <= 0 && this.phase === 'race') { car.score += 15; if (air > 0.8) this.toast(lp, 'BIG AIR', 'good'); }
          }
        }
      }
    }
  }

  private ambientSand(dt: number) {
    const c = this.locals[0]?.cam.cam.position;
    if (!c) return;
    const n = 40 * dt;
    for (let k = 0; k < n; k++) {
      if (Math.random() > n - k) break;
      const x = c.x + (Math.random() - 0.5) * 120, z = c.z + (Math.random() - 0.5) * 120;
      const y = this.world.height(x, z) + Math.random() * 3;
      this.fx.emit(x, y, z, 9 + Math.random() * 4, 0.3, 4 + Math.random() * 3, SAND, 0.22, 0.6 + Math.random() * 1.2, 2.5, { drag: 0, gravity: 0, grow: 1.3 });
    }
  }

  // -------------------------------------------------------------------------
  // Rendering & HUD
  // -------------------------------------------------------------------------

  private layoutViewports() {
    const W = innerWidth, H = innerHeight, n = this.locals.length;
    const vps: Viewport[] = [];
    if (n <= 1) vps.push({ x: 0, y: 0, w: W, h: H });
    else if (n === 2) {
      if (W >= H) { vps.push({ x: 0, y: 0, w: W / 2, h: H }, { x: W / 2, y: 0, w: W / 2, h: H }); }
      else { vps.push({ x: 0, y: 0, w: W, h: H / 2 }, { x: 0, y: H / 2, w: W, h: H / 2 }); }
    } else {
      for (let i = 0; i < n; i++) vps.push({ x: (i % 2) * W / 2, y: Math.floor(i / 2) * H / 2, w: W / 2, h: H / 2 });
    }
    this.locals.forEach((lp, i) => { lp.vp = vps[i]; lp.cam.setAspect(vps[i].w / vps[i].h); });
    this.hud.setViewports(vps, this.locals.map((l) => ({ name: l.name, color: l.car?.style.primary ?? '#fff' })));
  }

  private render(dt: number) {
    const r = this.renderer;
    const H = innerHeight;
    const lead = this.locals[0]?.car ?? this.cars[0];
    if (lead) {
      const sd = this.sun.userData.dir as THREE.Vector3;
      this.sun.target.position.copy(lead.pos);
      this.sun.position.copy(lead.pos).addScaledVector(sd, 200);
    }
    r.setScissorTest(false);
    r.clear();
    if (this.locals.length <= 1 && this.composer && this.renderPass) {
      const lp = this.locals[0];
      this.sky.position.copy(lp.cam.cam.position);
      this.fx.setViewportHeight(r.domElement.height, lp.cam.cam.fov);
      this.renderPass.camera = lp.cam.cam;
      if (lp.car) lp.car.tag.visible = false; // no label over your own car
      this.composer.render(dt);
      if (lp.car) lp.car.tag.visible = true;
      return;
    }
    r.setScissorTest(true);
    const pr = r.getPixelRatio();
    for (const lp of this.locals) {
      const v = lp.vp;
      r.setViewport(v.x, H - v.y - v.h, v.w, v.h);
      r.setScissor(v.x, H - v.y - v.h, v.w, v.h);
      this.sky.position.copy(lp.cam.cam.position);
      this.fx.setViewportHeight(v.h * pr, lp.cam.cam.fov);
      if (lp.car) lp.car.tag.visible = false;
      r.render(this.scene, lp.cam.cam);
      if (lp.car) lp.car.tag.visible = true;
    }
    r.setScissorTest(false);
  }

  private ranked() {
    return [...this.cars].sort((a, b) => {
      if (a.finished && b.finished) return a.finishTime - b.finishTime;
      if (a.finished !== b.finished) return a.finished ? -1 : 1;
      return b.progress - a.progress || this.cars.indexOf(a) - this.cars.indexOf(b);
    });
  }

  /** Per-player readout (also streamed to that player's phone). */
  playerState(lp: LocalPlayer) {
    const car = lp.car;
    const ranked = this.ranked();
    return {
      pos: car ? ranked.indexOf(car) + 1 : 0, total: this.cars.length,
      lap: car ? Math.max(1, Math.min(car.lap, LAPS)) : 1, laps: LAPS, time: this.raceTime,
      speed: car?.speed ?? 0, spice: car?.spice ?? 0, water: Math.max(0, car?.water ?? 0), heat: car?.heat ?? 0,
      boosting: !!car?.boosting, danger: lp.cam.danger, armor: car?.armor ?? MAX_ARMOR, ko: (car?.koT ?? 0) > 0,
    };
  }

  minimapData(lp?: LocalPlayer) {
    return {
      cars: this.cars.map((c) => ({ x: c.pos.x, z: c.pos.z, color: c.style.primary, mine: lp ? c === lp.car : this.locals.some((l) => l.car === c) })),
      worm: this.worm.active ? { x: this.worm.dangerPos.x, z: this.worm.dangerPos.z } : null,
    };
  }

  private updateHud() {
    if (this.phase === 'lobby') return;
    this.locals.forEach((lp, i) => this.hud.update(this.playerState(lp), i));
    const mm = this.minimapData();
    this.hud.drawMinimap(mm.cars, mm.worm);
  }

  resize() {
    const w = innerWidth, h = innerHeight;
    this.renderer.setSize(w, h, false);
    this.composer?.setSize(w, h);
    this.layoutViewports();
  }
}

export { emptyInput };
