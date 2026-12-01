import * as THREE from 'three';
import { buildWorm, type WormModel } from './models';
import type { World } from './world';
import type { Car } from './car';
import type { Particles } from './fx';

type State = 'idle' | 'stalk' | 'tell' | 'breach';

export type WormEvent =
  | { e: 'hunt'; id: string; side: number; st: number }
  | { e: 'tell'; x: number; z: number; sx: number; sz: number }
  | { e: 'giveup' }
  | { e: 'amb'; x: number; z: number; a: number };

const SEGMENTS = 34;
const SPACING = 3.0;
const RADIUS = 4.6;
const SAND = new THREE.Color('#d9a066');
const SAND_DARK = new THREE.Color('#a8703f');

/**
 * A sandworm. It hunts whatever made the most vibration (the car whose heat maxed out):
 *  stalk  — a travelling sand mound closes in on the target for a few seconds
 *  breach — it erupts under where the target is heading, arcs over and dives
 * Rock is safe: if the target reaches rock while being stalked, the worm gives up.
 */
export class Worm {
  readonly model: WormModel;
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
  readonly moundPos = new THREE.Vector3(0, -100, 0);
  cooldown = 6;
  /** Fired when a worm hits a car. */
  onHit: (car: Car) => void = () => {};
  onBreach: (pos: THREE.Vector3) => void = () => {};
  onGiveUp: (car: Car) => void = () => {};
  /** Authority (the session leader) decides transitions; other screens just mirror them. */
  authority = true;
  /** Fired on the authority for every decision, so it can be broadcast. */
  onEvent: (e: WormEvent) => void = () => {};
  /** Where the last breach erupted (for near-miss checks). */
  readonly lastBreach = new THREE.Vector3(0, -999, 0);

  constructor(private world: World, private fx: Particles) {
    this.model = buildWorm(SEGMENTS, RADIUS);
    this.model.root.visible = false;
    for (let i = 0; i < SEGMENTS; i++) this.segs.push(new THREE.Vector3(0, -200, 0));
    const g = new THREE.SphereGeometry(1, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2);
    this.mound = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: '#d5a06a', roughness: 1, flatShading: true }));
    this.mound.visible = false;
    this.mound.receiveShadow = true;
  }

  get active() { return this.state !== 'idle'; }
  /** World position of the danger (mound or head) for warnings/camera shake. */
  get dangerPos() { return this.state === 'breach' ? this.head : this.moundPos; }
  get telling() { return this.state === 'tell'; }

  hunt(car: Car, sideSign = Math.random() < 0.5 ? -1 : 1, stalkTime = 2.4 + Math.random() * 0.8) {
    if (this.state !== 'idle' || car.wormImmune > 0) return false;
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
  ambientBreach(at: THREE.Vector3) {
    if (this.state !== 'idle' || this.world.inRock(at.x, at.z, 10)) return;
    this.ambient = true;
    this.target = null;
    const a = Math.random() * Math.PI * 2;
    this.startBreach(at, new THREE.Vector3(Math.cos(a), 0, Math.sin(a)));
    if (this.authority) this.onEvent({ e: 'amb', x: Math.round(at.x), z: Math.round(at.z), a: +a.toFixed(3) });
  }

  private startBreach(p: THREE.Vector3, dir: THREE.Vector3) {
    this.state = 'breach';
    this.t = 0;
    this.p0.copy(p);
    this.dir.copy(dir).setY(0).normalize();
    this.hit.clear();
    this.mound.visible = false;
    const g = this.world.height(p.x, p.z);
    for (let i = 0; i < SEGMENTS; i++) this.segs[i].set(p.x, g - 14 - i * SPACING, p.z);
    this.head.set(p.x, g - 14, p.z);
    this.model.root.visible = true;
    this.lastBreach.set(p.x, g, p.z);
    const burstAt = new THREE.Vector3(p.x, g, p.z);
    this.fx.burst(burstAt, 70, 26, SAND, 3);
    this.fx.burst(burstAt, 24, 12, SAND_DARK, 4);
    this.onBreach(burstAt);
  }

  update(dt: number, cars: Car[]) {
    this.cooldown = Math.max(0, this.cooldown - dt);
    if (this.state === 'stalk') this.updateStalk(dt);
    else if (this.state === 'tell') this.updateTell(dt);
    else if (this.state === 'breach') this.updateBreach(dt, cars);
  }

  private updateStalk(dt: number) {
    const car = this.target!;
    this.t += dt;
    const k = this.t / this.stalkTime;
    // lead the target so the breach lands where it is going
    const lead = 0.85;
    const dist = 80 * (1 - k) + 4;
    this.moundPos.set(
      car.pos.x + car.vel.x * lead * k + this.side.x * dist,
      0,
      car.pos.z + car.vel.z * lead * k + this.side.z * dist,
    );
    const g = this.world.height(this.moundPos.x, this.moundPos.z);
    this.moundPos.y = g;
    this.mound.position.set(this.moundPos.x, g - 0.6, this.moundPos.z);
    const s = 3 + k * 5;
    this.mound.scale.set(s, 1.2 + k * 1.8 + Math.sin(this.t * 18) * 0.25, s);
    // dust kicked up by the burrowing worm
    for (let i = 0; i < 4; i++) {
      this.fx.emit(
        this.moundPos.x + (Math.random() - 0.5) * s * 2, g + 0.5, this.moundPos.z + (Math.random() - 0.5) * s * 2,
        (Math.random() - 0.5) * 4, 3 + Math.random() * 4, (Math.random() - 0.5) * 4,
        SAND, 0.6, 2.5 + Math.random() * 2, 1.2, { grow: 2, gravity: 4 },
      );
    }
    if (!this.authority) return; // transitions come from the leader
    if (this.world.inRock(car.pos.x, car.pos.z, -4) || car.wormImmune > 0) {
      this.giveUp();
      this.onGiveUp(car);
      this.onEvent({ e: 'giveup' });
      return;
    }
    if (this.t >= this.stalkTime) {
      const p = new THREE.Vector3(car.pos.x + car.vel.x * 0.75, 0, car.pos.z + car.vel.z * 0.75);
      if (this.world.inRock(p.x, p.z, 6)) {
        this.giveUp();
        this.onGiveUp(car);
        this.onEvent({ e: 'giveup' });
        return;
      }
      this.beginTell(p, this.side);
      this.onEvent({ e: 'tell', x: +p.x.toFixed(2), z: +p.z.toFixed(2), sx: +this.side.x.toFixed(3), sz: +this.side.z.toFixed(3) });
    }
  }

  /** Lock the spot and show a swirling sand vortex — the player's cue to swerve. */
  private beginTell(p: THREE.Vector3, side: THREE.Vector3) {
    this.state = 'tell';
    this.t = 0;
    this.side.copy(side);
    this.p0.set(p.x, this.world.height(p.x, p.z), p.z);
    this.moundPos.copy(this.p0);
    this.mound.visible = true;
  }

  private updateTell(dt: number) {
    this.t += dt;
    const k = this.t / 0.7;
    this.mound.position.set(this.p0.x, this.p0.y - 1.2 + k * 0.8, this.p0.z);
    this.mound.scale.set(7 + k * 3, 1 + k * 1.5, 7 + k * 3);
    for (let i = 0; i < 6; i++) {
      const a = Math.random() * Math.PI * 2, r = 4 + Math.random() * 6;
      this.fx.emit(
        this.p0.x + Math.cos(a) * r, this.p0.y + 0.3, this.p0.z + Math.sin(a) * r,
        -Math.sin(a) * 9 - Math.cos(a) * 2, 1 + Math.random() * 3, Math.cos(a) * 9 - Math.sin(a) * 2,
        SAND, 0.55, 1.5 + Math.random() * 1.5, 0.8, { grow: 1.6, gravity: 2 },
      );
    }
    if (this.t >= 0.7) this.startBreach(this.p0, this.side.clone().negate());
  }

  private giveUp() {
    this.state = 'idle';
    this.mound.visible = false;
    this.target = null;
    this.cooldown = 4;
  }

  private updateBreach(dt: number, cars: Car[]) {
    this.t += dt;
    const T = 3.0, A = 24, run = 72;
    const u = this.t / T;
    const hx = this.p0.x + this.dir.x * run * u;
    const hz = this.p0.z + this.dir.z * run * u;
    const g = this.world.height(hx, hz);
    const rise = u < 1 ? Math.sin(Math.PI * Math.pow(u, 0.75)) : -Math.sin(Math.PI * Math.min(1, (u - 1) * 0.8)) * 1.5;
    const prev = this.head.clone();
    this.head.set(hx, g - 14 + (A + 14) * rise, hz);

    // rope-follow body
    this.segs[0].copy(this.head);
    for (let i = 1; i < SEGMENTS; i++) {
      const a = this.segs[i - 1], b = this.segs[i];
      const d = b.distanceTo(a);
      if (d > SPACING) b.lerp(a, 1 - SPACING / d);
    }

    // place meshes
    const m = this.model;
    const v = this.head.clone().sub(prev);
    if (v.lengthSq() > 1e-6) m.head.lookAt(this.head.clone().add(v));
    m.head.position.copy(this.head);
    const open = u < 0.15 ? u / 0.15 : u < 0.55 ? 1 : Math.max(0, 1 - (u - 0.55) / 0.3);
    for (const p of m.petals) p.rotation.x = -open * 0.9;
    for (let i = 0; i < SEGMENTS; i++) {
      const s = m.segments[i];
      s.position.copy(this.segs[i]);
      const ahead = i === 0 ? this.head.clone().add(v) : this.segs[i - 1];
      s.lookAt(ahead);
      // sand pouring where the body breaks the surface
      const sg = this.world.height(this.segs[i].x, this.segs[i].z);
      if (Math.abs(this.segs[i].y - sg) < RADIUS && Math.random() < 0.35) {
        this.fx.emit(
          this.segs[i].x + (Math.random() - 0.5) * 6, sg + 0.5, this.segs[i].z + (Math.random() - 0.5) * 6,
          (Math.random() - 0.5) * 6, 4 + Math.random() * 6, (Math.random() - 0.5) * 6,
          SAND, 0.7, 3 + Math.random() * 3, 1.5, { grow: 2.2, gravity: 6 },
        );
      }
      // falling sand off the exposed body
      if (this.segs[i].y > sg + RADIUS && Math.random() < 0.12) {
        this.fx.emit(this.segs[i].x, this.segs[i].y - RADIUS, this.segs[i].z, 0, -2, 0, SAND, 0.6, 1.6, 1.2, { gravity: 14 });
      }
    }

    // collisions
    for (const car of cars) {
      if (this.hit.has(car) || car.wormImmune > 0) continue;
      for (let i = 0; i < SEGMENTS; i += 2) {
        const sp = this.segs[i];
        const r = RADIUS * (1 - (i / SEGMENTS) * 0.55) + car.radius + (i === 0 ? 1 : 0);
        if (sp.distanceToSquared(car.pos) < r * r) {
          this.hit.add(car);
          const away = car.pos.clone().sub(sp).setY(0);
          if (away.lengthSq() < 0.01) away.copy(this.dir);
          away.normalize();
          car.knock(away, 16);
          this.onHit(car);
          break;
        }
      }
    }

    // finished when the tail is back under the sand
    const tail = this.segs[SEGMENTS - 1];
    if (this.t > T && tail.y < this.world.height(tail.x, tail.z) - RADIUS - 1) {
      this.state = 'idle';
      this.model.root.visible = false;
      this.target = null;
      this.cooldown = 5 + Math.random() * 4;
    }
  }
}
