import * as THREE from 'three';
import { createNoise2D } from 'simplex-noise';
import { terrainMaterial } from './terrain';

export const WORLD_SIZE = 1000; // metres, square centred on origin
export const GRID = 481; // vertices per side (~2.1 m cells)
export const CELL = WORLD_SIZE / (GRID - 1);
/** Default half width of the road. Sections can be wider or narrower (see `Track.halfW`). */
export const HALF_TRACK = 12;
const SHOULDER = 24; // blend distance from road edge back into dunes

export type Surface = 'sand' | 'track' | 'rock';

/** Rock style painted by the terrain shader: 1 paved stone, 2 bedrock, 3 canyon sandstone. */
export interface RockZone { x: number; z: number; r: number; style: number }
/** A solid circle cars bounce off. `off` while smashed by a ridden worm (rubble you can drive through). */
export interface Collider { x: number; z: number; r: number; off?: boolean }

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
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

// ---------------------------------------------------------------------------
// Circuit: "The Arrakeen Run" — from the spaceport out into the deep desert and back.
// The hard parts: the False Wall switchbacks, the boulder slalom in the Broken Land, the ramps and
// razor ridge of Habbanya out in the rim mountains, the Red Chasm jump, and the Shield Wall chicanes.
// ---------------------------------------------------------------------------

/** Control points. `w` = half width there (default HALF_TRACK). */
const CPS: { x: number; z: number; w?: number }[] = [
  { x: -40, z: 300, w: 13 }, // 0  start / finish
  { x: 60, z: 302, w: 13 },
  { x: 150, z: 292 },
  { x: 222, z: 266 },
  { x: 300, z: 272 }, // 4  False Wall switchbacks: up the face of the Great Dune
  { x: 350, z: 246, w: 13 }, // 5  hairpin
  { x: 324, z: 208 },
  { x: 258, z: 206 },
  { x: 222, z: 178, w: 13 }, // 8  hairpin
  { x: 252, z: 146 },
  { x: 312, z: 140 }, // 10 the summit
  { x: 328, z: 92 }, // 11 the Leap
  { x: 312, z: 20, w: 13 },
  { x: 300, z: -45 },
  { x: 285, z: -110 }, // 14 the Broken Land: worm graveyard and boulder slalom
  { x: 332, z: -148 }, // 15 Habbanya Ridge: out into the rim mountains
  { x: 376, z: -196, w: 11 },
  { x: 382, z: -252, w: 9 },
  { x: 344, z: -300, w: 8 }, // 18 the razor ridge
  { x: 285, z: -322, w: 10 }, // 19 the Red Chasm
  { x: 228, z: -312, w: 13 },
  { x: 176, z: -298, w: 14 }, // 21 Sietch Tabr
  { x: 120, z: -296, w: 13 },
  { x: 86, z: -258, w: 9 }, // 23 Shield Wall Pass: the chicanes
  { x: 44, z: -218, w: 8.5 },
  { x: 0, z: -250, w: 8.5 },
  { x: -42, z: -216, w: 8.5 },
  { x: -82, z: -238, w: 9.5 },
  { x: -130, z: -178 },
  { x: -200, z: -150, w: 13 }, // 29 spice flats
  { x: -265, z: -110, w: 13 },
  { x: -300, z: -40 },
  { x: -306, z: 40 }, // 32 the whoops
  { x: -300, z: 120 },
  { x: -280, z: 190 }, // 34 ruins bend
  { x: -235, z: 258, w: 13 },
  { x: -160, z: 298, w: 13 },
];

export interface Section {
  a: number; b: number; // control-point positions (fractional, may wrap)
  name: string;
  tip?: string; // banner subtitle
  rock?: number; // rock style if this section is safe ground
  walls?: boolean;
  gauntlet?: boolean; // a hard stretch: get through it without a scrape and the Fremen notice
  rough?: number; // how much of the raw terrain the road keeps (0 = smoothed flat)
  ridge?: number; // metres the road is raised along a knife-edge ridge
}

export const SECTIONS: Section[] = [
  { a: 35.6, b: 1.3, name: 'ARRAKEEN SPACEPORT', rock: 1 },
  { a: 2, b: 3.7, name: 'THE MINOR ERG' },
  { a: 3.8, b: 11.9, name: 'THE FALSE WALL', tip: 'SWITCHBACKS · THEN THE LEAP', gauntlet: true },
  { a: 12.2, b: 15.0, name: 'THE BROKEN LAND', tip: 'ROCK · MIND THE BOULDERS', rock: 2, gauntlet: true },
  { a: 15.1, b: 18.95, name: 'HABBANYA RIDGE', tip: 'RAMPS · STAY ON THE RIDGE', rough: 0.3, gauntlet: true },
  { a: 19.0, b: 20.5, name: 'THE RED CHASM', tip: 'FULL SPEED · JUMP IT', rock: 3, walls: true },
  { a: 20.6, b: 22.6, name: 'SIETCH TABR' },
  { a: 22.8, b: 27.6, name: 'SHIELD WALL PASS', tip: 'CHICANES · BRAKE OR BOUNCE', rock: 3, walls: true, gauntlet: true },
  { a: 27.8, b: 31.1, name: 'THE BLED' },
  { a: 31.2, b: 33.5, name: 'TANZEROUFT' },
  { a: 33.7, b: 35.5, name: 'OLD TESTING STATION', rock: 1 },
];

/** Bumps added to the road profile after smoothing. `at` is a control-point position. */
const KICKERS = [
  { at: 11.35, h: 4.2, len: 38 }, // the Leap: off the summit of the Great Dune
  { at: 15.6, h: 3.4, len: 30 }, // Habbanya ramps: spaced so each lands on the level, not into the next slope
  { at: 16.9, h: 3.8, len: 32 },
  { at: 35.55, h: 2.4, len: 26 }, // through the ruined gate
];
const WHOOPS = { at: 31.75, count: 4, h: 1.35, len: 13, gap: 19 };
/** The razor ridge: the road rides a raised spine with steep falls either side. */
const RIDGE = { a: 18.1, b: 18.8, h: 6 };
/** The Red Chasm: a lip, then a gap in the canyon floor. Fall in and you're out. */
export const CHASM = { at: 19.5, gap: 24, depth: 11, lip: 3.2, lipLen: 18 };

export interface BoostPad { i: number; lat: number; len: number; w: number }
const PADS = [
  { at: 0.55, lat: 0 }, { at: 10.45, lat: 0 }, { at: 19.1, lat: 0 },
  { at: 22.45, lat: 3 }, { at: 27.6, lat: 0 }, { at: 29.2, lat: -5 }, { at: 30.3, lat: 5 },
];

export interface Geyser { x: number; z: number; i: number; lat: number; phase: number; period: number }
const GEYSERS = [
  { at: 28.6, lat: -5 }, { at: 29.65, lat: 6 }, { at: 30.6, lat: -2 }, { at: 29.1, lat: 26 }, { at: 30.1, lat: -30 },
];

export class Track {
  readonly pts: THREE.Vector3[] = []; // centreline samples; y = road height
  readonly tan: THREE.Vector3[] = [];
  readonly cum: number[] = [];
  readonly halfW: number[] = [];
  readonly bank: number[] = []; // road height change per metre to the right
  readonly section: number[] = []; // index into SECTIONS or -1
  readonly wall: boolean[] = [];
  readonly wallAmt: number[] = []; // 0..1, eased in/out around canyon entrances
  readonly cpIndex: number[] = []; // sample index of each control point
  readonly shoulder: number[] = []; // metres over which the road blends back into the dunes
  readonly pit: boolean[] = []; // the floor of the Red Chasm
  chasm = { lip: 0, a: 0, b: 0, floor: 0 }; // sample indices: lip top, gap start/end; floor height
  readonly length: number;
  readonly N: number;
  private hash = new Map<number, number[]>();
  private readonly bucket = 16;

  constructor(dunes: (x: number, z: number) => number) {
    const curve = new THREE.CatmullRomCurve3(CPS.map((c) => new THREE.Vector3(c.x, 0, c.z)), true, 'centripetal');
    this.length = curve.getLength();
    this.N = Math.ceil(this.length / 2);
    const raw: number[] = [];
    for (let i = 0; i < this.N; i++) {
      const p = curve.getPointAt(i / this.N);
      this.pts.push(p);
      this.tan.push(curve.getTangentAt(i / this.N).setY(0).normalize());
      this.cum.push((i / this.N) * this.length);
      raw.push(dunes(p.x, p.z));
    }
    // control point → nearest sample, searched in order so the loop can't confuse them
    let from = 0;
    for (let k = 0; k < CPS.length; k++) {
      let best = from, bd = Infinity;
      for (let j = 0; j < this.N * 0.25; j++) {
        const i = (from + j) % this.N;
        const d = (this.pts[i].x - CPS[k].x) ** 2 + (this.pts[i].z - CPS[k].z) ** 2;
        if (d < bd) { bd = d; best = i; }
      }
      this.cpIndex.push(best);
      from = best;
    }

    // half width: interpolate the control point widths
    for (let i = 0; i < this.N; i++) {
      const c = this.cpAt(i);
      const k = Math.floor(c), f = c - k;
      const w0 = CPS[k % CPS.length].w ?? HALF_TRACK, w1 = CPS[(k + 1) % CPS.length].w ?? HALF_TRACK;
      this.halfW.push(w0 + (w1 - w0) * smoothstep(0, 1, f));
    }
    this.smoothArray(this.halfW, 3, 6);

    // sections
    for (let i = 0; i < this.N; i++) {
      const c = this.cpAt(i);
      let s = -1;
      SECTIONS.forEach((sec, k) => {
        const inside = sec.a <= sec.b ? c >= sec.a && c < sec.b : c >= sec.a || c < sec.b;
        if (inside) s = k;
      });
      this.section.push(s);
      this.wall.push(s >= 0 && !!SECTIONS[s].walls);
      this.wallAmt.push(this.wall[i] ? 1 : 0);
    }
    this.smoothArray(this.wallAmt, 2, 9);

    // Road profile: the dunes, smoothed so it rolls rather than jolts, then the set pieces.
    let h = raw.slice();
    h = this.smoothArray(h, 5, 12);
    // rough stretches keep some of the terrain's bumps (smoothed a touch so they roll, not spike)
    const rough = new Array(this.N).fill(0);
    for (let i = 0; i < this.N; i++) { const sec = this.section[i] >= 0 ? SECTIONS[this.section[i]] : null; rough[i] = sec?.rough ?? 0; }
    this.smoothArray(rough, 2, 8);
    const bumps = raw.map((r, i) => (r - h[i]) * rough[i]);
    this.smoothArray(bumps, 1, 2);
    for (let i = 0; i < this.N; i++) {
      const sec = this.section[i] >= 0 ? SECTIONS[this.section[i]] : null;
      let y = h[i] * 0.82 - 1 + bumps[i] * 0.82;
      if (sec?.walls) y -= 1.5;
      this.pts[i].y = y;
    }
    // re-smooth across section borders
    const ys = this.smoothArray(this.pts.map((p) => p.y), 3, 8);
    for (let i = 0; i < this.N; i++) this.pts[i].y = ys[i];
    // the razor ridge: raised on a spine, with steep falls either side
    for (let i = 0; i < this.N; i++) this.shoulder.push(SHOULDER);
    {
      const a = this.cpToSample(RIDGE.a), b = this.cpToSample(RIDGE.b), n = (b - a + this.N) % this.N;
      for (let j = -12; j <= n + 12; j++) {
        const u = j < 0 ? 1 + j / 12 : j > n ? 1 - (j - n) / 12 : 1;
        const e = smoothstep(0, 1, u);
        const i = this.wrap(a + j);
        this.pts[i].y += RIDGE.h * e;
        this.shoulder[i] = SHOULDER + (9 - SHOULDER) * e;
      }
    }
    for (const k of KICKERS) this.addKicker(this.cpToSample(k.at), k.h, k.len);
    // the Red Chasm: a lip, then the floor drops away for `gap` metres
    {
      const lipEnd = this.cpToSample(CHASM.at);
      this.addKicker(lipEnd, CHASM.lip, CHASM.lipLen);
      const n = Math.round(CHASM.gap / 2);
      const a = this.wrap(lipEnd + 1), b = this.wrap(lipEnd + n);
      const base = this.pts[this.wrap(lipEnd - Math.round(CHASM.lipLen / 2) - 1)].y;
      const land = this.pts[this.wrap(b + 1)].y;
      for (let j = 1; j <= n; j++) this.pts[this.wrap(lipEnd + j)].y = Math.min(base, land) - CHASM.depth;
      for (let i = 0; i < this.N; i++) this.pit.push(false);
      for (let j = 2; j < n; j++) this.pit[this.wrap(lipEnd + j)] = true;
      this.chasm = { lip: lipEnd, a, b, floor: Math.min(base, land) - CHASM.depth };
    }
    for (let n = 0; n < WHOOPS.count; n++) {
      const s0 = this.cpToSample(WHOOPS.at) + Math.round((n * WHOOPS.gap) / 2);
      for (let j = 0; j < WHOOPS.len / 2; j++) {
        const u = j / (WHOOPS.len / 2);
        this.pts[this.wrap(s0 + j)].y += WHOOPS.h * Math.sin(Math.PI * u) ** 2;
      }
    }

    // Banking from curvature: the outside of every bend is raised.
    const bank: number[] = [];
    for (let i = 0; i < this.N; i++) {
      const a = this.tan[this.wrap(i - 7)], b = this.tan[this.wrap(i + 7)];
      const r = this.right(i);
      const turn = ((b.x - a.x) * r.x + (b.z - a.z) * r.z) / 28; // ≈ curvature (1/m)
      bank.push(clamp(turn * 7.5, -0.24, 0.24));
    }
    const sb = this.smoothArray(bank, 3, 8);
    for (let i = 0; i < this.N; i++) this.bank.push(-sb[i]); // right turn → left side up

    for (let i = 0; i < this.N; i++) {
      const key = this.key(Math.floor(this.pts[i].x / this.bucket), Math.floor(this.pts[i].z / this.bucket));
      let arr = this.hash.get(key);
      if (!arr) this.hash.set(key, (arr = []));
      arr.push(i);
    }
  }

  private smoothArray(a: number[], passes: number, W: number) {
    let h = a.slice();
    for (let pass = 0; pass < passes; pass++) {
      const next = new Array(this.N).fill(0);
      for (let i = 0; i < this.N; i++) {
        let sum = 0;
        for (let k = -W; k <= W; k++) sum += h[(i + k + this.N) % this.N];
        next[i] = sum / (2 * W + 1);
      }
      h = next;
    }
    for (let i = 0; i < a.length; i++) a[i] = h[i];
    return h;
  }

  /** Long run-up, sharp lip, quick drop: launches cars into the air. */
  private addKicker(end: number, hgt: number, len: number) {
    const n = Math.round(len / 2);
    for (let j = 0; j < n; j++) {
      const u = j / n;
      const y = u < 0.8 ? hgt * Math.pow(u / 0.8, 1.7) : hgt * (1 - (u - 0.8) / 0.2) ** 2;
      this.pts[this.wrap(end - Math.round(n * 0.8) + j)].y += y;
    }
  }

  /** Fractional control-point position of sample i. */
  cpAt(i: number) {
    const K = this.cpIndex.length;
    for (let k = 0; k < K; k++) {
      const a = this.cpIndex[k], b = this.cpIndex[(k + 1) % K];
      const span = (b - a + this.N) % this.N;
      const d = (i - a + this.N) % this.N;
      if (d < span) return k + d / span;
    }
    return 0;
  }

  /** Sample index at a fractional control-point position. */
  cpToSample(c: number) {
    const K = this.cpIndex.length;
    const k = Math.floor(c) % K, f = c - Math.floor(c);
    const a = this.cpIndex[k], b = this.cpIndex[(k + 1) % K];
    const span = (b - a + this.N) % this.N;
    return this.wrap(Math.round(a + span * f));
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
    const lateral = (x - p.x) * -t.z + (z - p.z) * t.x; // + is right of travel
    return { i: best, dist: Math.sqrt(bestD), lateral };
  }

  /**
   * Like `nearest` but projected onto the centreline between samples, so road height,
   * banking and width interpolate smoothly instead of stepping every 2 m.
   */
  project(x: number, z: number, maxDist = 60) {
    const n = this.nearest(x, z, maxDist);
    if (n.i < 0) return null;
    let bi = n.i, bu = 0, bd = Infinity, blat = 0;
    for (const j of [this.wrap(n.i - 1), n.i]) {
      const a = this.pts[j], b = this.pts[this.wrap(j + 1)];
      const ex = b.x - a.x, ez = b.z - a.z;
      const L2 = ex * ex + ez * ez;
      const u = clamp(((x - a.x) * ex + (z - a.z) * ez) / L2, 0, 1);
      const px = a.x + ex * u, pz = a.z + ez * u;
      const d = Math.hypot(x - px, z - pz);
      if (d < bd) {
        bd = d; bi = j; bu = u;
        const L = Math.sqrt(L2);
        blat = ((x - px) * -ez + (z - pz) * ex) / L;
      }
    }
    const j2 = this.wrap(bi + 1);
    const lerp = (A: number[] | THREE.Vector3[], k: 'y' | null) => {
      const a = k ? (A[bi] as THREE.Vector3).y : (A[bi] as number), b = k ? (A[j2] as THREE.Vector3).y : (A[j2] as number);
      return a + (b - a) * bu;
    };
    return {
      i: bu < 0.5 ? bi : j2, f: bi + bu, dist: bd, lateral: blat,
      y: lerp(this.pts, 'y'), bank: lerp(this.bank, null), halfW: lerp(this.halfW, null),
    };
  }

  /** Right-hand vector (horizontal) at sample i. */
  right(i: number, out = new THREE.Vector3()) {
    const t = this.tan[this.wrap(i)];
    return out.set(-t.z, 0, t.x);
  }

  wrap(i: number) { return ((Math.round(i) % this.N) + this.N) % this.N; }

  /** Point at sample i offset laterally (+ right), on the banked road surface. */
  pointAt(i: number, lateral = 0, out = new THREE.Vector3()) {
    const w = this.wrap(i);
    const p = this.pts[w], t = this.tan[w];
    const hw = this.halfW[w];
    return out.set(p.x - t.z * lateral, p.y + this.bank[w] * clamp(lateral, -hw, hw), p.z + t.x * lateral);
  }

  /** Heading (yaw) of the track at sample i. */
  yawAt(i: number) {
    const t = this.tan[this.wrap(i)];
    return Math.atan2(t.x, t.z);
  }
}

// ---------------------------------------------------------------------------
// World: heightfield + track + zones
// ---------------------------------------------------------------------------

export class World {
  readonly heights = new Float32Array(GRID * GRID);
  readonly rockDist = new Float32Array(GRID * GRID); // signed metres to nearest rock zone edge (<0 inside)
  readonly track: Track;
  readonly rockZones: RockZone[] = [];
  readonly pads: BoostPad[] = [];
  readonly geysers: Geyser[] = [];
  readonly rng = mulberry32(1337);
  private readonly n1 = createNoise2D(mulberry32(7));
  private readonly n2 = createNoise2D(mulberry32(21));
  private readonly n3 = createNoise2D(mulberry32(33));
  readonly mesh: THREE.Mesh;
  readonly farMesh: THREE.Mesh;
  readonly material: THREE.MeshStandardMaterial;

  constructor() {
    this.track = new Track((x, z) => this.dunes(x, z));
    const t = this.track;

    // Safe rock ground along the rock sections. Worms can't breach through rock.
    for (let i = 0; i < t.N; i += 6) {
      const s = t.section[i];
      if (s < 0 || !SECTIONS[s].rock) continue;
      const sec = SECTIONS[s];
      const p = t.pts[i];
      this.rockZones.push({ x: p.x, z: p.z, r: sec.walls ? 46 : t.halfW[i] + 20, style: sec.rock! });
    }
    for (const pd of PADS) this.pads.push({ i: t.cpToSample(pd.at), lat: pd.lat, len: 10, w: 5 });
    GEYSERS.forEach((g, k) => {
      const i = t.cpToSample(g.at);
      const p = t.pointAt(i, g.lat);
      this.geysers.push({ x: p.x, z: p.z, i, lat: g.lat, phase: k * 1.7, period: 5.5 + (k % 3) * 0.9 });
    });

    this.bake();
    this.material = terrainMaterial();
    this.mesh = this.buildMesh();
    this.farMesh = this.buildFar();
  }

  /**
   * Raw dune field, no road. Transverse dunes with a gentle windward face and a steep slip
   * face, wavering crests, a big rolling base, the Great Dune and the mountains of sand at the rim.
   */
  dunes(x: number, z: number) {
    const n1 = this.n1, n2 = this.n2, n3 = this.n3;
    const ca = Math.cos(0.6), sa = Math.sin(0.6);
    const u = x * ca + z * sa, v = -x * sa + z * ca; // u runs downwind
    let h = 9 * n1(x / 420, z / 420) + 4 * n2(x / 170, z / 170);
    // transverse dunes
    const warp = 0.55 * n3(u / 260, v / 260) + 0.12 * Math.sin(v / 47 + n1(v / 90, u / 300) * 2);
    const w = u / 92 + warp;
    const s = w - Math.floor(w);
    const prof = s < 0.72 ? smoothstep(0, 0.72, s) : 1 - smoothstep(0.72, 1, s) ** 0.8;
    const amp = 3.5 + 5.5 * (n2(v / 210 + 3, u / 500) * 0.5 + 0.5);
    h += amp * prof;
    // smaller dunelets riding on top
    const w2 = u / 31 + 0.8 * n1(u / 80, v / 60);
    const s2 = w2 - Math.floor(w2);
    h += 0.9 * (s2 < 0.7 ? smoothstep(0, 0.7, s2) : 1 - smoothstep(0.7, 1, s2));
    h += 0.35 * n2(x / 9, z / 9);
    // the Great Dune the track climbs
    h += 27 * Math.exp(-(((x - 300) / 95) ** 2 + ((z - 150) / 120) ** 2));
    // star-dune mountains at the rim
    const d = Math.hypot(x, z);
    h += smoothstep(360, 500, d) * 38 * (0.55 + 0.45 * n2(x / 90, z / 90));
    return h;
  }

  private bake() {
    const half = WORLD_SIZE / 2;
    const t = this.track;
    const maxW = Math.max(...t.halfW);
    for (let iz = 0; iz < GRID; iz++) {
      for (let ix = 0; ix < GRID; ix++) {
        const x = -half + ix * CELL, z = -half + iz * CELL;
        const k = iz * GRID + ix;
        let h = this.dunes(x, z);
        const pr = t.project(x, z, maxW + SHOULDER + 8);
        if (pr) {
          const hw = pr.halfW;
          const road = pr.y + pr.bank * clamp(pr.lateral, -hw, hw);
          const sh = t.shoulder[pr.i];
          const tt = smoothstep(hw - 1, hw + sh, pr.dist);
          // berms: the shoulders rise slightly before giving way to the dunes (not on the ridge)
          const berm = Math.sin(Math.PI * smoothstep(hw, hw + sh, pr.dist)) * 1.3 * smoothstep(9, 24, sh);
          const open = road * (1 - tt) + h * tt + berm;
          const amt = t.wallAmt[pr.i];
          if (amt > 0.001) {
            // canyon: flat floor, sheer walls up to a plateau that eases back down to the dunes
            const cliff = smoothstep(hw + 4.5, hw + 9, pr.dist); // tucked behind the sculpted wall meshes
            const back = 1 - smoothstep(hw + 24, 44, pr.dist);
            const plateau = Math.max(h, road) + 24 + 7 * this.n1(x / 40, z / 40);
            const top = h + (plateau - h) * back;
            const canyon = pr.dist < hw + 4.5 ? road : road + (top - road) * cliff;
            h = open + (canyon - open) * amt;
          } else h = open;
        }
        let rd = Infinity;
        for (const r of this.rockZones) rd = Math.min(rd, Math.hypot(x - r.x, z - r.z) - r.r);
        this.heights[k] = h;
        this.rockDist[k] = rd;
      }
    }
  }

  private sampleGrid(arr: Float32Array, x: number, z: number) {
    const half = WORLD_SIZE / 2;
    let fx = (x + half) / CELL, fz = (z + half) / CELL;
    fx = Math.min(GRID - 1.0001, Math.max(0, fx));
    fz = Math.min(GRID - 1.0001, Math.max(0, fz));
    const ix = Math.floor(fx), iz = Math.floor(fz);
    const u = fx - ix, v = fz - iz;
    const a = arr[iz * GRID + ix], b = arr[(iz + 1) * GRID + ix];
    const c = arr[(iz + 1) * GRID + ix + 1], d = arr[iz * GRID + ix + 1];
    // triangles (a,b,d) and (b,c,d) — split along the b-d diagonal, like the mesh
    if (u + v <= 1) return a + (d - a) * u + (b - a) * v;
    return c + (b - c) * (1 - u) + (d - c) * (1 - v);
  }

  /** Height at world x,z — matches the rendered triangles exactly. */
  height(x: number, z: number) { return this.sampleGrid(this.heights, x, z); }

  normal(x: number, z: number, out = new THREE.Vector3()) {
    const e = 1.2;
    const hl = this.height(x - e, z), hr = this.height(x + e, z);
    const hd = this.height(x, z - e), hu = this.height(x, z + e);
    return out.set(hl - hr, 2 * e, hd - hu).normalize();
  }

  surfaceAt(x: number, z: number): Surface {
    if (this.sampleGrid(this.rockDist, x, z) < 0) return 'rock';
    const n = this.track.nearest(x, z, 20);
    return n.i >= 0 && n.dist < this.track.halfW[n.i] + 1 ? 'track' : 'sand';
  }

  inRock(x: number, z: number, pad = 0) { return this.sampleGrid(this.rockDist, x, z) < pad; }

  private buildMesh() {
    const half = WORLD_SIZE / 2;
    const t = this.track;
    const pos = new Float32Array(GRID * GRID * 3);
    const trk = new Float32Array(GRID * GRID * 4); // road mask, lateral (m), distance along (m), half width
    const rk = new Float32Array(GRID * GRID * 2); // rock mask, rock style
    const maxW = Math.max(...t.halfW);
    for (let iz = 0; iz < GRID; iz++) {
      for (let ix = 0; ix < GRID; ix++) {
        const k = iz * GRID + ix;
        const x = -half + ix * CELL, z = -half + iz * CELL;
        pos[k * 3] = x; pos[k * 3 + 1] = this.heights[k]; pos[k * 3 + 2] = z;
        const pr = t.project(x, z, maxW + 12);
        if (pr) {
          trk[k * 4] = 1 - smoothstep(pr.halfW - 0.5, pr.halfW + 3.5, pr.dist);
          trk[k * 4 + 1] = pr.lateral;
          trk[k * 4 + 2] = (pr.f / t.N) * t.length;
          trk[k * 4 + 3] = pr.halfW;
        }
        const rd = this.rockDist[k];
        rk[k * 2] = 1 - smoothstep(-6, 3, rd);
        let best = Infinity, style = 0;
        for (const r of this.rockZones) {
          const d = Math.hypot(x - r.x, z - r.z) - r.r;
          if (d < best) { best = d; style = r.style; }
        }
        rk[k * 2 + 1] = style;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aTrack', new THREE.BufferAttribute(trk, 4));
    geo.setAttribute('aRock', new THREE.BufferAttribute(rk, 2));
    geo.setIndex(new THREE.BufferAttribute(gridIndex(GRID, GRID), 1));
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, this.material);
    mesh.receiveShadow = true;
    return mesh;
  }

  /** Distant desert beyond the play area: a polar ring that continues the dunes to the horizon. */
  private buildFar() {
    const R0 = 470, R1 = 3200, NA = 240, NR = 56;
    const pos = new Float32Array(NA * NR * 3);
    for (let r = 0; r < NR; r++) {
      const rr = R0 + (R1 - R0) * Math.pow(r / (NR - 1), 1.9);
      for (let a = 0; a < NA; a++) {
        const ang = (a / NA) * Math.PI * 2;
        const x = Math.cos(ang) * rr, z = Math.sin(ang) * rr;
        const k = r * NA + a;
        const far = smoothstep(700, 1500, rr);
        let h = this.dunes(x, z) - 0.4;
        h = h * (1 - far) + (8 + 14 * this.n1(x / 600, z / 600) + 10 * this.n2(x / 230, z / 230)) * far;
        pos[k * 3] = x; pos[k * 3 + 1] = h; pos[k * 3 + 2] = z;
      }
    }
    const idx: number[] = [];
    for (let r = 0; r < NR - 1; r++) {
      for (let a = 0; a < NA; a++) {
        const a2 = (a + 1) % NA;
        const i0 = r * NA + a, i1 = r * NA + a2, i2 = (r + 1) * NA + a, i3 = (r + 1) * NA + a2;
        idx.push(i0, i2, i1, i1, i2, i3);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aTrack', new THREE.BufferAttribute(new Float32Array(NA * NR * 4), 4));
    geo.setAttribute('aRock', new THREE.BufferAttribute(new Float32Array(NA * NR * 2), 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, this.material);
    mesh.userData.noChunk = true; // one ring round the horizon: always in view anyway
    mesh.receiveShadow = true;
    return mesh;
  }
}

export function gridIndex(nx: number, nz: number) {
  const idx = new Uint32Array((nx - 1) * (nz - 1) * 6);
  let p = 0;
  for (let iz = 0; iz < nz - 1; iz++) {
    for (let ix = 0; ix < nx - 1; ix++) {
      const a = iz * nx + ix, b = (iz + 1) * nx + ix, c = (iz + 1) * nx + ix + 1, d = iz * nx + ix + 1;
      idx[p++] = a; idx[p++] = b; idx[p++] = d;
      idx[p++] = b; idx[p++] = c; idx[p++] = d;
    }
  }
  return idx;
}
