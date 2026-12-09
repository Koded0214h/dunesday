import * as THREE from 'three';
import { MAP } from './maps';
import type { World } from './world';
import type { Particles } from './fx';
import type { Car } from './car';
import { strikeMarker, drapeRing } from './leviathan';

/**
 * Moonfall (Shattered World): the broken moon is still coming down. A piece is called in on the road
 * ahead of a racer: a ring of warning light on the ground, a fireball streaking down out of the moon's
 * side of the sky, and a blast that throws anything inside it. The session leader picks the spots and
 * tells every screen; each screen throws its own cars.
 */

export const STRIKE_R = 7.5; // blast radius (m)
const WARN = 1.7; // seconds from the warning ring to the impact
const FROM = new THREE.Vector3(0.62, 0.95, -0.42).normalize(); // down out of the broken moon
const HOT = new THREE.Color(3.2, 1.3, 0.35);
const SMOKE = new THREE.Color('#2b2522');
const DUST = new THREE.Color(MAP.dust.sand);

interface Strike {
  p: THREE.Vector3;
  t: number; // seconds until impact (< 0: burning after)
  ring: THREE.Mesh;
  head: THREE.Mesh;
  streak: THREE.Mesh;
  flash: THREE.Sprite;
  live: boolean;
}

let glowTex: THREE.CanvasTexture | null = null;
function glow() {
  if (glowTex) return glowTex;
  const cv = document.createElement('canvas');
  cv.width = cv.height = 64;
  const g = cv.getContext('2d')!;
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,1)');
  gr.addColorStop(0.3, 'rgba(255,200,120,0.6)');
  gr.addColorStop(1, 'rgba(255,120,40,0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, 64, 64);
  glowTex = new THREE.CanvasTexture(cv);
  return glowTex;
}

export class Moonfall {
  private pool: Strike[] = [];
  private time = 0;
  /** Every screen, at the moment of impact: throw your own cars, shake, boom. */
  onImpact: (p: THREE.Vector3) => void = () => {};

  constructor(private scene: THREE.Scene, private world: World, private fx: Particles) {
    const add = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, toneMapped: false } as const;
    const streakG = new THREE.CylinderGeometry(0.2, 1.4, 1, 8, 1, true);
    streakG.translate(0, -0.5, 0);
    const headG = new THREE.IcosahedronGeometry(1, 1);
    for (let k = 0; k < 8; k++) {
      const ring = strikeMarker(new THREE.Color(3.2, 1.6, 0.25));
      const head = new THREE.Mesh(headG, new THREE.MeshBasicMaterial({ ...add, color: new THREE.Color(4, 2, 0.7) }));
      const streak = new THREE.Mesh(streakG, new THREE.MeshBasicMaterial({ ...add, color: new THREE.Color(2.4, 0.9, 0.25), opacity: 0.8 }));
      const flash = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow(), color: new THREE.Color(3, 1.5, 0.5), blending: THREE.AdditiveBlending, depthWrite: false, fog: false, toneMapped: false }));
      for (const o of [ring, head, streak, flash]) { o.visible = false; o.frustumCulled = false; scene.add(o); }
      this.pool.push({ p: new THREE.Vector3(), t: 0, ring, head, streak, flash, live: false });
    }
  }

  /** Call one in at (x, z), landing in `delay` seconds. */
  add(x: number, z: number, delay = WARN) {
    const s = this.pool.find((q) => !q.live) ?? this.pool.reduce((a, b) => (a.t < b.t ? a : b));
    s.live = true;
    s.p.set(x, this.world.height(x, z), z);
    s.t = delay;
    s.ring.visible = s.head.visible = s.streak.visible = true;
    s.flash.visible = false;
  }

  clear() { for (const s of this.pool) { s.live = false; s.ring.visible = s.head.visible = s.streak.visible = s.flash.visible = false; } }

  /** Pending strikes about to land near this point (for AI drivers to steer round): a sideways nudge. */
  dodge(car: Car) {
    let push = 0;
    const f = car.forward;
    for (const s of this.pool) {
      if (!s.live || s.t < 0 || s.t > 1.6) continue;
      // where the car will be when it lands
      const fx = car.pos.x + car.vel.x * s.t - s.p.x, fz = car.pos.z + car.vel.z * s.t - s.p.z;
      const d = Math.hypot(fx, fz);
      if (d > STRIKE_R + 4) continue;
      const side = fx * -f.z + fz * f.x; // + : we'd pass to the right of it
      push += (side >= 0 ? 1 : -1) * (1 - d / (STRIKE_R + 4));
    }
    return Math.max(-1, Math.min(1, push * 1.5));
  }

  update(dt: number, focus: THREE.Vector3) {
    this.time += dt;
    for (const s of this.pool) {
      if (!s.live) continue;
      s.t -= dt;
      if (s.t > 0) {
        // the warning ring, brighter and tighter as it comes
        const k = 1 - s.t / WARN;
        drapeRing(s.ring, this.world, s.p, STRIKE_R * (1.15 - 0.15 * k), 0.5 + 0.7 * Math.max(0, k), this.time);
        // the fireball: down the line from the moon, accelerating
        const u = Math.max(0, Math.min(1, 1 - s.t / WARN));
        const dist = 420 * (1 - u * u);
        s.head.position.copy(s.p).addScaledVector(FROM, dist + 1.5);
        s.head.scale.setScalar(2.2 + u * 1.5);
        s.streak.position.copy(s.head.position);
        s.streak.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), FROM);
        s.streak.scale.set(2.2, 40 + u * 60, 2.2);
        if (focus.distanceToSquared(s.head.position) < 350 * 350 && Math.random() < 0.6) {
          const h = s.head.position;
          this.fx.emit(h.x, h.y, h.z, FROM.x * 10 + (Math.random() - 0.5) * 4, FROM.y * 10, FROM.z * 10 + (Math.random() - 0.5) * 4, HOT, 1, 0.8 + Math.random() * 0.6, 0.6, { gravity: 0, drag: 1, glow: true });
        }
        continue;
      }
      if (s.head.visible) {
        // impact
        s.head.visible = s.streak.visible = s.ring.visible = false;
        s.flash.visible = true;
        s.flash.position.set(s.p.x, s.p.y + 3, s.p.z);
        this.fx.burst(s.p, 60, 18, DUST, 3);
        for (let k = 0; k < 40; k++) {
          const a = Math.random() * Math.PI * 2, v = 6 + Math.random() * 14;
          this.fx.emit(s.p.x, s.p.y + 1, s.p.z, Math.cos(a) * v, 6 + Math.random() * 14, Math.sin(a) * v, HOT, 1, 0.3 + Math.random() * 0.3, 1.2, { gravity: 14, drag: 0.4, glow: true });
        }
        this.onImpact(s.p);
      }
      // the flash fades; the crater smokes and spits embers for a few seconds
      const after = -s.t;
      const fl = Math.min(1, after / 0.5);
      s.flash.scale.setScalar(10 + fl * 30);
      s.flash.material.opacity = (1 - fl) ** 2;
      if (focus.distanceToSquared(s.p) < 220 * 220) {
        if (Math.random() < 0.35) this.fx.emit(s.p.x + (Math.random() - 0.5) * 3, s.p.y + 0.5, s.p.z + (Math.random() - 0.5) * 3, 0.5, 2 + Math.random(), 0.3, SMOKE, 0.45, 3 + Math.random() * 2, 3, { grow: 2.5, gravity: -0.3, drag: 0.4 });
        if (Math.random() < 0.4) this.fx.emit(s.p.x + (Math.random() - 0.5) * 4, s.p.y + 0.3, s.p.z + (Math.random() - 0.5) * 4, (Math.random() - 0.5) * 2, 2 + Math.random() * 3, (Math.random() - 0.5) * 2, HOT, 1, 0.2, 1.2, { gravity: -0.5, glow: true });
      }
      if (after > 3.5) { s.live = false; s.flash.visible = false; }
    }
  }
}
