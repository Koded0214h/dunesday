import * as THREE from 'three';
import { createNoise2D } from 'simplex-noise';

export const WORLD_SIZE = 1000; // metres, square centred on origin
export const GRID = 321; // vertices per side
export const CELL = WORLD_SIZE / (GRID - 1);
export const TRACK_WIDTH = 20;
export const HALF_TRACK = TRACK_WIDTH / 2;
const SHOULDER = 26; // blend distance from road edge back into dunes

export type Surface = 'sand' | 'track' | 'rock';

export interface RockZone { x: number; z: number; r: number; s: number }
export interface Collider { x: number; z: number; r: number }

export function mulberry32(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// ---------------------------------------------------------------------------
// Track
// ---------------------------------------------------------------------------

/** Control points for the first circuit, "Open Erg". Scaled below. */
const TRACK_POINTS: [number, number][] = [
  [0, -280], [170, -300], [300, -210], [320, -50], [215, 30], [270, 170],
  [175, 300], [10, 250], [-110, 320], [-280, 250], [-320, 70], [-190, -10],
  [-300, -150], [-190, -285],
];
const TRACK_SCALE = 0.74;

/** Jump ramps: position along lap (0..1), height, length in metres. */
const RAMPS = [
  { s: 0.17, h: 2.6, len: 34 },
  { s: 0.47, h: 3.2, len: 38 },
  { s: 0.79, h: 2.2, len: 30 },
];

export class Track {
  readonly pts: THREE.Vector3[] = []; // centreline samples; y = road height
  readonly tan: THREE.Vector3[] = [];
  readonly cum: number[] = [];
  readonly length: number;
  readonly N: number;
  private hash = new Map<number, number[]>();
  private readonly bucket = 16;

  constructor(dunes: (x: number, z: number) => number) {
    const curve = new THREE.CatmullRomCurve3(
      TRACK_POINTS.map(([x, z]) => new THREE.Vector3(x * TRACK_SCALE, 0, z * TRACK_SCALE)),
      true, 'centripetal',
    );
    this.length = curve.getLength();
    this.N = Math.ceil(this.length / 2);
    const raw: number[] = [];
    for (let i = 0; i < this.N; i++) {
      const p = curve.getPointAt(i / this.N);
      const t = curve.getTangentAt(i / this.N).setY(0).normalize();
      this.pts.push(p);
      this.tan.push(t);
      this.cum.push((i / this.N) * this.length);
      raw.push(dunes(p.x, p.z));
    }
    // Smooth the dune height along the road so it rolls rather than jolts.
    let h = raw.slice();
    for (let pass = 0; pass < 4; pass++) {
      const next = new Array(this.N).fill(0);
      const W = 14;
      for (let i = 0; i < this.N; i++) {
        let sum = 0;
        for (let k = -W; k <= W; k++) sum += h[(i + k + this.N) % this.N];
        next[i] = sum / (2 * W + 1);
      }
      h = next;
    }
    // Pull it down a little so the road sits in the dunes, then add ramps.
    for (let i = 0; i < this.N; i++) {
      let y = h[i] * 0.8 - 1.5;
      const d = this.cum[i];
      for (const r of RAMPS) {
        const start = r.s * this.length;
        const u = (d - start) / r.len;
        if (u > 0 && u < 1) {
          // long run-up, sharp lip, quick drop
          y += u < 0.8 ? r.h * Math.pow(u / 0.8, 1.6) : r.h * (1 - (u - 0.8) / 0.2) ** 2;
        }
      }
      this.pts[i].y = y;
    }
    for (let i = 0; i < this.N; i++) {
      const key = this.key(Math.floor(this.pts[i].x / this.bucket), Math.floor(this.pts[i].z / this.bucket));
      let arr = this.hash.get(key);
      if (!arr) this.hash.set(key, (arr = []));
      arr.push(i);
    }
  }

  private key(ix: number, iz: number) { return (ix + 512) * 1024 + (iz + 512); }

  /** Nearest centreline sample within `maxDist` (or index -1). */
  nearest(x: number, z: number, maxDist = 60): { i: number; dist: number; lateral: number } {
    const r = Math.ceil(maxDist / this.bucket);
    const bx = Math.floor(x / this.bucket), bz = Math.floor(z / this.bucket);
    let best = -1, bestD = maxDist * maxDist;
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        const arr = this.hash.get(this.key(bx + dx, bz + dz));
        if (!arr) continue;
        for (const i of arr) {
          const p = this.pts[i];
          const d = (p.x - x) ** 2 + (p.z - z) ** 2;
          if (d < bestD) { bestD = d; best = i; }
        }
      }
    }
    if (best < 0) return { i: -1, dist: Infinity, lateral: 0 };
    const p = this.pts[best], t = this.tan[best];
    // lateral offset: + is to the right of travel direction
    const lateral = (x - p.x) * -t.z + (z - p.z) * t.x;
    return { i: best, dist: Math.sqrt(bestD), lateral };
  }

  /** Right-hand vector (horizontal) at sample i. */
  right(i: number, out = new THREE.Vector3()) {
    const t = this.tan[this.wrap(i)];
    return out.set(-t.z, 0, t.x);
  }

  wrap(i: number) { return ((i % this.N) + this.N) % this.N; }

  /** Point at sample i offset laterally (+ right). */
  pointAt(i: number, lateral = 0, out = new THREE.Vector3()) {
    const w = this.wrap(Math.round(i));
    const p = this.pts[w], t = this.tan[w];
    // right of travel direction in a Y-up, right-handed world = (−t.z, 0, t.x)
    return out.set(p.x - t.z * lateral, p.y, p.z + t.x * lateral);
  }
}

// ---------------------------------------------------------------------------
// World: heightfield + track + zones
// ---------------------------------------------------------------------------

export class World {
  readonly heights = new Float32Array(GRID * GRID);
  readonly surface = new Uint8Array(GRID * GRID); // 0 sand, 1 track, 2 rock
  readonly track: Track;
  readonly rockZones: RockZone[] = [];
  readonly colliders: Collider[] = [];
  readonly rng = mulberry32(1337);
  private readonly n1 = createNoise2D(mulberry32(7));
  private readonly n2 = createNoise2D(mulberry32(21));
  readonly mesh: THREE.Mesh;

  constructor() {
    this.track = new Track((x, z) => this.dunes(x, z));

    // Rocky safe zones on the circuit — worms can't breach through rock.
    for (const s of [0.07, 0.36, 0.63, 0.9]) {
      const i = Math.floor(s * this.track.N);
      const p = this.track.pts[i];
      this.rockZones.push({ x: p.x, z: p.z, r: 46, s });
    }

    this.bake();
    this.mesh = this.buildMesh();
  }

  /** Raw dune field, no road. */
  dunes(x: number, z: number) {
    const n1 = this.n1, n2 = this.n2;
    const u = x * 0.8 + z * 0.6, v = -x * 0.6 + z * 0.8; // ridges trend diagonally
    let h = 12 * n1(u / 330, v / 330);
    const r1 = 1 - Math.abs(n2(u / 120, v / 280));
    h += 12 * r1 * r1;
    const r2 = 1 - Math.abs(n1(u / 48 + 10, v / 95));
    h += 3.2 * r2 * r2;
    h += 0.5 * n2(x / 11, z / 11);
    const d = Math.hypot(x, z);
    h += smoothstep(360, 490, d) * 34 * (0.55 + 0.45 * n2(x / 90, z / 90));
    return h;
  }

  private bake() {
    const half = WORLD_SIZE / 2;
    for (let iz = 0; iz < GRID; iz++) {
      for (let ix = 0; ix < GRID; ix++) {
        const x = -half + ix * CELL, z = -half + iz * CELL;
        let h = this.dunes(x, z);
        let surf = 0;
        const near = this.track.nearest(x, z, HALF_TRACK + SHOULDER + 4);
        if (near.i >= 0) {
          const road = this.track.pts[near.i].y;
          const t = smoothstep(HALF_TRACK - 1, HALF_TRACK + SHOULDER, near.dist);
          // berms: shoulders rise slightly before giving way to dunes
          const berm = Math.sin(Math.PI * smoothstep(HALF_TRACK, HALF_TRACK + SHOULDER, near.dist)) * 1.4;
          h = road * (1 - t) + h * t + berm;
          if (near.dist < HALF_TRACK) surf = 1;
        }
        for (const z0 of this.rockZones) {
          const dd = Math.hypot(x - z0.x, z - z0.z);
          if (dd < z0.r) { surf = 2; break; }
        }
        this.heights[iz * GRID + ix] = h;
        this.surface[iz * GRID + ix] = surf;
      }
    }
  }

  /** Height at world x,z — matches the rendered triangles exactly. */
  height(x: number, z: number) {
    const half = WORLD_SIZE / 2;
    let fx = (x + half) / CELL, fz = (z + half) / CELL;
    fx = Math.min(GRID - 1.0001, Math.max(0, fx));
    fz = Math.min(GRID - 1.0001, Math.max(0, fz));
    const ix = Math.floor(fx), iz = Math.floor(fz);
    const u = fx - ix, v = fz - iz;
    const H = this.heights;
    const a = H[iz * GRID + ix], b = H[(iz + 1) * GRID + ix];
    const c = H[(iz + 1) * GRID + ix + 1], d = H[iz * GRID + ix + 1];
    // triangles (a,b,d) and (b,c,d) — split along the b-d diagonal
    if (u + v <= 1) return a + (d - a) * u + (b - a) * v;
    return c + (b - c) * (1 - u) + (d - c) * (1 - v);
  }

  normal(x: number, z: number, out = new THREE.Vector3()) {
    const e = 1.2;
    const hl = this.height(x - e, z), hr = this.height(x + e, z);
    const hd = this.height(x, z - e), hu = this.height(x, z + e);
    return out.set(hl - hr, 2 * e, hd - hu).normalize();
  }

  surfaceAt(x: number, z: number): Surface {
    for (const r of this.rockZones) if ((x - r.x) ** 2 + (z - r.z) ** 2 < r.r * r.r) return 'rock';
    const n = this.track.nearest(x, z, HALF_TRACK + 2);
    return n.i >= 0 && n.dist < HALF_TRACK + 1 ? 'track' : 'sand';
  }

  inRock(x: number, z: number, pad = 0) {
    for (const r of this.rockZones) if ((x - r.x) ** 2 + (z - r.z) ** 2 < (r.r + pad) ** 2) return true;
    return false;
  }

  private buildMesh() {
    const half = WORLD_SIZE / 2;
    const pos = new Float32Array(GRID * GRID * 3);
    const col = new Float32Array(GRID * GRID * 3);
    const sandA = new THREE.Color('#e7b77d');
    const sandB = new THREE.Color('#c4844a');
    const sandShadow = new THREE.Color('#a8673a');
    const road = new THREE.Color('#b98b5e');
    const rock = new THREE.Color('#8b6448');
    const spice = new THREE.Color('#d8682f');
    const c = new THREE.Color();
    for (let iz = 0; iz < GRID; iz++) {
      for (let ix = 0; ix < GRID; ix++) {
        const k = iz * GRID + ix;
        const x = -half + ix * CELL, z = -half + iz * CELL;
        pos[k * 3] = x; pos[k * 3 + 1] = this.heights[k]; pos[k * 3 + 2] = z;
        const n = this.n1(x / 60, z / 60) * 0.5 + 0.5;
        c.copy(sandA).lerp(sandB, n * 0.7);
        // lee slopes darker
        const nx = this.height(x - 2, z) - this.height(x + 2, z);
        c.lerp(sandShadow, smoothstep(0.5, 3.5, -nx) * 0.45);
        // spice-stained patches off the road
        const sp = this.n2(x / 70 + 40, z / 70 - 12);
        if (sp > 0.55) c.lerp(spice, smoothstep(0.55, 0.85, sp) * 0.55);
        const near = this.track.nearest(x, z, HALF_TRACK + 8);
        if (near.i >= 0) c.lerp(road, 1 - smoothstep(HALF_TRACK - 2, HALF_TRACK + 6, near.dist));
        let rz = 0;
        for (const r of this.rockZones) {
          rz = Math.max(rz, 1 - smoothstep(r.r - 10, r.r + 4, Math.hypot(x - r.x, z - r.z)));
        }
        if (rz > 0) c.lerp(rock, rz * 0.85);
        col[k * 3] = c.r; col[k * 3 + 1] = c.g; col[k * 3 + 2] = c.b;
      }
    }
    const idx = new Uint32Array((GRID - 1) * (GRID - 1) * 6);
    let p = 0;
    for (let iz = 0; iz < GRID - 1; iz++) {
      for (let ix = 0; ix < GRID - 1; ix++) {
        const a = iz * GRID + ix, b = (iz + 1) * GRID + ix, cc = (iz + 1) * GRID + ix + 1, d = iz * GRID + ix + 1;
        idx[p++] = a; idx[p++] = b; idx[p++] = d;
        idx[p++] = b; idx[p++] = cc; idx[p++] = d;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.97,
      metalness: 0,
      bumpMap: rippleTexture(),
      bumpScale: 1.2,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    return mesh;
  }
}

/** Wind-ripple bump texture, generated on a canvas so there are no image downloads. */
function rippleTexture() {
  const size = 256;
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const g = cv.getContext('2d')!;
  const img = g.createImageData(size, size);
  const n = createNoise2D(mulberry32(99));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const warp = n(x / 40, y / 40) * 6;
      const r = Math.sin((y + warp) * (Math.PI * 2 / 8)) * 0.5 + 0.5;
      const v = Math.floor((r * 0.8 + (n(x / 4, y / 4) * 0.5 + 0.5) * 0.2) * 255);
      const i = (y * size + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(160, 160);
  tex.anisotropy = 4;
  return tex;
}
