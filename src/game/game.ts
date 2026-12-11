import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { World, SECTIONS, CHASM, type Collider, mulberry32 } from './world';
import { Car, MAX_SPICE, STUN_MAX, SPICE_REGEN, SPICE_REGEN_DELAY, MAX_ARMOR, KO_TIME, SHIELD_TIME, RIDE_TIME, emptyInput, type CarInput } from './car';
import { Abilities, ABILITIES, abilityIcon, START_CHARGE, lappedBy, type AbMode, type AbilityEvent, type Hit, type HitResult } from './abilities';
import { RideWorms, waterCacheMesh } from './ride';
import { Wrecker, type WormHead } from './wreck';
import type { Smashable } from './props';
import { chunkStatic } from './chunk';
import { enterFullscreen } from '../pwa';
import { MakerTrials, HONOUR_MAX, CALL_TIME, RING_TIME, GREEN_TIME, GREEN_DIST, WAIT_TIME } from './trial';
import { Worm, type WormEvent, type Hunter } from './worm';
import { Leviathan, RideLeviathans, BeaconTrials } from './leviathan';
import { Particles, TireTracks } from './fx';
import { Hud, type Standing, type Viewport, type LobbyPlayer } from './hud';
import { InputManager, type Action, type InputSource } from './input';
import { ChaseCam } from './camera';
import { Sfx } from './audio';
import { Environment } from './env';
import { Post } from './post';
import { TIERS, PREFS, detectTier, loadPref, savePref, lowerTier, type Tier, type GfxPref } from './quality';
import { buildDecor, type Decor, rockMaterial } from './props';
import { HEROES, buildStanding, capeTime, type HeroFigure } from './heroes';
import { flameTime } from './cars';
import { spiceGeometry } from './models';
import { buildDune, type DuneWorld } from './dune';
import { buildShattered } from './shattered';
import { Portals } from './portals';
import { Moonfall, STRIKE_R } from './moonfall';
import { MAP, MAPS, MAP_ORDER, saveMap, type MapId } from './maps';
import type { Session } from '../net';
import { isFree, tierOf, priceOf, formatPrice } from '../shared/catalog';

const TRIALS_KEY = 'dunesday-trials';
/** Free trials used on this device. A trial still 'racing' at load means the page closed mid-race: spent. */
function loadTrials(): Record<string, 'armed' | 'racing' | 'used'> {
  try {
    const t = JSON.parse(localStorage.getItem(TRIALS_KEY) ?? '{}') as Record<string, string>;
    const out: Record<string, 'armed' | 'racing' | 'used'> = {};
    for (const [k, v] of Object.entries(t)) if (v === 'armed' || v === 'used') out[k] = v; else if (v === 'racing') out[k] = 'used';
    return out;
  } catch { return {}; }
}

export type Phase = 'lobby' | 'countdown' | 'race' | 'results';

export const LAPS = 3;
const STEP = 1 / 60;
const SECTORS = 10;
const MIN_FIELD = 8; // AI fill the grid up to this many cars
/** Players on one screen (split screen, one phone controller each). */
export const MAX_LOCAL = 8;
const FINISH_GRACE = 30; // seconds the race waits for others after the first human finishes

export interface RaceSpecCar { id: string; owner: number; slot: number; name: string; ai: boolean; hero: number }
/** goAt: when the lights go out, on the session's shared (server) clock, so every screen starts and times the race together. */
export interface RaceSpec { laps: number; cars: RaceSpecCar[]; seed: number; goAt?: number; map?: MapId }
const PLACE_POINTS = [1000, 800, 650, 500, 400, 300, 200, 100];
interface RosterEntry { slot: number; name: string; device: string; hero: number }

interface Shot { kind: 'chase' | 'side' | 'trackside' | 'drone'; car: Car; t: number; anchor: THREE.Vector3; side: number }
interface AI {
  lane: number; phase: number; skill: number; boostT: number;
  padLover?: boolean; // lines up on boost pads
  // human-ish imperfection (AI cars only)
  wob?: number; wobTarget?: number; wobT?: number; // wandering steering error
  steerOut?: number; // steering after reaction lag
  oopsT?: number; oopsKind?: number; oopsDir?: number; // a short mistake in progress
  level?: BotLevel; // how hard the host asked the bots to push
}
export type BotLevel = 'easy' | 'normal' | 'hard';
/**
 * How each bot level drives. skill caps top speed (a human runs at 1), sloppy scales the wandering
 * hand and the odd mistake, band is the catch-up when a human is ahead, late lets it brake later.
 */
const BOT_LEVELS: Record<BotLevel, { skill: [number, number]; sloppy: number; band: number; late: number; boost: number }> = {
  easy: { skill: [0.84, 0.92], sloppy: 1, band: 1.06, late: 0, boost: 0.015 },
  normal: { skill: [0.94, 1.0], sloppy: 0.7, band: 1.08, late: 2, boost: 0.025 },
  hard: { skill: [1.0, 1.07], sloppy: 0.35, band: 1.12, late: 5, boost: 0.05 },
};
export const BOT_LEVEL_NAMES: BotLevel[] = ['easy', 'normal', 'hard'];
function readBotSetting(): BotLevel | 'off' {
  const v = localStorage.getItem('dunesday-bots');
  if (v === 'off' || v === 'easy' || v === 'normal' || v === 'hard') return v;
  return 'normal'; // 'on' from older builds, or never set
}

export interface LocalPlayer {
  slot: number;
  source: InputSource;
  name: string;
  hero: number; // index into HEROES
  heroPicked?: boolean; // chosen on the player's own phone: keep it when the screen's pick changes
  lastSection: number; // for the section banner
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

// dust in the map's colours (the deep desert's sand, the dead world's rust)
const SAND = new THREE.Color(MAP.dust.sand);
const SAND_PALE = new THREE.Color(MAP.dust.pale);
const SAND_DARK = new THREE.Color(MAP.dust.dark);
const SPICE_GLOW = new THREE.Color(2.6, 1.1, 0.25); // HDR so it blooms
const BOOST_GLOW = new THREE.Color(3.0, 1.4, 0.4);
const WATER_GLOW = new THREE.Color(0.4, 1.4, 2.6);
const SPICE_DUST = new THREE.Color(0.86, 0.43, 0.19);
const BOLT = new THREE.Color(1.4, 2.4, 4.0);
const GOLD = new THREE.Color(3.0, 2.3, 0.9);
const CYAN = new THREE.Color(0.6, 3.0, 3.2);
/** Held on the grid / in the lobby: brake to a stop without rolling backwards. */
const HOLD: CarInput = { steer: 0, throttle: 0, brake: 1, drift: false, boost: false, hold: true };
const KO_FLASH = new THREE.Color('#ffb347');
const SHIELD_GLOW = new THREE.Color(0.5, 2.2, 3.2);
/** Fremen water caches (control-point positions): scarce, so plan your line through them. */
const WATER_AT = MAP.track.water;
const WATER_REFILL = 35;
type KoCause = 'ram' | 'worm' | 'fall';

export class Game {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  private post: Post | null = null;
  private env: Environment;
  private decor: Decor;
  // graphics quality
  gfxPref: GfxPref = loadPref();
  tier: Tier = 'mid';
  private autoTier: Tier = 'mid';
  private ratio = 1;
  private fpsT = 0;
  private fpsN = 0;
  private fpsSettle = 3; // seconds to ignore after load / changes (shader compiles stutter)
  private slowWindows = 0;
  readonly world: World;
  /** What hunts on the open ground: the sandworm on Arrakis, the leviathan on the Shattered World. */
  readonly worm: Hunter;
  /** A colossal one on the horizon: local scenery only, never hits anyone. */
  private colossus: Hunter;
  readonly fx = new Particles(9000);
  readonly tracks = new TireTracks(9000, 40);
  cars: Car[] = [];
  private carById = new Map<string, Car>();
  private ai = new Map<Car, AI>();
  private spice!: { mesh: THREE.InstancedMesh; items: { pos: THREE.Vector3; respawn: number; spin: number }[] };
  /** The Water of Life: two per lap, hidden in the spice. Drink it and you ride a sandworm. */
  private waterCaches: { mesh: THREE.Object3D; pos: THREE.Vector3; respawn: number }[] = [];
  private trials!: MakerTrials | BeaconTrials;
  private trialState = new Map<Car, { t: number; judged: boolean; result?: 'ok' | 'left'; go: boolean; held: '' | 'rock' | 'ko'; resultT: number }>();
  private gauntlet = new Map<Car, { sec: number; clean: boolean }>();
  private chasmScore = new Map<Car, number>(); // last lap the chasm was cleared
  private padCool = new Map<Car, number>();
  private geyserHit = new Map<Car, number>();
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
  private time = 0;
  private flash = 0;
  private colossusT = 25;
  private dune!: DuneWorld;
  /** Sorcerers' portals in awkward spots: go through one for a jump ahead and a boost (Shattered World only). */
  private portals: Portals | null = null;
  /** Pieces of the moon coming down on the road (Shattered World only). */
  private moonfall: Moonfall | null = null;
  private meteorZone: Uint8Array | null = null;
  private meteorT = 4;
  private strayT = 12;
  /** Gravity (fraction of normal) along the track, sample by sample. */
  private gravBySample: Float32Array | null = null;
  private abilities!: Abilities;
  private rides!: RideWorms | RideLeviathans;
  private wrecker!: Wrecker;
  private readonly heads: WormHead[] = [];
  private rideMusic: (() => void) | null = null;
  private lastKeySel = -9;
  private shot: Shot | null = null;
  // driver select (this screen's first player)
  selecting = false;
  private selIndex = 0;
  private selPrev = 0;
  private selCool = 0;
  private showroom!: { root: THREE.Group; spot: THREE.Vector3; figures: HeroFigure[]; light: THREE.SpotLight; pedestal: THREE.Group; top: number };
  private showCars = new Map<number, Car>();
  private countT = 0;
  /** Seconds until the worm goes looking for a player on its own (leader only). */
  private wormHunger = 30;
  private lastCount = -1;
  private acc = 0;
  private lastSend = 0;
  /** GO on the shared clock (null: this screen times the race on its own). */
  private goAt: number | null = null;
  /** The official result, frozen when the host ends the race: the race clock then, who had finished (and when), how far everyone else got. */
  private endT = 0;
  private endFin = new Map<Car, number>();
  private endProg = new Map<Car, number>();
  private liveResT = 0;
  private lastRear = new Map<Car, [THREE.Vector3, THREE.Vector3]>();
  private wasAir = new Map<Car, number>();
  private startProgress = new Map<Car, number>();
  readonly isTouch = matchMedia('(pointer: coarse)').matches;
  /** Hooks the app layer (main.ts) uses to talk to phones. */
  /** `power` 0..1 sets controller rumble strength (phones just buzz). */
  onHaptic: (lp: LocalPlayer, ms: number | number[], power: number) => void = () => {};
  onPhase: (p: Phase) => void = () => {};
  /** A message for one player (also sent to their phone controller). */
  onToast: (lp: LocalPlayer, text: string, kind: 'good' | 'bad' | 'info') => void = () => {};
  onLobbyChange: () => void = () => {};

  constructor(canvas: HTMLCanvasElement, uiRoot: HTMLElement) {
    // canvas anti-aliasing only matters when there is no post-processing (low tier)
    const startLow = this.gfxPref === 'low' || (this.gfxPref === 'auto' && this.isTouch);
    const r = new THREE.WebGLRenderer({ canvas, antialias: startLow, powerPreference: 'high-performance' });
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = MAP.sky.exposure;
    r.autoClear = false;
    this.renderer = r;

    this.env = new Environment(r, this.scene, false);
    this.world = new World();
    const tu = this.world.material.userData.uniforms;
    tu.uTrackLen.value = this.world.track.length;
    tu.uSunDir.value = this.env.sunDir;
    this.scene.add(this.world.mesh, this.world.farMesh);
    this.decor = buildDecor(this.scene, this.world);
    this.colliders = this.decor.colliders;
    this.scene.add(this.tracks.mesh, this.fx.points);
    this.buildPickups();

    const LEV = MAP.creature === 'leviathan';
    this.worm = LEV ? new Leviathan(this.world, this.fx) : new Worm(this.world, this.fx);
    this.colossus = LEV ? new Leviathan(this.world, this.fx, true) : new Worm(this.world, this.fx, true);
    this.colossus.authority = false; // pure scenery, never broadcast
    this.scene.add(this.worm.model.root, this.worm.mound, this.colossus.model.root);
    this.worm.onHit = (c) => this.wormHit(c);
    this.worm.onBreach = (p) => this.wormBreach(p, false);
    this.colossus.onBreach = (p) => this.wormBreach(p, true);
    const smash: Smashable[] = [...this.decor.smashables];
    this.dune = MAP.id === 'shattered'
      ? buildShattered(this.scene, this.world, this.fx, this.colliders, smash, this.decor.startLights)
      : buildDune(this.scene, this.world, this.fx, this.colossus, this.colliders, smash);
    if (MAP.hazards?.portals.length) this.portals = new Portals(this.scene, this.world, this.fx, this.colliders, smash);
    this.buildGravity();
    if (MAP.hazards?.meteors.length || MAP.hazards?.meteorStray) {
      this.moonfall = new Moonfall(this.scene, this.world, this.fx);
      this.moonfall.onImpact = (p) => this.meteorImpact(p);
      const t = this.world.track;
      this.meteorZone = new Uint8Array(t.N);
      for (const z of MAP.hazards.meteors) {
        const a = t.cpToSample(z.a), n = (t.cpToSample(z.b) - a + t.N) % t.N;
        for (let j = 0; j <= n; j++) this.meteorZone[t.wrap(a + j)] = 1;
      }
    }
    this.tracks.setTint(MAP.tyreTint);
    this.rides = LEV ? new RideLeviathans(this.scene, this.world, this.fx) : new RideWorms(this.scene, this.world, this.fx);
    this.wrecker = new Wrecker(this.scene, this.world, this.fx);
    for (const m of smash) this.wrecker.add(m.c, m.show, m.tint);
    this.wrecker.adopt(this.colliders);
    this.wrecker.onSmash = (b, h) => this.onSmash(b.c.x, b.c.z, b.size, this.rideHeadCar[h]);
    this.trials = LEV ? new BeaconTrials(this.scene, this.world, this.fx) : new MakerTrials(this.scene, this.world, this.fx);
    this.trials.onThump = (car) => { if (this.lpOf(car)) { if (LEV) this.sfx.beacon(); else this.sfx.thump(); this.haptic(car, 25, 0.25); } };
    this.abilities = new Abilities({
      scene: this.scene, world: this.world, fx: this.fx,
      cars: () => this.cars,
      byId: (id) => this.carById.get(id),
      send: (m) => this.netSend(m),
      hit: (t, by, h, canReflect) => this.abilityHit(t, by, h, canReflect),
      sound: (kind, at) => this.abilitySound(kind, at),
      feedback: (car, text, kind) => { const lp = this.lpOf(car); if (lp) this.toast(lp, text, kind); },
    });
    this.worm.onGiveUp = (c) => this.wormGaveUp(c);
    this.worm.onEvent = (e) => this.netSend({ t: 'worm', ev: e });

    const savedHero = HEROES.findIndex((h) => h.id === localStorage.getItem('dunesday-hero'));
    const free = HEROES.map((_, i) => i).filter((i) => this.owns(i));
    this.selIndex = savedHero >= 0 && this.owns(savedHero) ? savedHero : free[Math.floor(Math.random() * free.length)];
    try { localStorage.setItem('dunesday-hero', HEROES[this.selIndex].id); } catch { /* private mode */ } // the same driver after a reload
    this.showroom = this.buildShowroom();
    this.hud = new Hud(uiRoot, HEROES);
    this.hud.setTrack(this.world.track, this.world.rockZones);
    this.refreshDriverChip();
    this.input.bindTouch(this.hud.touchRoot);
    this.input.autoGas = this.isTouch;
    this.input.onAction((a, src) => this.action(a, src));
    this.hud.goButton.addEventListener('click', () => { this.unlockAudio(); this.mobileFullscreen(); this.action('start', { type: 'local' }); });
    this.hud.againButton.addEventListener('click', () => { this.unlockAudio(); this.action('start', { type: 'local' }); });
    this.hud.changeButton.addEventListener('click', () => { this.unlockAudio(); this.openSelect(); });
    this.hud.driverButton.addEventListener('click', () => { this.unlockAudio(); this.openSelect(); });
    this.hud.onMapButton(() => { this.unlockAudio(); this.openMapPicker(); });
    this.hud.setMap(MAP.name, true);
    if (MAP.words.brand) this.hud.setBrand(MAP.words.brand[0], MAP.words.brand[1]);
    this.hud.onPick = (i) => { this.unlockAudio(); this.select(i); };
    this.hud.onConfirm = () => {
      this.unlockAudio();
      if (this.owns(this.selIndex)) this.closeSelect(true);
      else this.onBuyHero(this.selIndex);
    };
    this.hud.onBack = () => this.closeSelect(false);
    this.hud.onTry = () => { this.unlockAudio(); this.startTrial(this.selIndex); };
    this.hud.onAbility = (m) => (m === 'thump' ? this.plantThumper(this.locals[0]) : this.useAbility(this.locals[0], m));
    addEventListener('keydown', (e) => {
      if (!this.selecting || e.repeat) return;
      if (['ArrowLeft', 'KeyA', 'ArrowRight', 'KeyD'].includes(e.code)) this.lastKeySel = this.time;
      if (e.code === 'ArrowLeft' || e.code === 'KeyA') this.select(this.selIndex - 1);
      if (e.code === 'ArrowRight' || e.code === 'KeyD') this.select(this.selIndex + 1);
      if (e.code === 'ArrowUp' || e.code === 'KeyW') this.select(this.selIndex - this.hud.selectColumns);
      if (e.code === 'ArrowDown' || e.code === 'KeyS') this.select(this.selIndex + this.hud.selectColumns);
      if (e.code === 'Escape') this.closeSelect(false);
    });
    this.hud.muteButton.classList.toggle('off', this.sfx.muted || this.sfx.mix.master === 0);
    this.hud.muteButton.addEventListener('click', (e) => {
      e.stopPropagation();
      this.unlockAudio();
      // the sound panel: master, music, engine, effects + mute
      this.hud.toggleAudioPanel(this.sfx.mix, this.sfx.muted, {
        change: (k, v) => { this.sfx.setMix(k, v); this.hud.muteButton.classList.toggle('off', this.sfx.muted || this.sfx.mix.master === 0); },
        mute: (m) => { this.sfx.setMuted(m); this.hud.muteButton.classList.toggle('off', m || this.sfx.mix.master === 0); },
      });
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
    // the Maker Trial: once the worm rears, one tap or click anywhere on this screen hooks it
    addEventListener('pointerdown', () => {
      const lp = this.locals[0];
      if (lp?.car && lp.source.type !== 'pad' && this.trialState.has(lp.car)) this.hookAttempt(lp.car);
    });
    addEventListener('keydown', () => this.unlockAudio(), { once: true });

    // the terrain and the merged rock scenery as tiles, so what's off screen (or outside the shadow) is skipped
    chunkStatic(this.scene, { cell: 120, minTris: 12000, minRadius: 100 });

    this.autoTier = detectTier(r);
    this.setGfx(this.gfxPref, false);
    this.hud.gfxButton.addEventListener('click', () => {
      this.setGfx(PREFS[(PREFS.indexOf(this.gfxPref) + 1) % PREFS.length]);
    });

    this.refreshLocalPlayers();
    this.buildPreview();
    addEventListener('resize', () => this.resize());
    this.resize();
    // browsers keep sound off until the first click/tap: say so instead of being silent
    setTimeout(() => { if (!this.isTouch && this.sfx.ctx?.state !== 'running') this.hud.soundHint(true); }, 1500);
    // portraits for the driver cards (rendered from the real 3D heroes)
    setTimeout(() => this.renderPortraits(), 60);
  }

  /** Choose a graphics setting (`auto` uses the detected tier). Applies live. */
  setGfx(pref: GfxPref, save = true) {
    this.gfxPref = pref;
    if (save) savePref(pref);
    this.applyTier(pref === 'auto' ? this.autoTier : pref);
  }

  /** Render resolution range for this tier on this device. */
  private ratioRange(tier: Tier): [number, number] {
    const spec = TIERS[tier];
    const r: [number, number] = this.isTouch ? [...spec.touchRatio] : [spec.maxRatio, spec.minRatio];
    if (this.lite) { r[0] = Math.min(r[0], 0.85); r[1] = 0.5; } // the floor for weak machines
    return r;
  }

  /**
   * Below "low": a weak laptop (4 GB, old integrated graphics) still under 30 fps at the low tier.
   * Smaller, rarer shadows, fewer particles, lower resolution — the race stays smooth, it just looks plainer.
   */
  private lite = false;
  private applyLite() {
    this.lite = true;
    this.env.setShadows(512, 45, 1);
    this.fx.density = 0.25;
    if (this.wrecker) this.wrecker.density = 0.25;
    this.ratio = Math.min(this.ratio, 0.75);
    this.fpsSettle = 3;
    this.slowWindows = 0;
    this.resize();
    this.hud.setGfx('AUTO · LITE');
  }

  private applyTier(tier: Tier) {
    const spec = TIERS[tier];
    this.tier = tier;
    if (this.gfxPref !== 'auto') this.lite = false; // a chosen tier is exactly that tier
    this.dune?.setLowDetail(tier === 'low');
    this.decor.setDetail(tier === 'high');
    // phones: a lighter terrain shader (ripples and lumps only close up)
    const tm = this.world.material;
    const lowq = tier === 'low';
    if (!!tm.defines?.LOWQ !== lowq) {
      tm.defines = { ...(tm.defines ?? {}) };
      if (lowq) tm.defines.LOWQ = ''; else delete tm.defines.LOWQ;
      tm.needsUpdate = true;
    }
    this.ratio = this.ratioRange(tier)[0];
    this.env.setShadows(spec.shadow, spec.shadowExt, spec.shadowRadius);
    this.fx.density = spec.particles;
    this.fx.setPhoneDust(this.isTouch);
    if (this.wrecker) this.wrecker.density = spec.particles;
    const want = spec.post;
    const have = this.post?.opts;
    if (!want) { this.post?.dispose(); this.post = null; }
    else if (!have || have.samples !== want.samples || have.bloomScale !== want.bloomScale) {
      this.post?.dispose();
      this.post = new Post(this.renderer, this.scene, new THREE.PerspectiveCamera(), want);
    }
    this.fpsSettle = 3;
    this.slowWindows = 0;
    this.resize();
    this.hud.setGfx(this.gfxPref === 'auto' ? `AUTO · ${tier.toUpperCase()}` : tier.toUpperCase());
  }

  /** Auto mode: nudge render resolution to hold ~60 fps; drop a tier if even the lowest resolution can't. */
  private adaptQuality(dtRaw: number) {
    if (this.gfxPref !== 'auto' || document.hidden || this.selecting) return;
    if (this.fpsSettle > 0) { this.fpsSettle -= dtRaw; this.fpsT = 0; this.fpsN = 0; return; }
    this.fpsT += dtRaw;
    this.fpsN++;
    if (this.fpsT < 2) return;
    const fps = this.fpsN / this.fpsT;
    this.fpsT = 0;
    this.fpsN = 0;
    const [maxRatio, minRatio] = this.ratioRange(this.tier);
    if (fps < 45 && this.ratio > minRatio + 0.01) {
      this.ratio = Math.max(minRatio, this.ratio - (fps < 30 ? 0.2 : 0.1));
      this.resize();
    } else if (fps > 57 && this.ratio < maxRatio - 0.01) {
      this.ratio = Math.min(maxRatio, this.ratio + 0.05);
      this.resize();
    } else if (fps < 30 && this.tier !== 'low') {
      if (++this.slowWindows >= 2) { this.autoTier = lowerTier(this.tier); this.applyTier(this.autoTier); }
      return;
    } else if (fps < 30 && !this.lite) {
      if (++this.slowWindows >= 2) this.applyLite();
      return;
    }
    this.slowWindows = 0;
  }

  get player(): Car { return this.locals[0]?.car ?? this.cars[0]; }
  get myId() { return this.session?.open ? this.session.id : 0; }
  get isLeader() { return this.session ? this.session.isLeader : true; }
  get multiDisplay() { return !!this.session?.open && this.session.displays.filter((d) => d.online).length > 1; }
  /** A matchmade ranked 1v1: one player per screen, no bots; starts after both accept and pick drivers. */
  get ranked() { return !!this.session?.open && this.session.mode === 'ranked'; }
  /** Host's choice for party games: fill the grid with AI drivers, or race people only. */
  botSetting: BotLevel | 'off' = readBotSetting();
  get bots() { return this.botSetting !== 'off'; }
  get botLevel(): BotLevel { return this.practiceBot ? 'hard' : this.botSetting === 'off' ? 'normal' : this.botSetting; }
  /** Nobody to play in ranked: a 1v1 against one HARD bot, unrated. Lasts until back in the lobby. */
  practiceBot = false;
  /** What the host chose (shown, not editable, on the other screens). */
  leaderBots: BotLevel | 'off' = 'normal';
  get botsShown(): BotLevel | 'off' { return this.isLeader ? this.botSetting : this.leaderBots; }
  /** OFF → EASY → NORMAL → HARD → OFF */
  cycleBots() {
    const order: (BotLevel | 'off')[] = ['off', 'easy', 'normal', 'hard'];
    this.setBots(order[(order.indexOf(this.botSetting) + 1) % order.length]);
  }
  setBots(v: BotLevel | 'off') {
    this.botSetting = v;
    this.announceRoster();
    try { localStorage.setItem('dunesday-bots', v); } catch { /* private mode */ }
    this.buildPreview();
    this.onLobbyChange();
  }
  /** A race this screen's account holder took part in just ended (main.ts logs it on their profile). */
  onRaceEnd: (r: { raceKey: string; map: string; hero: string; place: number; field: number; humans: number; timeMs: number | null; laps: number; score: number; ranked: boolean; room: string }) => void = () => {};
  /**
   * Ranked: the matchmaker (main.ts) says the driver pick is over. The host starts the race once both screens
   * are here; the other screen is carried in by the host's start.
   */
  startRankedRace() {
    if (!this.ranked || this.phase !== 'lobby' || !this.isLeader) return;
    const both = (this.session?.displays.filter((d) => d.online).length ?? 0) >= 2;
    if (both) this.startRace();
  }

  private unlockAudio() {
    this.sfx.unlock();
    this.hud.soundHint(false);
  }

  // -------------------------------------------------------------------------
  // Setup
  // -------------------------------------------------------------------------

  /** Pickups. Placement is seeded so every screen in a session has them in the same spots. */
  private buildPickups() {
    const t = this.world.track, rng = mulberry32(99);
    const items: { pos: THREE.Vector3; respawn: number; spin: number }[] = [];
    const place = (i: number, lat: number) => {
      const p = t.pointAt(i, lat);
      p.y = this.world.height(p.x, p.z) + 1.3;
      items.push({ pos: p, respawn: 0, spin: rng() * 6 });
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

    WATER_AT.forEach((c, k) => {
      const i = t.cpToSample(c);
      const p = t.pointAt(i, (k % 2 ? 0.45 : -0.45) * t.halfW[i]);
      p.y = this.world.height(p.x, p.z) + 1.3;
      const g = waterCacheMesh();
      g.position.copy(p);
      this.scene.add(g);
      this.waterCaches.push({ mesh: g, pos: p, respawn: 0 });
    });
  }

  private buildShowroom() {
    const t = this.world.track;
    const i = t.cpToSample(0.75);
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
    light.visible = false;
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
    // an ornithopter parked behind the pedestal (Arrakis)
    const ca = Math.atan2(this.env.sunDir.z, this.env.sunDir.x) + 0.55;
    const th = this.dune.showroomThopter?.root;
    if (th) th.position.set(spot.x - Math.cos(ca) * 15 + Math.sin(ca) * 11, spot.y - 0.2, spot.z - Math.sin(ca) * 15 - Math.cos(ca) * 11);
    if (th) { th.rotation.y = -ca + 2.4; th.scale.setScalar(1.15); }
    return { root, spot, figures, light, pedestal, top: 0.9 };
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
  // Driver select (this screen's first player)
  // -------------------------------------------------------------------------

  // -------------------------------------------------------------------------
  // Driver ownership: starter drivers are free; the rest are unlocked once per account
  // (src/shared/catalog.ts). Everyone racing on this screen uses this screen's account.
  // -------------------------------------------------------------------------

  private unlocked = new Set<string>();
  signedIn = false;
  /** Locked driver's UNLOCK button (main.ts opens sign-in or checkout). */
  onBuyHero: (heroIdx: number) => void = () => {};

  owns(i: number) { const h = HEROES[i]; return !!h && (isFree(h.id) || this.unlocked.has(h.id) || this.onTrial(h.id)); }

  // ---- free trials: one race with each locked driver, per device (never in ranked: rating needs the real thing)
  private freeTrials: Record<string, 'armed' | 'racing' | 'used'> = loadTrials();
  private saveTrials() { try { localStorage.setItem(TRIALS_KEY, JSON.stringify(this.freeTrials)); } catch { /* private mode */ } }
  /** This driver is on a free trial right now (picked, or in the race it's for). */
  private onTrial(id: string) { const t = this.freeTrials[id]; return !this.ranked && (t === 'armed' || t === 'racing'); }
  private freeTrialState(id: string): 'available' | 'used' | 'ranked' { return this.freeTrials[id] === 'used' ? 'used' : this.ranked ? 'ranked' : 'available'; }
  /** TRY FREE: arm the trial and lock the driver in for the next race. */
  private startTrial(i: number) {
    const h = HEROES[i];
    if (!h || this.owns(i) || this.freeTrialState(h.id) !== 'available') return;
    // one trial armed at a time: switching to another gives the first one back
    for (const [k, v] of Object.entries(this.freeTrials)) if (v === 'armed') delete this.freeTrials[k];
    this.freeTrials[h.id] = 'armed';
    this.saveTrials();
    this.setUnlocks([...this.unlocked], this.signedIn);
    this.select(i, true);
    this.closeSelect(true);
    this.hud.toast(`${h.name}: free trial — one race`, 'good');
  }
  /** Race started: armed trials being driven are now spent (quitting doesn't give them back). */
  private trialsOnStart() {
    const driving = new Set(this.locals.map((l) => HEROES[l.hero]?.id));
    let changed = false;
    for (const [k, v] of Object.entries(this.freeTrials)) if (v === 'armed' && driving.has(k)) { this.freeTrials[k] = 'racing'; changed = true; }
    if (changed) this.saveTrials();
  }
  /** Race over: trials end, drivers go back to locked (with a nudge to unlock). */
  private trialsOnEnd() {
    const ended = Object.entries(this.freeTrials).filter(([, v]) => v === 'racing').map(([k]) => k);
    if (!ended.length) return;
    for (const k of ended) this.freeTrials[k] = 'used';
    this.saveTrials();
    this.setUnlocks([...this.unlocked], this.signedIn); // locked again: move off it
    const h = HEROES.find((x) => x.id === ended[0]);
    if (h) window.setTimeout(() => this.hud.toast(`Free trial over — unlock ${h.name} for ${formatPrice(priceOf(h.id))}`, 'info'), 2500);
  }

  /** The account changed (sign in / out / a purchase): re-lock, and move anyone off a driver they lost. */
  setUnlocks(ids: string[], signedIn: boolean) {
    this.unlocked = new Set(ids);
    this.signedIn = signedIn;
    this.hud.setLocks(HEROES.map((h, i) => (this.owns(i) ? null : { tier: tierOf(h.id), price: priceOf(h.id) })));
    if (!this.selecting && !this.owns(this.selIndex)) this.selIndex = this.nextOwned(this.selIndex, 1);
    if (this.phase === 'lobby' || this.phase === 'results') {
      for (const lp of this.locals) if (!this.owns(lp.hero)) lp.hero = this.heroFor(lp.slot);
      this.announceRoster();
    }
    if (this.selecting) this.select(this.selIndex, true);
    this.refreshDriverChip();
  }

  /** The nearest owned driver from i, stepping by dir (i itself if owned). */
  private nextOwned(i: number, dir: 1 | -1) {
    const n = HEROES.length;
    for (let k = 0; k < n; k++) {
      const j = (((i + k * dir) % n) + n) % n;
      if (this.owns(j)) return j;
    }
    return 0;
  }

  /** A driver was just bought: select it and lock it in. */
  heroBought(heroId: string) {
    const i = HEROES.findIndex((h) => h.id === heroId);
    if (i < 0) return;
    this.unlocked.add(heroId);
    this.setUnlocks([...this.unlocked], this.signedIn);
    if (this.selecting) { this.select(i, true); this.closeSelect(true); }
  }

  openSelect() {
    if (this.phase !== 'lobby' && this.phase !== 'results') return;
    this.selecting = true;
    this.selPrev = this.selIndex;
    this.hud.showMenu(false);
    this.hud.hideResults();
    this.hud.showHud(false);
    this.hud.showTouch(false);
    this.hud.showSelect(true);
    this.showroom.light.intensity = 45;
    this.showroom.light.visible = true;
    this.select(this.selIndex, true);
    this.locals[0]?.cam.snap();
  }

  /** Leave the showroom. `keep` = lock in the highlighted driver. */
  closeSelect(keep: boolean) {
    if (!this.selecting) return;
    this.selecting = false;
    keep = keep && this.owns(this.selIndex); // a locked driver can be looked at, not raced
    if (!keep) this.selIndex = this.owns(this.selPrev) ? this.selPrev : this.nextOwned(this.selPrev, 1);
    this.hud.showSelect(false);
    this.showroom.light.intensity = 0;
    this.showroom.light.visible = false; // a hidden light costs nothing; an unlit one still does on every pixel
    for (const f of this.showroom.figures) f.root.visible = false;
    for (const c of this.showCars.values()) c.model.root.visible = false;
    if (keep) {
      localStorage.setItem('dunesday-hero', HEROES[this.selIndex].id);
      this.locals.forEach((lp) => { if (!lp.heroPicked) lp.hero = this.heroFor(lp.slot); });
      this.announceRoster();
    }
    this.locals[0]?.cam.snap();
    if (this.phase === 'lobby') { this.hud.showMenu(true); this.buildPreview(); }
    else if (this.phase === 'results') this.showResults(this.resultsFinal);
    this.refreshDriverChip();
  }

  private select(i: number, silent = false) {
    const n = HEROES.length;
    i = ((i % n) + n) % n;
    if (i !== this.selIndex && !silent) this.sfx.spice();
    this.selIndex = i;
    const id = HEROES[i].id;
    this.hud.setSelected(i, this.owns(i) ? null : { tier: tierOf(id), price: priceOf(id), signedIn: this.signedIn, trial: this.freeTrialState(id) }, this.onTrial(id) && !this.unlocked.has(id) && !isFree(id));
    const sr = this.showroom;
    for (const c of this.showCars.values()) c.model.root.visible = false;
    const car = this.showCar(i);
    car.model.root.visible = true;
    car.pos.set(sr.spot.x, sr.spot.y + 0.9, sr.spot.z);
    car.vel.set(0, 0, 0);
    car.up.set(0, 1, 0);
    car.grounded = false;
    sr.figures.forEach((f, k) => (f.root.visible = k === i));
  }

  /** The car on the showroom pedestal (built the first time each hero is looked at). */
  private showCar(i: number) {
    let c = this.showCars.get(i);
    if (!c) {
      c = new Car(`show:${i}`, HEROES[i], false, true);
      c.tag.visible = false;
      this.scene.add(c.model.root);
      this.showCars.set(i, c);
    }
    return c;
  }

  private showroomFrame(dt: number) {
    const sr = this.showroom;
    const car = this.showCar(this.selIndex);
    const spin = this.time * 0.35;
    car.yaw = spin;
    car.pos.set(sr.spot.x, sr.spot.y + 0.9, sr.spot.z);
    car.syncModel(dt);
    car.model.root.position.y = sr.spot.y + 0.9;
    sr.pedestal.rotation.y = spin;
    // the hero poses in front of the car, toward the camera
    const fig = sr.figures[this.selIndex];
    const a = Math.atan2(this.env.sunDir.z, this.env.sunDir.x) + 0.55;
    fig.root.position.set(Math.cos(a) * 3.6 + Math.sin(a) * 2.3, sr.top, Math.sin(a) * 3.6 - Math.cos(a) * 2.3);
  }

  /** Showroom camera: stand on the sun side so the car is front-lit. */
  private showroomCamera(cam: ChaseCam, dt: number) {
    const sr = this.showroom;
    const a = Math.atan2(this.env.sunDir.z, this.env.sunDir.x) + 0.55 + Math.sin(this.time * 0.15) * 0.3;
    const desired = new THREE.Vector3(sr.spot.x + Math.cos(a) * 14, sr.spot.y + 3.6, sr.spot.z + Math.sin(a) * 14);
    // aim left of centre so the car + hero sit right of the info panel
    const wide = innerWidth > innerHeight ? 2.4 : 0.6;
    const look = new THREE.Vector3(sr.spot.x - Math.sin(a) * wide, sr.spot.y + 2.0, sr.spot.z + Math.cos(a) * wide);
    const fig = sr.figures[this.selIndex];
    fig.root.lookAt(new THREE.Vector3(desired.x, fig.root.getWorldPosition(new THREE.Vector3()).y, desired.z));
    fig.root.rotation.x = 0; fig.root.rotation.z = 0;
    cam.danger = 0;
    cam.aim(dt, desired, look, 3, this.world, 38);
  }

  /** Phone tilt / touch, gamepad and held keys scroll the driver grid. */
  private selectInput(dt: number) {
    if (!this.selecting) return;
    this.selCool -= dt;
    // a key press already stepped the grid in the keydown handler; don't step again for the held key
    if (this.time - this.lastKeySel < 0.6) return;
    const s = this.input.read({ type: 'local' }).steer;
    if (Math.abs(s) > 0.55 && this.selCool <= 0) {
      this.select(this.selIndex + Math.sign(s));
      this.selCool = 0.35;
    }
    if (Math.abs(s) < 0.3) this.selCool = Math.min(this.selCool, 0);
  }

  /** Hero for a player on this screen: the first player's pick, extra phones get different ones. */
  private heroFor(slot: number) { return this.nextOwned((this.selIndex + slot * 3) % HEROES.length, 1); }

  private refreshDriverChip() {
    const h = HEROES[this.selIndex];
    this.hud.setDriver(h.name, h.ui.b);
  }

  // -------------------------------------------------------------------------
  // Players, roster & session
  // -------------------------------------------------------------------------

  /** Decide who plays on this screen: one player per attached phone controller, else one local player. */
  refreshLocalPlayers() {
    if (this.phase !== 'lobby' && this.phase !== 'results') { this.rebindPads(); return; } // keep players fixed mid-race
    const pads = this.session?.open ? this.session.padsOf(this.session.id).slice(0, MAX_LOCAL) : [];
    // ranked: one player per screen — a phone may steer it, but it's still the screen's (account's) one car
    if (this.ranked) pads.length = Math.min(pads.length, 1);
    const want: { source: InputSource; name: string }[] = pads.length
      ? pads.map((p, k) => ({ source: { type: 'pad', id: p.id } as InputSource, name: this.ranked ? this.localName() : p.name || `Phone ${k + 1}` }))
      : [{ source: { type: 'local' }, name: this.localName() }];
    const same = want.length === this.locals.length && want.every((w, i) => {
      const l = this.locals[i];
      return l.name === w.name && JSON.stringify(l.source) === JSON.stringify(w.source);
    });
    if (same) return;
    this.locals.length = 0;
    want.forEach((w, slot) => this.locals.push({
      slot, source: w.source, name: w.name, hero: this.heroFor(slot), lastSection: -2, car: null, cam: new ChaseCam(), vp: { x: 0, y: 0, w: 1, h: 1 },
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
    return this.locals.map((l) => ({ slot: l.slot, name: l.name, hero: l.hero, device: l.source.type === 'pad' ? 'phone pad' : this.isTouch ? 'phone' : 'screen' }));
  }

  announceRoster() {
    this.rosters.set(this.myId, this.myRoster());
    this.netSend({ t: 'roster', players: this.myRoster(), map: MAP.id, bots: this.bots, botLevel: this.botSetting });
    this.hud.setMap(MAP.name, this.isLeader);
    this.onLobbyChange();
  }

  // -------------------------------------------------------------------------
  // Maps: the host picks; every screen in the session follows (each map builds once, so a move reloads)
  // -------------------------------------------------------------------------

  /** The host's map, as last heard from the host. */
  private leaderMap: MapId | null = null;
  private travelling = false;

  private openMapPicker() {
    const FACTS: Record<string, string[]> = {
      arrakis: ['Drive fast on open sand and the worm comes for you', 'Rock is safe ground · spice blows give boost', 'Fill your ride meter, call the worm, ride it'],
      shattered: ['The Leviathan hunts fast cars in the open', 'Low gravity · dodge the falling moon', 'Hidden portals jump you ahead with a boost'],
    };
    const maps = MAP_ORDER.map((id) => ({ id, name: MAPS[id].name, tag: MAPS[id].tag, facts: FACTS[id] ?? [] }));
    this.hud.pickMap(maps, MAP.id, this.isLeader, (id) => {
      if (!this.isLeader) return;
      this.netSend({ t: 'map', id });
      this.travel(id as MapId);
    });
  }

  /** Save the choice and reload into it (the session keeps this screen's seat across the reload). */
  private travel(id: MapId) {
    if (this.travelling || !(id in MAPS) || id === MAP.id) return;
    this.travelling = true;
    saveMap(id);
    this.session?.holdSeat(); // a planned reload: stay host, keep the phones
    this.hud.travel(MAPS[id].name);
    const u = new URL(location.href);
    u.searchParams.delete('map');
    setTimeout(() => location.replace(u.toString()), 250);
  }

  /** Followers: move to the host's map when it differs (only between races). */
  private followLeaderMap() {
    if (this.isLeader || !this.leaderMap || this.leaderMap === MAP.id || this.travelling) return;
    if (this.phase !== 'lobby' && this.phase !== 'results') return;
    this.travel(this.leaderMap);
  }

  /** Everyone in the session who will race (for the lobby list and the grid). */
  lobbyPlayers(): (LobbyPlayer & { owner: number; slot: number; heroIdx: number })[] {
    const out: (LobbyPlayer & { owner: number; slot: number; heroIdx: number })[] = [];
    const displays = this.session?.open ? this.session.displays.filter((d) => d.online).map((d) => d.id) : [this.myId];
    if (!displays.includes(this.myId)) displays.unshift(this.myId);
    displays.sort((a, b) => a - b);
    for (const id of displays) {
      const list = id === this.myId ? this.myRoster() : this.rosters.get(id) ?? [];
      for (const e of list) {
        const h = HEROES[e.hero] ?? HEROES[0];
        const ping = !this.session?.open || e.device === 'phone pad' ? null : id === this.myId ? this.session.ping : this.peerPing.get(id) ?? null;
        out.push({ name: e.name, color: h.ui.a, hero: h.name, device: e.device, mine: id === this.myId, host: id === (this.session?.leader ?? this.myId), owner: id, slot: e.slot, heroIdx: HEROES.indexOf(h), ping });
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
    this.askToRejoin();
  }

  onSessionMessage(from: number, m: any) {
    switch (m?.t) {
      case 'roster':
        this.rosters.set(from, m.players);
        if (from === this.session?.leader && typeof m.map === 'string' && m.map in MAPS) this.leaderMap = m.map;
        if (from === this.session?.leader) {
          if (m.botLevel === 'off' || m.botLevel === 'easy' || m.botLevel === 'normal' || m.botLevel === 'hard') this.leaderBots = m.botLevel;
          else if (typeof m.bots === 'boolean') this.leaderBots = m.bots ? 'normal' : 'off'; // older build
        }
        this.onLobbyChange();
        break;
      case 'map':
        if (from === this.session?.leader && typeof m.id === 'string' && m.id in MAPS) this.leaderMap = m.id;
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
      case 'meteor':
        if (!this.isLeader) this.addMeteor(m.x as number, m.z as number, m.d as number);
        break;
      case 'portal': {
        const car = this.carById.get(m.id as string);
        if (car && !car.local) this.portalFx(car, m.k as number);
        break;
      }
      case 'worm':
        if (!this.isLeader) this.worm.apply(m.ev as WormEvent, (id) => this.carById.get(id));
        if (m.ev.e === 'hunt') {
          const car = this.carById.get(m.ev.id);
          if (car?.local) car.heat = 45;
          this.markHunted(car);
        }
        break;
      case 'ab': this.abilities.apply(m as AbilityEvent); break;
      case 'abfx': this.abilities.onFx(m); break;
      case 'abhit': this.abilities.onRemoteHit(m); break;
      case 'abnote': {
        const by = this.carById.get(m.by), lp = by && this.lpOf(by);
        if (lp && by) { this.toast(lp, `HIT! ${String(m.name).toUpperCase()}`, 'good'); by.score += 60; }
        break;
      }
      case 'ride': {
        const car = this.carById.get(m.id);
        if (car && !car.local) this.onRideStart(car);
        break;
      }
      case 'trial': {
        const car = this.carById.get(m.id);
        if (car && !car.local) { if (m.st === 'begin') this.trials.begin(car); else this.trials.end(car, !!m.ok); }
        break;
      }
      case 'ko': {
        const car = this.carById.get(m.id);
        if (car) this.onKnockout(car, (m.by && this.carById.get(m.by)) || null, m.cause === 'worm' || m.cause === 'fall' ? m.cause : 'ram');
        break;
      }
      case 'end':
        if (from === this.session?.leader) this.applyEnd(m);
        break;
      case 'req-start':
        if (this.isLeader) this.startRace();
        break;
      case 'phase':
        if (from === this.session?.leader && typeof m.phase === 'string') this.leaderPhase = m.phase;
        // the leader said GO: don't keep counting on a slower screen
        if (m.phase === 'race' && this.phase === 'countdown' && from === this.session?.leader) this.countT = Math.min(this.countT, 0.6);
        if (m.phase === 'race' && this.phase === 'lobby' && from === this.session?.leader) this.askToRejoin(true);
        break;
      case 'png':
        if (typeof m.ms === 'number' && m.ms >= 0 && m.ms < 10000) this.peerPing.set(from, Math.round(m.ms));
        break;
      case 'sync?':
        // a screen that dropped out (network, reload, phone app switch) wants back into this race
        if ((this.phase === 'race' || this.phase === 'countdown') && (this.isLeader || from === this.session?.leader)) this.sendSync(from);
        break;
      case 'sync':
        this.applySync(m);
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
    const aiCount = this.ranked ? 0 : this.practiceBot ? 1 : !this.bots ? 0 : Math.max(0, MIN_FIELD - humans.length);
    // AI drive the heroes nobody picked (shuffled), and start at the front: overtaking is the fun part
    const taken = new Set(humans.map((h) => h.heroIdx));
    const free = HEROES.map((_, i) => i).filter((i) => !taken.has(i)).sort(() => Math.random() - 0.5);
    for (let k = 0; k < aiCount; k++) {
      const hero = free.length ? free[k % free.length] : Math.floor(Math.random() * HEROES.length);
      cars.push({ id: `ai:${k}`, owner: this.myId, slot: k, name: HEROES[hero].name, ai: true, hero });
    }
    for (const h of humans) cars.push({ id: `${h.owner}:${h.slot}`, owner: h.owner, slot: h.slot, name: h.name, ai: false, hero: h.heroIdx });
    return { laps: LAPS, cars, seed: Math.floor(Math.random() * 1e9) };
  }

  /** Cars on the grid for the lobby backdrop (not networked). */
  private buildPreview() {
    if (this.phase !== 'lobby') return;
    this.applySpec(this.composeSpec());
    // attract mode: everyone races around (driven by AI, local to this screen only) while the camera cuts between shots
    const rng = mulberry32(7);
    for (const c of this.cars) {
      c.local = true;
      c.miniBoost = 0.6;
      if (!this.ai.has(c)) this.ai.set(c, { lane: (rng() - 0.5) * 8, phase: rng() * 10, skill: 0.9 + rng() * 0.08, boostT: 0, padLover: rng() < 0.6 });
    }
    this.shot = null;
  }

  private applySpec(spec: RaceSpec) {
    this.spec = spec;
    for (const c of this.cars) {
      this.scene.remove(c.model.root);
      c.model.root.traverse((o) => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).geometry.dispose(); });
      c.tag.material.map?.dispose();
      c.tag.material.dispose();
    }
    this.cars = [];
    this.carById.clear();
    this.ai.clear();
    this.startProgress.clear();
    const rng = mulberry32(spec.seed);
    for (const sc of spec.cars) {
      const local = sc.ai ? this.isLeader : sc.owner === this.myId;
      const car = new Car(sc.id, HEROES[sc.hero] ?? HEROES[0], !sc.ai, local, sc.name);
      this.cars.push(car);
      this.carById.set(car.id, car);
      this.scene.add(car.model.root);
      if (sc.ai) {
        // the field spreads across the level's range, and the last bot on the grid is always its sharpest
        const L = BOT_LEVELS[this.botLevel], k = sc.slot, n = spec.cars.filter((c) => c.ai).length;
        const spread = n > 1 ? k / (n - 1) : 1;
        const skill = L.skill[0] + (L.skill[1] - L.skill[0]) * Math.min(1, spread * 0.8 + rng() * 0.2);
        this.ai.set(car, { lane: (rng() - 0.5) * 8, phase: rng() * 10, skill, boostT: 0, padLover: rng() < 0.6, level: this.botLevel });
      }
    }
    for (const lp of this.locals) {
      lp.car = this.carById.get(`${this.myId}:${lp.slot}`) ?? null;
      lp.cam.snap();
      lp.hunted = false; lp.wasHit = false; lp.breachDist = 999; lp.wrongWayT = 0; lp.edgeWarned = false;
    }
    this.gridCars();
    this.layoutViewports();
    const mine = new Set(this.locals.map((l) => l.car));
    this.hud.setRacers(this.cars.map((c) => ({ name: c.style.name, color: c.hero.ui.b, player: mine.has(c) })));
  }

  private gridCars() {
    const t = this.world.track;
    this.cars.forEach((car, slot) => {
      const row = Math.floor(slot / 2), col = slot % 2;
      const i = t.wrap(-6 - row * 7);
      const p = t.pointAt(i, col ? 4.5 : -4.5);
      car.place(p, t.yawAt(i), this.world);
      car.lap = 0;
      car.idx = i;
      car.lastGoodIdx = i;
      car.sector = Math.floor((i / t.N) * SECTORS);
      car.nextSector = 0;
      car.progress = i / t.N;
      car.finished = false;
      car.finishTime = 0;
      car.spice = 35;
      car.heat = 0;
      car.score = 0;
      car.miniBoost = 0;
      car.wormImmune = 0;
      car.resetCooldown = 0;
      car.stuckT = 0;
      car.edgeT = 0;
      car.offTrackTime = 0;
      car.net = null;
      this.lastRear.delete(car);
      this.startProgress.set(car, car.progress - car.lap);
    });
    for (const it of this.spice.items) it.respawn = 0;
    for (const w of this.waterCaches) { w.respawn = 0; w.mesh.visible = true; }
    for (const c of this.cars) { c.honour = 0; c.lastAir = 0; }
    this.trials.clear();
    this.moonfall?.clear();
    this.meteorT = 4;
    this.strayT = 10 + Math.random() * 6;
    this.trialState.clear();
    this.gauntlet.clear();
    this.chasmScore.clear();
    for (const c of this.cars) c.ab.charge = START_CHARGE;
    this.abilities.clear();
    this.rides.clear();
    this.wrecker.reset();
    this.rideMusic?.();
    this.rideMusic = null;
    this.padCool.clear();
    this.geyserHit.clear();
    this.tracks.clear();
  }

  // -------------------------------------------------------------------------
  // Flow
  // -------------------------------------------------------------------------

  private lpFor(src: InputSource) {
    return this.locals.find((l) => JSON.stringify(l.source) === JSON.stringify(src)) ?? (src.type === 'local' ? this.locals[0] : undefined);
  }

  action(a: Action, src: InputSource) {
    if ((a === 'heroNext' || a === 'heroPrev') && (this.phase === 'lobby' || this.phase === 'results')) {
      // a phone picks its own driver
      const lp = this.lpFor(src);
      if (!lp) return;
      const dir = a === 'heroNext' ? 1 : -1;
      lp.hero = this.nextOwned(lp.hero + dir, dir); // phones cycle through the drivers this screen owns
      lp.heroPicked = true;
      this.announceRoster();
      this.onLobbyChange();
      return;
    }
    if (a === 'start') {
      if (this.ranked && !this.paused) return; // ranked races start from the matchmaker, never a key or button
      if (this.paused) { this.paused = false; this.hud.countdown(''); return; }
      if (this.session?.joining) { this.hud.toast('Joining the session…', 'info'); return; }
      if (this.phase === 'lobby' || (this.phase === 'results' && this.resultsFinal)) {
        if (this.isLeader) this.startRace();
        else this.session?.send({ t: 'req-start' }, this.session.leader ?? 'displays');
      }
    } else if (a === 'reset' && this.phase === 'race') {
      const lp = this.lpFor(src);
      if (lp?.car) this.tryReset(lp.car, lp);
    } else if (a === 'thumper' && this.phase === 'race') {
      const lp = this.lpFor(src);
      this.plantThumper(lp);
    } else if ((a === 'attack' || a === 'defend') && this.phase === 'race') {
      const lp = this.lpFor(src);
      this.useAbility(lp, a === 'attack' ? 'atk' : 'def');
    } else if (a === 'pause' && (this.phase === 'race' || this.phase === 'countdown')) {
      if (this.multiDisplay) { this.hud.toast('Can\'t pause a session race', 'info'); return; }
      this.paused = !this.paused;
      this.hud.countdown(this.paused ? 'PAUSED' : '');
    }
  }

  // -------------------------------------------------------------------------
  // Rejoining a race in progress (dropped connection, reload, phone switched apps)
  // -------------------------------------------------------------------------

  /** Other screens' pings (they share theirs every few seconds). */
  private peerPing = new Map<number, number>();
  private pingT = 0;
  /** Show my ping at the top and share it; refresh the lobby list so everyone's shows. */
  private tickPing(dt: number) {
    this.pingT -= dt;
    if (this.pingT > 0) return;
    this.pingT = 2;
    // still out of a race the host is running (a lost reply, a slow reconnect): keep asking
    if (this.phase === 'lobby' && !this.isLeader && this.leaderPhase === 'race') this.askToRejoin(true);
    const ms = this.session?.ping ?? null;
    const others = !!this.session?.open && this.session.members.some((x) => x.online && x.id !== this.myId && x.kind === 'display');
    this.hud.setPing(others ? ms : null);
    if (others && ms !== null) this.netSend({ t: 'png', ms });
    if (this.phase === 'lobby' && others) this.onLobbyChange();
  }

  private syncAskT = 0;
  /** What the host last said it was doing. */
  private leaderPhase = 'lobby';
  private toldWaiting = false;
  /** Back in the lobby while the others race: ask for the race (the clock needs a moment to sync first). */
  private askToRejoin(racing = false) {
    if (!this.session?.open || this.phase !== 'lobby' || this.isLeader && !racing) return;
    const now = performance.now();
    if (now - this.syncAskT < 1800) return;
    this.syncAskT = now;
    window.setTimeout(() => { if (this.phase === 'lobby') this.netSend({ t: 'sync?' }); }, 900);
  }

  /** Everything a returning screen needs to drop straight back into the race. */
  private sendSync(to: number) {
    if (!this.spec) return;
    // the race as this screen sees it: every car where it is, plus the lap-check state of each
    const cars = this.cars.map((c) => c.snapshot());
    const race = this.cars.map((c) => [c.id, c.sector, c.nextSector, Math.round(c.score), c.finished ? 1 : 0]);
    this.session?.send({ t: 'sync', spec: this.spec, time: this.raceTime, phase: this.phase, cars, race }, to);
  }

  private applySync(m: any) {
    if (this.phase !== 'lobby' || this.travelling || !m?.spec || !Array.isArray(m.cars)) return;
    const spec = m.spec as RaceSpec;
    const mine = spec.cars.some((c) => c.owner === this.myId);
    if (!mine) {
      // not in this race (joined after it started): wait for the next one
      if (!this.toldWaiting) { this.toldWaiting = true; this.hud.toast('Race in progress — you\'ll join the next one', 'info'); }
      return;
    }
    if (spec.map && spec.map !== MAP.id) { this.applyStart(spec); return; } // travels to the host's map
    this.applyStart(spec);
    if ((this.phase as Phase) !== 'countdown') return; // applyStart may have sent us travelling instead
    if (m.phase === 'race') {
      // straight into the running race: no lights, no launch boost
      const now = this.sharedNow();
      this.goAt = spec.goAt ?? null;
      this.raceTime = now !== null && this.goAt !== null ? Math.max(0, (now - this.goAt) / 1000) : Number(m.time) || 0;
      this.countT = 0;
      this.decor.startLights.forEach((l) => (l.emissiveIntensity = 0));
      this.setPhase('race');
      this.hud.showTouch(this.isTouch && this.locals.some((l) => l.source.type === 'local'));
    }
    const t = this.world.track;
    for (const a of m.cars) {
      const { id, s } = Car.parseSnapshot(a);
      const car = this.carById.get(id);
      if (!car) continue;
      if (!car.local) { car.net = s; continue; }
      // my own car: back exactly where everyone else last saw it
      car.pos.set(s.x, s.y, s.z);
      car.vel.set(s.vx, 0, s.vz);
      car.vy = s.vy;
      car.yaw = s.yaw;
      car.lap = s.lap;
      car.idx = car.lastGoodIdx = s.idx;
      car.progress = car.lap + car.idx / t.N;
      car.finished = s.finished;
      car.finishTime = s.finishTime;
      car.heat = s.heat; car.spice = s.spice;
      if (s.armor > 0) car.armor = Math.min(car.armorMax, s.armor);
      car.wormImmune = Math.max(car.wormImmune, 3); // a moment to get your bearings
    }
    for (const r of Array.isArray(m.race) ? m.race : []) {
      const car = this.carById.get(r[0]);
      if (!car?.local) continue;
      car.sector = r[1]; car.nextSector = r[2]; car.score = r[3];
    }
    this.hud.toast('Back in the race', 'good');
  }

  startRace() {
    if (!this.isLeader || this.session?.joining) return;
    const spec = this.composeSpec();
    spec.map = MAP.id;
    const now = this.sharedNow();
    if (now !== null) spec.goAt = now + 3600; // the countdown's 3.6 s, on every screen at once
    this.netSend({ t: 'start', spec });
    this.applyStart(spec);
  }

  /** The session and mode a race started in: its result is reported against them, even if the connection moved since. */
  private raceRoom = 'solo';
  private raceRanked = false;
  private applyStart(spec: RaceSpec) {
    this.raceRoom = this.session?.open ? this.session.room : 'solo';
    this.raceRanked = this.ranked;
    // a host on another map: this screen sits the race out and moves there for the next one
    if (spec.map && spec.map !== MAP.id && !this.isLeader) {
      this.leaderMap = spec.map;
      this.hud.toast(`The host is racing on ${MAPS[spec.map]?.name ?? spec.map}: travelling there`, 'info');
      this.travel(spec.map);
      return;
    }
    if (this.selecting) this.closeSelect(true); // the host started: race with whoever is highlighted
    this.phase = 'lobby'; // allow re-layout
    this.sfx.nextMusic(); // a different track every race
    this.refreshLocalPlayers();
    this.trialsOnStart();
    this.applySpec(spec);
    this.worm.forceIdle();
    this.worm.cooldown = 12;
    this.worm.authority = this.isLeader;
    this.hud.showMenu(false);
    this.hud.hideResults();
    this.hud.showHud(true);
    this.raceTime = 0;
    const now = spec.goAt !== undefined ? this.sharedNow() : null;
    this.goAt = now !== null ? spec.goAt! : null;
    this.countT = now !== null ? Math.min(4.2, (this.goAt! - now) / 1000 + 0.6) : 4.2;
    this.endFin.clear();
    this.endProg.clear();
    for (const l of this.decor.startLights) l.emissiveIntensity = 0;
    for (const lp of this.locals) lp.lastSection = -2;
    this.wormHunger = 22 + Math.random() * 10;
    this.lastCount = -1;
    this.resultsShown = false;
    this.resultsFinal = false;
    this.toldWaiting = false;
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
    if (this.isTouch) void enterFullscreen(true);
  }

  backToLobby() {
    this.practiceBot = false;
    this.trialsOnEnd(); // left mid-race: the trial is spent
    this.phase = 'lobby';
    this.onPhase('lobby');
    this.hud.hideResults();
    this.hud.showHud(false);
    this.hud.showTouch(false);
    this.hud.showMenu(true);
    this.hud.clearEffects();
    this.refreshLocalPlayers();
    this.buildPreview();
    this.refreshDriverChip();
  }

  // -------------------------------------------------------------------------
  // Results
  // -------------------------------------------------------------------------

  private resultsShown = false;
  resultsFinal = false;

  /** Cars in finishing order. */
  private finalOrder() { return this.rankRows().map((r) => r.c); }

  /**
   * The one ranking everything uses (board, position readout, phones, results): finished cars by
   * finish time, then everyone else by how far round they are. After the flag it reads the frozen
   * official result instead of the live cars, so it can't drift while people cruise around.
   */
  private rankRows() {
    const ended = this.resultsFinal;
    const clock = ended ? this.endT : this.raceTime;
    // one start line for the projection, so a car further round always projects a quicker time
    const s0 = Math.min(...this.cars.map((c) => this.startProgress.get(c) ?? 0));
    const rows = this.cars.map((c, i) => {
      const f = ended ? this.endFin.get(c) ?? null : c.finished ? c.finishTime : null;
      const p = ended ? this.endProg.get(c) ?? c.progress : c.progress;
      // unfinished: projected time at the pace so far
      const done = p - s0;
      const t = f !== null ? f : done > 0.05 && clock > 0 ? (clock / done) * (LAPS + 1 - s0) : null;
      return { c, i, f, p, t };
    });
    rows.sort((a, b) => {
      if ((a.f === null) !== (b.f === null)) return a.f !== null ? -1 : 1;
      if (a.f !== null && b.f !== null) return a.f - b.f || a.i - b.i;
      return b.p - a.p || a.i - b.i;
    });
    return rows;
  }

  private standings(final: boolean): Standing[] {
    const mine = new Set(this.locals.map((l) => l.car));
    return this.rankRows().map(({ c, f, t }, k) => ({
      name: c.style.name, color: c.hero.ui.b,
      time: f ?? (final ? t : null),
      estimate: f === null && final && t !== null,
      mine: mine.has(c), score: Math.round(c.score + (final ? PLACE_POINTS[k] ?? 0 : 0)), // everyone's, not just mine
      racing: f === null && !final,
      lap: `LAP ${Math.max(1, Math.min(LAPS, c.lap))}/${LAPS}`,
    }));
  }

  private showResults(final: boolean, refresh = false) {
    this.resultsShown = true;
    if (refresh) { this.hud.showResults(this.standings(final), final, undefined, true); return; }
    this.hud.showTouch(false);
    this.hud.showResults(this.standings(final), final, this.hud.portrait(this.locals[0]?.hero ?? -1));
    this.hud.setLobby(this.lobbyPlayers(), this.isLeader, !!this.session?.open);
  }

  /** Keep the results list current: live while others are still racing, and as late finishes come in after the flag. */
  private refreshResults(dt: number) {
    if (!this.resultsShown || (this.liveResT -= dt) > 0) return;
    this.liveResT = 0.25;
    if (this.phase === 'race' && !this.resultsFinal) { this.showResults(false, true); this.showWait(); return; }
    this.hud.setResWait(null, false);
    if (this.phase !== 'results' || !this.resultsFinal) return;
    // a finish from before the flag whose news arrived after it still counts (every screen applies the same rule)
    let changed = false;
    for (const c of this.cars) {
      if (c.finished && c.finishTime <= this.endT + 0.05 && !this.endFin.has(c)) { this.endFin.set(c, c.finishTime); changed = true; }
    }
    if (changed) this.showResults(true, true);
  }

  /** The session's shared clock (ms), when racing other screens and it's been measured. */
  private sharedNow() { return this.multiDisplay ? this.session?.now() ?? null : null; }

  /** In a session race, the race clock is the shared one: same timer, same finish times on every screen. */
  private syncRaceClock() {
    if (this.phase !== 'race' || this.goAt === null) return;
    const now = this.session?.now();
    if (now != null) this.raceTime = Math.max(0, (now - this.goAt) / 1000);
  }

  /** Another screen's car: how far round it is, from its owner's lap count and where it is now. */
  private netProgress(car: Car) {
    if (!car.net) return;
    const t = this.world.track;
    let p = car.lap + car.idx / t.N;
    // the owner's last word is up to a few frames old: nudge it to where the car is drawn, so close battles read right
    const n = t.nearest(car.pos.x, car.pos.z, 45);
    if (n.i >= 0) {
      let d = n.i - car.idx;
      if (d < -t.N / 2) d += t.N;
      else if (d > t.N / 2) d -= t.N;
      if (Math.abs(d) < t.N / 20) p += d / t.N;
    }
    car.progress = p;
  }

  /** Seconds until the leader calls the flag (same rules as checkRaceEnd), and who's still out there. */
  private flagIn(): { secs: number; people: number } | null {
    const humans = this.cars.filter((c) => c.human && !this.isStale(c));
    const done = humans.filter((c) => c.finished);
    if (!done.length) return null;
    const since = this.raceTime - Math.min(...done.map((c) => c.finishTime));
    const people = humans.length - done.length;
    return { secs: Math.max(0, Math.ceil((people ? FINISH_GRACE : 8) - since)), people };
  }

  private showWait() {
    const f = this.flagIn();
    if (!f) { this.hud.setResWait(null, false); return; }
    const who = f.people ? `waiting for ${f.people} racer${f.people > 1 ? 's' : ''}` : 'bots finishing up';
    // ranked: never cut a real opponent's race short
    this.hud.setResWait(`RACE ENDS IN ${f.secs}s · ${who}`, this.isLeader && !this.ranked);
  }

  /** Host: call the flag now. Anyone still out is placed by how far round they got. */
  endRaceNow() {
    if (!this.isLeader || this.ranked || this.phase !== 'race' || this.resultsFinal) return;
    if (!this.cars.some((c) => c.human && c.finished)) return;
    this.applyEnd();
  }

  /** Leader: is the race over? */
  private checkRaceEnd() {
    if (!this.isLeader || this.phase !== 'race') return;
    const humans = this.cars.filter((c) => c.human && !this.isStale(c));
    const allHumansDone = humans.length > 0 && humans.every((c) => c.finished);
    const allDone = this.cars.every((c) => c.finished || this.isStale(c));
    // the first human over the line on any screen starts the wait for the rest
    const first = Math.min(...humans.filter((c) => c.finished).map((c) => c.finishTime));
    const grace = this.raceTime - first > FINISH_GRACE;
    if (allDone || (allHumansDone && this.cars.filter((c) => !c.human).every((c) => c.finished || c.progress > LAPS + 0.6)) || grace || (allHumansDone && this.raceTime - first > 8)) {
      this.applyEnd();
    }
  }

  /**
   * The flag. The host freezes the official result and sends it with the end, so every screen shows
   * the same standings: finish times are on the shared clock, and unfinished cars are placed by how
   * far round the host saw them.
   */
  private applyEnd(m?: { endT?: unknown; cars?: unknown }) {
    if (this.phase === 'results' && this.resultsFinal) return;
    // rounded the way they travel, so the host shows exactly what everyone else gets
    const ms = (v: number) => Math.round(v * 1000) / 1000, pr = (v: number) => Math.round(v * 1e4) / 1e4;
    this.endT = typeof m?.endT === 'number' ? m.endT : ms(this.raceTime);
    this.endFin.clear();
    this.endProg.clear();
    for (const c of this.cars) {
      if (c.finished && c.finishTime <= this.endT + 0.05) this.endFin.set(c, c.finishTime);
      this.endProg.set(c, pr(c.progress));
    }
    if (Array.isArray(m?.cars)) {
      for (const [id, f, p] of m.cars as [string, number | null, number][]) {
        const c = this.carById.get(id);
        if (!c) continue;
        if (typeof f === 'number') this.endFin.set(c, f); // a finish this screen hadn't heard about yet
        if (typeof p === 'number') this.endProg.set(c, p);
      }
    }
    if (this.isLeader) {
      this.netSend({ t: 'end', endT: this.endT, cars: this.cars.map((c) => [c.id, this.endFin.get(c) ?? null, this.endProg.get(c)!]) });
    }
    this.resultsFinal = true;
    this.liveResT = 0.25;
    this.phase = 'results';
    this.onPhase('results');
    if (this.isLeader) this.netSend({ t: 'phase', phase: 'results' });
    this.hud.showHud(false);
    this.hud.clearEffects();
    this.showResults(true);
    this.reportRace();
    this.trialsOnEnd();
  }

  /** Hand the account holder's result to main.ts (the screen's own player; phones aren't the account). */
  private reportRace() {
    const lp = this.locals[0], car = lp?.car;
    if (!lp || !car || lp.source.type !== 'local' || !this.spec) return;
    const order = this.finalOrder();
    const place = order.indexOf(car) + 1;
    if (place < 1) return;
    const fin = this.endFin.get(car);
    const room = this.raceRoom;
    this.onRaceEnd({
      raceKey: `${room}:${this.spec.seed}`, map: MAP.id, hero: car.hero.id, place, field: this.cars.length,
      humans: this.cars.filter((c) => c.human).length, timeMs: typeof fin === 'number' ? Math.round(fin * 1000) : null,
      laps: this.spec.laps, score: Math.max(0, Math.round(car.score + (PLACE_POINTS[place - 1] ?? 0))), ranked: this.raceRanked, room, // as the race started
    });
  }

  private isStale(c: Car) {
    return !c.local && (!c.net || performance.now() - c.net.at > 5000);
  }

  respawn(car: Car) {
    const t = this.world.track;
    const i = t.wrap(car.lastGoodIdx - 4);
    car.place(t.pointAt(i, 0), t.yawAt(i), this.world);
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
    const lobby = this.phase === 'lobby';
    for (const lp of this.locals) {
      if (!lp.car) continue;
      let inp = this.input.read(lp.source);
      // first player can always fall back to the keyboard/gamepad (handy for testing)
      if (lp.slot === 0 && lp.source.type === 'pad' && !this.input.padActive(lp.source.id)) inp = this.input.read({ type: 'local' });
      if (!racing || lp.car.finished && this.phase !== 'results') inp = racing ? inp : HOLD;
      if (lobby) continue; // attract mode: the AI drives everyone
      if (this.autopilot && racing) inp = this.aiDrive(lp.car, { lane: 0, phase: 0, skill: 0.95, boostT: 0 }, dt);
      if (lp.car.finished || this.phase === 'results') inp = this.aiDrive(lp.car, { lane: 0, phase: 0, skill: 0.85, boostT: 0 }, dt); // cruise after the flag
      lp.car.input = inp;
    }
    for (const [car, ai] of this.ai) if (car.local) car.input = racing || lobby || this.phase === 'results' ? this.aiDrive(car, ai, dt) : HOLD;
    // AI drivers swerve round the moonfall's warning rings (most of the time)
    if (this.moonfall && racing) for (const [car, ai] of this.ai) {
      if (!car.local || ai.skill < 0.9) continue; // the less sharp ones don't see it coming
      const d = this.moonfall.dodge(car);
      if (d) car.input = { ...car.input, steer: Math.max(-1, Math.min(1, car.input.steer + d)) };
    }

    for (const car of this.cars) if (car.local && car.koT > 0) car.input = emptyInput(); // knocked out: no control

    for (const car of this.cars) {
      if (!car.local) continue;
      this.tickKnockout(car, dt, racing);
      const prevBoost = car.boosting;
      const px = car.pos.x, py = car.pos.y, pz = car.pos.z;
      if (this.gravBySample) car.grav = this.gravBySample[car.idx] ?? 1;
      car.step(dt, this.world);
      car.portalCool = Math.max(0, car.portalCool - dt);
      if (this.portals && car.ride <= 0 && car.koT <= 0) {
        const k = this.portals.check(car, px, py, pz);
        if (k >= 0) this.passPortal(car, k);
      }
      car.resetCooldown = Math.max(0, car.resetCooldown - dt);
      car.wormImmune = Math.max(0, car.wormImmune - dt);
      if (car.ride > 0) {
        car.ride -= dt;
        // the rider decides: BRAKE jumps off (after a moment, so the tap that hooked it can't)
        if (car.human && car.input.brake > 0.5 && RIDE_TIME - car.ride > 1.2) car.ride = Math.min(car.ride, 0);
        car.wormImmune = Math.max(car.wormImmune, 1);
        if (car.ride <= 0 && this.badDismount(car)) car.ride = 0.05; // never drop the rider into the chasm
        if (car.ride <= 0) this.endRide(car);
      }
      if (racing && car.ride <= 0) {
        this.chasmCheck(car);
        if (car.human) { this.honourTick(car, dt); this.trialTick(car, dt); }
      }
      if (racing && this.ai.has(car)) {
        const mode = this.abilities.aiThink(car, this.worm.target === car, dt);
        if (mode) this.abilities.use(car, mode);
      }
      const lp = this.lpOf(car);
      if (lp && car.boosting && !prevBoost && racing) {
        if (lp.slot === 0) this.sfx.boost();
        this.haptic(car, 80, 0.45); // kick as the boost lights
      }
      this.trackProgress(car, dt);
      if (racing || lobby) this.resources(car, dt, racing);
    }
    for (const car of this.cars) if (!car.local) { car.applyNet(dt, this.world); this.netProgress(car); if (car.ride > 0) car.ride = Math.max(0, car.ride - dt); }
    this.collide();
    if (racing) this.eatCheck();
    this.wreckTick(dt);
    this.pads(dt);
    this.geysers();
    this.worm.update(dt, this.cars.filter((c) => c.local));
    this.colossus.update(dt, []);
    this.colossusDirector(dt);
    if (this.moonfall) {
      this.moonfall.update(dt, this.focusCar()?.pos ?? this.locals[0]?.cam.cam.position ?? new THREE.Vector3());
      if (racing && this.isLeader) this.meteorDirector(dt);
    }
    if (racing) {
      this.raceTime += dt;
      this.pickupCheck();
      this.wormDirector(dt);
      this.checkRaceEnd();
      this.sectionBanner();
    } else if (this.phase === 'lobby' || this.phase === 'results') {
      if (this.isLeader) this.wormDirector(dt);
      if (this.phase === 'results') this.raceTime += dt;
    }
  }

  private lpOf(car: Car) { return this.locals.find((l) => l.car === car); }

  /** Leader only: call pieces of the moon down on the road ahead of racers (thick and fast on Moonfall). */
  private meteorDirector(dt: number) {
    const hz = MAP.hazards, zone = this.meteorZone;
    if (!hz || !zone) return;
    const t = this.world.track;
    const live = (c: Car) => !c.finished && c.koT <= 0 && !this.isStale(c) && c.ride <= 0;
    this.meteorT -= dt;
    if (this.meteorT <= 0) {
      const inZone = this.cars.filter((c) => live(c) && zone[c.idx]);
      if (inZone.length) {
        const humans = inZone.filter((c) => c.human);
        const c = humans.length && Math.random() < 0.65 ? humans[Math.floor(Math.random() * humans.length)] : inZone[Math.floor(Math.random() * inZone.length)];
        this.callMeteor(c);
        const ev = hz.meteors[0].every;
        this.meteorT = ev[0] + Math.random() * (ev[1] - ev[0]);
      } else this.meteorT = 0.5;
    }
    if (hz.meteorStray > 0) {
      this.strayT -= dt;
      if (this.strayT <= 0) {
        this.strayT = hz.meteorStray * (0.7 + Math.random() * 0.6);
        const open = this.cars.filter((c) => live(c) && !zone[c.idx] && c.surface !== 'rock' && !t.wall[c.idx]);
        if (open.length) this.callMeteor(open[Math.floor(Math.random() * open.length)]);
      }
    }
  }

  /** A strike on the road where this car is about to be (give or take: you can see it coming). */
  private callMeteor(c: Car) {
    const lead = 1.7 * (0.75 + Math.random() * 0.4);
    const f = c.forward;
    const side = (Math.random() - 0.5) * 12;
    const x = c.pos.x + c.vel.x * lead - f.z * side, z = c.pos.z + c.vel.z * lead + f.x * side;
    if (this.world.inRock(x, z, 0) && !this.meteorZone?.[c.idx]) return; // cover is cover
    const m = { t: 'meteor', x: +x.toFixed(1), z: +z.toFixed(1), d: 1.7 };
    this.addMeteor(m.x, m.z, m.d);
    this.netSend(m);
  }

  private addMeteor(x: number, z: number, d: number) {
    this.moonfall?.add(x, z, d);
    const ref = this.focusCar()?.pos;
    if (ref && Math.hypot(ref.x - x, ref.z - z) < 160) this.sfx.meteorWarn();
  }

  /** Every screen: a piece of the moon just landed. Throw this screen's cars, shake, boom. */
  private meteorImpact(p: THREE.Vector3) {
    for (const car of this.cars) {
      if (!car.local || car.koT > 0 || car.finished) continue;
      const dx = car.pos.x - p.x, dz = car.pos.z - p.z;
      const d = Math.hypot(dx, dz);
      const lp = this.lpOf(car);
      if (d < STRIKE_R && !this.untouchable(car) && car.shield <= 0) {
        const away = d > 0.3 ? new THREE.Vector3(dx / d, 0, dz / d) : car.forward.clone().negate();
        car.knock(away, 5 + 5 * (1 - d / STRIKE_R)); // a jolt and a hop you can drive out of, not a throw
        if (lp) {
          lp.cam.shake = Math.max(lp.cam.shake, 0.8);
          if (this.phase === 'race') this.toast(lp, 'HIT BY THE MOONFALL', 'bad');
          this.haptic(car, [200, 60, 200], 0.9);
        }
      } else if (lp && d < 40) {
        lp.cam.shake = Math.max(lp.cam.shake, 0.7 * (1 - d / 40));
        if (d < 15 && this.phase === 'race') { car.score += 50; this.toast(lp, 'CLOSE CALL', 'good'); }
      }
    }
    const ref = this.focusCar()?.pos;
    if (ref) this.sfx.impact(1 - Math.min(1, ref.distanceTo(p) / 260));
  }

  /** Low-gravity stretches (Shattered World's Gravity Well), eased in and out along the track. */
  private buildGravity() {
    const zones = MAP.hazards?.lowGrav ?? [];
    if (!zones.length) return;
    const t = this.world.track;
    const g = new Float32Array(t.N).fill(1);
    for (const z of zones) {
      const a = t.cpToSample(z.a), n = (t.cpToSample(z.b) - a + t.N) % t.N;
      for (let j = -15; j <= n + 15; j++) {
        const e = j < 0 ? 1 + j / 15 : j > n ? 1 - (j - n) / 15 : 1;
        const i = t.wrap(a + j);
        g[i] = Math.min(g[i], 1 + (z.g - 1) * THREE.MathUtils.smoothstep(e, 0, 1));
      }
    }
    this.gravBySample = g;
  }

  /** Through a sorcerer's portal: out on the road further round, facing along it, with a big boost. */
  private passPortal(car: Car, k: number) {
    const p = this.portals!.list[k];
    const t = this.world.track;
    const n = p.outN;
    const sp = Math.max(car.speed, 44);
    car.pos.set(p.outP.x, this.world.height(p.outP.x, p.outP.z) + 0.4, p.outP.z);
    car.yaw = Math.atan2(n.x, n.z);
    car.yawRate = 0;
    car.spin = 0;
    car.stunned = 0;
    car.vel.set(n.x * sp, 0, n.z * sp);
    car.vy = 1.5;
    car.grounded = false;
    car.miniBoost = Math.max(car.miniBoost, 3); // the reward: three seconds of turbo
    car.portalCool = 1.5;
    car.offTrackTime = 0;
    car.stuckT = 0;
    // the lap goes on from where you came out (no portal skips the start line)
    car.idx = p.exitIdx;
    car.lastGoodIdx = p.exitIdx;
    const sec = Math.floor((p.exitIdx / t.N) * SECTORS);
    car.sector = sec;
    car.nextSector = (sec + 1) % SECTORS;
    car.progress = car.lap + car.idx / t.N;
    this.lastRear.delete(car);
    this.portalFx(car, k);
    this.netSend({ t: 'portal', id: car.id, k });
    const lp = this.lpOf(car);
    if (lp) {
      lp.cam.snap();
      if (this.phase === 'race') { this.toast(lp, `${p.name} · BOOST!`, 'good'); car.score += 60; }
      if (lp === this.locals[0]) this.flash = 0.25;
      this.haptic(car, [40, 30, 120], 0.7);
      this.sfx.boost();
    }
  }

  /** Sparks where a car went in and where it came out, and a ring flashing open behind it (every screen). */
  private portalFx(car: Car, k: number) {
    const p = this.portals?.list[k];
    if (!p) return;
    this.portals!.flashOut(k);
    const EMB = new THREE.Color(3.2, 1.3, 0.3);
    const out = p.outP.clone();
    out.y += 2;
    for (const [c, nrm] of [[p.p, p.n], [out, p.outN]] as const) {
      for (let j = 0; j < 40; j++) {
        const a = Math.random() * Math.PI * 2, v = 4 + Math.random() * 9;
        this.fx.emit(c.x, c.y, c.z, Math.cos(a) * v + nrm.x * 6, Math.sin(a) * v * 0.6 + 2, Math.sin(a) * v + nrm.z * 6, EMB, 1, 0.25 + Math.random() * 0.2, 0.9, { gravity: 8, drag: 0.6, glow: true });
      }
    }
    const ref = this.focusCar()?.pos;
    if (this.lpOf(car) || (ref && (ref.distanceTo(p.p) < 120 || ref.distanceTo(p.outP) < 120))) this.sfx.portal();
  }

  private toast(lp: LocalPlayer, text: string, kind: 'good' | 'bad' | 'info') {
    this.onToast(lp, text, kind);
    if (lp.car && this.trialState.has(lp.car) && this.locals.length === 1) return; // the trial overlay has the stage
    this.hud.toast(text, kind, this.locals.indexOf(lp));
  }

  private haptic(car: Car, ms: number | number[], power = 0.5) {
    const lp = this.lpOf(car);
    if (lp) this.onHaptic(lp, ms, power);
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
    if (n.dist < t.halfW[n.i] + 8 && car.koT <= 0 && !t.pit[n.i]) car.lastGoodIdx = n.i;
    car.offTrackTime = n.dist > t.halfW[n.i] + 30 ? car.offTrackTime + dt : 0;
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
      car.finishTime = Math.round(this.raceTime * 1000) / 1000; // to the millisecond, exactly as the other screens receive it
      if (lp) {
        const place = this.cars.filter((c) => c.finished).length;
        this.toast(lp, place === 1 ? 'VICTORY' : `FINISHED ${place}${place === 2 ? 'ND' : place === 3 ? 'RD' : 'TH'}`, 'good');
        if (this.locals.length === 1) this.hud.countdown(place === 1 ? 'VICTORY' : `${place}${place === 2 ? 'ND' : place === 3 ? 'RD' : 'TH'}`);
        this.sfx.lap();
        this.haptic(car, [80, 60, 80], 0.6);
        // when all of this screen's players are done, show live results while others finish
        if (this.locals.every((l) => !l.car || l.car.finished)) setTimeout(() => { if (!this.resultsFinal) this.showResults(false); }, 1800);
      }
    } else if (lp && car.lap > 1) {
      this.toast(lp, car.lap === LAPS ? 'FINAL LAP' : `LAP ${car.lap}`, 'info');
      this.sfx.lap();
    }
  }

  private resources(car: Car, dt: number, racing: boolean) {
    const sp = car.speed / 38;
    if (car.ride > 0) car.heat -= 40 * dt; // you ARE the worm: nothing else is coming for you
    else if (car.surface === 'rock') car.heat -= 32 * dt;
    else {
      car.heat += (car.surface === 'sand' ? 11 : 3.4) * sp * dt;
      if (car.boosting) car.heat += 7 * dt;
      if (car.drifting) car.heat += 3 * dt;
      if (sp < 0.2) car.heat -= 8 * dt;
    }
    car.heat = Math.max(0, Math.min(100, car.heat));

    const lp = racing ? this.lpOf(car) : undefined;
    // spice recharges slowly once you've stopped boosting for a moment
    car.boostIdle = car.input.boost ? 0 : car.boostIdle + dt;
    if (racing && car.boostIdle > SPICE_REGEN_DELAY && car.spice < MAX_SPICE && car.koT <= 0) car.spice = Math.min(MAX_SPICE, car.spice + SPICE_REGEN * dt);
    if (car.driftBoosted) {
      car.driftBoosted = false;
      if (lp && car.miniBoost > 0.9) { this.toast(lp, 'DRIFT BOOST!', 'good'); car.score += 25; }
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
    car.stuckT = car.speed < 1.5 && pushing && car.stunned <= 0 ? car.stuckT + dt : 0;
    const lost = car.offTrackTime > (car.human ? 8 : 4);
    if (car.stuckT > (car.human ? 4 : 3) || lost || car.edgeT > 3) {
      this.respawn(car);
      if (lp) this.toast(lp, 'RECOVERED', 'info');
    }
  }

  private aiDrive(car: Car, ai: AI, dt: number): CarInput {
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
    const look = Math.round((10 + car.speed * 0.55) / 2);
    // steer around rocks/harvesters in the way
    const ahead = t.pointAt(car.idx + look, lane);
    for (const c of this.colliders) {
      if (c.off) continue;
      const dx = c.x - ahead.x, dz = c.z - ahead.z;
      if (dx * dx + dz * dz < (c.r + 4) ** 2) {
        const n = t.nearest(c.x, c.z, 60);
        if (n.i >= 0) lane = n.lateral > lane ? n.lateral - c.r - 4 : n.lateral + c.r + 4;
      }
    }
    const lim = t.wall[car.idx] ? hw - 3 : hw - 2;
    lane = Math.max(-lim, Math.min(lim, lane));
    const target = t.pointAt(car.idx + look, lane);
    const f = car.forward;
    const dx = target.x - car.pos.x, dz = target.z - car.pos.z;
    const ang = Math.atan2(dx * -f.z + dz * f.x, dx * f.x + dz * f.z);
    const steer = Math.max(-1, Math.min(1, ang * 2.4));
    const t1 = t.tan[t.wrap(car.idx + 6)], t2 = t.tan[t.wrap(car.idx + 6 + look * 2)];
    const bend = Math.acos(Math.max(-1, Math.min(1, t1.x * t2.x + t1.z * t2.z)));
    let throttle = 1, brake = 0;
    const L = ai.level ? BOT_LEVELS[ai.level] : null;
    const late = L?.late ?? 0;
    if (bend > 0.75 && car.speed > 30 + late) { throttle = 0; brake = 0.45; }
    else if (bend > 0.5 && car.speed > 34 + late) throttle = 0.4;
    // rubber band against the leading human
    if (!car.human) {
      const humans = this.cars.filter((c) => c.human);
      const lead = humans.length ? Math.max(...humans.map((c) => c.progress)) : car.progress;
      const gap = lead - car.progress;
      // further behind = harder push (up to the level's band); a long way ahead eases off a little
      const band = L?.band ?? 1.08;
      const push = gap > 0.04 ? 1 + (band - 1) * Math.min(1, gap / 0.25) : gap < -0.12 ? 0.94 : 1;
      car.topMul = ai.skill * push;
    } else car.topMul = 1;
    ai.boostT -= dt;
    if (ai.boostT <= -2 && car.spice > 40 && bend < 0.2 && Math.random() < (L?.boost ?? 0.02)) ai.boostT = 1 + Math.random();
    if (this.worm.target === car && this.worm.state === 'tell' && Math.random() < 0.6) { throttle = 0; brake = 1; }
    if (car.human) return { steer, throttle, brake, drift: false, boost: ai.boostT > 0 }; // autopilot / cruise: clean
    return this.aiJitter(ai, dt, steer, throttle, brake, ai.boostT > 0);
  }

  /** Make an AI driver imperfect: a wandering hand, slow reactions and the odd mistake. */
  private aiJitter(ai: AI, dt: number, steer: number, throttle: number, brake: number, boost: boolean): CarInput {
    const sloppy = Math.max(0.2, 1.1 - ai.skill) * 5 * (ai.level ? BOT_LEVELS[ai.level].sloppy : 1); // ~0.65 (best) .. ~1.2 (worst), less on HARD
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

  // -------------------------------------------------------------------------
  // Fremen honour and the Maker Trial (see trial.ts): how a real player earns the Water of Life
  // -------------------------------------------------------------------------

  /** The ride meter (honour) for a real player on this screen. It fills quietly (the bar glows); a named feat says why, without numbers. */
  private addHonour(car: Car, amt: number, why?: string) {
    if (!car.human || !car.local || this.phase !== 'race' || car.ride > 0 || this.trialState.has(car)) return;
    const before = car.honour;
    car.honour = Math.max(0, Math.min(HONOUR_MAX, car.honour + amt));
    const lp = this.lpOf(car);
    if (!lp) return;
    if (before < HONOUR_MAX && car.honour >= HONOUR_MAX) {
      this.toast(lp, lp.source.type === 'pad' || matchMedia('(pointer: coarse)').matches ? MAP.words.plantTap : MAP.words.plantKey, 'good');
      this.haptic(car, [80, 50, 80, 50, 160], 0.8);
    } else if (why && amt > 0) this.toast(lp, why, 'good');
  }

  /** Touched a rock, a wall or the sand: this run through the hard section isn't clean any more. */
  private scrape(car: Car) {
    const g = this.gauntlet.get(car);
    if (g) g.clean = false;
  }

  /** Per step for a real player: big air, clean runs through the gauntlets. */
  private honourTick(car: Car, dt: number) {
    if (!car.grounded) car.lastAir += dt;
    else {
      if (car.lastAir > 0.75 && car.koT <= 0) this.addHonour(car, Math.min(14, Math.round(car.lastAir * 7))); // the landing already says BIG AIR
      car.lastAir = 0;
    }
    const t = this.world.track;
    const n = t.nearest(car.pos.x, car.pos.z, 40);
    if (n.i < 0) return;
    if (n.dist > t.halfW[n.i] + 2 && !t.pit[n.i]) this.scrape(car); // off the road
    const sec = t.section[n.i];
    const g = this.gauntlet.get(car);
    if (g && g.sec === sec) return;
    const near = (c: number) => Math.min((n.i - t.cpToSample(c) + t.N) % t.N, (t.cpToSample(c) - n.i + t.N) % t.N) < 12;
    // left a gauntlet out of its far end, having entered at the start, without a scrape
    if (g && g.sec >= 0 && SECTIONS[g.sec].gauntlet && g.clean && near(SECTIONS[g.sec].b)) this.addHonour(car, 12, `CLEAN RUN: ${SECTIONS[g.sec].name}`);
    this.gauntlet.set(car, { sec, clean: sec >= 0 && near(SECTIONS[sec].a) });
  }

  /** The Red Chasm: drop below the far lip while over the gap and you're gone. Clear it for honour. */
  private chasmCheck(car: Car) {
    const t = this.world.track, ch = t.chasm;
    const span = (ch.b - ch.a + t.N) % t.N;
    const d = (car.idx - ch.a + t.N) % t.N;
    if (d > span + 8) return;
    const n = t.nearest(car.pos.x, car.pos.z, 30);
    if (n.i < 0) return;
    const k = (n.i - ch.a + t.N) % t.N;
    const landTop = t.pts[t.wrap(ch.b + 1)].y;
    if (k <= span) {
      if (car.koT <= 0 && car.pos.y < landTop - 1.2) { // below the far lip: it's a wall, not a landing
        car.lastGoodIdx = t.wrap(ch.lip - Math.round(CHASM.lipLen / 2) - 22); // back up the ridge for a run at it
        car.lastAir = 0;
        this.knockOut(car, null, 0, 0, 'fall');
      }
    } else if (k <= span + 8 && car.koT <= 0 && car.pos.y > landTop - 1 && this.chasmScore.get(car) !== car.lap) {
      this.chasmScore.set(car, car.lap);
      this.addHonour(car, 15, `CLEARED ${MAP.track.chasmName}`);
    }
  }

  /**
   * Per step during a player's trial. It can't be failed: on rock or knocked out the worm just waits;
   * inside GREEN_DIST any tap rides it. It never takes you without a tap: left alone it waits a moment
   * in front of you, then sinks away, and your meter stays full for another call.
   */
  private trialTick(car: Car, dt: number) {
    const st = this.trialState.get(car);
    if (!st) return; // the player plants the thumper when they choose (plantThumper)
    if (st.judged) { st.resultT += dt; if (st.resultT > 2.6) this.trialState.delete(car); return; } // long enough to read the tip
    car.wormImmune = Math.max(car.wormImmune, 0.5); // the hunting worm leaves you to the Maker
    st.held = car.koT > 0 ? 'ko' : car.surface === 'rock' && !st.go ? 'rock' : '';
    this.trials.hold(car, !!st.held);
    if (!st.held) st.t += dt;
    if (!st.go && st.t >= GREEN_TIME) {
      st.go = true;
      const lp = this.lpOf(car);
      if (lp) { this.sfx.count(true); this.haptic(car, [60, 40, 60, 40, 160], 1); lp.cam.shake = Math.max(lp.cam.shake, 0.3); }
    }
    if (st.go && st.t >= CALL_TIME + WAIT_TIME) this.leaveTrial(car);
  }

  /** T / d-pad left-right / the THUMPER button: call the Maker when you're ready (full honour, open sand). */
  private plantThumper(lp: LocalPlayer | undefined) {
    const car = lp?.car;
    if (!lp || !car || this.phase !== 'race' || this.trialState.has(car) || car.ride > 0) return;
    const why = car.honour < HONOUR_MAX ? `RIDE METER ${Math.floor(car.honour)}% · NOT READY YET`
      : car.koT > 0 ? 'NOT WHILE KNOCKED OUT'
      : car.finished ? '' : car.surface === 'rock' ? MAP.words.thumperRock
      : !car.grounded ? 'LAND FIRST' : '';
    if (why) { this.toast(lp, why, 'info'); return; }
    if (car.finished) return;
    this.beginTrial(car);
  }

  private beginTrial(car: Car) {
    this.trialState.set(car, { t: 0, judged: false, go: false, held: '', resultT: 0 });
    this.trials.begin(car);
    this.netSend({ t: 'trial', id: car.id, st: 'begin' });
    if (this.worm.target === car && this.isLeader) { this.worm.apply({ e: 'giveup' }, () => undefined); this.netSend({ t: 'worm', ev: { e: 'giveup' } }); }
    const lp = this.lpOf(car);
    if (lp) { this.sfx.roar(); this.haptic(car, [100, 80, 100], 0.6); lp.cam.shake = Math.max(lp.cam.shake, 0.5); }
  }

  /** Attack/defend during the trial. Returns true when the press belonged to the trial. */
  private hookAttempt(car: Car) {
    const st = this.trialState.get(car);
    if (!st) return false;
    if (st.judged || !st.go || car.koT > 0) return true; // not green yet: ignored, never a miss
    this.passTrial(car); // green: one tap anywhere and you're on
    return true;
  }

  /** Not taken up: it sinks away. Nothing is lost: the meter is still full, call it again any time. */
  private leaveTrial(car: Car) {
    const st = this.trialState.get(car)!;
    st.judged = true; st.result = 'left'; st.resultT = 0;
    this.trials.end(car, false);
    this.netSend({ t: 'trial', id: car.id, st: 'end', ok: false });
  }

  private passTrial(car: Car) {
    const st = this.trialState.get(car)!;
    st.judged = true; st.result = 'ok'; st.resultT = 0;
    this.trials.end(car, true);
    this.netSend({ t: 'trial', id: car.id, st: 'end', ok: true });
    car.honour = 0;
    car.score += 400;
    this.startRide(car);
  }

  /** What the trial overlay shows for this player right now. */
  private trialHud(car: Car, pad = false) {
    const st = this.trialState.get(car);
    if (!st) return null;
    const touch = matchMedia('(pointer: coarse)').matches;
    if (st.judged && st.result === 'left') return { title: MAP.words.left, sub: `CALL IT AGAIN WHEN YOU'RE READY`, ring: null, key: '', state: 'bad' as const };
    if (st.judged) return { title: MAP.words.hooked, sub: 'STEER TO SMASH RIVALS · BRAKE TO JUMP OFF', ring: null, key: '✔', state: 'ok' as const };
    const m = Math.round(this.trials.distance(car));
    if (!st.go) {
      const sub = st.held === 'rock' ? MAP.words.heldRock : st.held === 'ko' ? 'HOLD ON… IT WAITS FOR YOU'
        : `${m} M AWAY · TAP WHEN IT TURNS GREEN`;
      return { title: MAP.words.comes, sub, ring: null, key: '' };
    }
    const left = CALL_TIME + WAIT_TIME - st.t; // the ring closes over the green window: approach, then its wait
    return { title: 'RIDE IT!', sub: pad || touch ? 'TAP ANYWHERE' : 'CLICK ANYWHERE · OR Q / E', ring: Math.max(0, left / RING_TIME), key: 'RIDE', state: 'go' as const };
  }

  // -------------------------------------------------------------------------
  // Hero abilities (see abilities.ts) and the Water of Life
  // -------------------------------------------------------------------------

  private useAbility(lp: LocalPlayer | undefined, mode: AbMode) {
    const car = lp?.car;
    if (!lp || !car || this.phase !== 'race') return;
    if (this.trialState.has(car)) { this.hookAttempt(car); return; } // during the trial both buttons are the hook
    if (this.abilities.use(car, mode)) { this.haptic(car, 60, 0.6); return; }
    if (car.ride <= 0 && car.koT <= 0 && !car.finished) this.toast(lp, `POWER ${Math.floor(car.ab.charge * 100)}% · NOT READY`, 'info');
  }

  /** Shielded, raging, out of phase or riding a worm: nothing lands. */
  private untouchable(car: Car) { return car.ab.guard > 0 || car.ab.rage > 0 || car.ab.phase > 0 || car.ride > 0; }

  /** How much harder this car rams while an ability is running. */
  private ramMult(car: Car) {
    if (car.ab.rage > 0 || car.ab.bash > 0) return 3;
    if (car.ab.guard > 0 && car.hero.id === 'valor') return 2; // shield up and leading with it
    return 1;
  }

  /** Storm auras and shield bashes hit whoever they touch (each screen hurts only its own cars). */
  private contactAbilities(A: Car, B: Car, nx: number, nz: number) {
    for (const [me, other] of [[A, B], [B, A]] as const) {
      if (!me.local || me.hitCd > 0 || me.koT > 0) continue;
      const dir = me === A ? new THREE.Vector3(-nx, 0, -nz) : new THREE.Vector3(nx, 0, nz);
      if (other.ab.aura > 0) { me.hitCd = 0.8; this.abilityHit(me, other, { dmg: 22, knock: 8, stun: 1, name: 'STORM CALL', dir }, true); }
      else if (other.ab.bash > 0) { me.hitCd = 0.8; this.abilityHit(me, other, { dmg: 50, knock: 18, stun: 0.4, name: 'SHIELD BASH', dir }, true); }
    }
  }

  /** An ability hit on a car this screen owns. */
  private abilityHit(t: Car, by: Car, h: Hit, canReflect: boolean): HitResult {
    if (!t.local || t.koT > 0 || t.shield > 0 || t.finished || t.ride > 0 || t.ab.phase > 0) return 'blocked';
    if (lappedBy(t, by)) return 'blocked'; // a lap ahead of the attacker: immune to its powers
    const lp = this.lpOf(t);
    if (canReflect && t.ab.reflect > 0 && by !== t) {
      if (lp) { this.toast(lp, 'COUNTERED!', 'good'); this.haptic(t, 50, 0.5); }
      return 'reflected';
    }
    if (t.ab.guard > 0 || t.ab.rage > 0) {
      if (lp) { this.toast(lp, 'BLOCKED!', 'good'); this.haptic(t, 40, 0.4); }
      return 'blocked';
    }
    t.armor -= h.dmg;
    t.lastHitBy = by.id;
    if (h.slow) t.ab.slow = Math.max(t.ab.slow, h.slow);
    if (h.knock > 0) t.knock(h.dir, h.knock);
    if (h.stun > 0 && t.ab.grip <= 0) t.stunned = Math.max(t.stunned, Math.min(STUN_MAX, h.stun));
    if (lp) {
      lp.cam.shake = Math.max(lp.cam.shake, 0.7);
      if (h.blind && lp === this.locals[0]) this.flash = Math.max(this.flash, h.blind * 0.5); // a glare, not a white-out
      this.haptic(t, [80, 40, 120], 0.8);
    }
    if (t.armor <= 0) { this.knockOut(t, by, h.dir.x, h.dir.z); return 'hit'; }
    if (lp) this.toast(lp, `${h.name}!`, 'bad');
    const blp = this.lpOf(by);
    if (blp) { this.toast(blp, `HIT! ${t.style.name.toUpperCase()}`, 'good'); by.score += 60; }
    else this.netSend({ t: 'abnote', id: t.id, by: by.id, n: h.name, name: t.style.name });
    return 'hit';
  }

  private abilitySound(kind: 'missile' | 'zap' | 'boom' | 'whoosh' | 'shield' | 'blink', at: THREE.Vector3) {
    const near = this.focusCar()?.pos ?? this.locals[0]?.cam.cam.position;
    if (near && near.distanceToSquared(at) > 260 * 260) return;
    if (kind === 'missile') this.sfx.missile();
    else if (kind === 'zap') this.sfx.zap();
    else if (kind === 'boom') this.sfx.boom();
    else if (kind === 'whoosh') this.sfx.whoosh();
    else if (kind === 'shield') this.sfx.shieldUp();
    else this.sfx.blink();
  }

  /** Drink the Water of Life (on the screen that owns the car): ride Shai-Hulud. */
  private startRide(car: Car) {
    car.ride = RIDE_TIME;
    car.armor = car.armorMax;
    car.stunned = 0;
    car.wormImmune = RIDE_TIME + 2;
    if (this.worm.target === car && this.isLeader) { this.worm.apply({ e: 'giveup' }, () => undefined); this.netSend({ t: 'worm', ev: { e: 'giveup' } }); }
    this.netSend({ t: 'ride', id: car.id });
    this.onRideStart(car);
  }

  /** Every screen: the worm rises under the car and the hero climbs on. */
  private onRideStart(car: Car) {
    car.ride = Math.max(car.ride, RIDE_TIME - 0.2);
    car.rideStartAt = performance.now();
    this.rides.start(car);
    this.sfx.roar();
    const lp = this.lpOf(car);
    if (lp) {
      this.toast(lp, MAP.words.ride, 'good');
      lp.cam.shake = 0.9;
      this.haptic(car, [120, 60, 300], 0.9);
      car.score += 250;
      if (lp === this.locals[0]) { this.rideMusic?.(); this.rideMusic = this.sfx.wormRide(RIDE_TIME, MAP.creature === 'leviathan'); }
    } else this.hud.toast(`${car.style.name.toUpperCase()} ${MAP.words.rides}`, 'info');
  }

  /** The ride is over: straight back onto the wheels at full speed, no slowdown. */
  private endRide(car: Car) {
    car.ride = 0;
    car.rideS = -1;
    // back on the wheels, pointing down the road at a speed a car can hold
    const t = this.world.track;
    const tg = t.tan[car.idx];
    car.yaw = Math.atan2(tg.x, tg.z);
    car.yawRate = 0;
    const v = Math.min(car.speed, 54);
    car.vel.set(tg.x * v, 0, tg.z * v);
    car.miniBoost = Math.max(car.miniBoost, 1.3); // keeps the pace, then settles to normal top speed
    car.wormImmune = Math.max(car.wormImmune, 2);
    const lp = this.lpOf(car);
    if (lp === this.locals[0]) { this.rideMusic?.(); this.rideMusic = null; }
  }

  /** Over the chasm gap or still inside a rock wall: keep riding a moment longer. */
  private badDismount(car: Car) {
    const t = this.world.track, ch = t.chasm;
    const d = (car.idx - ch.a + t.N) % t.N, span = (ch.b - ch.a + t.N) % t.N;
    if (d <= span + 6 || t.pit[car.idx]) return true;
    return this.colliders.some((c) => !c.off && (car.pos.x - c.x) ** 2 + (car.pos.z - c.z) ** 2 < (c.r + car.radius + 1) ** 2);
  }

  /** Riding worms smash what they run into (every screen, so everyone sees the wreckage). */
  private rideHeadCar: Car[] = [];
  private wreckTick(dt: number) {
    const heads = this.heads;
    heads.length = 0;
    this.rideHeadCar.length = 0;
    const h = new THREE.Vector3();
    for (const c of this.cars) {
      if (c.ride <= 0) continue;
      this.rides.headOf(c, h);
      heads.push({ x: h.x, z: h.z, vx: c.vel.x, vz: c.vel.z, r: 5.5 });
      this.rideHeadCar.push(c);
    }
    this.wrecker.update(dt, heads, this.cars);
  }

  private onSmash(x: number, z: number, size: number, by: Car | undefined) {
    const lp = by && this.lpOf(by);
    if (lp) {
      lp.cam.shake = Math.max(lp.cam.shake, Math.min(0.7, 0.25 + size * 0.08));
      this.haptic(by!, 40 + Math.min(60, size * 12), 0.6);
      if (this.phase === 'race') by!.score += 20;
    }
    const me = this.locals[0]?.car;
    if (me && (me.pos.x - x) ** 2 + (me.pos.z - z) ** 2 < 120 * 120) this.sfx.smash(Math.min(1, 0.4 + size * 0.15));
  }

  /** A riding worm swallows whatever is in front of it. Each screen checks only its own cars. */
  private eatCheck() {
    const head = new THREE.Vector3();
    for (const r of this.cars) {
      if (r.ride <= 0) continue;
      this.rides.headOf(r, head);
      for (const c of this.cars) {
        if (!c.local || c === r || c.koT > 0 || c.shield > 0 || c.ride > 0 || c.ab.phase > 0 || c.finished) continue;
        if ((c.pos.x - head.x) ** 2 + (c.pos.z - head.z) ** 2 > 9.5 * 9.5) continue;
        const dir = c.pos.clone().sub(r.pos).setY(0).normalize();
        if (c.ab.guard > 0 || c.ab.rage > 0) { c.knock(dir, 14); continue; } // shielded: thrown aside, not swallowed
        c.knock(dir, 10);
        this.knockOut(c, r, dir.x, dir.z, 'worm');
      }
    }
  }

  /** A closing impact between A and B (n points from A to B). Damages whichever of them is local. */
  private ram(A: Car, B: Car, nx: number, nz: number, impact: number) {
    if (impact < 7) return; // rubbing, not ramming
    const aIn = A.vel.x * nx + A.vel.z * nz; // A's speed toward B
    const bIn = -(B.vel.x * nx + B.vel.z * nz); // B's speed toward A
    for (const [me, other, myIn, theirIn] of [[A, B, aIn, bIn], [B, A, bIn, aIn]] as const) {
      if (!me.local || me.finished || me.hitCd > 0 || me.koT > 0 || me.shield > 0 || this.untouchable(me)) continue;
      // the car doing the hitting takes less of it
      const share = Math.min(1, Math.max(0.15, (Math.max(0, theirIn) + 1) / (Math.max(0, myIn) + Math.max(0, theirIn) + 2)));
      const dmg = (impact - 7) * 4.5 * share * (other.boosting ? 1.6 : 1) * this.ramMult(other);
      me.armor -= dmg;
      me.hitCd = 0.35;
      me.lastHitBy = other.id;
      const lp = this.lpOf(me);
      if (me.armor <= 0) {
        const away = me === A ? -1 : 1; // fly away from the other car
        this.knockOut(me, other, nx * away, nz * away);
      }
    }
  }

  private knockOut(car: Car, by: Car | null, dx: number, dz: number, cause: KoCause = 'ram') {
    if (cause !== 'fall' && this.untouchable(car)) { // shield up / raging / out of phase / riding a worm: it never lands
      car.armor = Math.max(car.armor, 20);
      for (let k = 0; k < 24; k++) {
        const a = Math.random() * Math.PI * 2;
        this.fx.emit(car.pos.x, car.pos.y + 1.2, car.pos.z, Math.cos(a) * 9, 2 + Math.random() * 4, Math.sin(a) * 9, SHIELD_GLOW, 1, 0.6, 0.6, { gravity: 0, drag: 2, grow: 0.8 });
      }
      const lp = this.lpOf(car);
      if (lp) { this.toast(lp, 'BLOCKED!', 'good'); this.haptic(car, [60, 40, 120], 0.8); this.sfx.safe(); }
      return;
    }
    car.armor = 0;
    car.koT = KO_TIME;
    if (cause === 'ram') car.knock(new THREE.Vector3(dx, 0, dz).normalize(), 17); // the worm already threw it
    this.netSend({ t: 'ko', id: car.id, by: by?.id ?? null, cause });
    this.onKnockout(car, by, cause);
  }

  /** Runs on every screen when any car is knocked out. */
  private onKnockout(car: Car, by: Car | null, cause: KoCause = 'ram') {
    this.sfx.clip('knockout');
    for (let k = 0; k < 40; k++) {
      const a = Math.random() * Math.PI * 2, v = 6 + Math.random() * 12;
      this.fx.emit(car.pos.x, car.pos.y + 1, car.pos.z, Math.cos(a) * v, 4 + Math.random() * 10, Math.sin(a) * v,
        k % 3 ? SAND : KO_FLASH, 1, 0.8 + Math.random() * 1.2, 1.1, { gravity: 12, grow: 1.2, drag: 1.5 });
    }
    const victim = this.lpOf(car), hitter = by && this.lpOf(by);
    if (victim) {
      victim.cam.shake = 1.2;
      this.toast(victim, cause === 'worm' ? MAP.words.gotYou : cause === 'fall' ? `LOST IN ${MAP.track.chasmName}` : by ? `KNOCKED OUT BY ${by.style.name.toUpperCase()}` : 'KNOCKED OUT', 'bad');
      this.addHonour(car, -20);
      this.scrape(car);
      this.haptic(car, [200, 60, 300], 1);
    }
    if (hitter && by) {
      by.score += 300;
      this.toast(hitter, `KNOCKOUT! ${car.style.name.toUpperCase()} IS OUT`, 'good');
      this.addHonour(by, 10);
      this.haptic(by, [60, 40, 60], 0.7);
    }
    if (!victim && !hitter) this.hud.toast(cause === 'worm' ? `${MAP.words.gotThem} ${car.style.name}` : cause === 'fall' ? `${car.style.name} fell into ${MAP.words.fellInto}` : `${by ? by.style.name : 'Someone'} knocked out ${car.style.name}`, 'info');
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
        car.armor = car.armorMax;
        car.shield = SHIELD_TIME;
      }
    } else if (racing && car.armor < car.armorMax) car.armor = Math.min(car.armorMax, car.armor + 2.5 * dt); // slow repair
  }

  private collide() {
    const cars = this.cars;
    for (let a = 0; a < cars.length; a++) {
      for (let b = a + 1; b < cars.length; b++) {
        const A = cars[a], B = cars[b];
        if (!A.local && !B.local) continue;
        if (A.koT > 0 || B.koT > 0 || A.shield > 0 || B.shield > 0) continue; // ghosts: no hits, no pushing
        if (A.ab.phase > 0 || B.ab.phase > 0 || A.ride > 0 || B.ride > 0) continue; // out of phase / a worm (it eats instead)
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
        if (this.phase === 'race') this.contactAbilities(A, B, nx, nz);
        if (rel < 0 && this.phase === 'race') this.ram(A, B, nx, nz, -rel);
        if (rel < 0) {
          const j = -rel * 0.8;
          A.vel.x -= nx * j * shareA; A.vel.z -= nz * j * shareA;
          B.vel.x += nx * j * shareB; B.vel.z += nz * j * shareB;
          if (-rel > 8) {
            for (const c of [A, B]) {
              if (!c.local) continue;
              const lp = this.lpOf(c);
              if (lp) { lp.cam.shake = Math.max(lp.cam.shake, 0.35); this.haptic(c, 60 + Math.min(80, -rel * 3), Math.min(1, 0.4 - rel / 30)); this.sfx.hit(); c.score += 50; }
            }
          }
        }
      }
    }
    // rocks last, so a car shoved by another car can't end up inside a rock
    for (const car of cars) {
      if (!car.local || car.ride > 0) continue; // a ridden worm goes straight through (and smashes it)
      for (const c of this.colliders) {
        if (c.off) continue;
        const dx = car.pos.x - c.x, dz = car.pos.z - c.z;
        const r = c.r + car.radius * 0.8;
        const d2 = dx * dx + dz * dz;
        if (d2 > r * r) continue;
        const d = Math.sqrt(d2) || 1, nx = dx / d, nz = dz / d;
        car.pos.x = c.x + nx * r; car.pos.z = c.z + nz * r;
        const vn = car.vel.x * nx + car.vel.z * nz;
        if (vn < 0) {
          car.vel.x -= nx * vn * 1.4; car.vel.z -= nz * vn * 1.4;
          if (vn < -4) this.scrape(car);
          if (vn < -12) {
            const lp = this.lpOf(car);
            if (lp) { lp.cam.shake = Math.max(lp.cam.shake, 0.5); this.haptic(car, 90, 0.85); this.sfx.hit(); }
          }
        }
      }
    }
    // canyon walls are solid
    const t = this.world.track;
    for (const car of cars) {
      if (!car.local || !t.wall[car.idx] || car.ride > 0) continue;
      const pr = t.project(car.pos.x, car.pos.z, 30);
      if (!pr) continue;
      const lim = pr.halfW + 0.5;
      if (Math.abs(pr.lateral) <= lim) continue;
      const sgn = Math.sign(pr.lateral);
      const rgt = t.right(pr.i);
      const over = Math.abs(pr.lateral) - lim;
      car.pos.x -= rgt.x * sgn * over; car.pos.z -= rgt.z * sgn * over;
      const vn = (car.vel.x * rgt.x + car.vel.z * rgt.z) * sgn;
      if (vn > 0) {
        car.vel.x -= rgt.x * sgn * vn * 1.5; car.vel.z -= rgt.z * sgn * vn * 1.5;
        if (vn > 3) this.scrape(car);
        car.vel.x *= 0.96; car.vel.z *= 0.96;
        for (let q = 0; q < 6; q++) this.fx.emit(car.pos.x + rgt.x * sgn * 2, car.pos.y + 0.8, car.pos.z + rgt.z * sgn * 2, (Math.random() - 0.5) * 8, Math.random() * 5, (Math.random() - 0.5) * 8, SPICE_GLOW, 1, 0.25, 0.35, { gravity: 16 });
        const lp = this.lpOf(car);
        if (vn > 10) { if (lp) { lp.cam.shake = Math.max(lp.cam.shake, 0.4); this.sfx.hit(); this.haptic(car, 70, 0.65); } }
      }
    }
  }

  /** Boost pads on the road (for the cars this screen simulates). */
  private pads(dt: number) {
    const t = this.world.track;
    for (const car of this.cars) {
      if (!car.local) continue;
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
        const lp = this.lpOf(car);
        if (lp && this.phase === 'race') {
          this.toast(lp, MAP.words.spiceRush, 'good');
          this.sfx.boost();
          if (lp === this.locals[0]) this.flash = 0.18;
          this.haptic(car, 90, 0.5);
          car.score += 10;
        }
      }
    }
  }

  /**
   * Spice blows: the sand swells, then a pre-spice mass erupts in a column of melange.
   * Timed off the wall clock so eruptions line up across screens; only this screen's cars get launched.
   */
  private geysers() {
    const now = Date.now() / 1000;
    const focus = this.focusCar()?.pos;
    for (const [k, g] of this.world.geysers.entries()) {
      const ph = (((now + g.phase) % g.period) + g.period) % g.period;
      const erupt = ph < 1.8;
      const warn = ph > g.period - 1.4;
      const y = this.world.height(g.x, g.z);
      const stain = this.decor.geyserVents[k];
      const mound = this.decor.geyserMounds[k];
      const swell = warn ? (ph - (g.period - 1.4)) / 1.4 : 0;
      mound.scale.set(1 + swell * 0.25, erupt ? 0.15 : 1 + swell * 1.6 + Math.sin(this.time * 40) * swell * 0.1, 1 + swell * 0.25);
      stain.emissiveIntensity = erupt ? 2.5 : 0.2 + swell * 1.5;
      if (warn && Math.random() < 0.6) this.fx.emit(g.x + (Math.random() - 0.5) * 4, y + 0.4, g.z + (Math.random() - 0.5) * 4, (Math.random() - 0.5) * 2, 1.5 + Math.random() * 2, (Math.random() - 0.5) * 2, SAND, 0.45, 1.6, 1, { grow: 2, gravity: 1 });
      if (!erupt) continue;
      const near = !!focus && focus.distanceToSquared(new THREE.Vector3(g.x, y, g.z)) < 300 * 300;
      for (let n = 0; n < (near ? 5 : 2); n++) {
        this.fx.emit(g.x + (Math.random() - 0.5) * 2.5, y + 0.6, g.z + (Math.random() - 0.5) * 2.5,
          (Math.random() - 0.5) * 6, 14 + Math.random() * 16, (Math.random() - 0.5) * 6, SPICE_DUST, 0.7, 2.2 + Math.random() * 2.5, 2.4, { gravity: 6, grow: 2.6, drag: 0.7 });
      }
      if (near && Math.random() < 0.7) this.fx.emit(g.x, y + 1, g.z, (Math.random() - 0.5) * 5, 10 + Math.random() * 12, (Math.random() - 0.5) * 5, SPICE_GLOW, 1, 0.5, 1.4, { gravity: 8, grow: 0.8 });
      for (const car of this.cars) {
        if (!car.local) continue;
        const dx = car.pos.x - g.x, dz = car.pos.z - g.z;
        if (dx * dx + dz * dz > 4 * 4) continue;
        if ((this.geyserHit.get(car) ?? -9) > this.time - 2) continue;
        this.geyserHit.set(car, this.time);
        car.vy = 15;
        car.grounded = false;
        car.spice = Math.min(MAX_SPICE, car.spice + 18);
        const lp = this.lpOf(car);
        if (lp && this.phase === 'race') { this.toast(lp, MAP.words.spiceBlow, 'good'); lp.cam.shake = 0.5; this.haptic(car, [60, 40, 90], 0.7); car.score += 40; this.sfx.boost(); }
      }
    }
  }

  private pickupCheck() {
    for (const it of this.spice.items) {
      if (it.respawn > 0) continue;
      for (const car of this.cars) {
        if (!car.local) continue;
        const dx = car.pos.x - it.pos.x, dz = car.pos.z - it.pos.z, dy = car.pos.y + 1 - it.pos.y;
        if (dx * dx + dz * dz + dy * dy > 10) continue;
        it.respawn = 7;
        car.spice = Math.min(MAX_SPICE, car.spice + 9);
        if (this.lpOf(car)) { this.sfx.spice(); car.score += 5; this.haptic(car, 15, 0.15); this.addHonour(car, 0.25); }
        for (let k = 0; k < 18; k++) this.fx.emit(it.pos.x, it.pos.y, it.pos.z, (Math.random() - 0.5) * 10, Math.random() * 8, (Math.random() - 0.5) * 10, SPICE_GLOW, 1, 0.5 + Math.random() * 0.5, 0.7, { gravity: 10, grow: 0.5 });
        break;
      }
    }
    for (const w of this.waterCaches) {
      if (w.respawn > 0) continue;
      for (const car of this.cars) {
        if (!car.local || car.koT > 0 || car.armor > car.armorMax - 5) continue;
        const dx = car.pos.x - w.pos.x, dz = car.pos.z - w.pos.z, dy = car.pos.y + 1 - w.pos.y;
        if (dx * dx + dz * dz + dy * dy > 14) continue;
        w.respawn = 18;
        w.mesh.visible = false;
        car.armor = Math.min(car.armorMax, car.armor + car.armorMax * WATER_REFILL / 100);
        const lp = this.lpOf(car);
        if (lp) { this.sfx.water(); this.toast(lp, `HEALTH +${WATER_REFILL}`, 'good'); this.haptic(car, 40, 0.3); }
        for (let k = 0; k < 30; k++) this.fx.emit(w.pos.x, w.pos.y, w.pos.z, (Math.random() - 0.5) * 9, Math.random() * 10, (Math.random() - 0.5) * 9, WATER_GLOW, 1, 0.6, 0.9, { gravity: 10, grow: 0.5 });
        break;
      }
    }
  }


  /** Name the track section as this screen's player enters it. */
  private sectionBanner() {
    const lp = this.locals[0];
    if (!lp?.car || this.locals.length > 1) return;
    const sec = this.world.track.section[lp.car.idx];
    if (sec === lp.lastSection) return;
    const first = lp.lastSection === -2;
    lp.lastSection = sec;
    if (sec < 0 || first) return;
    const S = SECTIONS[sec];
    // the Shattered World says what's coming (its hazards are new); Arrakis keeps its rock / open sand line
    const sub = S.rock ? MAP.words.safe : MAP.hazards && S.tip ? S.tip : MAP.words.open;
    this.hud.banner(S.name, sub, !!S.rock);
  }

  // -------------------------------------------------------------------------
  // Worm
  // -------------------------------------------------------------------------

  /** Leader only: decide who the worm hunts, and spectacle breaches. */
  private wormDirector(dt: number) {
    if (!this.isLeader || this.worm.active || this.worm.cooldown > 0) return;
    if (this.phase === 'race') {
      const huntable = (c: Car) => !c.finished && c.koT <= 0 && c.shield <= 0 && c.wormImmune <= 0 && !this.isStale(c);
      // One rule players can see: the worm comes for whoever fills their alert meter (the leader first).
      const front = this.rankedCars().find((c) => !c.finished && !this.isStale(c));
      const candidates = this.cars
        .filter((c) => huntable(c) && c.heat >= 100)
        .sort((a, b) => Number(b === front) - Number(a === front) || Number(b.human) - Number(a.human));
      let target = candidates[0];
      // a hungry worm goes after an AI racer now and then (so it's seen), never a player who didn't call it
      this.wormHunger -= dt;
      if (!target && this.wormHunger <= 0) {
        const prey = this.cars.filter((c) => huntable(c) && !c.human && c.surface !== 'rock');
        target = front && prey.includes(front) && Math.random() < 0.8 ? front : prey[Math.floor(Math.random() * prey.length)];
        if (!target) this.wormHunger = 3; // nobody huntable right now: look again soon
      }
      if (target) {
        // it gets hungry again sooner while someone is running away with the race
        this.wormHunger = target === front ? 18 + Math.random() * 10 : 25 + Math.random() * 15;
        if (!target.human && target !== front && Math.random() < 0.5) { if (target.local) target.heat = 40; return; }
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
      const d = this.phase === 'race' ? 110 + Math.random() * 60 : 80 + Math.random() * 50;
      const at = new THREE.Vector3(ref.pos.x + f.x * d - f.z * side * 75, 0, ref.pos.z + f.z * d + f.x * side * 75);
      const clear = this.cars.every((c) => (c.pos.x - at.x) ** 2 + (c.pos.z - at.z) ** 2 > 60 * 60);
      if (clear && this.world.track.nearest(at.x, at.z, 32).i < 0) this.worm.ambientBreach(at);
    }
  }

  private markHunted(car: Car | undefined) {
    const lp = car && this.lpOf(car);
    if (!lp) return;
    lp.hunted = true;
    lp.wasHit = false;
    lp.breachDist = 999;
    if (this.phase === 'race') {
      this.toast(lp, MAP.words.signAlert, 'bad');
      this.haptic(car!, [120, 80, 120, 80, 200], 0.5);
    }
  }

  private wormHit(car: Car) {
    if (car.ride > 0 || car.ab.phase > 0) return;
    car.heat = 0;
    car.wormImmune = 3;
    const lp = this.lpOf(car);
    if (this.phase === 'race' && !car.finished && car.koT <= 0) {
      if (lp) { lp.cam.shake = 1.4; lp.wasHit = true; }
      this.knockOut(car, null, 0, 0, 'worm');
      return;
    }
    if (lp) {
      lp.cam.shake = 1.4;
      lp.wasHit = true;
      this.toast(lp, 'SWALLOWED… ALMOST', 'bad');
      this.sfx.hit();
      this.haptic(car, [250, 60, 250], 1);
    }
  }

  private wormGaveUp(car: Car) {
    const lp = this.lpOf(car);
    if (lp && this.phase === 'race') {
      this.toast(lp, MAP.words.escaped, 'good');
      this.sfx.safe();
      car.score += 150;
      this.addHonour(car, 20); // the toast above says it
      lp.hunted = false;
    }
  }

  private wormBreach(at: THREE.Vector3, colossal: boolean) {
    if (colossal) {
      for (const lp of this.locals) { lp.cam.shake = Math.max(lp.cam.shake, 0.35); if (lp.car) this.haptic(lp.car, [200, 100, 400], 0.6); }
      if (MAP.creature === 'leviathan') this.sfx.leviathan(0.6); else this.sfx.roar();
      if (this.phase === 'race') this.hud.toast(MAP.words.breach, 'bad');
      return;
    }
    for (const lp of this.locals) {
      if (!lp.car) continue;
      const d = at.distanceTo(lp.car.pos);
      if (lp.hunted && !this.worm.ambient) lp.breachDist = d;
      lp.cam.shake = Math.max(lp.cam.shake, Math.max(0, 1.2 - d / 150));
      if (d < 120) this.haptic(lp.car, Math.round(300 * (1 - d / 120)) + 50, 1 - d / 160);
    }
    const d0 = this.player ? at.distanceTo(this.player.pos) : 999;
    if (d0 < 260) { if (MAP.creature === 'leviathan') this.sfx.leviathan(1 - d0 / 320); else this.sfx.roar(); }
  }

  /** Every so often a colossal worm breaches on the horizon. Pure spectacle, local to this screen. */
  private colossusDirector(dt: number) {
    this.colossusT -= dt;
    if (this.colossusT > 0 || this.colossus.active) return;
    this.colossusT = 70 + Math.random() * 50;
    const focus = this.focusCar();
    if (!focus) return;
    const f = focus.forward;
    const a = Math.atan2(f.z, f.x) + (Math.random() - 0.5) * 1.2;
    const d = 480 + Math.random() * 200;
    const at = new THREE.Vector3(focus.pos.x + Math.cos(a) * d, 0, focus.pos.z + Math.sin(a) * d);
    const dir = new THREE.Vector3(-Math.sin(a), 0, Math.cos(a)).multiplyScalar(Math.random() < 0.5 ? 1 : -1);
    this.colossus.ambientBreach(at, dir);
  }

  /** The car this screen is mostly looking at. */
  private focusCar(): Car | undefined { return this.phase === 'lobby' && this.shot ? this.shot.car : this.player; }

  /** After a hunt ends: a real near miss = it erupted close to you and you weren't hit. */
  private settleHunts() {
    if (this.worm.state !== 'idle') return;
    for (const lp of this.locals) {
      if (!lp.hunted) continue;
      if (lp.car && !lp.wasHit && lp.breachDist < 35 && this.phase === 'race') {
        lp.car.score += 200;
        this.toast(lp, 'NEAR MISS +200', 'good');
        this.addHonour(lp.car, 15);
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
    dtRaw = Math.max(0, dtRaw);
    const dt = Math.min(0.1, dtRaw);
    this.adaptQuality(dtRaw);
    this.update(dt, Math.min(1, dtRaw)); // countdown follows the real clock even on a slow screen
    this.render(dt);
  }

  private update(dt: number, clockDt = dt) {
    this.followLeaderMap();
    this.tickPing(clockDt);
    if (!this.paused) {
      this.time += dt;
      if (this.phase === 'countdown') this.tickCountdown(clockDt);
      this.acc += dt;
      let n = 0;
      while (this.acc >= STEP && n < 6) { this.stepSim(STEP); this.acc -= STEP; n++; }
      if (n === 6) this.acc = 0;
      this.syncRaceClock();
      this.refreshResults(dt);
      this.settleHunts();
      this.animatePickups(dt);
      this.carEffects(dt);
      this.abilities.tick(dt, this.phase === 'race');
      this.rides.update(dt, this.time, this.cars, this.focusCar()?.pos ?? this.locals[0]?.cam.cam.position ?? new THREE.Vector3());
      this.trials.update(dt);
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
    const duneFocus = this.selecting ? this.showroom.spot : this.focusCar()?.pos ?? this.locals[0]?.cam.cam.position ?? new THREE.Vector3();
    this.dune.update(this.paused ? 0 : dt, this.time, duneFocus, leader?.pos ?? duneFocus);
    this.portals?.update(this.paused ? 0 : dt, this.time, duneFocus);
    (this.world.material.userData.uniforms.uTime as { value: number }).value = this.time;
    for (const c of this.cars) c.syncModel(dt, this.world);
    if (this.selecting) this.showroomFrame(dt);
    const cine = this.phase === 'lobby' ? this.cinematic() : null;
    for (const [i, lp] of this.locals.entries()) {
      if (i === 0 && this.selecting) { this.showroomCamera(lp.cam, dt); continue; }
      if (cine) { lp.cam.danger = 0; lp.cam.aim(dt, cine.desired, cine.look, cine.rate, this.world, 64); continue; }
      const car = lp.car ?? this.cars[0];
      if (!car) continue;
      let danger = 0;
      if (this.worm.active) {
        const d = this.worm.dangerPos.distanceTo(car.pos);
        danger = Math.max(0, 1 - d / (this.worm.state === 'breach' ? 140 : 100));
      }
      lp.cam.danger += (danger - lp.cam.danger) * Math.min(1, 5 * dt);
      const mode = this.phase === 'results' ? 'orbit' : this.phase === 'countdown' ? 'swoop' : 'chase';
      const tr = car && this.trialState.get(car);
      lp.cam.trial += ((tr && !tr.judged ? 1 : 0) - lp.cam.trial) * Math.min(1, 2.5 * dt); // frame the incoming worm
      lp.cam.update(dt, car, this.world, mode, Math.max(0, (this.countT - 0.6) / 3.6));
    }
    const view = this.locals[0]?.cam.cam;
    if (view) this.env.update(view, this.selecting ? this.showroom.spot : this.focusCar()?.pos ?? view.position, this.time);
    this.updateHud();
    this.boostRumble();
    const p = this.player;
    const lobbyCar = this.phase === 'lobby' && !this.selecting ? this.focusCar() : undefined;
    if (lobbyCar) this.sfx.engine(lobbyCar.speed, lobbyCar.boosting, true, 0.45); // the attract race, quietly
    else this.sfx.engine(p?.speed ?? 0, !!p?.boosting, !this.selecting && (this.phase === 'race' || this.phase === 'countdown') && !(p && p.ride > 0)); // no engine on a worm
    this.sfx.rumble(this.locals[0]?.cam.danger ?? 0);
    // broadcast my cars ~20x/s
    const now = performance.now();
    if (this.multiDisplay && now - this.lastSend > 50 && this.phase !== 'lobby') {
      this.lastSend = now;
      const mine = this.cars.filter((c) => c.local);
      if (mine.length) this.netSend({ t: 'cs', c: mine.map((c) => c.snapshot()) });
    }
  }

  /** Controllers hum while their car is boosting (refreshed a few times a second). */
  private rumbleAt = 0;
  private boostRumble() {
    const now = performance.now();
    if (now - this.rumbleAt < 110 || this.phase !== 'race' || this.paused) return;
    const lp = this.locals.find((l) => l.source.type === 'local' && l.car?.boosting && l.car.koT <= 0);
    if (!lp) return;
    this.rumbleAt = now;
    this.input.rumble(0.12, 0.32, 150);
  }

  private tickCountdown(dt: number) {
    const now = this.goAt !== null ? this.sharedNow() : null;
    // lights out together on every screen (and never later than the real clock, or than the host's GO)
    this.countT = now !== null ? Math.min(this.countT - dt, (this.goAt! - now) / 1000 + 0.6) : this.countT - dt;
    // five pairs of start lights come on one by one, then go out: GO
    const stage = Math.floor((4.2 - this.countT) / 0.65);
    this.decor.startLights.forEach((l, k) => { l.emissiveIntensity = this.countT > 0.6 && Math.floor(k / 2) < stage ? 4 : 0; });
    const c = Math.ceil(this.countT - 0.6);
    if (c !== this.lastCount && this.countT > 0.6 && c <= 3 && c >= 1) {
      this.lastCount = c;
      this.hud.countdown(String(c));
      this.sfx.count(false);
      for (const lp of this.locals) this.onHaptic(lp, 40, 0.3);
    }
    if (this.countT <= 0.6) {
      this.hud.countdown('GO!');
      this.sfx.count(true);
      for (const lp of this.locals) this.onHaptic(lp, 120, 0.7);
      this.flash = 0.25;
      this.setPhase('race');
      this.hud.showTouch(this.isTouch && this.locals.some((l) => l.source.type === 'local'));
      for (const car of this.cars) if (car.local) car.miniBoost = 0.7; // launch boost
    }
  }

  private animatePickups(dt: number) {
    const now = this.time;
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
    const Y = new THREE.Vector3(0, 1, 0);
    const near = this.focusCar()?.pos ?? new THREE.Vector3();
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
    for (const w of this.waterCaches) {
      if (w.respawn > 0) { w.respawn -= dt; if (w.respawn <= 0) w.mesh.visible = true; continue; }
      w.mesh.rotation.y = now * 1.4;
      w.mesh.position.y = w.pos.y + Math.sin(now * 2.2) * 0.3;
      if (Math.random() < 0.25 && w.pos.distanceToSquared(near) < 160 * 160) {
        this.fx.emit(w.pos.x + (Math.random() - 0.5) * 1.2, w.pos.y, w.pos.z + (Math.random() - 0.5) * 1.2, 0, 1.5 + Math.random(), 0, WATER_GLOW, 0.9, 0.35, 1.2, { gravity: -0.4, grow: 0.6 });
      }
    }
  }

  private carEffects(dt: number) {
    const tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3();
    const focus = this.focusCar()?.pos ?? this.locals[0]?.cam.cam.position ?? new THREE.Vector3();
    const mine = new Set(this.locals.map((l) => l.car));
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
        const rate = (car.surface === 'sand' ? 38 : car.surface === 'track' ? 14 : 4) * Math.min(1.5, sp / 30) * (car.drifting ? (this.isTouch ? 1.6 : 2.2) : 1)
          * (mine.has(car) ? (this.isTouch ? 0.7 : 1) : (this.isTouch ? 0.4 : 0.6));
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
          const lp = this.lpOf(car);
          if (lp && this.phase === 'race') {
            lp.cam.shake = Math.max(lp.cam.shake, Math.min(0.6, air * 0.4));
            this.haptic(car, Math.round(40 + air * 40), Math.min(1, 0.3 + air * 0.35));
            if (car.stunned <= 0) { car.score += 15; if (air > 0.8) this.toast(lp, air > 1.6 ? 'MEGA AIR!' : 'BIG AIR!', 'good'); }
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
    const c = this.locals[0]?.cam.cam.position;
    if (!c) return;
    const n = 40 * dt * (this.isTouch ? 0.45 : 1);
    for (let k = 0; k < n; k++) {
      if (Math.random() > n - k) break;
      const x = c.x + (Math.random() - 0.5) * 140, z = c.z + (Math.random() - 0.5) * 140;
      if (Math.abs(x) > 490 || Math.abs(z) > 490) continue;
      const y = this.world.height(x, z) + Math.random() * 2.5;
      this.fx.emit(x, y, z, 9 + Math.random() * 4, 0.3, 6 + Math.random() * 3, SAND, 0.2, 0.7 + Math.random() * 1.3, 2.5, { drag: 0, gravity: 0, grow: 1.4 });
    }
  }

  /** Attract-mode camera for the lobby: cut between chase, side, trackside and drone shots. */
  private cinematic() {
    const t = this.world.track;
    if (!this.cars.length) return null;
    if (!this.shot || this.time - this.shot.t > 7 || !this.cars.includes(this.shot.car)) {
      const kinds: Shot['kind'][] = ['chase', 'side', 'trackside', 'drone'];
      const car = this.cars[Math.floor(Math.random() * this.cars.length)];
      const kind = kinds[Math.floor(Math.random() * kinds.length)];
      const ahead = t.pointAt(car.idx + 40, (Math.random() < 0.5 ? -1 : 1) * (t.halfW[car.idx] + 6));
      ahead.y = this.world.height(ahead.x, ahead.z) + 1.6;
      this.shot = { kind, car, t: this.time, anchor: ahead, side: Math.random() < 0.5 ? -1 : 1 };
      for (const lp of this.locals) lp.cam.snap();
    }
    const s = this.shot, c = s.car, f = c.forward;
    const rx = -f.z, rz = f.x;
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

  // -------------------------------------------------------------------------
  // Rendering & HUD
  // -------------------------------------------------------------------------

  private layoutViewports() {
    const W = innerWidth, H = innerHeight, n = this.locals.length;
    const vps: Viewport[] = [];
    // up to 8 players: side by side, 2x2, 3x2, 4x2 (turned round on a portrait screen). An odd one out
    // doesn't leave a hole: the short row's screens are just wider.
    const long = n <= 1 ? 1 : n <= 2 ? 2 : n <= 4 ? 2 : n <= 6 ? 3 : 4; // screens along the long side
    const lines = Math.ceil(n / long);
    const land = W >= H;
    for (let r = 0, i = 0; r < lines; r++) {
      const inLine = Math.min(long, n - i), size = (land ? W : H) / inLine, depth = (land ? H : W) / lines;
      for (let k = 0; k < inLine; k++, i++) {
        vps.push(land ? { x: k * size, y: r * depth, w: size, h: depth } : { x: r * depth, y: k * size, w: depth, h: size });
      }
    }
    this.locals.forEach((lp, i) => { lp.vp = vps[i]; lp.cam.setAspect(vps[i].w / vps[i].h); });
    this.hud.setViewports(vps, this.locals.map((l) => ({ name: l.name, color: l.car?.style.primary ?? '#fff' })));
  }

  private frameNo = 0;
  private render(dt: number) {
    const r = this.renderer;
    const H = innerHeight;
    // shadows: drawn once per frame however many players share the screen; on the low tier every other frame
    r.shadowMap.autoUpdate = false;
    r.shadowMap.needsUpdate = this.tier !== 'low' || (this.frameNo++ & (this.lite ? 3 : 1)) === 0;
    // far-off cars skip their small parts; labels fade out on cars right beside you (they'd fill a phone screen)
    for (const c of this.cars) {
      let d2 = Infinity;
      for (const lp of this.locals) d2 = Math.min(d2, lp.cam.cam.position.distanceToSquared(c.pos));
      c.setFar(d2 > (this.lite ? 30 * 30 : 85 * 85));
      (c.tag.material as THREE.SpriteMaterial).opacity = THREE.MathUtils.smoothstep(Math.sqrt(d2), 7, 15);
    }
    r.setScissorTest(false);
    r.clear();
    if (this.locals.length <= 1 && this.post) {
      const lp = this.locals[0];
      const cam = lp.cam.cam;
      this.env.sky.position.copy(cam.position);
      this.fx.setViewportHeight(r.domElement.height, cam.fov);
      this.post.setCamera(cam);
      if (lp.car) lp.car.tag.visible = false; // no label over your own car
      const boost = lp.car?.boosting && this.phase === 'race' && !this.selecting ? 1 : 0;
      this.post.render(dt, { time: this.time, sun: this.env.sunScreen(cam, (x, z) => this.world.height(x, z)), boost, danger: lp.cam.danger, flash: this.flash });
      if (lp.car) lp.car.tag.visible = true;
      return;
    }
    r.setScissorTest(true);
    const pr = r.getPixelRatio();
    for (const lp of this.locals) {
      const v = lp.vp;
      r.setViewport(v.x, H - v.y - v.h, v.w, v.h);
      r.setScissor(v.x, H - v.y - v.h, v.w, v.h);
      this.env.sky.position.copy(lp.cam.cam.position);
      this.fx.setViewportHeight(v.h * pr, lp.cam.cam.fov);
      if (lp.car) lp.car.tag.visible = false;
      r.render(this.scene, lp.cam.cam);
      if (lp.car) lp.car.tag.visible = true;
    }
    r.setScissorTest(false);
  }

  private rankedCars() { return this.finalOrder(); }

  /** Per-player readout (also streamed to that player's phone). */
  playerState(lp: LocalPlayer) {
    const car = lp.car;
    const ranked = this.rankedCars();
    return {
      pos: car ? ranked.indexOf(car) + 1 : 0, total: this.cars.length,
      lap: car ? Math.max(1, Math.min(car.lap, LAPS)) : 1, laps: LAPS, time: this.raceTime,
      speed: car?.speed ?? 0, spice: car?.spice ?? 0, heat: car?.heat ?? 0,
      boosting: !!car?.boosting, danger: car && this.trialState.has(car) ? (this.trialState.get(car)!.go ? 0 : Math.min(1, this.trialState.get(car)!.t / CALL_TIME)) : lp.cam.danger, armor: car ? (car.armor / car.armorMax) * 100 : MAX_ARMOR, ko: (car?.koT ?? 0) > 0,
      order: ranked.map((c) => this.cars.indexOf(c)),
      honour: car?.honour ?? 0,
    };
  }

  /** Driver, abilities, honour, the Maker Trial and worm riding, for a player's phone controller. */
  padExtras(lp: LocalPlayer) {
    const car = lp.car;
    const racing = this.phase === 'race' || this.phase === 'countdown';
    const hero = (racing ? car?.hero : undefined) ?? HEROES[lp.hero] ?? HEROES[0]; // in the lobby: the pick, not last race's car
    const def = ABILITIES[hero.id];
    const out: Record<string, unknown> = {
      hero: hero.name, hc: hero.ui.b, atk: def.atk.name, def: def.def.name, atkB: def.atk.blurb, defB: def.def.blurb,
    };
    if (!car || !racing) return out;
    const a = car.ab;
    const tr = this.phase === 'race' ? this.trialHud(car, true) : null;
    return Object.assign(out, {
      ch: Math.floor(a.charge * 100), rd: this.abilities.ready(car) ? 1 : 0,
      on: a.guard > 0 || a.phase > 0 || a.reflect > 0 || a.rage > 0 || a.aura > 0 || a.speed > 0 || a.bash > 0 ? 1 : 0,
      th: this.phase === 'race' && car.honour >= HONOUR_MAX && !this.trialState.has(car) && car.ride <= 0 ? 1 : 0,
      hn: Math.round(car.honour), ar: Math.round((car.armor / car.armorMax) * 100), ko: car.koT > 0 ? 1 : 0,
      ride: car.ride > 0 ? +(car.ride / RIDE_TIME).toFixed(3) : 0,
      tr: tr ? { ti: tr.title, su: tr.sub, rg: tr.ring === null ? -1 : +tr.ring.toFixed(3), st: tr.state ?? '' } : 0,
    });
  }

  minimapData(lp?: LocalPlayer) {
    return {
      cars: this.cars.map((c) => ({ x: c.pos.x, z: c.pos.z, color: c.hero.ui.b, mine: lp ? c === lp.car : this.locals.some((l) => l.car === c) })),
      worm: this.worm.active ? { x: this.worm.dangerPos.x, z: this.worm.dangerPos.z } : null,
    };
  }

  private updateHud() {
    const c0 = this.locals[0]?.car;
    if (c0 && !this.selecting && (this.phase === 'race' || this.phase === 'countdown')) {
      const def = ABILITIES[c0.hero.id], a = c0.ab;
      this.hud.setAbility({
        icon: abilityIcon(c0.hero), atk: def.atk.name, def: def.def.name, charge: a.charge, ready: this.abilities.ready(c0),
        active: a.guard > 0 || a.phase > 0 || a.reflect > 0 || a.rage > 0 || a.aura > 0 || a.speed > 0 || a.bash > 0,
        ride: c0.ride > 0 ? c0.ride / RIDE_TIME : 0, color: c0.hero.livery.glow,
        thumper: this.phase === 'race' && c0.honour >= HONOUR_MAX && !this.trialState.has(c0) && c0.ride <= 0,
        honour: c0.honour,
      });
    } else this.hud.setAbility(null);
    this.hud.setTrial(c0 && this.phase === 'race' ? this.trialHud(c0) : null);
    if (this.phase === 'lobby' || this.selecting) return;
    this.locals.forEach((lp, i) => this.hud.update(this.playerState(lp), i));
    const mm = this.minimapData();
    this.hud.drawMinimap(mm.cars, mm.worm);
  }

  resize() {
    const w = innerWidth, h = innerHeight;
    const pr = Math.min(devicePixelRatio, this.ratio);
    if (Math.abs(this.renderer.getPixelRatio() - pr) > 0.001) this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, false);
    this.post?.setSize(w, h);
    this.layoutViewports();
  }
}

export { emptyInput };
