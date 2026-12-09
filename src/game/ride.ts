import * as THREE from 'three';
import { MAP } from './maps';
import { WormBody, buildHead, type WormHead } from './worm';
import { buildRider, type HeroFigure } from './heroes';
import type { Car } from './car';
import type { World } from './world';
import type { Particles } from './fx';

/**
 * The Water of Life: drink it and you ride Shai-Hulud.
 * The car keeps driving (that's what the physics, network and lap logic see); visually it becomes a
 * sandworm with the hero standing on its back, maker hooks in hand. The body follows the car's path.
 */
const R = 5.4; // worm radius
const SEG = 26;
const SP = 3.0; // spacing between spine points
const RISE = 0.8; // seconds to erupt
const DIVE = 1.1; // seconds to sink once the ride is over
export const HEAD_AHEAD = 4.8; // the mouth is this far in front of the car

const SAND = new THREE.Color(MAP.dust.sand);
const SAND_PALE = new THREE.Color(MAP.dust.pale);
const LIFE_GLOW = new THREE.Color(0.5, 1.8, 3.2);

class RideWorm {
  readonly body = new WormBody(R, SEG);
  readonly head: WormHead = buildHead(R);
  readonly segs: THREE.Vector3[] = [];
  readonly trail: THREE.Vector3[] = [];
  t = 0;
  dive = -1; // ≥ 0 once sinking

  constructor(readonly car: Car, readonly rider: HeroFigure) {
    for (let i = 0; i < SEG; i++) this.segs.push(new THREE.Vector3());
    const f = car.forward;
    for (let k = 0; k < 40; k++) this.trail.push(car.pos.clone().addScaledVector(f, -k * 1.5));
  }
}

export class RideWorms {
  private active = new Map<Car, RideWorm>();
  private riders = new Map<string, HeroFigure>();
  private cars: Car[] = [];

  constructor(private scene: THREE.Scene, private world: World, private fx: Particles) {}

  isActive(car: Car) { return this.active.has(car); }

  /** Where the mouth is (what gets eaten). */
  headOf(car: Car, out = new THREE.Vector3()) {
    return out.copy(car.pos).addScaledVector(car.forward, HEAD_AHEAD);
  }

  start(car: Car) {
    const old = this.active.get(car);
    if (old) { old.dive = -1; return; }
    let rider = this.riders.get(car.id);
    if (!rider) {
      rider = buildRider(car.hero);
      rider.root.scale.setScalar(2.1); // a touch larger than life so you can see who's riding
      this.riders.set(car.id, rider);
    }
    const w = new RideWorm(car, rider);
    this.scene.add(w.body.mesh, w.head.group, rider.root);
    rider.root.visible = true;
    this.active.set(car, w);
    // the sand erupts as it comes up underneath
    const p = car.pos;
    for (let k = 0; k < 90; k++) {
      const a = Math.random() * Math.PI * 2, v = 6 + Math.random() * 16;
      this.fx.emit(p.x + Math.cos(a) * 3, p.y + 0.5, p.z + Math.sin(a) * 3, Math.cos(a) * v, 8 + Math.random() * 16, Math.sin(a) * v,
        Math.random() < 0.5 ? SAND : SAND_PALE, 0.8, 3 + Math.random() * 4, 1.8, { grow: 2.4, gravity: 9, drag: 1.2 });
    }
    for (let k = 0; k < 30; k++) this.fx.emit(p.x, p.y + 1.5, p.z, (Math.random() - 0.5) * 8, 4 + Math.random() * 8, (Math.random() - 0.5) * 8, LIFE_GLOW, 1, 0.6, 1, { gravity: 4 });
  }

  /** Drop everything (new race). */
  clear() {
    for (const w of this.active.values()) this.remove(w);
    this.active.clear();
  }

  private remove(w: RideWorm) {
    this.scene.remove(w.body.mesh, w.head.group, w.rider.root);
    w.car.model.root.visible = true;
  }

  update(dt: number, time: number, cars: Car[], focus: THREE.Vector3) {
    this.cars = cars;
    for (const car of cars) if (car.ride > 0 && !this.active.has(car)) this.start(car); // a ride we only heard about late
    for (const [car, w] of this.active) {
      w.t += dt;
      if (car.ride <= 0 && w.dive < 0) {
        w.dive = 0;
        car.model.root.visible = true;
        w.rider.root.visible = false;
        // the car bursts out of the sand as the worm goes down
        for (let k = 0; k < 50; k++) {
          const a = Math.random() * Math.PI * 2;
          this.fx.emit(car.pos.x, car.pos.y + 0.5, car.pos.z, Math.cos(a) * 9, 3 + Math.random() * 6, Math.sin(a) * 9, SAND, 0.7, 2.5, 1.3, { grow: 2.2, gravity: 6 });
        }
      }
      if (w.dive >= 0) {
        w.dive += dt;
        if (w.dive > DIVE) { this.remove(w); this.active.delete(car); continue; }
      } else {
        car.model.root.visible = false;
        // remember the path so the body can follow it
        const last = w.trail[0];
        if (last.distanceToSquared(car.pos) > 0.8 * 0.8) {
          w.trail.unshift(car.pos.clone());
          if (w.trail.length > 140) w.trail.pop();
        }
      }
      this.pose(w, time);
      const close = focus.distanceToSquared(car.pos) < 260 * 260;
      if (close && w.dive < 0) this.spray(w);
    }
  }

  private ground(x: number, z: number) { return Math.abs(x) < 495 && Math.abs(z) < 495 ? this.world.height(x, z) : 0; }

  private pose(w: RideWorm, time: number) {
    const car = w.car;
    const f = car.forward;
    const rise = Math.min(1, w.t / RISE);
    const sink = w.dive >= 0 ? w.dive / DIVE : 0;
    const off = -2.4 * R * (1 - easeOut(rise)) - 2.6 * R * sink * sink;
    // spine: the mouth ahead of the car, then back along the path it took
    const head = w.dive >= 0 ? w.segs[0] : car.pos.clone().addScaledVector(f, HEAD_AHEAD);
    if (w.dive < 0) w.segs[0].copy(head);
    let want = 0;
    let i = 1;
    let acc = 0;
    const from = w.dive >= 0 ? w.segs[1].clone() : car.pos.clone();
    const pts = [from, ...w.trail];
    for (let k = 0; k < pts.length - 1 && i < SEG; k++) {
      const a = pts[k], b = pts[k + 1];
      const L = a.distanceTo(b);
      while (i < SEG && want <= acc + L) {
        const t = L > 1e-4 ? (want - acc) / L : 0;
        w.segs[i].copy(a).lerp(b, t);
        i++;
        want = (i - 1) * SP;
      }
      acc += L;
    }
    const back = pts[pts.length - 1];
    for (; i < SEG; i++) w.segs[i].copy(back).addScaledVector(f, -(i - 1) * SP + acc);
    // half buried in the sand, rolling gently; the head rears up
    for (let k = 0; k < SEG; k++) {
      const s = w.segs[k];
      const g = this.ground(s.x, s.z);
      // the head rears, the neck eases down into the sand, then the back rolls along half buried
      const lift = k === 0 ? 0.3 * R + Math.sin(time * 5) * 0.08 * R : k === 1 ? 0.02 * R : k === 2 ? -0.22 * R : -0.36 * R + Math.sin(time * 2.4 - k * 0.45) * 0.07 * R;
      s.y = g + lift + off;
    }
    w.body.update(w.segs);
    const d = w.segs[0].clone().sub(w.segs[1]).normalize();
    w.head.group.position.copy(w.segs[0]);
    w.head.group.lookAt(w.segs[0].clone().add(d));
    // the maw opens when there's someone to eat
    const open = w.dive < 0 && this.preyAhead(car) ? 1 : 0;
    for (const p of w.head.petals) p.rotation.x += (-open * 1.0 - 0.05 - p.rotation.x) * 0.15;
    w.head.throat.emissiveIntensity = 0.4 + open * 1.4;
    // the rider stands on the back, behind the head, leaning into the ride
    // (heading/pitch/roll set directly: lookAt + poking one Euler angle flips the figure for some headings)
    const s2 = w.segs[2], s3 = w.segs[3];
    const dx = s2.x - s3.x, dy = s2.y - s3.y, dz = s2.z - s3.z;
    w.rider.root.position.set(s2.x, s2.y + R * 1.04, s2.z);
    w.rider.root.rotation.order = 'YXZ';
    w.rider.root.rotation.set(-Math.atan2(dy, Math.hypot(dx, dz)) * 0.6, Math.atan2(dx, dz), Math.sin(time * 3) * 0.04 - car.yawRate * 0.05);
  }

  private preyAhead(car: Car) {
    return this.cars.some((c) => c !== car && c.koT <= 0 && c.pos.distanceToSquared(car.pos) < 55 * 55 && // it's fast: open up early
      (c.pos.x - car.pos.x) * Math.sin(car.yaw) + (c.pos.z - car.pos.z) * Math.cos(car.yaw) > 0);
  }

  private spray(w: RideWorm) {
    for (let k = 0; k < 2; k++) {
      const i = Math.floor(Math.random() * 5); // spray from the front of the body, clear of the camera
      const a = w.segs[i], b = w.segs[i + 1];
      const d = a.clone().sub(b).normalize();
      const side = Math.random() < 0.5 ? -1 : 1;
      const rx = -d.z * side, rz = d.x * side;
      const g = this.ground(a.x, a.z);
      this.fx.emit(a.x + rx * R * 0.9, g + 0.3, a.z + rz * R * 0.9, rx * 8 + d.x * 5, 5 + Math.random() * 7, rz * 8 + d.z * 5,
        Math.random() < 0.5 ? SAND : SAND_PALE, 0.5, 1.8 + Math.random() * 1.8, 1.1, { grow: 2, gravity: 8 });
    }
    // sand pouring off the rearing head
    const h = w.segs[0];
    if (Math.random() < 0.7) this.fx.emit(h.x + (Math.random() - 0.5) * R, h.y - R * 0.3, h.z + (Math.random() - 0.5) * R, 0, -2, 0, SAND_PALE, 0.6, 1.6, 1.1, { gravity: 14, grow: 1.6 });
  }
}

const easeOut = (t: number) => 1 - (1 - t) * (1 - t);

/** A Fremen water cache on the track: a literjon canister with a cool blue glow. */
export function waterCacheMesh() {
  const g = new THREE.Group();
  const metal = new THREE.MeshStandardMaterial({ color: '#5b6a78', metalness: 0.8, roughness: 0.35 });
  const band = new THREE.MeshStandardMaterial({ color: '#0a2a40', emissive: '#38c8ff', emissiveIntensity: 2.6, roughness: 0.3 });
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 1.1, 18), metal);
  const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.18, 18), band);
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 0.25, 12), metal);
  cap.position.y = 0.66;
  const halo = new THREE.Mesh(new THREE.TorusGeometry(0.95, 0.05, 8, 40), new THREE.MeshStandardMaterial({ color: '#000', emissive: '#7fe8ff', emissiveIntensity: 2.2 }));
  halo.rotation.x = Math.PI / 2;
  halo.position.y = -0.45;
  g.add(body, ring, cap, halo);
  g.scale.setScalar(1.2);
  return g;
}
