import * as THREE from 'three';
import { createNoise3D } from 'simplex-noise';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { GLSL_NOISE, GLSL_ROCK } from './terrain';
import { mulberry32, type World, type Collider, SECTIONS } from './world';
import { MAP } from './maps';

/** Arrakis-only landmarks (the Shattered World builds its own in shattered.ts). */
const ARR = MAP.id === 'arrakis';
import { buildFremen } from './heroes';
import { instanceShow, ROCK_TINT } from './wreck';

const noise3 = createNoise3D(mulberry32(404));
const fbm3 = (x: number, y: number, z: number) =>
  noise3(x, y, z) * 0.55 + noise3(x * 2.1 + 5, y * 2.1, z * 2.1) * 0.28 + noise3(x * 4.3, y * 4.3 + 9, z * 4.3) * 0.14;


/** Merge anything: keeps position + normal (+ colour, filled white when missing). */
export function mergeAll(geos: THREE.BufferGeometry[]) {
  const withColor = geos.some((g) => g.attributes.color);
  const clean = geos.map((g) => {
    const x = g.index ? g.toNonIndexed() : g.clone();
    for (const k of Object.keys(x.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'color') x.deleteAttribute(k);
    if (!x.attributes.normal) x.computeVertexNormals();
    if (withColor && !x.attributes.color) x.setAttribute('color', new THREE.BufferAttribute(new Float32Array(x.attributes.position.count * 3).fill(1), 3));
    if (!withColor && x.attributes.color) x.deleteAttribute('color');
    return x;
  });
  return mergeGeometries(clean)!;
}

// ---------------------------------------------------------------------------
// Materials
// ---------------------------------------------------------------------------

const rockMats = new Map<number, THREE.MeshStandardMaterial>();
/** Sandstone coloured by world position (strata) with procedural crags. Works instanced. */
export function rockMaterial(style = 3) {
  let m = rockMats.get(style);
  if (m) return m;
  m = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9, metalness: 0, vertexColors: true });
  // the style is baked into the shader text, so each style needs its own program
  m.customProgramCacheKey = () => `rock-${style}`;
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vRW;')
      .replace('#include <project_vertex>', `#include <project_vertex>
        vec4 rwp = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          rwp = instanceMatrix * rwp;
        #endif
        vRW = (modelMatrix * rwp).xyz;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vRW;
        ${GLSL_NOISE}
        ${GLSL_ROCK}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        diffuseColor.rgb *= strataColor(vRW, ${style.toFixed(1)});`)
      .replace('#include <normal_fragment_maps>', `
        {
          vec3 wN = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
          float dist = length(vRW - cameraPosition);
          float amt = smoothstep(220.0, 15.0, dist) * 0.14;
          if (amt > 0.001) {
            vec3 q = vRW * 0.32;
            float e = 0.08;
            float n0 = fbm3(q);
            vec3 g = vec3(fbm3(q + vec3(e, 0, 0)) - n0, fbm3(q + vec3(0, e, 0)) - n0, fbm3(q + vec3(0, 0, e)) - n0) / e;
            // horizontal bedding grooves
            g.y += sin(vRW.y * 3.1 + vnoise(vRW.xz * 0.2) * 3.0) * 0.35;
            g -= dot(g, wN) * wN;
            wN = normalize(wN - g * amt);
          }
          normal = normalize((viewMatrix * vec4(wN, 0.0)).xyz);
        }`);
  };
  rockMats.set(style, m);
  return m;
}

export const boneMaterial = new THREE.MeshStandardMaterial({ color: '#e8dcc2', roughness: 0.62, metalness: 0, vertexColors: true });

const mats = new Map<string, THREE.MeshStandardMaterial>();
export function pbr(color: string, roughness = 0.6, metalness = 0, extra: Partial<THREE.MeshPhysicalMaterialParameters> = {}) {
  const key = color + roughness + metalness + JSON.stringify(extra);
  let m = mats.get(key);
  if (!m) {
    m = Object.keys(extra).some((k) => k.startsWith('clearcoat') || k === 'sheen' || k === 'transmission')
      ? new THREE.MeshPhysicalMaterial({ color, roughness, metalness, ...extra })
      : new THREE.MeshStandardMaterial({ color, roughness, metalness, ...(extra as THREE.MeshStandardMaterialParameters) });
    mats.set(key, m);
  }
  return m;
}

// ---------------------------------------------------------------------------
// Sculpting helpers
// ---------------------------------------------------------------------------

/** Vertex colour = ambient occlusion: dark at the foot and in hollows. */
export function aoColors(geo: THREE.BufferGeometry, ao: (x: number, y: number, z: number, i: number) => number) {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const a = ao(pos.getX(i), pos.getY(i), pos.getZ(i), i);
    col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = a;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
}

/**
 * A rock column grown from a radius profile, then eroded: noise, horizontal ledges with
 * undercuts (differential erosion of the sandstone beds) and a domed cap.
 */
export function sculptColumn(o: {
  height: number; radius: (y01: number) => number; seed: number;
  radial?: number; rows?: number; rough?: number; ledges?: number; ledgeDepth?: number; capDome?: number; sink?: number; flutes?: number;
}) {
  const radial = o.radial ?? 40, rows = o.rows ?? 26;
  const rough = o.rough ?? 0.14, ledges = o.ledges ?? 5, ld = o.ledgeDepth ?? 0.07;
  const sink = o.sink ?? 6;
  const pos: number[] = [];
  const index: number[] = [];
  const s = o.seed * 3.17;
  const radAt = (y01: number, ang: number, y: number) => {
    const dx = Math.cos(ang), dz = Math.sin(ang);
    const R = o.radius(y01);
    const n = fbm3(dx * 1.3 + s, y * 0.06, dz * 1.3 - s);
    const band = y01 * ledges + noise3(dx + s, 0, dz) * 0.25;
    const f = band - Math.floor(band);
    const ledge = -ld * THREE.MathUtils.smoothstep(f, 0.72, 0.98) + ld * 0.4 * THREE.MathUtils.smoothstep(f, 0.0, 0.08);
    const fl = o.flutes ? 0.07 * (Math.pow(Math.abs(Math.sin(ang * o.flutes * 0.5 + noise3(dx * 2 + s, y * 0.03, dz * 2) * 1.6)), 0.6) - 0.6) * THREE.MathUtils.smoothstep(y01, 0.08, 0.3) : 0;
    return R * (1 + n * rough + ledge + fl);
  };
  for (let r = 0; r <= rows; r++) {
    const y01 = r / rows;
    const y = -sink + (o.height + sink) * y01;
    for (let a = 0; a <= radial; a++) {
      const ang = (a / radial) * Math.PI * 2;
      const rr = radAt(Math.max(0, (y + 0) / o.height), ang, y);
      pos.push(Math.cos(ang) * rr, y, Math.sin(ang) * rr);
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let a = 0; a < radial; a++) {
      const i0 = r * (radial + 1) + a, i1 = i0 + 1, i2 = i0 + radial + 1, i3 = i2 + 1;
      index.push(i0, i2, i1, i1, i2, i3);
    }
  }
  // cap: concentric rings inward with a gentle dome
  const capRings = 6;
  const top = rows * (radial + 1);
  let prev = top;
  for (let c = 1; c <= capRings; c++) {
    const k = 1 - c / (capRings + 1);
    const start = pos.length / 3;
    for (let a = 0; a <= radial; a++) {
      const ang = (a / radial) * Math.PI * 2;
      const rr = radAt(1, ang, o.height) * k;
      const dome = (o.capDome ?? 0.04) * o.radius(1) * (1 - k * k) + noise3(Math.cos(ang) * k * 2 + s, 3, Math.sin(ang) * k * 2) * 0.6;
      pos.push(Math.cos(ang) * rr, o.height + dome, Math.sin(ang) * rr);
    }
    for (let a = 0; a < radial; a++) {
      const i0 = prev + a, i1 = prev + a + 1, i2 = start + a, i3 = start + a + 1;
      index.push(i0, i2, i1, i1, i2, i3);
    }
    prev = start;
  }
  const centre = pos.length / 3;
  pos.push(0, o.height + (o.capDome ?? 0.04) * o.radius(1), 0);
  for (let a = 0; a < radial; a++) index.push(prev + a, centre, prev + a + 1);

  let geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(index);
  geo = mergeVertices(geo, 1e-3);
  geo.computeVertexNormals();
  aoColors(geo, (x, y, z) => {
    const R = o.radius(Math.max(0, Math.min(1, y / o.height))) || 1;
    const hollow = Math.hypot(x, z) / R;
    return (0.5 + 0.5 * THREE.MathUtils.smoothstep(y, -2, o.height * 0.3)) * (0.75 + 0.25 * Math.min(1, hollow));
  });
  return geo;
}

/** Tube along a curve whose radius follows `r(t)` and is roughened with noise. */
export function sculptTube(curve: THREE.Curve<THREE.Vector3>, segs: number, radial: number, r: (t: number) => number, rough: number, seed: number) {
  const geo = new THREE.TubeGeometry(curve, segs, 1, radial, false);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const c = new THREE.Vector3(), v = new THREE.Vector3();
  for (let j = 0; j <= segs; j++) {
    const t = j / segs;
    curve.getPointAt(t, c);
    for (let i = 0; i <= radial; i++) {
      const k = j * (radial + 1) + i;
      v.fromBufferAttribute(pos, k).sub(c);
      const n = fbm3(v.x * 0.9 + c.x * 0.05 + seed, v.y * 0.9 + c.y * 0.05, v.z * 0.9 + c.z * 0.05);
      v.multiplyScalar(r(t) * (1 + n * rough)).add(c);
      pos.setXYZ(k, v.x, v.y, v.z);
    }
  }
  geo.computeVertexNormals();
  return geo;
}

/** `detail` 3 = 1280 triangles (close-up hero rocks), 2 = 320, 1 = 80 (pebbles). */
export function boulderGeometry(seed: number, detail = 3) {
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, detail);
  g = mergeVertices(g);
  const pos = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const n = fbm3(x * 1.1 + seed, y * 1.1, z * 1.1);
    const f = 1 + n * 0.32;
    pos.setXYZ(i, x * f, y * f * (y < 0 ? 0.55 : 0.85), z * f);
  }
  g.computeVertexNormals();
  aoColors(g, (_x, y) => 0.55 + 0.45 * THREE.MathUtils.smoothstep(y, -0.6, 0.6));
  return g;
}

export function shadowed<T extends THREE.Object3D>(o: T, cast = true, receive = true) {
  o.traverse((c) => { if ((c as THREE.Mesh).isMesh) { c.castShadow = cast; c.receiveShadow = receive; } });
  return o;
}

// ---------------------------------------------------------------------------
// Rock formations
// ---------------------------------------------------------------------------

export function mesaGeometry(rng: () => number, radius: number, height: number) {
  const talus = 0.18 + rng() * 0.1;
  return sculptColumn({
    height, seed: rng() * 100, radial: 56, rows: 34, rough: 0.12, ledges: 4 + Math.floor(rng() * 4), ledgeDepth: 0.06,
    radius: (y) => radius * (y < talus ? 1 + (1 - y / talus) ** 2 * 0.55 : 1 - (y - talus) * 0.08),
    capDome: 0.03, sink: 8,
  });
}

export function buttePieces(rng: () => number, radius: number, height: number) {
  // tall narrow butte: wide talus skirt, sheer middle, slightly flared cap rock
  return sculptColumn({
    height, seed: rng() * 100, radial: 40, rows: 40, rough: 0.16, ledges: 7, ledgeDepth: 0.09,
    radius: (y) => radius * (y < 0.2 ? 1.9 - y * 4.5 : y > 0.92 ? 1.12 : 1 - (y - 0.2) * 0.12),
    capDome: 0.02, sink: 6,
  });
}

export function hoodooGeometry(rng: () => number, scale: number) {
  const h = (6 + rng() * 6) * scale;
  const r = (0.9 + rng() * 0.5) * scale;
  const waist = 0.45 + rng() * 0.2;
  return sculptColumn({
    height: h, seed: rng() * 100, radial: 20, rows: 22, rough: 0.12, ledges: 4, ledgeDepth: 0.12,
    radius: (y) => {
      if (y > 0.86) return r * 1.9; // cap rock
      if (y > 0.8) return r * (0.7 + (y - 0.8) * 20);
      return r * (1.25 - Math.sin(y * Math.PI * 1.15) * (1 - waist) * 0.9 + (y < 0.12 ? (0.12 - y) * 6 : 0));
    },
    capDome: 0.25, sink: 2,
  });
}


/** Wadi Rum jebel: a massive sandstone dome with sheer, vertically fluted walls. */
export function jebelGeometry(rng: () => number, radius: number, height: number) {
  const lean = 0.18 + rng() * 0.12;
  return sculptColumn({
    height, seed: rng() * 100, radial: 56, rows: 36, rough: 0.2, ledges: 2, ledgeDepth: 0.03, flutes: 18 + Math.floor(rng() * 14),
    radius: (y) => radius * (y < 0.12 ? 1.45 - y * 3.2 : 1.07 - (y - 0.12) * lean),
    capDome: 0.32, sink: 8,
  });
}

/** Natural sandstone arch spanning `span` metres between two legs. */
export function archGeometry(span: number, height: number, thick: number, seed: number) {
  const pts: THREE.Vector3[] = [];
  for (let k = 0; k <= 12; k++) {
    const t = k / 12;
    const a = Math.PI * t;
    pts.push(new THREE.Vector3(-Math.cos(a) * span / 2, Math.sin(a) * height - 4 + (t < 0.08 || t > 0.92 ? -3 : 0), 0));
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  const geo = sculptTube(curve, 70, 18, (t) => thick * (0.75 + 0.9 * Math.pow(Math.abs(t - 0.5) * 2, 3)), 0.22, seed);
  geo.scale(1, 1, 1.5);
  aoColors(geo, (_x, y) => 0.55 + 0.45 * THREE.MathUtils.smoothstep(y, -4, height * 0.6));
  return geo;
}

// ---------------------------------------------------------------------------
// The whole environment around the track
// ---------------------------------------------------------------------------

/** Something a ridden worm knocks flat (it rises back out of the sand afterwards). */
export interface Smashable { c: Collider; show: (k: number) => void; tint?: THREE.Color }

export interface Decor {
  colliders: Collider[];
  smashables: Smashable[];
  /** High graphics tier: the detailed boulders; lower tiers a lighter version (same shapes). */
  setDetail(high: boolean): void;
  startLights: THREE.MeshStandardMaterial[];
  boostPadMat: THREE.ShaderMaterial;
  geyserVents: THREE.MeshStandardMaterial[];
  geyserMounds: THREE.Mesh[];
  update(time: number): void;
}

const concreteMat = () => rockMaterial(1);
const rustMat = new THREE.MeshStandardMaterial({ color: '#7a4c32', roughness: 0.82, metalness: 0.45, vertexColors: true });

export function buildDecor(scene: THREE.Scene, world: World): Decor {
  const t = world.track;
  const rng = mulberry32(42);
  const colliders: Collider[] = [];
  const smashables: Smashable[] = [];
  let boulders: THREE.InstancedMesh | null = null;
  let boulderHi: THREE.BufferGeometry | null = null, boulderLo: THREE.BufferGeometry | null = null;
  const rockGeos = new Map<number, THREE.BufferGeometry[]>(); // style → pieces to merge
  const addRock = (geo: THREE.BufferGeometry, style: number, m: THREE.Matrix4) => {
    geo.applyMatrix4(m);
    if (!rockGeos.has(style)) rockGeos.set(style, []);
    rockGeos.get(style)!.push(geo);
  };
  const ground = (x: number, z: number) => world.height(x, z);
  const yawM = (x: number, y: number, z: number, yaw: number, s = 1) =>
    new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), new THREE.Vector3(s, s, s));
  const farFromTrack = (x: number, z: number, d: number) => t.nearest(x, z, d).i < 0;
  const flicker: { m: THREE.MeshStandardMaterial; base: number; ph: number; blink?: boolean }[] = [];

  // --- Canyon walls: eroded ribbons along both sides of the canyon floor
  {
    const geos: THREE.BufferGeometry[] = [];
    for (const side of [-1, 1]) {
      const cols: number[] = [];
      for (let i = 0; i < t.N; i++) if (t.wallAmt[i] > 0.25) cols.push(i);
      if (!cols.length) continue;
      // split into contiguous runs
      const runs: number[][] = [[]];
      cols.forEach((i, k) => { if (k && i !== cols[k - 1] + 1) runs.push([]); runs[runs.length - 1].push(i); });
      // signed curvature (+ = bending right): on the inside of a tight bend the wall can't sit
      // further out than the bend's radius, or the ribbon folds over itself into shards
      const curv = (i: number) => {
        let k = 0;
        for (let d = -3; d <= 3; d++) {
          const a = t.tan[t.wrap(i + d - 3)], b = t.tan[t.wrap(i + d + 3)], r = t.right(t.wrap(i + d));
          k += ((b.x - a.x) * r.x + (b.z - a.z) * r.z) / 12;
        }
        return k / 7;
      };
      for (const run of runs) {
        const R = 18;
        const pos: number[] = [], col: number[] = [], idx: number[] = [];
        run.forEach((i) => {
          const hw = t.halfW[i];
          const road = t.pointAt(i, side * hw);
          const outer = t.pointAt(i, side * (hw + 9));
          const topY = Math.max(ground(outer.x, outer.z), road.y + 6) + 2;
          const amt = t.wallAmt[i];
          for (let r = 0; r <= R; r++) {
            const v = r / R;
            const y = road.y - 2 + (topY - road.y + 2) * v;
            const e = fbm3(i * 0.09 + side * 10, y * 0.12, side * 3);
            const band = (y - road.y) * 0.33 + noise3(i * 0.05, side, 0) * 0.5;
            const f = band - Math.floor(band);
            let off = 1.1 + Math.max(0, e) * 3.2 + THREE.MathUtils.smoothstep(f, 0.75, 0.98) * 1.1;
            if (y > road.y + 7) off -= Math.max(0, noise3(i * 0.04, y * 0.05, side * 7)) * 1.6; // overhangs up high
            off = Math.max(0.6, off) + (1 - amt) * 6;
            const k = curv(i) * side;
            const tight = THREE.MathUtils.smoothstep(k * hw, 0.3, 0.6); // inside of a hairpin: a smooth wall, no jagged noise
            off = off * (1 - tight) + 0.9 * tight;
            const lim = k > 0 ? 0.8 / k : Infinity;
            const p = t.pointAt(i, side * Math.max(hw + 0.4, Math.min(hw + off, lim)));
            pos.push(p.x, y, p.z);
            const ao = 0.45 + 0.55 * THREE.MathUtils.smoothstep(y, road.y - 1, road.y + 10);
            col.push(ao, ao, ao);
          }
        });
        for (let c = 0; c < run.length - 1; c++) {
          for (let r = 0; r < R; r++) {
            const i0 = c * (R + 1) + r, i1 = i0 + 1, i2 = i0 + R + 1, i3 = i2 + 1;
            if (side > 0) idx.push(i0, i1, i2, i1, i3, i2);
            else idx.push(i0, i2, i1, i1, i2, i3);
          }
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
        g.setIndex(idx);
        g.computeVertexNormals();
        geos.push(g);
      }
    }
    if (geos.length) {
      const m = new THREE.Mesh(mergeAll(geos), rockMaterial(3));
      scene.add(shadowed(m));
    }
    // natural arch over the canyon
    if (ARR) {
    const ai = t.cpToSample(25.5);
    const p = t.pts[ai];
    const g = archGeometry(t.halfW[ai] * 2 + 16, 24, 3.8, 7);
    addRock(g, 3, yawM(p.x, p.y, p.z, t.yawAt(ai)));
    }
  }

  // --- Sietch Tabr: the hairpin mesa, hollowed out by the Fremen
  if (ARR) {
    const c = new THREE.Vector3(178, 0, -232);
    const baseY = ground(c.x, c.z) - 2;
    const H = 34;
    addRock(mesaGeometry(rng, 22, H), 3, yawM(c.x, baseY, c.z, 0.3));
    colliders.push({ x: c.x, z: c.z, r: 27 });
    // the hidden entrance faces the road at the apex of the hairpin
    const ap = t.pointAt(t.cpToSample(21.0), 0);
    const dir = new THREE.Vector3(ap.x - c.x, 0, ap.z - c.z).normalize();
    const yaw = Math.atan2(dir.x, dir.z);
    const door = new THREE.Group();
    door.position.set(c.x + dir.x * 21.2, baseY + 9, c.z + dir.z * 21.2);
    door.rotation.y = yaw;
    const recess = new THREE.Mesh(new THREE.BoxGeometry(5.5, 8, 4), pbr('#120c08', 1));
    recess.position.set(0, 4, -1.2);
    const glowM = new THREE.MeshStandardMaterial({ color: '#000', emissive: '#ff8a3a', emissiveIntensity: 1.6 });
    flicker.push({ m: glowM, base: 1.6, ph: 0 });
    const glow = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 6), glowM);
    glow.position.set(0, 3.4, 0.79);
    const ledge = new THREE.BoxGeometry(12, 1.2, 6);
    ledge.translate(0, -0.6, 2.5);
    const ramp = new THREE.BoxGeometry(4, 1, 16);
    ramp.rotateX(0.55);
    ramp.translate(5, -4.5, 8);
    const ledgeG = mergeAll([ledge, ramp]);
    aoColors(ledgeG, () => 0.85);
    door.add(recess, glow, new THREE.Mesh(ledgeG, rockMaterial(3)));
    scene.add(shadowed(door));
    // windtraps on the summit
    const wt = pbr('#6e655a', 0.65, 0.35);
    for (let k = 0; k < 3; k++) {
      const a = k * 2.1 + 0.4, r = 6 + k * 2;
      const g = new THREE.Group();
      g.add(new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.5, 8, 16), wt));
      for (let f = 0; f < 8; f++) {
        const fin = new THREE.Mesh(new THREE.BoxGeometry(0.12, 6.5, 0.9), wt);
        fin.position.set(Math.cos((f / 8) * Math.PI * 2) * 1.45, 0.4, Math.sin((f / 8) * Math.PI * 2) * 1.45);
        fin.rotation.y = -(f / 8) * Math.PI * 2;
        g.add(fin);
      }
      const cap = new THREE.Mesh(new THREE.ConeGeometry(1.7, 1.6, 16), pbr('#4e4740', 0.6, 0.4));
      cap.position.y = 4.8;
      g.add(cap);
      g.position.set(c.x + Math.cos(a) * r, baseY + H + 3.6, c.z + Math.sin(a) * r);
      g.rotation.z = 0.06;
      scene.add(shadowed(g));
    }
    // Fremen watching the race from the ledge and the rim
    const spots: [number, number, number, 'watch' | 'hooks'][] = [
      [-2.5, 0, 3.4, 'watch'], [2.4, 0, 3.0, 'hooks'],
    ];
    spots.forEach(([lx, ly, lz, pose], k) => {
      const f = buildFremen(k + 1, pose);
      f.scale.setScalar(1.25);
      const p = new THREE.Vector3(lx, ly, lz).applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw).add(door.position);
      f.position.copy(p);
      f.rotation.y = yaw + (rng() - 0.5) * 0.6;
      scene.add(f);
    });
    for (let k = 0; k < 4; k++) {
      const a = Math.atan2(dir.z, dir.x) + (k - 1.5) * 0.35;
      const f = buildFremen(k + 3, k === 2 ? 'hooks' : 'watch');
      f.scale.setScalar(1.25);
      f.position.set(c.x + Math.cos(a) * 17.5, baseY + H + 0.4, c.z + Math.sin(a) * 17.5);
      f.rotation.y = Math.atan2(Math.cos(a), Math.sin(a));
      scene.add(f);
    }
  }

  // --- Wadi Rum jebels: on the horizon, inside the circuit and as outcrops by the road
  if (ARR) {
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2 + rng() * 0.2;
      // the Shield Wall owns the north; keep the jebels to the other horizons
      if (Math.sin(a) < -0.45) continue;
      const d = 620 + rng() * 900;
      const x = Math.cos(a) * d, z = Math.sin(a) * d;
      const s = d / 700;
      const geo = rng() < 0.75 ? jebelGeometry(rng, (40 + rng() * 50) * s, (60 + rng() * 70) * s) : mesaGeometry(rng, (40 + rng() * 60) * s, (35 + rng() * 35) * s);
      addRock(geo, 3, yawM(x, 6, z, rng() * 6));
    }
    for (const [x, z, r, h] of [[40, 40, 30, 70], [-120, 60, 22, 84], [120, -80, 34, 52], [-60, -60, 18, 66], [-40, 170, 16, 40]] as const) {
      addRock(jebelGeometry(rng, r, h), 3, yawM(x, ground(x, z) - 3, z, rng() * 6));
      colliders.push({ x, z, r: r * 1.25 });
    }
    let placed = 0;
    for (let k = 0; k < 120 && placed < 34; k++) {
      const i = t.wrap(Math.floor(rng() * t.N));
      const side = rng() < 0.5 ? -1 : 1;
      const lat = side * (t.halfW[i] + 26 + rng() * 60);
      const p = t.pointAt(i, lat);
      if (!farFromTrack(p.x, p.z, t.halfW[i] + 18) || Math.abs(p.x) > 460 || Math.abs(p.z) > 460) continue;
      const s = 0.6 + rng() * 1.1;
      addRock(jebelGeometry(rng, 7 * s, (12 + rng() * 14) * s), 3, yawM(p.x, ground(p.x, p.z) - 1, p.z, rng() * 6));
      colliders.push({ x: p.x, z: p.z, r: 8.5 * s });
      placed++;
    }
  }

  // --- The False Wall: rock fins between the switchback legs, so nobody cuts up the dune
  if (ARR) {
    const leg = (c0: number, c1: number) => {
      const a = t.cpToSample(c0), n = (t.cpToSample(c1) - a + t.N) % t.N;
      return Array.from({ length: n + 1 }, (_, j) => t.wrap(a + j));
    };
    for (const [A, B] of [[leg(3.7, 4.9), leg(6.1, 7.7)], [leg(6.4, 7.6), leg(9.0, 10.3)]]) {
      let last = new THREE.Vector3(1e9, 0, 0);
      for (const i of A) {
        const p = t.pts[i];
        let best = B[0], bd = Infinity;
        for (const j of B) { const d = (t.pts[j].x - p.x) ** 2 + (t.pts[j].z - p.z) ** 2; if (d < bd) { bd = d; best = j; } }
        const q = t.pts[best];
        const m = new THREE.Vector3((p.x + q.x) / 2, 0, (p.z + q.z) / 2);
        const gap = Math.sqrt(bd);
        if (gap > 90 || m.distanceTo(last) < 6.5) continue;
        const r = Math.min(6.5, (gap - t.halfW[i] - t.halfW[best]) / 2 - 7);
        if (r < 2.5 || t.nearest(m.x, m.z, r + t.halfW[i] + 5).dist < r + t.halfW[i] + 5) continue;
        last = m;
        addRock(jebelGeometry(rng, r, 9 + rng() * 9), 2, yawM(m.x, ground(m.x, m.z) - 1.5, m.z, rng() * 6));
        colliders.push({ x: m.x, z: m.z, r: r * 1.05 });
      }
    }
  }

  // --- Habbanya: rock massifs inside the mountain loop (no short cuts across the basin)
  if (ARR) for (const [x, z, r0, h] of [[316, -218, 34, 62], [258, -258, 24, 44], [345, -255, 14, 30]] as const) {
    let r = r0;
    while (r > 8 && t.nearest(x, z, r * 1.2 + 16).i >= 0) r -= 2;
    addRock(jebelGeometry(rng, r, h * (r / r0)), 2, yawM(x, ground(x, z) - 3, z, rng() * 6));
    colliders.push({ x, z, r: r * 1.15 });
  }

  // --- Boulders (instanced): rock sections get piles, the erg gets a scattering
  {
    const geo = boulderGeometry(3, 2);
    boulderHi = boulderGeometry(3, 3);
    boulderLo = geo;
    const ms: THREE.Matrix4[] = [];
    const solid: [Collider, number][] = [];
    const add = (x: number, z: number, s: number, collide: boolean) => {
      ms.push(new THREE.Matrix4().compose(
        new THREE.Vector3(x, ground(x, z) - s * 0.2, z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(rng() * 0.5, rng() * 6.28, rng() * 0.5)),
        new THREE.Vector3(s * (0.8 + rng() * 0.6), s * (0.6 + rng() * 0.6), s * (0.8 + rng() * 0.6)),
      ));
      if (collide && s > 1.2) { const c = { x, z, r: s * 0.85 }; colliders.push(c); solid.push([c, ms.length - 1]); }
    };
    for (let i = 0; i < t.N; i += 2) {
      const sec = t.section[i];
      if (sec < 0 || !SECTIONS[sec].rock || t.wall[i]) continue;
      if (rng() < 0.55) {
        const side = rng() < 0.5 ? -1 : 1;
        const p = t.pointAt(i, side * (t.halfW[i] + 3 + rng() * 18));
        add(p.x, p.z, 0.8 + rng() * 2.6, true);
      }
    }
    for (let i = 0; i < t.N; i += 3) {
      if (!t.wall[i]) continue;
      const side = rng() < 0.5 ? -1 : 1;
      const p = t.pointAt(i, side * (t.halfW[i] + 0.8 + rng() * 1.5));
      add(p.x, p.z, 0.5 + rng() * 1.1, false); // rubble at the foot of the walls
    }
    // the slalom: rows of boulders blocking alternate halves of the road (the Broken Land, the Tower Graveyard)
    if (MAP.track.slalom) {
      const a = t.cpToSample(MAP.track.slalom[0]), b = t.cpToSample(MAP.track.slalom[1]), n = (b - a + t.N) % t.N;
      for (let j = 0, row = 0; j < n; j += 12, row++) {
        const i = t.wrap(a + j), hw = t.halfW[i], side = row % 2 ? 1 : -1;
        for (const f of [0.36, 0.78]) {
          const p = t.pointAt(i, side * hw * f);
          add(p.x, p.z, 2.7 + rng() * 0.5, true);
        }
      }
    }
    for (let k = 0; k < 260; k++) {
      const x = (rng() - 0.5) * 920, z = (rng() - 0.5) * 920;
      if (!farFromTrack(x, z, 26)) continue;
      add(x, z, 0.6 + rng() * 3.5, true);
    }
    const inst = new THREE.InstancedMesh(geo, rockMaterial(2), ms.length);
    ms.forEach((m, k) => inst.setMatrixAt(k, m));
    scene.add(shadowed(inst));
    boulders = inst;
    for (const [c, k] of solid) smashables.push({ c, show: instanceShow(inst, k), tint: ROCK_TINT });
  }

  // --- The Broken Land: the rusted ribs of a wrecked spice harvester across the route
  if (ARR) {
    const a = t.cpToSample(12.4), b = t.cpToSample(13.55);
    const span = (b - a + t.N) % t.N;
    const parts: THREE.BufferGeometry[] = [];
    const ribs = 11;
    for (let k = 0; k < ribs; k++) {
      if (k === 4 || k === 8) continue; // gaps where ribs have collapsed
      const i = t.wrap(a + Math.round((span * (k + 0.5)) / ribs));
      const hw = t.halfW[i];
      const sz = 0.75 + 0.45 * Math.sin((Math.PI * (k + 0.5)) / ribs);
      const P = (lat: number, dy: number, fwd = 0) => {
        const p = t.pointAt(t.wrap(i + Math.round(fwd / 2)), lat);
        const g = Math.min(ground(p.x, p.z), p.y + 3);
        return new THREE.Vector3(p.x, g + dy, p.z);
      };
      const broken = k % 3 === 2;
      const pts = broken
        ? [P(hw + 14, -2), P(hw + 13, 6 * sz), P(hw * 0.7, 14 * sz, 1), P(hw * 0.25, 15 * sz, 2)]
        : [P(hw + 14, -2), P(hw + 13, 6 * sz, -1), P(hw * 0.6, 15 * sz, 1), P(-hw * 0.5, 16 * sz, 2), P(-hw - 6, 8 * sz, 3), P(-hw - 10, -2.5, 3)];
      parts.push(sculptTube(new THREE.CatmullRomCurve3(pts), 40, 4, (tt) => (1.05 - tt * 0.35) * sz, 0.04, k));
      colliders.push({ ...xz(P(hw + 13.5, 0)), r: 2.2 });
      if (!broken) colliders.push({ ...xz(P(-hw - 9, 0, 3)), r: 1.8 });
    }
    // keel: a long spine of hull plates and loose track links half sunk in the sand
    for (let k = 0; k < 30; k++) {
      const i = t.wrap(a - 12 + Math.round(((span + 34) * k) / 30));
      const p = t.pointAt(i, t.halfW[i] + 15);
      const y = ground(p.x, p.z) - 1.4;
      const plate = new THREE.BoxGeometry(5.5, 3.2, 3.6);
      plate.rotateZ((rng() - 0.5) * 0.5);
      plate.rotateX((rng() - 0.5) * 0.3);
      plate.applyMatrix4(yawM(p.x, y + rng(), p.z, t.yawAt(i)));
      parts.push(plate);
      if (k % 2 === 0) {
        const q = t.pointAt(i, -(t.halfW[i] + 8 + rng() * 10));
        const link = new THREE.BoxGeometry(3, 0.8, 1.6);
        link.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(q.x, ground(q.x, q.z) - 0.1, q.z),
          new THREE.Quaternion().setFromEuler(new THREE.Euler(rng() * 0.4, rng() * 6, rng() * 0.4)), new THREE.Vector3(1, 1, 1)));
        parts.push(link);
      }
    }
    // the wrecked cab at the exit, nose down in the sand
    {
      const i = t.wrap(b + 6);
      const p = t.pointAt(i, t.halfW[i] + 26);
      const y = ground(p.x, p.z);
      const cab = new THREE.BoxGeometry(20, 12, 16);
      const tower = new THREE.BoxGeometry(8, 9, 8); tower.translate(-3, 10, -2);
      const stackA = new THREE.CylinderGeometry(1.4, 1.6, 10, 12); stackA.translate(5, 11, 3);
      const stackB = new THREE.CylinderGeometry(1.2, 1.4, 7, 12); stackB.translate(7.5, 9, -1); stackB.rotateZ(0.3);
      const scoop = new THREE.CylinderGeometry(6, 6, 18, 14, 1, true, 0, Math.PI); scoop.rotateZ(Math.PI / 2); scoop.translate(0, -3, 10);
      const g = mergeAll([cab, tower, stackA, stackB, scoop]);
      g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(p.x, y + 1, p.z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(0.32, t.yawAt(i) + 2.4, 0.22)), new THREE.Vector3(1, 1, 1)));
      parts.push(g);
      colliders.push({ x: p.x, z: p.z, r: 13 });
      const win = new THREE.Mesh(new THREE.BoxGeometry(14, 1.4, 0.3), pbr('#0c0d10', 0.1, 0.6));
      win.position.set(p.x, y + 6, p.z);
      win.rotation.set(0.32, t.yawAt(i) + 2.4, 0.22);
      win.translateZ(8.1);
      scene.add(win);
    }
    const merged = mergeAll(parts);
    aoColors(merged, (x, y, z) => {
      const g = ground(x, z);
      const rust = 0.75 + 0.25 * noise3(x * 0.15, y * 0.4, z * 0.15);
      return (0.45 + 0.55 * THREE.MathUtils.smoothstep(y - g, -0.5, 5)) * rust;
    });
    scene.add(shadowed(new THREE.Mesh(merged, rustMat)));
  }

  // --- Old Imperial testing station: brutalist ruins, a sand-choked dome, dead windtraps
  if (ARR) {
    const pieces: THREE.BufferGeometry[] = [];
    const a = t.cpToSample(33.8), b = t.cpToSample(35.4);
    const span = (b - a + t.N) % t.N;
    for (let k = 0; k < 16; k++) {
      const i = t.wrap(a + Math.round((span * k) / 16));
      for (const side of [-1, 1]) {
        if (rng() < 0.35) continue;
        const lat = side * (t.halfW[i] + 7 + rng() * 6);
        const p = t.pointAt(i, lat);
        const kind = rng();
        let g: THREE.BufferGeometry;
        if (kind < 0.45) { const h = 4 + rng() * 10; g = new THREE.BoxGeometry(2.4, h, 2.4); g.translate(0, h / 2 - 0.5, 0); }
        else if (kind < 0.8) { const L = 6 + rng() * 10; g = new THREE.BoxGeometry(L, 2.5 + rng() * 2, 1.6); g.translate(0, 0.6, 0); }
        else { g = new THREE.BoxGeometry(5, 5, 5); g.rotateZ(0.6); g.rotateX(0.3); }
        g.applyMatrix4(yawM(p.x, ground(p.x, p.z) - 0.3, p.z, t.yawAt(i) + (rng() - 0.5) * 0.5));
        pieces.push(g);
        colliders.push({ x: p.x, z: p.z, r: 2.4 });
      }
    }
    // the gate the ruins jump flies through: two leaning slabs and a cracked beam
    {
      const i = t.wrap(t.cpToSample(35.55) + 9);
      const hw = t.halfW[i];
      const yaw = t.yawAt(i);
      const p = t.pts[i];
      let top = -Infinity;
      for (const side of [-1, 1]) {
        const q = t.pointAt(i, side * (hw + 3.6));
        const gy = ground(q.x, q.z);
        top = Math.max(top, gy);
        const slab = new THREE.BoxGeometry(5, 24, 6, 1, 6, 1);
        const sp = slab.attributes.position as THREE.BufferAttribute;
        for (let k = 0; k < sp.count; k++) if (sp.getY(k) > 0) sp.setX(k, sp.getX(k) * 0.7 - side * 1.2);
        slab.translate(0, 10, 0);
        slab.applyMatrix4(yawM(q.x, gy - 2, q.z, yaw));
        pieces.push(slab);
        colliders.push({ x: q.x, z: q.z, r: 3.4 });
      }
      const beam = new THREE.BoxGeometry(hw * 2 + 12, 3.4, 6.5, 12, 1, 1);
      const bp = beam.attributes.position as THREE.BufferAttribute;
      for (let k = 0; k < bp.count; k++) if (Math.abs(bp.getX(k)) < 1.5) bp.setY(k, bp.getY(k) - 0.6); // the crack
      beam.applyMatrix4(yawM(p.x, top + 21, p.z, yaw));
      pieces.push(beam);
    }
    // the sand-choked observation dome and dead windtrap towers
    {
      const i = t.cpToSample(34.4);
      const p = t.pointAt(i, -(t.halfW[i] + 30));
      const dome = new THREE.SphereGeometry(13, 36, 18, 0, Math.PI * 2, 0, Math.PI * 0.5);
      const ring = new THREE.CylinderGeometry(13.6, 14.4, 2.4, 36);
      const g = mergeAll([dome, ring]);
      g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(p.x, ground(p.x, p.z) - 4, p.z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(0.12, 0, -0.08)), new THREE.Vector3(1, 1, 1)));
      pieces.push(g);
      colliders.push({ x: p.x, z: p.z, r: 13 });
      for (let k = 0; k < 3; k++) {
        const q = t.pointAt(i + (k - 1) * 14, (t.halfW[i] + 14 + k * 6) * (k === 1 ? 1 : -1));
        const h = 9 + rng() * 8;
        const tw = new THREE.CylinderGeometry(1.4, 1.8, h, 14);
        tw.translate(0, h / 2, 0);
        tw.rotateZ((rng() - 0.5) * 0.25);
        tw.translate(q.x, ground(q.x, q.z) - 0.5, q.z);
        pieces.push(tw);
        colliders.push({ x: q.x, z: q.z, r: 2 });
      }
    }
    const merged = mergeAll(pieces);
    aoColors(merged, (x, y, z) => 0.55 + 0.45 * THREE.MathUtils.smoothstep(y - ground(x, z), -0.5, 3));
    scene.add(shadowed(new THREE.Mesh(merged, concreteMat())));
  }

  // merge all sculpted rock per style
  for (const [style, geos] of rockGeos) {
    const merged = mergeAll(geos);
    scene.add(shadowed(new THREE.Mesh(merged, rockMaterial(style))));
  }

  // --- The Arrakeen gate: two brutalist pylons and a lintel set with spice lamps (the Shattered World has its own)
  const startLights: THREE.MeshStandardMaterial[] = [];
  if (ARR) {
    const p = t.pts[0];
    const hw = t.halfW[0];
    const yaw = t.yawAt(0);
    const g = new THREE.Group();
    g.position.set(p.x, p.y, p.z);
    g.rotation.y = yaw;
    const parts: THREE.BufferGeometry[] = [];
    for (const side of [-1, 1]) {
      const py = new THREE.BoxGeometry(6, 26, 7, 1, 4, 1);
      const pp = py.attributes.position as THREE.BufferAttribute;
      for (let k = 0; k < pp.count; k++) if (pp.getY(k) > 0) { pp.setX(k, pp.getX(k) * 0.62 - side * 1.0); pp.setZ(k, pp.getZ(k) * 0.8); }
      py.translate(side * (hw + 5), 11, 0);
      parts.push(py);
      // stepped plinth
      const pl = new THREE.BoxGeometry(10, 3, 11); pl.translate(side * (hw + 5), -0.5, 0);
      parts.push(pl);
    }
    const lintel = new THREE.BoxGeometry(hw * 2 + 18, 4.4, 8);
    lintel.translate(0, 23.5, 0);
    const crown = new THREE.BoxGeometry(hw * 2 + 10, 1.6, 5);
    crown.translate(0, 26.4, 0);
    parts.push(lintel, crown);
    const gm = mergeAll(parts);
    aoColors(gm, (_x, y) => 0.55 + 0.45 * THREE.MathUtils.smoothstep(y, -1, 12));
    g.add(new THREE.Mesh(gm, concreteMat()));
    // a band of spice light along the face
    const bandM = new THREE.MeshStandardMaterial({ color: '#000', emissive: '#ff8a2a', emissiveIntensity: 1.2 });
    for (const s of [-1, 1]) {
      const band = new THREE.Mesh(new THREE.BoxGeometry(hw * 2 + 14, 0.25, 0.1), bandM);
      band.position.set(0, 22.2, s * 4.05);
      g.add(band);
    }
    // start lights: ten spice lamps under the lintel, facing the grid
    for (let k = 0; k < 5; k++) {
      for (let r = 0; r < 2; r++) {
        const m = new THREE.MeshStandardMaterial({ color: '#1a0c06', emissive: '#ff5a10', emissiveIntensity: 0 });
        const lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.3, 20), m);
        lamp.rotation.x = Math.PI / 2;
        lamp.position.set((k - 2) * 2.2, 20.6 - r * 1.5, -4.1);
        g.add(lamp);
        startLights.push(m);
      }
    }
    for (const side of [-1, 1]) colliders.push({ x: p.x + Math.cos(yaw) * side * (hw + 5), z: p.z - Math.sin(yaw) * side * (hw + 5), r: 4.5 });
    scene.add(shadowed(g));
  }

  // --- Waymarkers: Fremen cairns on the outside of bends, beacon masts along the route
  {
    const stone = boulderGeometry(11, 1); // fist-sized stones: a few dozen triangles is plenty
    if (ARR) {
    const stones: THREE.Matrix4[] = [];
    const cloth: THREE.Matrix4[] = [];
    const sticks: THREE.Matrix4[] = [];
    const cairns: [Collider, number, number][] = []; // collider, first stone, stick/cloth index
    for (let i = 0; i < t.N; i += 13) {
      if (t.wall[i]) continue;
      const b = t.bank[i];
      const side = Math.abs(b) > 0.05 ? Math.sign(b) : (Math.floor(i / 13) % 2 ? 1 : -1);
      const p = t.pointAt(i, side * (t.halfW[i] + 3 + rng() * 2));
      let y = ground(p.x, p.z) - 0.2;
      const first = stones.length;
      for (let k = 0; k < 4; k++) {
        const s = 0.7 - k * 0.13;
        stones.push(new THREE.Matrix4().compose(new THREE.Vector3(p.x + (rng() - 0.5) * 0.2, y + s * 0.45, p.z + (rng() - 0.5) * 0.2),
          new THREE.Quaternion().setFromEuler(new THREE.Euler((rng() - 0.5) * 0.3, rng() * 6, (rng() - 0.5) * 0.3)), new THREE.Vector3(s, s * 0.55, s)));
        y += s * 0.62;
      }
      const yaw = t.yawAt(i) + Math.PI / 2;
      sticks.push(yawM(p.x, y - 0.2, p.z, yaw));
      cloth.push(yawM(p.x, y - 0.2, p.z, yaw));
      const c = { x: p.x, z: p.z, r: 0.9 };
      colliders.push(c);
      cairns.push([c, first, sticks.length - 1]);
    }
    const sm = new THREE.InstancedMesh(stone, rockMaterial(3), stones.length);
    stones.forEach((m, k) => sm.setMatrixAt(k, m));
    const stickGeo = new THREE.CylinderGeometry(0.04, 0.05, 2.2, 5); stickGeo.translate(0, 1.1, 0);
    const stm = new THREE.InstancedMesh(stickGeo, pbr('#4a3a2a', 0.9), sticks.length);
    sticks.forEach((m, k) => stm.setMatrixAt(k, m));
    const clothGeo = new THREE.PlaneGeometry(1.2, 0.36, 6, 1); clothGeo.translate(0.62, 1.95, 0);
    const clothMat = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.85 });
    clothMat.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = flagTime;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          float w = clamp((transformed.x - 0.02) / 1.2, 0.0, 1.0);
          float ph = uTime * 7.0 + instanceMatrix[3].x * 0.37;
          transformed.z += sin(ph - w * 4.0) * 0.12 * w;
          transformed.y += sin(ph * 0.7 - w * 3.0) * 0.04 * w;`);
    };
    const cm = new THREE.InstancedMesh(clothGeo, clothMat, cloth.length);
    const tones = ['#3b4f8c', '#7a2e22', '#2f5a4e', '#8a6a3a'].map((c) => new THREE.Color(c));
    cloth.forEach((m, k) => { cm.setMatrixAt(k, m); cm.setColorAt(k, tones[k % tones.length]); });
    scene.add(shadowed(sm), shadowed(stm), shadowed(cm));
    for (const [c, first, j] of cairns) {
      const parts = [0, 1, 2, 3].map((k) => instanceShow(sm, first + k)).concat(instanceShow(stm, j), instanceShow(cm, j));
      smashables.push({ c, show: (k) => parts.forEach((f) => f(k)), tint: ROCK_TINT });
    }
    } else {
      // shards of the fallen moon standing in the dust on the outside of the bends
      const shards: THREE.Matrix4[] = [];
      const cols: Collider[] = [];
      for (let i = 0; i < t.N; i += 15) {
        if (t.wall[i]) continue;
        const b = t.bank[i];
        const side = Math.abs(b) > 0.05 ? Math.sign(b) : (Math.floor(i / 15) % 2 ? 1 : -1);
        const p = t.pointAt(i, side * (t.halfW[i] + 3.5 + rng() * 2));
        const h = 1.4 + rng() * 1.6;
        shards.push(new THREE.Matrix4().compose(new THREE.Vector3(p.x, ground(p.x, p.z) + h * 0.35, p.z),
          new THREE.Quaternion().setFromEuler(new THREE.Euler((rng() - 0.5) * 0.5, rng() * 6, (rng() - 0.5) * 0.5)), new THREE.Vector3(0.45 + rng() * 0.3, h, 0.4 + rng() * 0.3)));
        const c = { x: p.x, z: p.z, r: 0.9 };
        colliders.push(c);
        cols.push(c);
      }
      const sm = new THREE.InstancedMesh(boulderGeometry(5, 1), rockMaterial(4), shards.length);
      shards.forEach((m, k) => sm.setMatrixAt(k, m));
      scene.add(shadowed(sm));
      cols.forEach((c, k) => smashables.push({ c, show: instanceShow(sm, k), tint: new THREE.Color('#6a6c74') }));
    }

    // beacon masts: thin poles with a slow amber blink, used by spice crews to mark the route
    const mastGeo = new THREE.CylinderGeometry(0.07, 0.12, 6, 6); mastGeo.translate(0, 3, 0);
    const masts: THREE.Matrix4[] = [];
    const mastCols: Collider[] = [];
    const lampM = new THREE.MeshStandardMaterial({ color: '#000', emissive: ARR ? '#ffae3a' : '#7fd8ff', emissiveIntensity: 3 });
    flicker.push({ m: lampM, base: 3, ph: 0, blink: true });
    for (let i = 6; i < t.N; i += 37) {
      if (t.wall[i]) continue;
      const side = Math.floor(i / 37) % 2 ? 1 : -1;
      const p = t.pointAt(i, side * (t.halfW[i] + 7));
      masts.push(yawM(p.x, ground(p.x, p.z), p.z, 0));
      const c = { x: p.x, z: p.z, r: 0.6 };
      colliders.push(c);
      mastCols.push(c);
    }
    const mm = new THREE.InstancedMesh(mastGeo, pbr('#2a2826', 0.5, 0.7), masts.length);
    const lamp = new THREE.SphereGeometry(0.22, 10, 8); lamp.translate(0, 6.1, 0);
    const lm = new THREE.InstancedMesh(lamp, lampM, masts.length);
    masts.forEach((m, k) => { mm.setMatrixAt(k, m); lm.setMatrixAt(k, m); });
    scene.add(shadowed(mm), lm);
    const METAL = new THREE.Color('#3a3430');
    mastCols.forEach((c, k) => { const a = instanceShow(mm, k), b = instanceShow(lm, k); smashables.push({ c, show: (v) => { a(v); b(v); }, tint: METAL }); });
  }

  // --- Spice seams: veins of raw melange glowing in the sand (drive through for a rush)
  const boostPadMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6,
    uniforms: { uTime: { value: 0 } },
    vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform float uTime; varying vec2 vUv;
      ${GLSL_NOISE}
      void main() {
        vec2 p = vec2(vUv.x * 2.0 - 1.0, vUv.y * 2.0 - 1.0);
        float shape = 1.0 - smoothstep(0.55, 1.0, length(p * vec2(1.0, 0.9)) + vnoise(vUv * 6.0) * 0.25);
        vec2 q = vec2(vUv.x * 3.0, vUv.y * 5.0 - uTime * 1.6);
        float veins = pow(1.0 - abs(vnoise(q + vnoise(q * 1.7) * 0.8)), 6.0);
        float glitter = step(0.93, hash12(floor(vUv * vec2(60.0, 90.0)) + floor(uTime * 8.0)));
        float a = shape * (0.18 + veins * 0.9 + glitter * 0.8);
        vec3 c = mix(vec3(1.4, 0.45, 0.08), vec3(3.0, 1.5, 0.45), veins);
        gl_FragColor = vec4(c * a, a);
      }`,
  });
  for (const pad of world.pads) {
    const L = 12, NL = 12, NW = 6;
    const pos: number[] = [], uv: number[] = [], idx: number[] = [];
    for (let a = 0; a <= NL; a++) {
      const i = pad.i - Math.round(L / 4) + Math.round((a / NL) * (L / 2));
      for (let b = 0; b <= NW; b++) {
        const lat = pad.lat - pad.w * 1.2 + (b / NW) * pad.w * 2.4;
        const p = t.pointAt(i, lat);
        pos.push(p.x, ground(p.x, p.z) + 0.06, p.z);
        uv.push(b / NW, a / NL);
      }
    }
    for (let a = 0; a < NL; a++) for (let b = 0; b < NW; b++) {
      const i0 = a * (NW + 1) + b, i1 = i0 + 1, i2 = i0 + NW + 1, i3 = i2 + 1;
      idx.push(i0, i2, i1, i1, i2, i3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    const m = new THREE.Mesh(g, boostPadMat);
    m.renderOrder = 2;
    scene.add(m);
  }

  // --- Spice blows: pre-spice masses swelling under the sand, stained cinnamon
  const geyserVents: THREE.MeshStandardMaterial[] = [];
  const geyserMounds: THREE.Mesh[] = [];
  const moundGeo = new THREE.SphereGeometry(3.2, 24, 10, 0, Math.PI * 2, 0, Math.PI * 0.5);
  moundGeo.scale(1, 0.32, 1);
  const mp = moundGeo.attributes.position as THREE.BufferAttribute;
  for (let k = 0; k < mp.count; k++) mp.setY(k, mp.getY(k) + noise3(mp.getX(k) * 0.6, 0, mp.getZ(k) * 0.6) * 0.15);
  moundGeo.computeVertexNormals();
  for (const gy of world.geysers) {
    const y = ground(gy.x, gy.z);
    const stain = new THREE.MeshStandardMaterial({ color: '#8a3a16', emissive: '#ff5a10', emissiveIntensity: 0.2, roughness: 0.95, transparent: true, opacity: 0.85, polygonOffset: true, polygonOffsetFactor: -3 });
    const disc = new THREE.Mesh(new THREE.CircleGeometry(5.5, 28), stain);
    disc.rotation.x = -Math.PI / 2;
    disc.position.set(gy.x, y + 0.05, gy.z);
    const mound = new THREE.Mesh(moundGeo, pbr('#c98a52', 0.95));
    mound.position.set(gy.x, y - 0.1, gy.z);
    geyserVents.push(stain);
    geyserMounds.push(mound);
    scene.add(shadowed(mound, true, true), disc);
  }

  const arrows = buildPathArrows(world);
  scene.add(arrows.mesh);

  return {
    colliders, smashables, startLights, boostPadMat, geyserVents, geyserMounds,
    setDetail(high: boolean) {
      const g = high ? boulderHi : boulderLo;
      if (boulders && g && boulders.geometry !== g) boulders.geometry = g;
    },
    update(time: number) {
      boostPadMat.uniforms.uTime.value = time;
      arrows.time.value = time;
      flagTime.value = time;
      for (const f of flicker) {
        f.m.emissiveIntensity = f.blink ? (Math.sin(time * 2.4) > 0.6 ? f.base : 0.25) : f.base * (0.85 + 0.15 * Math.sin(time * 9 + f.ph) * Math.sin(time * 3.1));
      }
    },
  };
}

const flagTime = { value: 0 };
const xz = (v: THREE.Vector3) => ({ x: v.x, z: v.z });

/**
 * Chevrons painted down the racing line, pointing the way round, with a pulse of light running along
 * them in the direction of travel. Closer together through the bends; none over the Red Chasm's gap.
 */
function buildPathArrows(world: World) {
  const t = world.track;
  // one chevron, flat on the ground, pointing along +z
  const shape = new THREE.Shape();
  const W = 3.4, L = 3.8, T = 1.3; // half width, length, arm thickness (long: it's seen at a low angle)
  shape.moveTo(0, L * 0.5);
  shape.lineTo(W, -L * 0.5);
  shape.lineTo(W - T, -L * 0.5);
  shape.lineTo(0, L * 0.5 - T * 0.95);
  shape.lineTo(-(W - T), -L * 0.5);
  shape.lineTo(-W, -L * 0.5);
  shape.closePath();
  const geo = new THREE.ShapeGeometry(shape);
  geo.rotateX(Math.PI / 2); // shape y → world z: the tip points forward (+z)

  const spots: { i: number }[] = [];
  const curvature = (i: number) => {
    const a = t.tan[(i - 4 + t.N) % t.N], b = t.tan[(i + 4) % t.N];
    return Math.abs(a.x * b.z - a.z * b.x);
  };
  const ch = t.chasm;
  const inGap = (i: number) => t.pit[i] || (ch.b > ch.a && i >= ch.a - 4 && i <= ch.b + 4);
  for (let i = 0; i < t.N;) {
    if (!inGap(i)) spots.push({ i });
    i += curvature(i) > 0.12 ? 3 : 5; // every 6 m in the bends, 10 m on the straights
  }

  // the Shattered World paints them in the cold light of its old road inlays
  const SHARD = MAP.id === 'shattered';
  const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(SHARD ? '#5fdcff' : '#ff5a0a'), transparent: true, opacity: SHARD ? 0.75 : 0.9, depthWrite: false, side: THREE.DoubleSide, fog: false });
  const time = { value: 0 };
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = time;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aDist;\nvarying float vDist;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvDist = aDist;')
      // painted on the sand, which is drawn from a coarser grid: nudge it toward the camera (more with
      // distance, where the view grazes the ground) so the sand never swallows it; cars and rocks still hide it
      .replace('#include <project_vertex>', `#include <project_vertex>
        { vec4 mv = mvPosition; float d = max(1.0, length(mv.xyz)); mv.xyz *= max(0.0, 1.0 - (0.5 + 0.035 * d) / d); gl_Position = projectionMatrix * mv; }`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uTime;\nvarying float vDist;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        // a pulse running down the line every 1.6 s, the way the cars go
        float k = fract(vDist / 90.0 - uTime * 0.6);
        float pulse = smoothstep(0.0, 0.08, k) * (1.0 - smoothstep(0.08, 0.35, k));
        diffuseColor.a *= 0.7 + 0.3 * pulse;
        diffuseColor.rgb = mix(diffuseColor.rgb, ${SHARD ? 'vec3(0.85, 1.0, 1.0)' : 'vec3(1.0, 0.72, 0.2)'}, pulse * 0.8);`);
  };
  mat.customProgramCacheKey = () => 'path-arrows';

  const mesh = new THREE.InstancedMesh(geo, mat, spots.length);
  const dist = new Float32Array(spots.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(), fwd = new THREE.Vector3(), right = new THREE.Vector3();
  const basis = new THREE.Matrix4();
  spots.forEach(({ i }, k) => {
    const p = t.pts[i], tan = t.tan[i];
    const y = world.height(p.x, p.z);
    // lie flat on the road: follow its slope and banking
    const e = 1.5;
    const yF = world.height(p.x + tan.x * e, p.z + tan.z * e), yB = world.height(p.x - tan.x * e, p.z - tan.z * e);
    fwd.set(tan.x, (yF - yB) / (2 * e), tan.z).normalize();
    right.set(-tan.z, 0, tan.x);
    const yR = world.height(p.x + right.x * e, p.z + right.z * e), yL = world.height(p.x - right.x * e, p.z - right.z * e);
    right.y = (yR - yL) / (2 * e);
    right.normalize();
    up.crossVectors(fwd, right).normalize();
    if (up.y < 0) up.negate();
    right.crossVectors(up, fwd).normalize();
    basis.makeBasis(right, up, fwd);
    q.setFromRotationMatrix(basis);
    m.compose(new THREE.Vector3(p.x, y + 0.1, p.z), q, new THREE.Vector3(1, 1, 1));
    mesh.setMatrixAt(k, m);
    dist[k] = t.cum[i];
  });
  geo.setAttribute('aDist', new THREE.InstancedBufferAttribute(dist, 1));
  mesh.instanceMatrix.needsUpdate = true;
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  return { mesh, time };
}
