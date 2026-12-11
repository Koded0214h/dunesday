import * as THREE from 'three';
import { buildCar, type CarModel } from './cars';
import { buildDriver, type Hero, type Rig } from './heroes';
import type { World, Surface } from './world';

export interface CarInput {
  steer: number; // -1 left .. +1 right
  throttle: number; // 0..1
  brake: number; // 0..1 (also reverse)
  drift: boolean;
  boost: boolean;
  /** Countdown / lobby: brake to a stop but never roll into reverse. */
  hold?: boolean;
}

export const emptyInput = (): CarInput => ({ steer: 0, throttle: 0, brake: 0, drift: false, boost: false });

export interface CarStyle { name: string; primary: string; secondary: string }

/** Snapshot of a car sent over the network. */
export interface NetState {
  x: number; y: number; z: number; vx: number; vy: number; vz: number;
  yaw: number; yawRate: number; steer: number;
  boosting: boolean; drifting: boolean; grounded: boolean; stunned: boolean;
  lap: number; idx: number; finished: boolean; finishTime: number;
  heat: number; armor: number; spice: number; at: number;
  /** Points so far (shown on every screen's results). */
  score?: number;
  ko: boolean; shield: boolean; immune: boolean; riding: boolean;
}

const GRAVITY = 24; // heavier than real life — snappier jumps
const SURFACE: Record<Surface, { top: number; grip: number; drag: number }> = {
  track: { top: 38, grip: 9, drag: 0.12 },
  rock: { top: 40, grip: 10, drag: 0.1 },
  sand: { top: 29, grip: 5.5, drag: 0.55 },
};
export const BOOST_EXTRA = 16;
export const SPICE_BURN = 24; // per second while boosting
export const MAX_SPICE = 100;
export const SPICE_REGEN = 3.5; // per second, once you've stopped boosting for a moment
export const SPICE_REGEN_DELAY = 1.5;
export const MAX_ARMOR = 100;
export const KO_TIME = 1.5; // seconds out of action before the respawn (short: you're back driving fast)
export const SHIELD_TIME = 3; // can't be knocked out again right after a respawn
export const RIDE_TIME = 10; // seconds on a sandworm at most (BRAKE jumps off sooner)
/** The longest a hit can rattle you: a stun is a short wobble you can still steer through, never lost control. */
export const STUN_MAX = 0.7;
/** A ridden sandworm: far faster than any car (a boosting buggy does ~55 m/s), the same for every hero. */
export const RIDE_TOP = 92; // m/s ≈ 330 km/h
const RIDE_ACCEL = 46;
/** How fast the rider can swing the worm across the road (m/s at full lock). */
const RIDE_SWING = 30;

/** Hero ability state. Timers (seconds) count down on every screen; effects only matter on the owner's. */
export interface AbilityState {
  charge: number; // 0..1, full = ready
  guard: number; // blocks every hit and knockout
  phase: number; // intangible: no collisions, nothing touches it
  aura: number; // lightning: zaps cars that touch it
  reflect: number; // hits bounce back at whoever threw them
  rage: number; // unstoppable: immune, rams hit three times as hard, faster
  bash: number; // charging shield: knocks over whatever it touches
  speed: number; // faster top speed
  slow: number; // slowed (smoke, stings)
  grip: number; // can't be stunned or knocked about
}
export const emptyAbility = (): AbilityState => ({ charge: 0, guard: 0, phase: 0, aura: 0, reflect: 0, rage: 0, bash: 0, speed: 0, slow: 0, grip: 0 });

const _f = new THREE.Vector3();
const _r = new THREE.Vector3();
const _n = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _qb = new THREE.Quaternion();
const _e = new THREE.Euler();

export class Car {
  readonly model: CarModel;
  readonly driver: Rig;
  readonly style: CarStyle;
  /** Small per-hero handling differences (all close to 1 so nobody is unbeatable). */
  readonly k = { top: 1, accel: 1, grip: 1, boost: 1 };
  readonly pos = new THREE.Vector3();
  readonly vel = new THREE.Vector3();
  yaw = 0;
  yawRate = 0;
  vy = 0;
  grounded = true;
  airTime = 0;
  surface: Surface = 'track';

  spice = 35;
  heat = 0; // worm attention 0..100

  // knockouts
  armor = MAX_ARMOR;
  koT = 0; // > 0 while knocked out (counts down to the respawn)
  shield = 0; // > 0 while protected after a respawn
  armorMax = MAX_ARMOR;
  // hero abilities + worm riding (cars are rebuilt every race, so these reset on their own)
  readonly ab: AbilityState = emptyAbility();
  ride = 0; // seconds left riding a sandworm
  honour = 0; // Fremen honour toward the Maker Trial (real players only)
  lastAir = 0; // airtime of the jump in progress (for honour on landing)
  rideStartAt = -1e9; // performance.now() when a ride began (remote cars)
  /** While riding: position along the course (fractional sample index, -1 = not yet on it) and lane (m, + right). */
  rideS = -1;
  rideLane = 0;
  rideV = 0; // the worm's own speed (m/s)
  hitCd = 0; // short gap between counted hits
  lastHitBy: string | null = null;

  boosting = false;
  drifting = false;
  driftDir = 0;
  driftTime = 0;
  miniBoost = 0;
  stunned = 0; // seconds of wobble after a hit (steering and throttle weakened, never gone)
  spin = 0; // visual spin during stun
  landingKick = 0;
  driftBoosted = false;
  /** Seconds since the boost button was last held (spice recharges after a short pause). */
  boostIdle = 0;

  // race state
  lap = 0;
  idx = 0; // nearest track sample
  lastGoodIdx = 0;
  progress = 0; // lap + idx/N, for ranking
  finished = false;
  finishTime = 0;
  offTrackTime = 0;
  score = 0;
  // checkpoint sectors: a lap only counts if you passed them in order
  sector = 0;
  nextSector = 0;
  wormImmune = 0; // seconds of grace after a respawn/hit
  /** Gravity as a fraction of normal (the Shattered World's Gravity Well is weaker). */
  grav = 1;
  /** Seconds before this car can go through another portal. */
  portalCool = 0;
  resetCooldown = 0;
  stuckT = 0;
  edgeT = 0;
  /** Latest state received over the network (remote cars only). */
  net: NetState | null = null;

  input: CarInput = emptyInput();
  readonly up = new THREE.Vector3(0, 1, 0);
  private bodyRoll = 0;
  private bodyPitch = 0;
  private wheelSpin = 0;
  private steerVis = 0;
  readonly radius = 2.1;
  topMul = 1; // AI skill / rubber-banding
  private visLift = 0;

  /**
   * @param id     stable id shared across the session (e.g. "3:0" = display 3, player 0; "ai:2")
   * @param hero   which hero drives it: car model, livery and handling
   * @param human  driven by a person (vs AI)
   * @param local  simulated on this device (false = mirrored from the network)
   * @param label  name shown over the car (the player's name; defaults to the hero's)
   */
  constructor(readonly id: string, readonly hero: Hero, readonly human: boolean, public local: boolean, label = hero.name) {
    this.style = { name: label, primary: hero.ui.a, secondary: hero.ui.b };
    this.model = buildCar(hero.car, hero.livery);
    this.driver = buildDriver(hero, this.model);
    this.wheelOffsets = this.model.wheelOffsets;
    const st = hero.stats;
    this.k.top = 0.955 + 0.018 * st.speed;
    this.k.accel = 0.9 + 0.035 * st.accel;
    this.k.grip = 0.88 + 0.04 * st.handling;
    this.k.boost = 0.9 + 0.035 * st.boost;
    // small parts (mirrors, lamps, bolts, fingers): no shadow, and dropped when the car is far away
    const flame = this.model.flame;
    this.model.root.updateMatrixWorld(true);
    const ws = new THREE.Vector3();
    this.model.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      let p: THREE.Object3D | null = m;
      while (p) { if (p === flame) return; p = p.parent; }
      if (!m.geometry.boundingSphere) m.geometry.computeBoundingSphere();
      m.getWorldScale(ws);
      if (m.geometry.boundingSphere!.radius * Math.max(ws.x, ws.y, ws.z) < 0.3) { m.castShadow = false; this.details.push(m); }
    });
    this.tag = buildNameTag(label, hero.ui.a, human);
    this.tag.position.y = new THREE.Box3().setFromObject(this.model.root).max.y + 0.9; // trucks are taller than buggies
    this.model.root.add(this.tag);
  }

  /** Floating name label above the car (hidden in the driver's own view). */
  readonly tag: THREE.Sprite;
  private readonly details: THREE.Mesh[] = [];
  private far = false;
  /** Level of detail: far from every camera, the small parts aren't drawn. */
  setFar(far: boolean) {
    if (far === this.far) return;
    this.far = far;
    for (const m of this.details) m.visible = !far;
  }

  get forward() { return _f.set(Math.sin(this.yaw), 0, Math.cos(this.yaw)); }
  get speed() { return Math.hypot(this.vel.x, this.vel.z); }

  place(p: THREE.Vector3, yaw: number, world: World) {
    this.pos.set(p.x, world.height(p.x, p.z), p.z);
    this.vel.set(0, 0, 0);
    this.vy = 0;
    this.yaw = yaw;
    this.yawRate = 0;
    this.stunned = 0;
    this.spin = 0;
    world.normal(p.x, p.z, this.up);
    this.syncModel(0);
  }

  /** Worm hit / big impact. */
  knock(dir: THREE.Vector3, power: number) {
    const firm = this.ab.grip > 0 || this.ride > 0; // iron grip / riding a worm: barely moves
    const k = firm ? 0.25 : 1;
    this.vel.x += dir.x * power * k;
    this.vel.z += dir.z * power * k;
    if (firm) return;
    this.vy = Math.max(this.vy, power * 0.9);
    this.grounded = false;
    this.stunned = Math.max(this.stunned, 0.6);
    this.yawRate = (Math.random() < 0.5 ? -1 : 1) * 4;
  }

  /**
   * Ride height under the chassis: samples all four wheels and rides on the higher axle,
   * so the body never sinks into a dune crest. Also fills `wheelH` for orientation.
   */
  readonly wheelH = [0, 0, 0, 0]; // FL, FR, RL, RR
  groundAt(world: World, x: number, z: number) {
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
    const rx = -fz, rz = fx;
    const W = this.wheelOffsets;
    for (let k = 0; k < 4; k++) {
      const [lat, lon] = W[k];
      this.wheelH[k] = world.height(x + fx * lon + rx * lat, z + fz * lon + rz * lat);
    }
    const h = this.wheelH;
    return Math.max(world.height(x, z), (h[0] + h[1]) / 2, (h[2] + h[3]) / 2);
  }
  private readonly wheelOffsets: [number, number][];

  /**
   * Riding Shai-Hulud: the worm runs the course on its own at a speed no car can match, and nothing
   * stops it (rocks, walls and cars are the game's problem, not the physics'). The rider swings it
   * across the road (and out over the verges) to line up whoever is ahead.
   */
  private rideStep(dt: number, world: World) {
    const t = world.track;
    const N = t.N, ds = t.length / N;
    this.stunned = 0;
    this.boosting = false;
    this.drifting = false;
    if (this.rideS < 0) { // climbing on: start from wherever the car is
      const pr = t.project(this.pos.x, this.pos.z, 250);
      this.rideS = pr ? pr.f : this.idx;
      const hw = pr ? pr.halfW : t.halfW[this.idx];
      this.rideLane = Math.max(-(hw + 5), Math.min(hw + 5, pr ? pr.lateral : 0));
      this.rideV = Math.hypot(this.vel.x, this.vel.z);
    }
    const v = this.rideV = this.rideV < RIDE_TOP ? Math.min(RIDE_TOP, this.rideV + RIDE_ACCEL * dt) : RIDE_TOP;
    const s0 = Math.floor(this.rideS), u = this.rideS - s0;
    const i0 = t.wrap(s0), i1 = t.wrap(s0 + 1);
    const hw = t.halfW[i0] + (t.halfW[i1] - t.halfW[i0]) * u;
    // between canyon walls it stays inside them (the cliffs aren't scenery you can see through); out in the
    // open it can swing well past the verges; in the last moments it eases back onto the road for the handoff
    const ending = this.ride < 1.2;
    const lim = t.wall[i0] ? hw - 2.5 : ending ? hw - 2 : hw + 6;
    const want = this.rideLane + this.input.steer * RIDE_SWING * dt;
    this.rideLane = Math.abs(want) <= lim ? want : this.rideLane + (Math.sign(want) * lim - this.rideLane) * Math.min(1, 6 * dt);
    this.rideS = (this.rideS + (v * dt) / ds) % N;
    const a = t.pointAt(i0, this.rideLane, _r), b = t.pointAt(i1, this.rideLane, _n);
    const tx = a.x + (b.x - a.x) * u, tz = a.z + (b.z - a.z) * u;
    // glide onto the line (a short, smooth lag also rounds off the hairpins)
    const k = 1 - Math.exp(-11 * dt);
    const nx = this.pos.x + (tx - this.pos.x) * k, nz = this.pos.z + (tz - this.pos.z) * k;
    const vx = (nx - this.pos.x) / dt, vz = (nz - this.pos.z) / dt;
    this.vel.set(vx, 0, vz);
    this.pos.x = nx;
    this.pos.z = nz;
    if (vx * vx + vz * vz > 1) {
      let dy = Math.atan2(vx, vz) - this.yaw;
      dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      const turn = dy * Math.min(1, 14 * dt);
      this.yaw += turn;
      this.yawRate = turn / dt;
    }
    // it swims through the dunes: straight up any rise, eases down into dips, never takes off
    const g = this.groundAt(world, this.pos.x, this.pos.z);
    this.pos.y = g > this.pos.y ? g : this.pos.y + (g - this.pos.y) * Math.min(1, 12 * dt);
    this.vy = 0;
    this.grounded = true;
    this.airTime = 0;
    this.surface = world.surfaceAt(this.pos.x, this.pos.z);
  }

  step(dt: number, world: World) {
    if (this.ride > 0) { this.rideStep(dt, world); return; }
    this.rideS = -1;
    const inp = this.input;
    const ground = this.groundAt(world, this.pos.x, this.pos.z);
    this.surface = world.surfaceAt(this.pos.x, this.pos.z);
    const surf = SURFACE[this.surface];
    // rattled by a hit: weaker for a moment, but the player is always driving
    const control = this.stunned > 0 ? 0.4 : 1;
    if (this.stunned > 0) this.stunned -= dt;

    const f = this.forward.clone();
    _r.set(-f.z, 0, f.x); // right
    let vf = this.vel.x * f.x + this.vel.z * f.z;
    let vl = this.vel.x * _r.x + this.vel.z * _r.z;

    // Boost
    const wantsBoost = inp.boost && this.spice > 0 && control > 0;
    this.boosting = wantsBoost || this.miniBoost > 0;
    if (wantsBoost) this.spice = Math.max(0, this.spice - (SPICE_BURN / this.k.boost) * dt);
    if (this.miniBoost > 0) this.miniBoost -= dt;
    const surge = this.ab.speed > 0 || this.ab.rage > 0 ? 1.18 : 1;
    const drag = this.ab.slow > 0 ? 0.62 : 1;
    const top = (surf.top * this.topMul * this.k.top + (this.boosting ? BOOST_EXTRA * this.k.boost : 0)) * surge * drag;

    const nearGround = this.pos.y - ground < 0.6;
    if (nearGround) {
      // Engine / brake
      const throttle = inp.throttle * control;
      const brake = inp.brake * control;
      const accel = 24 * this.k.accel * (1 - Math.max(0, vf) / top) + (this.boosting ? 20 : 0);
      if (throttle > 0) vf += throttle * Math.max(accel, this.boosting ? 6 : -10) * dt;
      if (vf > top) vf += (top - vf) * Math.min(1, 1.5 * dt); // ease down after boost
      if (brake > 0) {
        if (vf > 1) vf -= 38 * brake * dt;
        else if (inp.hold) vf -= vf * Math.min(1, 8 * dt);
        else vf = Math.max(-11, vf - 16 * brake * dt);
      }
      vf -= vf * surf.drag * dt;
      if (throttle === 0 && brake === 0) vf -= vf * 0.6 * dt;

      // Drift: low lateral grip while held + steering
      const steerAbs = Math.abs(inp.steer);
      if (inp.drift && control > 0 && vf > 14 && (steerAbs > 0.25 || this.drifting)) {
        if (!this.drifting) {
          this.drifting = true;
          this.driftDir = Math.sign(inp.steer) || 1;
          this.driftTime = 0;
        }
        this.driftTime += dt;
      } else if (this.drifting) {
        this.drifting = false;
        if (this.driftTime > 0.7) { this.miniBoost = Math.min(1.6, 0.4 + this.driftTime * 0.45); this.driftBoosted = true; } // drift → mini turbo
      }
      const grip = this.drifting ? 1.6 : surf.grip * this.k.grip;
      vl *= Math.exp(-grip * dt);

      // Steering (yaw decreases for a right turn: forward=(sin,0,cos))
      const sp = Math.abs(vf);
      let steerRate = 2.3 * Math.min(1, sp / 7) * (1 - 0.38 * Math.min(1, sp / 50));
      let steer = inp.steer * control;
      if (this.drifting) steer = this.driftDir * 0.55 + steer * 0.75;
      if (this.drifting) steerRate *= 1.3;
      const target = -steer * steerRate * Math.sign(vf || 1);
      // rattled: the spin dies away more slowly, but your steering still pulls it round
      this.yawRate += (target - this.yawRate) * Math.min(1, (this.stunned > 0 ? 3 : 10) * dt);

      // Slope gravity pulls you down dune faces
      world.normal(this.pos.x, this.pos.z, _n);
      const gx = GRAVITY * _n.y * _n.x * 0.55, gz = GRAVITY * _n.y * _n.z * 0.55;
      this.vel.set(f.x * vf + _r.x * vl + gx * dt, 0, f.z * vf + _r.z * vl + gz * dt);
    } else {
      // Airborne: keep momentum, a little air steering
      this.yawRate += (-inp.steer * control * 1.2 - this.yawRate) * Math.min(1, 3 * dt);
      this.vel.x *= 1 - 0.05 * dt;
      this.vel.z *= 1 - 0.05 * dt;
    }
    this.yaw += this.yawRate * dt;
    if (this.stunned > 0) this.spin += this.yawRate * dt;

    // Integrate
    const prevCentre = world.height(this.pos.x, this.pos.z);
    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.z * dt;
    const newGround = this.groundAt(world, this.pos.x, this.pos.z);
    // vertical follow speed from the centre height (smooth), not the 4-wheel max (which jumps
    // when the supporting axle switches and caused micro-hops)
    const slopeVy = Math.max(-30, Math.min(18, (world.height(this.pos.x, this.pos.z) - prevCentre) / dt));
    this.vy -= GRAVITY * this.grav * dt;
    this.pos.y += this.vy * dt;
    if (this.pos.y <= newGround) {
      if (!this.grounded && this.airTime > 0.35) {
        const impact = slopeVy - this.vy;
        this.landingKick = Math.min(1, impact / 20);
        if (impact < 16 && this.stunned <= 0) this.miniBoost = Math.max(this.miniBoost, 0.5); // clean landing
      }
      const landing = !this.grounded;
      this.pos.y = newGround;
      // follow terrain; launching happens when it falls away. Touching down onto higher ground (a lip,
      // a wall) must not fling the car upward, so the first contact takes almost no upward speed.
      this.vy = Math.min(slopeVy, landing ? 2 : 18);
      this.grounded = true;
      this.airTime = 0;
    } else if (this.pos.y - newGround > 0.25) {
      this.grounded = false;
      this.airTime += dt;
    }

    // World bounds
    const lim = 470;
    if (Math.abs(this.pos.x) > lim) { this.pos.x = Math.sign(this.pos.x) * lim; this.vel.x *= -0.3; }
    if (Math.abs(this.pos.z) > lim) { this.pos.z = Math.sign(this.pos.z) * lim; this.vel.z *= -0.3; }
  }

  /** Follow the latest network snapshot (remote cars): extrapolate a little, then ease toward it. */
  applyNet(dt: number, world: World) {
    const n = this.net;
    if (!n) return;
    const age = Math.min(0.25, (performance.now() - n.at) / 1000);
    const tx = n.x + n.vx * age, tz = n.z + n.vz * age;
    const k = 1 - Math.exp(-14 * dt);
    if ((tx - this.pos.x) ** 2 + (tz - this.pos.z) ** 2 > 30 * 30) {
      this.pos.set(tx, n.y, tz); // teleport (respawn)
    } else {
      this.pos.x += (tx - this.pos.x) * k;
      this.pos.z += (tz - this.pos.z) * k;
      this.pos.y += (n.y + n.vy * age - this.pos.y) * k;
    }
    const g = this.groundAt(world, this.pos.x, this.pos.z);
    if (this.pos.y < g) this.pos.y = g;
    this.vel.set(n.vx, 0, n.vz);
    this.vy = n.vy;
    let dy = n.yaw + n.yawRate * age - this.yaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.yaw += dy * k;
    this.yawRate = n.yawRate;
    this.input.steer = n.steer;
    this.boosting = n.boosting;
    this.drifting = n.drifting;
    this.grounded = n.grounded;
    this.stunned = n.stunned ? 0.5 : 0;
    this.lap = n.lap;
    this.idx = n.idx;
    this.finished = n.finished;
    this.finishTime = n.finishTime;
    this.heat = n.heat;
    this.spice = n.spice;
    if (typeof n.score === 'number') this.score = n.score;
    this.koT = n.ko ? Math.max(this.koT, 0.1) : 0;
    this.shield = n.shield ? Math.max(this.shield, 0.1) : 0;
    this.wormImmune = n.immune ? Math.max(this.wormImmune, 0.3) : 0; // respawn grace on the owner's screen
    // the owner's flag is the truth, except right after the 'ride' message (a snapshot sent just before it may still arrive)
    if (n.riding) this.ride = Math.max(this.ride, 0.6);
    else if (this.ride > 0.05 && performance.now() - this.rideStartAt > 800) this.ride = 0.01;
  }

  snapshot(): (number | string)[] {
    const flags = (this.boosting ? 1 : 0) | (this.drifting ? 2 : 0) | (this.grounded ? 4 : 0) | (this.finished ? 8 : 0) | (this.stunned > 0 ? 16 : 0) | (this.koT > 0 ? 32 : 0) | (this.shield > 0 ? 64 : 0) | (this.wormImmune > 0 ? 128 : 0) | (this.ride > 0 ? 256 : 0);
    const r = (v: number, p = 100) => Math.round(v * p) / p;
    return [this.id, r(this.pos.x), r(this.pos.y), r(this.pos.z), r(this.vel.x), r(this.vy), r(this.vel.z),
      r(this.yaw, 1000), r(this.yawRate, 1000), r(this.input.steer), flags, this.lap, this.idx,
      r(this.finishTime, 1000), Math.round(this.heat), Math.round(this.armor), Math.round(this.spice), Math.round(this.score)];
  }

  static parseSnapshot(a: (number | string)[]): { id: string; s: NetState } {
    const f = a[10] as number;
    return {
      id: a[0] as string,
      s: {
        x: a[1] as number, y: a[2] as number, z: a[3] as number, vx: a[4] as number, vy: a[5] as number, vz: a[6] as number,
        yaw: a[7] as number, yawRate: a[8] as number, steer: a[9] as number,
        boosting: !!(f & 1), drifting: !!(f & 2), grounded: !!(f & 4), finished: !!(f & 8), stunned: !!(f & 16), ko: !!(f & 32), shield: !!(f & 64), immune: !!(f & 128), riding: !!(f & 256),
        lap: a[11] as number, idx: a[12] as number, finishTime: a[13] as number,
        heat: a[14] as number, armor: a[15] as number, spice: a[16] as number, at: performance.now(),
        score: typeof a[17] === 'number' ? a[17] : undefined,
      },
    };
  }

  /** Update the visual model (call once per rendered frame). */
  syncModel(dt: number, world?: World) {
    const m = this.model;
    if (world && this.grounded) {
      // plane through the four wheel contacts
      this.groundAt(world, this.pos.x, this.pos.z);
      const h = this.wheelH;
      const pitch = ((h[0] + h[1]) - (h[2] + h[3])) / 2 / 2.8; // rise per metre forward
      const roll = ((h[1] + h[3]) - (h[0] + h[2])) / 2 / 2.55; // rise per metre to the right
      const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
      // n = up - pitch*forward - roll*right
      _n.set(-pitch * fx - roll * -fz, 1, -pitch * fz - roll * fx).normalize();
    } else _n.set(0, 1, 0);
    this.up.lerp(_n, Math.min(1, (this.grounded ? 12 : 2) * dt)).normalize();
    const f = _f.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    // basis: y = up, z = forward projected onto ground plane
    const z = f.clone().addScaledVector(this.up, -f.dot(this.up)).normalize();
    const x = new THREE.Vector3().crossVectors(this.up, z).normalize();
    _m.makeBasis(x, this.up, z);
    _q.setFromRotationMatrix(_m);
    m.root.position.copy(this.pos);
    // Twisted dune crests can't be matched by one plane: lift the model so no wheel sinks in.
    if (world && this.grounded) {
      let lift = 0;
      for (let k = 0; k < 4; k++) {
        const [lat, lon] = this.wheelOffsets[k];
        const local = new THREE.Vector3(lat, 0, lon).applyQuaternion(_q);
        lift = Math.max(lift, this.wheelH[k] - (this.pos.y + local.y));
      }
      // rise instantly, settle smoothly
      this.visLift = lift > this.visLift ? lift : this.visLift + (lift - this.visLift) * Math.min(1, 12 * dt);
    } else this.visLift *= Math.exp(-8 * dt);
    m.root.position.y += Math.max(0, this.visLift);
    m.root.quaternion.copy(_q);

    // Body juice: roll into turns, squat on throttle, nose up in the air
    const sp = this.speed;
    const vf = this.vel.x * f.x + this.vel.z * f.z;
    const targetRoll = -this.yawRate * Math.min(1, sp / 25) * (this.drifting ? 0.12 : 0.07);
    const targetPitch = (this.boosting ? -0.06 : 0) + (this.grounded ? 0 : -0.05) - this.landingKick * 0.12;
    this.landingKick *= Math.exp(-6 * dt);
    this.bodyRoll += (targetRoll - this.bodyRoll) * Math.min(1, 8 * dt);
    this.bodyPitch += (targetPitch - this.bodyPitch) * Math.min(1, 8 * dt);
    // knocked out: barrel-roll through the air
    const koRoll = this.koT > 0 ? (KO_TIME - this.koT) * 9 : 0;
    _e.set(this.bodyPitch, 0, this.bodyRoll + koRoll);
    _qb.setFromEuler(_e);
    m.body.quaternion.copy(_qb);
    // freshly respawned: blink while the shield is up
    m.body.visible = !(this.shield > 0 && Math.floor(performance.now() / 90) % 2 === 0);

    this.wheelSpin += vf * dt;
    for (const w of m.wheels) w.rotation.x = this.wheelSpin / (w.userData.r || 0.62);
    this.steerVis += (-this.input.steer * 0.45 - this.steerVis) * Math.min(1, 12 * dt);
    for (const s of m.steer) s.rotation.y = this.drifting ? -this.driftDir * 0.3 : this.steerVis;
    m.steeringWheel.rotation.z = this.steerVis * 2.2;
    // driver leans into the turn and gets thrown about on landings
    const d = this.driver;
    d.head.rotation.z += (-this.yawRate * 0.06 - d.head.rotation.z) * Math.min(1, 6 * dt);
    d.spine.rotation.z = this.bodyRoll * -1.6;
    d.chest.rotation.x = -this.landingKick * 0.25;

    m.flame.visible = this.boosting;
    if (this.boosting) {
      for (const f of m.flame.children) {
        const s = 0.8 + Math.random() * 0.5;
        f.scale.set(s, s, 0.7 + Math.random() * 0.8);
      }
    }
    const tm = m.tank.material as THREE.MeshStandardMaterial;
    tm.emissiveIntensity = 0.3 + (this.spice / MAX_SPICE) * 1.8;
  }
}

/** A camera-facing label with the driver's name, tinted with their livery colour. */
function buildNameTag(name: string, color: string, human: boolean): THREE.Sprite {
  const text = (name || '?').slice(0, 16);
  const fs = 56, padX = 28, h = 84;
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d')!;
  const font = `800 ${fs}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  ctx.font = font;
  const w = Math.ceil(ctx.measureText(text).width) + padX * 2 + 18;
  c.width = w; c.height = h;
  ctx.font = font;
  // pill background
  ctx.fillStyle = 'rgba(20, 14, 10, 0.62)';
  const r = h / 2 - 6;
  ctx.beginPath();
  ctx.roundRect(3, 6, w - 6, h - 12, r);
  ctx.fill();
  // livery dot
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(padX + 4, h / 2, 10, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = human ? '#fff6e8' : 'rgba(255, 246, 232, 0.72)';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, padX + 22, h / 2 + 3);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, fog: false, toneMapped: false });
  const s = new THREE.Sprite(mat);
  const worldH = human ? 0.95 : 0.8;
  s.scale.set(worldH * (w / h), worldH, 1);
  s.position.set(0, 3.4, 0);
  s.renderOrder = 10;
  s.castShadow = false;
  return s;
}
