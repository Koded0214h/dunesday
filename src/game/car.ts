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
}

export const emptyInput = (): CarInput => ({ steer: 0, throttle: 0, brake: 0, drift: false, boost: false });

export interface CarStyle { name: string; primary: string; secondary: string }

const GRAVITY = 24; // heavier than real life — snappier jumps
const SURFACE: Record<Surface, { top: number; grip: number; drag: number }> = {
  track: { top: 38, grip: 9, drag: 0.12 },
  rock: { top: 40, grip: 10, drag: 0.1 },
  sand: { top: 29, grip: 5.5, drag: 0.55 },
};
export const BOOST_EXTRA = 16;
export const SPICE_BURN = 24; // per second while boosting
export const MAX_SPICE = 100;
export const MAX_WATER = 100;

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
  water = MAX_WATER;
  heat = 0; // worm attention 0..100

  boosting = false;
  drifting = false;
  driftDir = 0;
  driftTime = 0;
  miniBoost = 0;
  stunned = 0; // seconds of lost control
  dehydrated = 0;
  spin = 0; // visual spin during stun
  landingKick = 0;
  driftBoosted = false;

  // race state
  lap = 0;
  idx = 0; // nearest track sample
  lastGoodIdx = 0;
  progress = 0; // lap + idx/N, for ranking
  finished = false;
  finishTime = 0;
  offTrackTime = 0;
  score = 0;

  input: CarInput = emptyInput();
  readonly up = new THREE.Vector3(0, 1, 0);
  private bodyRoll = 0;
  private bodyPitch = 0;
  private wheelSpin = 0;
  private steerVis = 0;
  readonly radius = 2.1;
  topMul = 1; // AI skill / rubber-banding
  private visLift = 0;

  constructor(readonly hero: Hero, public isPlayer: boolean) {
    this.style = { name: hero.name, primary: hero.ui.a, secondary: hero.ui.b };
    this.model = buildCar(hero.car, hero.livery);
    this.driver = buildDriver(hero, this.model);
    this.wheelOffsets = this.model.wheelOffsets;
    const st = hero.stats;
    this.k.top = 0.955 + 0.018 * st.speed;
    this.k.accel = 0.9 + 0.035 * st.accel;
    this.k.grip = 0.88 + 0.04 * st.handling;
    this.k.boost = 0.9 + 0.035 * st.boost;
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
    this.vel.x += dir.x * power;
    this.vel.z += dir.z * power;
    this.vy = Math.max(this.vy, power * 0.9);
    this.grounded = false;
    this.stunned = 1.8;
    this.yawRate = (Math.random() < 0.5 ? -1 : 1) * 7;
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

  step(dt: number, world: World) {
    const inp = this.input;
    const ground = this.groundAt(world, this.pos.x, this.pos.z);
    this.surface = world.surfaceAt(this.pos.x, this.pos.z);
    const surf = SURFACE[this.surface];
    const control = this.stunned > 0 || this.dehydrated > 0 ? 0 : 1;
    if (this.stunned > 0) this.stunned -= dt;
    if (this.dehydrated > 0) this.dehydrated -= dt;

    const f = this.forward.clone();
    _r.set(-f.z, 0, f.x); // right
    let vf = this.vel.x * f.x + this.vel.z * f.z;
    let vl = this.vel.x * _r.x + this.vel.z * _r.z;

    // Boost
    const wantsBoost = inp.boost && this.spice > 0 && control > 0;
    this.boosting = wantsBoost || this.miniBoost > 0;
    if (wantsBoost) this.spice = Math.max(0, this.spice - (SPICE_BURN / this.k.boost) * dt);
    if (this.miniBoost > 0) this.miniBoost -= dt;
    const top = surf.top * this.topMul * this.k.top + (this.boosting ? BOOST_EXTRA * this.k.boost : 0);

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
      if (this.stunned > 0) this.yawRate *= Math.exp(-1.5 * dt);
      else this.yawRate += (target - this.yawRate) * Math.min(1, 10 * dt);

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
    const prevGround = ground;
    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.z * dt;
    const newGround = this.groundAt(world, this.pos.x, this.pos.z);
    const slopeVy = (newGround - prevGround) / dt;
    this.vy -= GRAVITY * dt;
    this.pos.y += this.vy * dt;
    if (this.pos.y <= newGround) {
      if (!this.grounded && this.airTime > 0.35) {
        const impact = slopeVy - this.vy;
        this.landingKick = Math.min(1, impact / 20);
        if (impact < 16 && this.stunned <= 0) this.miniBoost = Math.max(this.miniBoost, 0.5); // clean landing
      }
      this.pos.y = newGround;
      this.vy = Math.min(slopeVy, 18); // follow terrain; launching happens when it falls away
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
    _e.set(this.bodyPitch, 0, this.bodyRoll);
    _qb.setFromEuler(_e);
    m.body.quaternion.copy(_qb);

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
