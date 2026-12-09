import * as THREE from 'three';
import { MAP } from './maps';
import type { Collider, World } from './world';
import type { Particles } from './fx';

/**
 * A ridden sandworm smashes whatever is in its way. Boulders, cairns, masts and wrecks burst into
 * tumbling debris and drop flat (their collider switched off, so the cars behind drive through the
 * rubble), then rise back out of the sand once the worm has gone. Scenery too big to hide (mesas,
 * ruins, cliffs) just throws rubble where the worm grinds through it.
 */
export interface Breakable {
  c: Collider;
  /** 1 = standing, 0 = gone. Missing: can't be hidden, the worm grinds through and it stays put. */
  show?: (k: number) => void;
  tint: THREE.Color;
  size: number;
  state: 0 | 1 | 2; // standing / smashed / rising
  t: number; // seconds in the current state
}

/** One instance of an InstancedMesh: shrinks into the sand and grows back. */
export function instanceShow(mesh: THREE.InstancedMesh, index: number) {
  const m0 = new THREE.Matrix4();
  mesh.getMatrixAt(index, m0);
  const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
  m0.decompose(p, q, s);
  const m = new THREE.Matrix4(), tp = new THREE.Vector3(), ts = new THREE.Vector3();
  return (k: number) => {
    if (k >= 0.999) m.copy(m0);
    else {
      ts.copy(s).multiplyScalar(Math.max(1e-3, k));
      tp.copy(p);
      tp.y -= (1 - k) * Math.max(1, s.y) * 1.5;
      m.compose(tp, q, ts);
    }
    mesh.setMatrixAt(index, m);
    mesh.instanceMatrix.needsUpdate = true;
  };
}

/** A whole object (a wrecked ornithopter): same idea. */
export function objectShow(o: THREE.Object3D, height = 3) {
  const p0 = o.position.clone(), s0 = o.scale.clone();
  return (k: number) => {
    o.visible = k > 0.01;
    o.scale.copy(s0).multiplyScalar(Math.max(1e-3, k));
    o.position.set(p0.x, p0.y - (1 - k) * height, p0.z);
  };
}

export const ROCK_TINT = new THREE.Color(MAP.id === 'arrakis' ? '#9a6a46' : '#5e4234');
const DUST = new THREE.Color(MAP.dust.sand);
const DUST_PALE = new THREE.Color(MAP.dust.pale);
const MAX_CHUNKS = 260;
const DOWN_MIN = 2.5; // seconds flat before anything rises again
const RISE_TIME = 1.1;

interface Chunk { p: THREE.Vector3; v: THREE.Vector3; q: THREE.Quaternion; axis: THREE.Vector3; spin: number; s: number; life: number; c: THREE.Color }

export interface WormHead { x: number; z: number; vx: number; vz: number; r: number }

export class Wrecker {
  readonly list: Breakable[] = [];
  private by = new Map<Collider, Breakable>();
  private chunks: Chunk[] = [];
  private mesh: THREE.InstancedMesh;
  /** Something was smashed (for sound, shake, score). `head` is the index into the heads passed to update(). */
  onSmash: (b: Breakable, head: number) => void = () => {};
  /** Fraction of debris kept (low graphics tier). */
  density = 1;

  constructor(scene: THREE.Scene, private world: World, private fx: Particles) {
    const geo = new THREE.DodecahedronGeometry(1, 0);
    const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.93, flatShading: true });
    this.mesh = new THREE.InstancedMesh(geo, mat, MAX_CHUNKS);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.setColorAt(0, new THREE.Color());
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    scene.add(this.mesh);
  }

  /** Register something smashable (registering the same collider again adds another visual to it). */
  add(c: Collider, show?: (k: number) => void, tint = ROCK_TINT, size = c.r) {
    const had = this.by.get(c);
    if (had) {
      if (show) { const prev = had.show; had.show = prev ? (k) => { prev(k); show(k); } : show; }
      return had;
    }
    const b: Breakable = { c, show, tint, size, state: 0, t: 0 };
    this.list.push(b);
    this.by.set(c, b);
    return b;
  }

  /** Everything else the worm can run into: rubble only. */
  adopt(colliders: Collider[]) { for (const c of colliders) if (!this.by.has(c)) this.add(c); }

  /** Put everything back (new race). */
  reset() {
    for (const b of this.list) { if (b.state) { b.show?.(1); b.c.off = false; } b.state = 0; b.t = 0; }
    this.chunks.length = 0;
    this.mesh.count = 0;
  }

  update(dt: number, heads: WormHead[], cars: { pos: THREE.Vector3 }[]) {
    for (const b of this.list) {
      b.t += dt;
      if (b.state === 1) {
        if (!b.show) { if (b.t > 1.2) { b.state = 0; b.t = 0; } continue; } // grindable scenery: ready for more rubble
        if (b.t < DOWN_MIN || this.near(b.c, heads, 45) || cars.some((c) => (c.pos.x - b.c.x) ** 2 + (c.pos.z - b.c.z) ** 2 < (b.c.r + 3.5) ** 2)) continue;
        b.state = 2;
        b.t = 0;
        this.puff(b, 10);
      } else if (b.state === 2) {
        const k = Math.min(1, b.t / RISE_TIME);
        b.show!(easeOutBack(k));
        if (k >= 1) { b.state = 0; b.t = 0; b.c.off = false; }
      }
    }
    if (heads.length) {
      for (const b of this.list) {
        if (b.state === 1) continue;
        for (let h = 0; h < heads.length; h++) {
          const hd = heads[h];
          const reach = b.c.r + hd.r;
          if ((hd.x - b.c.x) ** 2 + (hd.z - b.c.z) ** 2 > reach * reach) continue;
          this.smash(b, hd);
          this.onSmash(b, h);
          break;
        }
      }
    }
    this.step(dt);
  }

  private near(c: Collider, heads: WormHead[], d: number) {
    return heads.some((h) => (h.x - c.x) ** 2 + (h.z - c.z) ** 2 < d * d);
  }

  private smash(b: Breakable, h: WormHead) {
    b.state = 1;
    b.t = 0;
    const c = b.c;
    const sp = Math.hypot(h.vx, h.vz) || 1;
    if (b.show) { b.show(0); c.off = true; }
    // where it breaks: the whole thing for a boulder, the near face of a mesa
    const dx = h.x - c.x, dz = h.z - c.z, d = Math.hypot(dx, dz) || 1;
    const big = !b.show && c.r > 5;
    const cx = big ? c.x + (dx / d) * c.r : c.x, cz = big ? c.z + (dz / d) * c.r : c.z;
    const size = big ? 2.2 : Math.max(0.5, Math.min(4.5, b.size));
    const n = Math.round(Math.max(5, Math.min(16, size * 4)) * this.density);
    const gy = this.world.height(cx, cz);
    for (let k = 0; k < n; k++) {
      const a = Math.random() * Math.PI * 2, rr = Math.random() * size * 0.8;
      const px = cx + Math.cos(a) * rr, pz = cz + Math.sin(a) * rr;
      // thrown forward with the worm and outward from its path
      const ox = px - h.x, oz = pz - h.z, ol = Math.hypot(ox, oz) || 1;
      const out = 7 + Math.random() * 12;
      const chunk: Chunk = {
        p: new THREE.Vector3(px, gy + Math.random() * size * 1.4 + 0.4, pz),
        v: new THREE.Vector3(h.vx * (0.25 + Math.random() * 0.3) + (ox / ol) * out, 9 + Math.random() * 16, h.vz * (0.25 + Math.random() * 0.3) + (oz / ol) * out),
        q: new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.random() * 6, Math.random() * 6, Math.random() * 6)),
        axis: new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize(),
        spin: 4 + Math.random() * 10,
        s: size * (0.18 + Math.random() * 0.26),
        life: 3.2 + Math.random() * 1.2,
        c: b.tint.clone().multiplyScalar(0.75 + Math.random() * 0.45),
      };
      if (this.chunks.length >= MAX_CHUNKS) this.chunks.shift();
      this.chunks.push(chunk);
    }
    // a wall of sand and grit
    const m = Math.round(26 * this.density);
    for (let k = 0; k < m; k++) {
      const a = Math.random() * Math.PI * 2, v = 4 + Math.random() * 12;
      this.fx.emit(cx + Math.cos(a) * size, gy + 0.6, cz + Math.sin(a) * size,
        Math.cos(a) * v + (h.vx / sp) * 10, 4 + Math.random() * 12, Math.sin(a) * v + (h.vz / sp) * 10,
        Math.random() < 0.5 ? DUST : DUST_PALE, 0.7, 2.6 + Math.random() * 3, 1.6, { grow: 2.4, gravity: 7, drag: 1.4 });
    }
  }

  private puff(b: Breakable, n: number) {
    const gy = this.world.height(b.c.x, b.c.z);
    for (let k = 0; k < n * this.density; k++) {
      const a = Math.random() * Math.PI * 2;
      this.fx.emit(b.c.x + Math.cos(a) * b.c.r, gy + 0.3, b.c.z + Math.sin(a) * b.c.r, Math.cos(a) * 3, 2 + Math.random() * 3, Math.sin(a) * 3,
        DUST_PALE, 0.5, 1.6 + Math.random() * 1.5, 1.2, { grow: 2, gravity: 3 });
    }
  }

  private readonly _m = new THREE.Matrix4();
  private readonly _s = new THREE.Vector3();
  private readonly _dq = new THREE.Quaternion();
  private step(dt: number) {
    const live = this.chunks;
    if (!live.length) {
      if (this.mesh.count) { this.mesh.count = 0; }
      return;
    }
    let w = 0;
    for (let k = 0; k < live.length; k++) {
      const c = live[k];
      c.life -= dt;
      if (c.life <= 0) continue;
      c.v.y -= 26 * dt;
      c.p.addScaledVector(c.v, dt);
      const g = this.world.height(c.p.x, c.p.z);
      if (c.life < 0.9) c.p.y -= dt * c.s * 1.4; // settles into the sand
      else if (c.p.y - c.s * 0.6 < g) {
        c.p.y = g + c.s * 0.6;
        if (c.v.y < 0) c.v.y *= -0.32;
        c.v.x *= 0.55; c.v.z *= 0.55;
        c.spin *= 0.55;
      }
      c.q.multiply(this._dq.setFromAxisAngle(c.axis, c.spin * dt));
      live[w++] = c;
    }
    live.length = w;
    for (let k = 0; k < w; k++) {
      const c = live[k];
      this._m.compose(c.p, c.q, this._s.setScalar(c.s));
      this.mesh.setMatrixAt(k, this._m);
      this.mesh.setColorAt(k, c.c);
    }
    this.mesh.count = w;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}

const easeOutBack = (t: number) => { const c = 1.6; const u = t - 1; return 1 + (c + 1) * u * u * u + c * u * u; };
