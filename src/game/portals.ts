import * as THREE from 'three';
import type { World, Collider } from './world';
import type { Particles } from './fx';
import type { Smashable } from './props';
import type { Car } from './car';
import { SparkRing } from './portalFx';
import { MAP } from './maps';

/**
 * Sorcerers' portals (Shattered World). Rings of sparks hang in awkward places: past a ramp lip, over
 * the Fissure against the canyon wall, sideways behind the boulders, up a crater rim, high over the
 * Gravity Well. Every ring is a way in (from either side); get through one and you come out further
 * round the course on the road, boosting, while a ring flashes open behind you and closes.
 * The game does the moving (and tells the other screens); this builds them, animates them and says
 * when a car has gone through one.
 */

export interface Portal {
  name: string;
  ring: SparkRing;
  /** Centre of the ring, its facing (normal) and radius. */
  p: THREE.Vector3;
  n: THREE.Vector3;
  r: number;
  /** Where you come out (on the road) and which way you face. */
  outP: THREE.Vector3;
  outN: THREE.Vector3;
  exitIdx: number;
}

export class Portals {
  readonly list: Portal[] = [];
  /** Rings that flash open where someone comes out, then close. */
  private flashes: { ring: SparkRing; t: number }[] = [];

  constructor(private scene: THREE.Scene, world: World, private fx: Particles, colliders: Collider[], smash: Smashable[]) {
    const t = world.track;
    for (const d of MAP.hazards?.portals ?? []) {
      const i = t.cpToSample(d.at);
      const q = t.pointAt(i, d.lat);
      // over a gap the ground is the pit floor: hang it from the road either side instead
      let g = world.height(q.x, q.z);
      if (t.pit[i]) for (let j = -14; j <= 14; j++) g = Math.max(g, t.pts[t.wrap(i + j)].y);
      const r = d.r ?? 3.8;
      const p = new THREE.Vector3(q.x, g + Math.max(d.h, r + 0.15), q.z);
      const tg = t.tan[i];
      const a = d.turn ?? 0;
      const n = new THREE.Vector3(tg.x * Math.cos(a) - tg.z * Math.sin(a), 0, tg.z * Math.cos(a) + tg.x * Math.sin(a)).normalize();
      const ring = new SparkRing(r, fx);
      ring.root.position.copy(p);
      ring.root.lookAt(p.clone().add(n));
      scene.add(ring.root);
      const ie = t.cpToSample(d.exit);
      const outP = t.pointAt(ie, 0);
      outP.y = world.height(outP.x, outP.z);
      this.list.push({ name: d.name, ring, p, n, r, outP, outN: t.tan[ie].clone(), exitIdx: ie });
    }
    if (!this.list.length) return;
    // nothing solid in the way of a ring, or where you come out
    const blocked = (c: Collider) => this.list.some((pt) => Math.hypot(c.x - pt.p.x, c.z - pt.p.z) < pt.r + c.r + 1.5 || Math.hypot(c.x - pt.outP.x, c.z - pt.outP.z) < c.r + 9);
    for (let k = colliders.length - 1; k >= 0; k--) if (blocked(colliders[k])) colliders.splice(k, 1);
    for (let k = smash.length - 1; k >= 0; k--) if (blocked(smash[k].c)) { smash[k].show(1); smash.splice(k, 1); }
    for (let k = 0; k < 3; k++) {
      const ring = new SparkRing(4, fx);
      ring.open = 0;
      ring.root.visible = false;
      scene.add(ring.root);
      this.flashes.push({ ring, t: 9 });
    }
  }

  /** A ring flashes open where a car comes out, facing the way it's going. */
  flashOut(k: number) {
    const pt = this.list[k];
    const f = this.flashes.reduce((a, b) => (a.t > b.t ? a : b));
    f.t = 0;
    const c = pt.outP.clone().addScaledVector(pt.outN, -1.5);
    c.y += 3.6;
    f.ring.root.position.copy(c);
    f.ring.root.lookAt(c.clone().add(pt.outN));
  }

  update(dt: number, time: number, focus: THREE.Vector3) {
    for (const p of this.list) {
      // a slow breath, so it reads as alive from a distance
      p.ring.root.scale.setScalar(p.r * (1 + 0.04 * Math.sin(time * 2.4 + p.p.x)));
      p.ring.update(dt, time, p.p.distanceToSquared(focus) < 220 * 220);
    }
    for (const f of this.flashes) {
      f.t += dt;
      f.ring.open = f.t < 0.25 ? f.t / 0.25 : Math.max(0, 1 - (f.t - 0.5) / 0.5);
      f.ring.update(dt, time, f.t < 1);
    }
  }

  /** Did this car just go through a ring (either way)? `p*` = where it was before this step. Returns its index or -1. */
  check(car: Car, px: number, py: number, pz: number): number {
    if (car.portalCool > 0) return -1;
    for (let k = 0; k < this.list.length; k++) {
      const pt = this.list[k], n = pt.n, c = pt.p;
      const a = (px - c.x) * n.x + (pz - c.z) * n.z;
      const b = (car.pos.x - c.x) * n.x + (car.pos.z - c.z) * n.z;
      if (a * b > 0 || a === b) continue; // didn't cross its plane this step
      const f = a / (a - b);
      const x = px + (car.pos.x - px) * f, y = py + (car.pos.y - py) * f + 0.9, z = pz + (car.pos.z - pz) * f;
      // through the ring itself: inside the circle (a little forgiveness for the car's size)
      const lat = (x - c.x) * -n.z + (z - c.z) * n.x;
      if (Math.hypot(lat, y - c.y) < pt.r + 0.6) return k;
    }
    return -1;
  }
}
