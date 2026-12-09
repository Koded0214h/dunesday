import * as THREE from 'three';
import { MAP } from './maps';
import type { World } from './world';
import type { Car } from './car';
import type { Particles } from './fx';

type State = 'idle' | 'stalk' | 'tell' | 'breach';

/** Worm decisions, made by the session leader and mirrored on every other screen. */
export type WormEvent =
  | { e: 'hunt'; id: string; side: number; st: number }
  | { e: 'tell'; x: number; z: number; sx: number; sz: number }
  | { e: 'giveup' }
  | { e: 'amb'; x: number; z: number; a: number };

/** What the game needs from whatever hunts on the open ground (the sandworm, or the leviathan). */
export interface Hunter {
  readonly model: { root: THREE.Object3D };
  readonly mound: THREE.Object3D;
  state: 'idle' | 'stalk' | 'tell' | 'breach';
  target: Car | null;
  ambient: boolean;
  cooldown: number;
  authority: boolean;
  readonly colossal: boolean;
  onHit: (car: Car) => void;
  onBreach: (pos: THREE.Vector3, colossal: boolean) => void;
  onGiveUp: (car: Car) => void;
  onEvent: (e: WormEvent) => void;
  readonly lastBreach: THREE.Vector3;
  readonly active: boolean;
  readonly dangerPos: THREE.Vector3;
  readonly telling: boolean;
  hunt(car: Car, sideSign?: number, stalkTime?: number): boolean;
  apply(ev: WormEvent, carById: (id: string) => Car | undefined): void;
  forceIdle(): void;
  ambientBreach(at: THREE.Vector3, dir?: THREE.Vector3): void;
  update(dt: number, cars: Car[]): void;
}

const SAND = new THREE.Color(MAP.dust.sand);
const SAND_DARK = new THREE.Color(MAP.dust.dark);
const SAND_PALE = new THREE.Color(MAP.dust.pale);

import { WormBody, buildHead, type WormHead } from './wormModel';
export { WormBody, buildHead, type WormHead };

// ---------------------------------------------------------------------------
// Sandworm
// ---------------------------------------------------------------------------

/**
 * It hunts whatever made the most vibration (the car whose tremor maxed out):
 *  stalk  — a travelling sand bulge closes in on the target for a few seconds
 *  tell   — the spot is locked and the sand starts to swirl: swerve now
 *  breach — it erupts where the target was heading, arcs over and dives
 * Rock is safe: reach rock while being stalked and the worm gives up.
 * A `colossal` worm is spectacle only: it breaches far away and never hits anyone.
 */
export class Worm {
  readonly model: { root: THREE.Group };
  readonly mound: THREE.Mesh;
  state: State = 'idle';
  target: Car | null = null;
  ambient = false;
  private t = 0;
  private stalkTime = 2.6;
  private side = new THREE.Vector3();
  private p0 = new THREE.Vector3();
  private dir = new THREE.Vector3();
  private readonly head = new THREE.Vector3();
  private readonly segs: THREE.Vector3[] = [];
  private hit = new Set<Car>();
  private body: WormBody;
  private headModel: WormHead;
  private moundBase: Float32Array;
  readonly moundPos = new THREE.Vector3(0, -100, 0);
  cooldown = 6;
  onHit: (car: Car) => void = () => {};
  onBreach: (pos: THREE.Vector3, colossal: boolean) => void = () => {};
  onGiveUp: (car: Car) => void = () => {};
  /** Authority (the session leader) decides transitions; other screens just mirror them. */
  authority = true;
  /** Fired on the authority for every decision, so it can be broadcast. */
  onEvent: (e: WormEvent) => void = () => {};
  /** Where the last breach erupted (for near-miss checks). */
  readonly lastBreach = new THREE.Vector3(0, -999, 0);

  private readonly R: number;
  private readonly SEG: number;
  private readonly SP: number;
  private readonly arc: number;
  private readonly run: number;
  private readonly dur: number;

  constructor(private world: World, private fx: Particles, readonly colossal = false) {
    this.R = colossal ? 24 : 7.2;
    this.SEG = colossal ? 30 : 38;
    this.SP = colossal ? 13 : 4.2;
    this.arc = colossal ? 150 : 40;
    this.run = colossal ? 420 : 118;
    this.dur = colossal ? 7.5 : 3.6;
    this.body = new WormBody(this.R, this.SEG);
    this.headModel = buildHead(this.R);
    const root = new THREE.Group();
    root.add(this.body.mesh, this.headModel.group);
    root.visible = false;
    this.model = { root };
    for (let i = 0; i < this.SEG; i++) this.segs.push(new THREE.Vector3(0, -400, 0));

    // the travelling sand bulge: a polar grid draped on the dunes every frame
    const NR = 12, NA = 36;
    const pos: number[] = [], col: number[] = [], idx: number[] = [];
    pos.push(0, 0, 0); col.push(0.85, 0.62, 0.4);
    for (let r = 1; r <= NR; r++) for (let a = 0; a < NA; a++) {
      const ang = (a / NA) * Math.PI * 2, rr = r / NR;
      pos.push(Math.cos(ang) * rr, 0, Math.sin(ang) * rr);
      const crack = Math.abs(Math.sin(ang * 7 + r * 1.7)) > 0.93 && r < NR - 1 ? 0.55 : 1;
      col.push(0.87 * crack, 0.63 * crack, 0.4 * crack);
    }
    for (let a = 0; a < NA; a++) idx.push(0, 1 + ((a + 1) % NA), 1 + a);
    for (let r = 1; r < NR; r++) for (let a = 0; a < NA; a++) {
      const a2 = (a + 1) % NA;
      const i0 = 1 + (r - 1) * NA + a, i1 = 1 + (r - 1) * NA + a2, i2 = 1 + r * NA + a, i3 = 1 + r * NA + a2;
      idx.push(i0, i3, i2, i0, i1, i3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    this.moundBase = new Float32Array(pos);
    this.mound = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }));
    this.mound.frustumCulled = false;
    this.mound.receiveShadow = true;
    this.mound.castShadow = true;
    this.mound.visible = false;
  }

  get active() { return this.state !== 'idle'; }
  get dangerPos() { return this.state === 'breach' ? this.head : this.moundPos; }
  get telling() { return this.state === 'tell'; }

  hunt(car: Car, sideSign = Math.random() < 0.5 ? -1 : 1, stalkTime = 2.4 + Math.random() * 0.8) {
    if (this.state !== 'idle' || this.colossal || car.wormImmune > 0) return false;
    this.state = 'stalk';
    this.target = car;
    this.ambient = false;
    this.t = 0;
    this.stalkTime = stalkTime;
    const f = car.forward;
    this.side.set(-f.z * sideSign, 0, f.x * sideSign);
    this.mound.visible = true;
    if (this.authority) this.onEvent({ e: 'hunt', id: car.id, side: sideSign, st: stalkTime });
    return true;
  }

  /** Mirror an event decided by the authority. */
  apply(ev: WormEvent, carById: (id: string) => Car | undefined) {
    if (ev.e === 'hunt') {
      const car = carById(ev.id);
      if (!car) return;
      this.forceIdle();
      const imm = car.wormImmune;
      car.wormImmune = 0;
      this.hunt(car, ev.side, ev.st);
      car.wormImmune = imm;
    } else if (ev.e === 'tell') {
      this.beginTell(new THREE.Vector3(ev.x, 0, ev.z), new THREE.Vector3(ev.sx, 0, ev.sz));
    } else if (ev.e === 'giveup') {
      const t = this.target;
      this.giveUp();
      if (t) this.onGiveUp(t);
    } else if (ev.e === 'amb') {
      this.forceIdle();
      this.ambient = true;
      this.target = null;
      this.startBreach(new THREE.Vector3(ev.x, 0, ev.z), new THREE.Vector3(Math.cos(ev.a), 0, Math.sin(ev.a)));
    }
  }

  /** Drop whatever it was doing (new race / resync). */
  forceIdle() {
    this.state = 'idle';
    this.mound.visible = false;
    this.model.root.visible = false;
    this.target = null;
  }

  /** Spectacle breach somewhere visible but not on top of anyone. */
  ambientBreach(at: THREE.Vector3, dir?: THREE.Vector3) {
    if (this.state !== 'idle') return;
    if (!this.colossal && this.world.inRock(at.x, at.z, 12)) return;
    this.ambient = true;
    this.target = null;
    const a = dir ? Math.atan2(dir.z, dir.x) : Math.random() * Math.PI * 2;
    this.startBreach(at, new THREE.Vector3(Math.cos(a), 0, Math.sin(a)));
    // the colossus is local scenery; ordinary worms are shared with the session
    if (this.authority && !this.colossal) this.onEvent({ e: 'amb', x: Math.round(at.x), z: Math.round(at.z), a: +a.toFixed(3) });
  }

  private startBreach(p: THREE.Vector3, dir: THREE.Vector3) {
    this.state = 'breach';
    this.t = 0;
    this.p0.copy(p);
    this.dir.copy(dir).setY(0).normalize();
    this.hit.clear();
    this.mound.visible = false;
    const g = this.groundAt(p.x, p.z);
    const deep = this.R * 2.2;
    for (let i = 0; i < this.SEG; i++) this.segs[i].set(p.x - this.dir.x * i * 0.3, g - deep - i * this.SP, p.z - this.dir.z * i * 0.3);
    this.head.set(p.x, g - deep, p.z);
    this.model.root.visible = true;
    this.lastBreach.set(p.x, g, p.z);
    const burstAt = new THREE.Vector3(p.x, g, p.z);
    const k = this.colossal ? 3 : 1;
    this.fx.burst(burstAt, 110, 30 * k, SAND, 3.5 * k);
    this.fx.burst(burstAt, 50, 18 * k, SAND_DARK, 5 * k);
    this.fx.burst(burstAt, 40, 40 * k, SAND_PALE, 2 * k);
    this.onBreach(burstAt, this.colossal);
  }

  private groundAt(x: number, z: number) {
    return Math.abs(x) < 490 && Math.abs(z) < 490 ? this.world.height(x, z) : 8;
  }

  update(dt: number, cars: Car[]) {
    this.cooldown = Math.max(0, this.cooldown - dt);
    if (this.state === 'stalk') this.updateStalk(dt);
    else if (this.state === 'tell') this.updateTell(dt);
    else if (this.state === 'breach') this.updateBreach(dt, cars);
  }

  private drapeMound(x: number, z: number, size: number, height: number, wobble: number) {
    const pos = this.mound.geometry.attributes.position as THREE.BufferAttribute;
    const b = this.moundBase;
    for (let i = 0; i < pos.count; i++) {
      const lx = b[i * 3], lz = b[i * 3 + 2];
      const r = Math.hypot(lx, lz);
      const wx = x + lx * size, wz = z + lz * size;
      const bulge = height * (1 - r * r) ** 2 * (1 + 0.12 * Math.sin(r * 18 - this.t * 22 + Math.atan2(lz, lx) * 3) * wobble);
      pos.setXYZ(i, wx, this.groundAt(wx, wz) + bulge + 0.05, wz);
    }
    pos.needsUpdate = true;
    this.mound.geometry.computeVertexNormals();
  }

  private updateStalk(dt: number) {
    const car = this.target!;
    this.t += dt;
    const k = this.t / this.stalkTime;
    const lead = 0.85;
    const dist = 85 * (1 - k) + 5;
    this.moundPos.set(car.pos.x + car.vel.x * lead * k + this.side.x * dist, 0, car.pos.z + car.vel.z * lead * k + this.side.z * dist);
    const g = this.groundAt(this.moundPos.x, this.moundPos.z);
    this.moundPos.y = g;
    const s = 5 + k * 6;
    this.drapeMound(this.moundPos.x, this.moundPos.z, s, 1.4 + k * 2.4, 1);
    for (let i = 0; i < 5; i++) {
      this.fx.emit(
        this.moundPos.x + (Math.random() - 0.5) * s * 1.6, g + 0.6, this.moundPos.z + (Math.random() - 0.5) * s * 1.6,
        (Math.random() - 0.5) * 5, 3 + Math.random() * 5, (Math.random() - 0.5) * 5,
        SAND, 0.6, 2.5 + Math.random() * 2.5, 1.3, { grow: 2.2, gravity: 4 },
      );
    }
    if (!this.authority) return; // transitions come from the leader
    if (this.world.inRock(car.pos.x, car.pos.z, -4) || car.wormImmune > 0) {
      this.giveUp(); this.onGiveUp(car); this.onEvent({ e: 'giveup' }); return;
    }
    if (this.t >= this.stalkTime) {
      const p = new THREE.Vector3(car.pos.x + car.vel.x * 0.75, 0, car.pos.z + car.vel.z * 0.75);
      if (this.world.inRock(p.x, p.z, 8)) { this.giveUp(); this.onGiveUp(car); this.onEvent({ e: 'giveup' }); return; }
      this.beginTell(p, this.side);
      this.onEvent({ e: 'tell', x: +p.x.toFixed(2), z: +p.z.toFixed(2), sx: +this.side.x.toFixed(3), sz: +this.side.z.toFixed(3) });
    }
  }

  /** Lock the spot and show a swirling sand vortex: the player's cue to swerve. */
  private beginTell(p: THREE.Vector3, side: THREE.Vector3) {
    this.state = 'tell';
    this.t = 0;
    this.side.copy(side);
    this.p0.set(p.x, this.groundAt(p.x, p.z), p.z);
    this.moundPos.copy(this.p0);
    this.mound.visible = true;
  }

  private updateTell(dt: number) {
    this.t += dt;
    const k = this.t / 0.75;
    this.drapeMound(this.p0.x, this.p0.z, 11 + k * 4, 1 + k * 3.5, 2);
    for (let i = 0; i < 8; i++) {
      const a = Math.random() * Math.PI * 2, r = 4 + Math.random() * 9;
      this.fx.emit(
        this.p0.x + Math.cos(a) * r, this.p0.y + 0.4, this.p0.z + Math.sin(a) * r,
        -Math.sin(a) * 11 - Math.cos(a) * 3, 1 + Math.random() * 4, Math.cos(a) * 11 - Math.sin(a) * 3,
        SAND, 0.6, 1.6 + Math.random() * 1.8, 0.8, { grow: 1.8, gravity: 2 },
      );
    }
    if (this.t >= 0.75) this.startBreach(this.p0, this.side.clone().negate());
  }

  private giveUp() {
    this.state = 'idle';
    this.mound.visible = false;
    this.target = null;
    this.cooldown = 4;
  }

  private updateBreach(dt: number, cars: Car[]) {
    this.t += dt;
    const T = this.dur, A = this.arc, run = this.run;
    const u = this.t / T;
    const hx = this.p0.x + this.dir.x * run * u;
    const hz = this.p0.z + this.dir.z * run * u;
    const g = this.groundAt(hx, hz);
    const deep = this.R * 2.2;
    const rise = u < 1 ? Math.sin(Math.PI * Math.pow(u, 0.72)) : -Math.sin(Math.PI * Math.min(1, (u - 1) * 0.8)) * 1.5;
    const prev = this.head.clone();
    this.head.set(hx, g - deep + (A + deep) * rise, hz);

    // rope-follow body
    this.segs[0].copy(this.head);
    for (let i = 1; i < this.SEG; i++) {
      const a = this.segs[i - 1], b = this.segs[i];
      const d = b.distanceTo(a);
      if (d > this.SP) b.lerp(a, 1 - this.SP / d);
    }
    this.body.update(this.segs);

    // head faces where it is going; the mouth blooms open at the top of the arc
    const v = this.head.clone().sub(prev);
    const hm = this.headModel;
    hm.group.position.copy(this.head);
    if (v.lengthSq() > 1e-6) hm.group.lookAt(this.head.clone().add(v));
    const open = u < 0.12 ? u / 0.12 : u < 0.6 ? 1 : Math.max(0, 1 - (u - 0.6) / 0.3);
    const flex = Math.sin(this.t * 9) * 0.05;
    for (const p of hm.petals) p.rotation.x = -open * 1.05 - flex;
    hm.throat.emissiveIntensity = 0.4 + open * 1.6;

    // sand pouring where the body breaks the surface, and off the exposed body
    const R = this.R;
    const pourRate = this.colossal ? 0.5 : 0.4;
    for (let i = 0; i < this.SEG; i++) {
      const sp = this.segs[i];
      const sg = this.groundAt(sp.x, sp.z);
      if (Math.abs(sp.y - sg) < R && Math.random() < pourRate) {
        const sz = this.colossal ? 3 : 1;
        this.fx.emit(
          sp.x + (Math.random() - 0.5) * R * 1.6, sg + 0.5, sp.z + (Math.random() - 0.5) * R * 1.6,
          (Math.random() - 0.5) * 8 * sz, (5 + Math.random() * 8) * sz, (Math.random() - 0.5) * 8 * sz,
          Math.random() < 0.5 ? SAND : SAND_DARK, 0.75, (3 + Math.random() * 4) * sz, 1.8, { grow: 2.4, gravity: 7 },
        );
      }
      if (sp.y > sg + R && Math.random() < 0.18) {
        const a = Math.random() * Math.PI * 2;
        this.fx.emit(sp.x + Math.cos(a) * R * 0.8, sp.y - R * 0.6, sp.z + Math.sin(a) * R * 0.8, 0, -2, 0,
          SAND_PALE, 0.65, this.colossal ? 4 : 1.8, 1.5, { gravity: 16, grow: 1.6 });
      }
    }

    // collisions (never for the colossus)
    if (!this.colossal) {
      for (const car of cars) {
        if (this.hit.has(car) || car.wormImmune > 0) continue;
        for (let i = 0; i < this.SEG; i += 2) {
          const sp = this.segs[i];
          const r = R * (1 - (i / this.SEG) * 0.48) + car.radius + (i === 0 ? 1.5 : 0);
          if (sp.distanceToSquared(car.pos) < r * r) {
            this.hit.add(car);
            const away = car.pos.clone().sub(sp).setY(0);
            if (away.lengthSq() < 0.01) away.copy(this.dir);
            away.normalize();
            car.knock(away, 17);
            this.onHit(car);
            break;
          }
        }
      }
    }

    // finished when the tail is back under the sand
    const tail = this.segs[this.SEG - 1];
    if (this.t > T && tail.y < this.groundAt(tail.x, tail.z) - R - 1) {
      this.state = 'idle';
      this.model.root.visible = false;
      this.target = null;
      this.cooldown = 5 + Math.random() * 4;
    }
  }
}
