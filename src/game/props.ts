import * as THREE from 'three';
import { createNoise3D } from 'simplex-noise';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { GLSL_NOISE, GLSL_ROCK } from './terrain';
import { mulberry32, type World, type Collider, SECTIONS } from './world';

const noise3 = createNoise3D(mulberry32(404));
const fbm3 = (x: number, y: number, z: number) =>
  noise3(x, y, z) * 0.55 + noise3(x * 2.1 + 5, y * 2.1, z * 2.1) * 0.28 + noise3(x * 4.3, y * 4.3 + 9, z * 4.3) * 0.14;


/** Merge anything: keeps position + normal (+ colour, filled white when missing). */
function mergeAll(geos: THREE.BufferGeometry[]) {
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
            g.y += sin(vRW.y * 3.1 + vnoise(vRW.xz * 0.2) * 3.0) * 1.2;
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
function aoColors(geo: THREE.BufferGeometry, ao: (x: number, y: number, z: number, i: number) => number) {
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
  radial?: number; rows?: number; rough?: number; ledges?: number; ledgeDepth?: number; capDome?: number; sink?: number;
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
    return R * (1 + n * rough + ledge);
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
function sculptTube(curve: THREE.Curve<THREE.Vector3>, segs: number, radial: number, r: (t: number) => number, rough: number, seed: number) {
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

function boulderGeometry(seed: number) {
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, 3);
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

function shadowed<T extends THREE.Object3D>(o: T, cast = true, receive = true) {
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

export interface Decor {
  colliders: Collider[];
  startLights: THREE.MeshStandardMaterial[];
  boostPadMat: THREE.ShaderMaterial;
  geyserVents: THREE.MeshStandardMaterial[];
  update(time: number): void;
}

export function buildDecor(scene: THREE.Scene, world: World): Decor {
  const t = world.track;
  const rng = mulberry32(42);
  const colliders: Collider[] = [];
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
            const p = t.pointAt(i, side * (hw + off));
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
    const ai = t.cpToSample(14.55);
    const p = t.pts[ai];
    const g = archGeometry(t.halfW[ai] * 2 + 16, 24, 3.8, 7);
    addRock(g, 3, yawM(p.x, p.y, p.z, t.yawAt(ai)));
  }

  // --- Mesa in the hairpin + landmark mesas/buttes on the horizon
  {
    const c = new THREE.Vector3(178, 0, -232);
    addRock(mesaGeometry(rng, 22, 34), 3, yawM(c.x, ground(c.x, c.z) - 2, c.z, 0.3));
    colliders.push({ x: c.x, z: c.z, r: 27 });
    for (let k = 0; k < 22; k++) {
      const a = (k / 22) * Math.PI * 2 + rng() * 0.2;
      const d = 640 + rng() * 900;
      const x = Math.cos(a) * d, z = Math.sin(a) * d;
      const tall = rng() < 0.4;
      const s = d / 700;
      const geo = tall ? buttePieces(rng, (10 + rng() * 10) * s, (60 + rng() * 60) * s) : mesaGeometry(rng, (40 + rng() * 70) * s, (35 + rng() * 45) * s);
      addRock(geo, 3, yawM(x, 6, z, rng() * 6));
    }
    // a few big formations inside the circuit for parallax
    for (const [x, z, r, h] of [[40, 40, 26, 46], [-120, 60, 18, 64], [120, -80, 30, 30], [-60, -60, 14, 52]] as const) {
      const geo = h > 45 ? buttePieces(rng, r * 0.6, h) : mesaGeometry(rng, r, h);
      addRock(geo, 3, yawM(x, ground(x, z) - 3, z, rng() * 6));
      colliders.push({ x, z, r: r * 1.2 });
    }
  }

  // --- Hoodoo fields beside the Great Dune run and on the plateau
  {
    const spots: [number, number, number][] = [];
    for (let k = 0; k < 70; k++) {
      const i = t.wrap(Math.floor(rng() * t.N));
      const side = rng() < 0.5 ? -1 : 1;
      const lat = side * (t.halfW[i] + 22 + rng() * 60);
      const p = t.pointAt(i, lat);
      if (!farFromTrack(p.x, p.z, t.halfW[i] + 16)) continue;
      spots.push([p.x, p.z, 0.8 + rng() * 1.2]);
    }
    for (const [x, z, s] of spots) {
      addRock(hoodooGeometry(rng, s), 3, yawM(x, ground(x, z) - 0.5, z, rng() * 6));
      colliders.push({ x, z, r: 2.2 * s });
    }
  }

  // --- Boulders (instanced): rock sections get piles, the erg gets a scattering
  {
    const geo = boulderGeometry(3);
    const ms: THREE.Matrix4[] = [];
    const add = (x: number, z: number, s: number, collide: boolean) => {
      ms.push(new THREE.Matrix4().compose(
        new THREE.Vector3(x, ground(x, z) - s * 0.2, z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(rng() * 0.5, rng() * 6.28, rng() * 0.5)),
        new THREE.Vector3(s * (0.8 + rng() * 0.6), s * (0.6 + rng() * 0.6), s * (0.8 + rng() * 0.6)),
      ));
      if (collide && s > 1.2) colliders.push({ x, z, r: s * 0.85 });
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
    for (let k = 0; k < 260; k++) {
      const x = (rng() - 0.5) * 920, z = (rng() - 0.5) * 920;
      if (!farFromTrack(x, z, 26)) continue;
      add(x, z, 0.6 + rng() * 3.5, true);
    }
    const inst = new THREE.InstancedMesh(geo, rockMaterial(2), ms.length);
    ms.forEach((m, k) => inst.setMatrixAt(k, m));
    scene.add(shadowed(inst));
  }

  // --- Leviathan Graveyard: ribs arching over the track, a buried spine and a skull
  {
    const a = t.cpToSample(6.9), b = t.cpToSample(9.1);
    const span = (b - a + t.N) % t.N;
    const boneGeos: THREE.BufferGeometry[] = [];
    const ribs = 12;
    for (let k = 0; k < ribs; k++) {
      const i = t.wrap(a + Math.round((span * (k + 0.5)) / ribs));
      const hw = t.halfW[i];
      const lean = (k - ribs / 2) * 0.04;
      const sz = 0.75 + 0.5 * Math.sin((Math.PI * (k + 0.5)) / ribs);
      const P = (lat: number, dy: number, fwd = 0) => {
        const p = t.pointAt(t.wrap(i + Math.round(fwd / 2)), lat);
        const g = Math.min(ground(p.x, p.z), p.y + 3);
        return new THREE.Vector3(p.x, g + dy, p.z);
      };
      const curve = new THREE.CatmullRomCurve3([
        P(hw + 15, -2), P(hw + 14, 4 * sz, -1), P(hw * 0.6, 15 * sz, 2), P(-hw * 0.5, 17 * sz + lean * 10, 4),
        P(-hw - 6, 9 * sz, 5), P(-hw - 10, -2.5, 5),
      ]);
      boneGeos.push(sculptTube(curve, 48, 10, (tt) => (1.25 - tt * 0.6) * sz, 0.12, k));
      colliders.push({ ...xz(P(hw + 14, 0)), r: 2.2 }, { ...xz(P(-hw - 9, 0, 5)), r: 1.8 });
    }
    // spine: vertebrae along the right-hand side
    for (let k = 0; k < 26; k++) {
      const i = t.wrap(a - 10 + Math.round(((span + 30) * k) / 26));
      const p = t.pointAt(i, t.halfW[i] + 15);
      const y = ground(p.x, p.z) - 1.2;
      const yaw = t.yawAt(i);
      const body = new THREE.CylinderGeometry(1.7, 1.9, 3.2, 12);
      body.rotateX(Math.PI / 2);
      const spike = new THREE.ConeGeometry(0.7, 4.2, 8);
      spike.translate(0, 3.2, 0);
      const wing = new THREE.BoxGeometry(6, 0.7, 1.1);
      wing.translate(0, 0.6, 0);
      const v = mergeAll([body, spike, wing]);
      v.applyMatrix4(yawM(p.x, y, p.z, yaw));
      boneGeos.push(v);
    }
    // skull at the exit
    {
      const i = t.wrap(b + 6);
      const p = t.pointAt(i, t.halfW[i] + 24);
      const y = ground(p.x, p.z);
      const sk = new THREE.SphereGeometry(7, 28, 20);
      sk.scale(1, 0.75, 1.7);
      const jaw = new THREE.SphereGeometry(5, 20, 12, 0, Math.PI * 2, Math.PI * 0.5, Math.PI * 0.5);
      jaw.scale(1, 0.6, 1.9);
      jaw.translate(0, -2.5, 3);
      const parts: THREE.BufferGeometry[] = [sk, jaw];
      for (const s of [-1, 1]) {
        const tusk = new THREE.CatmullRomCurve3([new THREE.Vector3(s * 4, -2, 9), new THREE.Vector3(s * 6.5, -1, 14), new THREE.Vector3(s * 5.5, 3, 18)]);
        parts.push(sculptTube(tusk, 20, 8, (tt) => 1.3 * (1 - tt * 0.85), 0.05, s));
      }
      const skull = mergeAll(parts);
      skull.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(p.x, y + 1.5, p.z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(0.25, t.yawAt(i) + 2.6, 0.18)), new THREE.Vector3(1, 1, 1)));
      boneGeos.push(skull);
      colliders.push({ x: p.x, z: p.z, r: 11 });
      // eye sockets
      const eyeMat = pbr('#1a0f0a', 1);
      for (const s of [-1, 1]) {
        const e = new THREE.Mesh(new THREE.SphereGeometry(1.8, 12, 8), eyeMat);
        const q = new THREE.Vector3(s * 4.2, 2.2, 6.8).applyEuler(new THREE.Euler(0.25, t.yawAt(i) + 2.6, 0.18));
        e.position.set(p.x + q.x, y + 1.5 + q.y, p.z + q.z);
        scene.add(e);
      }
    }
    const merged = mergeAll(boneGeos);
    aoColors(merged, (x, y, z) => {
      const g = ground(x, z);
      return 0.55 + 0.45 * THREE.MathUtils.smoothstep(y - g, -0.5, 4) * (0.85 + 0.15 * noise3(x * 0.3, y * 0.3, z * 0.3));
    });
    merged.computeVertexNormals();
    scene.add(shadowed(new THREE.Mesh(merged, boneMaterial)));
  }

  // --- Ruins of Khaldar: columns, a gateway over the jump, a buried colossus
  {
    const stone = rockMaterial(1);
    const pieces: THREE.BufferGeometry[] = [];
    const column = (h: number, r: number, broken: boolean) => {
      const shaft = new THREE.CylinderGeometry(r * 0.92, r, h, 24, 8);
      const pos = shaft.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const ang = Math.atan2(z, x);
        const f = 1 + 0.045 * Math.cos(ang * 12) + (broken && y > h / 2 - 0.1 ? noise3(x, 0, z) * 0.0 : 0);
        const top = broken && y > h / 2 - 0.1 ? noise3(x * 1.5, 2, z * 1.5) * 1.2 : 0;
        pos.setXYZ(i, x * f, y + top, z * f);
      }
      shaft.translate(0, h / 2, 0);
      const base = new THREE.BoxGeometry(r * 2.8, 0.9, r * 2.8);
      base.translate(0, 0.45, 0);
      const parts = [shaft, base];
      if (!broken) {
        const cap = new THREE.CylinderGeometry(r * 1.5, r * 1.0, 1.1, 24);
        cap.translate(0, h + 0.55, 0);
        const abacus = new THREE.BoxGeometry(r * 3.2, 0.8, r * 3.2);
        abacus.translate(0, h + 1.5, 0);
        parts.push(cap, abacus);
      }
      return mergeAll(parts);
    };
    const a = t.cpToSample(22.8), b = t.cpToSample(24.4);
    const span = (b - a + t.N) % t.N;
    for (let k = 0; k < 18; k++) {
      const i = t.wrap(a + Math.round((span * k) / 18));
      for (const side of [-1, 1]) {
        if (rng() < 0.3) continue;
        const lat = side * (t.halfW[i] + 7 + rng() * 4);
        const p = t.pointAt(i, lat);
        const broken = rng() < 0.55;
        const h = broken ? 3 + rng() * 7 : 11 + rng() * 2;
        const g = column(h, 1.1, broken);
        const toppled = broken && rng() < 0.3;
        const m = toppled
          ? new THREE.Matrix4().compose(new THREE.Vector3(p.x, ground(p.x, p.z) + 1, p.z), new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI / 2, rng() * 6, 0)), new THREE.Vector3(1, 1, 1))
          : yawM(p.x, ground(p.x, p.z) - 0.4, p.z, rng() * 6);
        g.applyMatrix4(m);
        pieces.push(g);
        colliders.push({ x: p.x, z: p.z, r: toppled ? 2.2 : 1.8 });
      }
    }
    // gateway straddling the landing of the ruins jump
    {
      const i = t.wrap(t.cpToSample(24.55) + 9);
      const hw = t.halfW[i];
      const yaw = t.yawAt(i);
      const p = t.pts[i];
      for (const side of [-1, 1]) {
        const q = t.pointAt(i, side * (hw + 3.2));
        const pillar = new THREE.BoxGeometry(4.2, 22, 4.2, 2, 10, 2);
        const pp = pillar.attributes.position as THREE.BufferAttribute;
        for (let k = 0; k < pp.count; k++) pp.setX(k, pp.getX(k) * (1 + (pp.getY(k) < -9 ? 0.25 : 0)));
        pillar.translate(0, 9, 0);
        pillar.applyMatrix4(yawM(q.x, ground(q.x, q.z) - 1, q.z, yaw));
        pieces.push(pillar);
        colliders.push({ x: q.x, z: q.z, r: 3.2 });
      }
      const lintel = new THREE.BoxGeometry(hw * 2 + 12, 3.6, 5, 10, 2, 2);
      const lp = lintel.attributes.position as THREE.BufferAttribute;
      for (let k = 0; k < lp.count; k++) {
        const x = lp.getX(k);
        if (x > hw + 2) lp.setY(k, lp.getY(k) + noise3(x * 0.4, lp.getY(k), lp.getZ(k)) * 1.5 - 0.8); // broken end
      }
      lintel.applyMatrix4(yawM(p.x, Math.max(ground(t.pointAt(i, -hw - 3).x, t.pointAt(i, -hw - 3).z), ground(t.pointAt(i, hw + 3).x, t.pointAt(i, hw + 3).z)) + 19.5, p.z, yaw));
      pieces.push(lintel);
    }
    // buried colossus head
    {
      const i = t.cpToSample(23.4);
      const p = t.pointAt(i, -(t.halfW[i] + 30));
      const head = new THREE.SphereGeometry(9, 36, 28);
      const hp = head.attributes.position as THREE.BufferAttribute;
      for (let k = 0; k < hp.count; k++) {
        const x = hp.getX(k), y = hp.getY(k), z = hp.getZ(k);
        let dz = 0;
        if (z > 4 && Math.abs(x) < 2 && y > -3 && y < 3) dz += (2 - Math.abs(x)) * 0.9; // nose
        if (z > 5 && y > 2 && y < 4) dz += 0.8; // brow
        if (z > 5 && Math.abs(Math.abs(x) - 3.2) < 1.3 && y > 0 && y < 2.2) dz -= 1.2; // eyes
        hp.setXYZ(k, x * 0.85, y * 1.05, z + dz + noise3(x * 0.3, y * 0.3, z * 0.3) * 0.5);
      }
      const crown = new THREE.CylinderGeometry(7.5, 8.8, 6, 24, 1, true);
      crown.translate(0, 9, -0.5);
      const g = mergeAll([head, crown]);
      g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(p.x, ground(p.x, p.z) + 2, p.z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.35, t.yawAt(i) + 0.9, 0.3)), new THREE.Vector3(1, 1, 1)));
      pieces.push(g);
      colliders.push({ x: p.x, z: p.z, r: 10 });
    }
    const merged = mergeAll(pieces);
    merged.computeVertexNormals();
    aoColors(merged, (x, y, z) => 0.55 + 0.45 * THREE.MathUtils.smoothstep(y - ground(x, z), -0.5, 3));
    scene.add(shadowed(new THREE.Mesh(merged, stone)));
  }

  // merge all sculpted rock per style
  for (const [style, geos] of rockGeos) {
    const merged = mergeAll(geos);
    scene.add(shadowed(new THREE.Mesh(merged, rockMaterial(style))));
  }

  // --- Start gantry with start lights + banner
  const startLights: THREE.MeshStandardMaterial[] = [];
  {
    const i = 0;
    const p = t.pts[i];
    const hw = t.halfW[i];
    const yaw = t.yawAt(i);
    const g = new THREE.Group();
    g.position.set(p.x, p.y, p.z);
    g.rotation.y = yaw;
    const steel = pbr('#2d2f33', 0.45, 0.8);
    const orange = pbr('#ff6a1a', 0.5, 0.2);
    const trussParts: THREE.BufferGeometry[] = [];
    for (const side of [-1, 1]) {
      const x = side * (hw + 2.5);
      for (const [dx, dz] of [[-0.7, -0.7], [0.7, -0.7], [-0.7, 0.7], [0.7, 0.7]]) {
        const post = new THREE.BoxGeometry(0.22, 13, 0.22);
        post.translate(x + dx, 6.5, dz);
        trussParts.push(post);
      }
      for (let y = 1; y < 13; y += 1.6) {
        for (const [ax, az, len, rot] of [[0, -0.7, 1.6, 0], [0, 0.7, 1.6, 0], [-0.7, 0, 1.6, 1], [0.7, 0, 1.6, 1]] as const) {
          const br = new THREE.BoxGeometry(len, 0.12, 0.12);
          br.rotateZ(0.6);
          if (rot) br.rotateY(Math.PI / 2);
          br.translate(x + ax, y + 0.8, az);
          trussParts.push(br);
        }
      }
    }
    const beam = new THREE.BoxGeometry(hw * 2 + 7, 2.2, 1.6);
    beam.translate(0, 13.6, 0);
    trussParts.push(beam);
    g.add(new THREE.Mesh(mergeAll(trussParts), steel));
    // banner faces both ways
    const tex = bannerTexture('DUNESDAY', 'KHALDAR GRAND LOOP');
    const bannerMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6, emissive: '#ffffff', emissiveMap: tex, emissiveIntensity: 0.35 });
    for (const s of [-1, 1]) {
      const b = new THREE.Mesh(new THREE.PlaneGeometry(hw * 2 + 6, 2.0), bannerMat);
      b.position.set(0, 13.6, s * 0.82);
      if (s < 0) b.rotation.y = Math.PI;
      g.add(b);
    }
    // start lights: 5 pods under the beam facing the grid
    for (let k = 0; k < 5; k++) {
      const pod = new THREE.Mesh(new THREE.BoxGeometry(1.3, 2.6, 0.7), pbr('#111214', 0.4, 0.6));
      pod.position.set((k - 2) * 1.7, 11.4, -0.6);
      g.add(pod);
      for (let r = 0; r < 2; r++) {
        const m = new THREE.MeshStandardMaterial({ color: '#220806', emissive: '#ff2a1a', emissiveIntensity: 0 });
        const lamp = new THREE.Mesh(new THREE.CircleGeometry(0.42, 18), m);
        lamp.position.set((k - 2) * 1.7, 12.0 - r * 1.2, -0.96);
        lamp.rotation.y = Math.PI;
        g.add(lamp);
        startLights.push(m);
      }
    }
    // orange tower cladding + flags
    for (const side of [-1, 1]) {
      const clad = new THREE.Mesh(new THREE.BoxGeometry(1.8, 3.2, 1.8), orange);
      clad.position.set(side * (hw + 2.5), 1.6, 0);
      g.add(clad);
      colliders.push({ x: p.x + Math.cos(yaw) * side * (hw + 2.5), z: p.z - Math.sin(yaw) * side * (hw + 2.5), r: 1.8 });
    }
    scene.add(shadowed(g));
  }

  // --- Trackside furniture
  {
    // striped edge posts on the outside of bends, both sides on straights
    const postGeo = new THREE.CylinderGeometry(0.11, 0.13, 1.6, 8);
    postGeo.translate(0, 0.8, 0);
    const postMat = new THREE.MeshStandardMaterial({ map: stripeTexture(), roughness: 0.5 });
    const reflGeo = new THREE.BoxGeometry(0.16, 0.22, 0.02);
    reflGeo.translate(0, 1.38, 0.12);
    const reflMat = new THREE.MeshStandardMaterial({ color: '#ff5a1a', emissive: '#ff4a10', emissiveIntensity: 1.6 });
    const posts: THREE.Matrix4[] = [];
    for (let i = 0; i < t.N; i += 9) {
      if (t.wall[i]) continue;
      for (const side of [-1, 1]) {
        const outside = Math.sign(t.bank[i]) === side; // raised side is the outside
        if (Math.abs(t.bank[i]) > 0.06 && !outside) continue;
        const p = t.pointAt(i, side * (t.halfW[i] + 1.6));
        posts.push(yawM(p.x, ground(p.x, p.z), p.z, t.yawAt(i) + Math.PI));
      }
    }
    const pm = new THREE.InstancedMesh(postGeo, postMat, posts.length);
    const rm = new THREE.InstancedMesh(reflGeo, reflMat, posts.length);
    posts.forEach((m, k) => { pm.setMatrixAt(k, m); rm.setMatrixAt(k, m); });
    scene.add(shadowed(pm), rm);

    // chevron boards on the outside of the tightest bends
    const chevTex = chevronTexture();
    const chevMat = new THREE.MeshStandardMaterial({ map: chevTex, emissive: '#ffffff', emissiveMap: chevTex, emissiveIntensity: 0.45, roughness: 0.5, side: THREE.DoubleSide });
    const legMat = pbr('#2a2a2a', 0.5, 0.7);
    const boards: THREE.Matrix4[] = [];
    const legs: THREE.Matrix4[] = [];
    for (let i = 0; i < t.N; i += 4) {
      const b = t.bank[i];
      if (Math.abs(b) < 0.2 || t.wall[i]) continue;
      const side = Math.sign(b);
      const p = t.pointAt(i, side * (t.halfW[i] + 5));
      const yaw = t.yawAt(i) + (side > 0 ? -Math.PI / 2 : Math.PI / 2);
      const m = new THREE.Matrix4().compose(new THREE.Vector3(p.x, ground(p.x, p.z) + 1.6, p.z),
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), new THREE.Vector3(side > 0 ? -1 : 1, 1, 1));
      boards.push(m);
      legs.push(yawM(p.x, ground(p.x, p.z), p.z, yaw));
      colliders.push({ x: p.x, z: p.z, r: 1.4 });
    }
    const bm = new THREE.InstancedMesh(new THREE.PlaneGeometry(2.6, 1.3), chevMat, boards.length);
    boards.forEach((m, k) => bm.setMatrixAt(k, m));
    const legGeo = mergeGeometries([-1, 1].map((s) => { const g = new THREE.BoxGeometry(0.1, 1.6, 0.1); g.translate(s * 1.0, 0.8, 0.05); return g; }));
    const lm = new THREE.InstancedMesh(legGeo, legMat, legs.length);
    legs.forEach((m, k) => lm.setMatrixAt(k, m));
    scene.add(shadowed(bm), shadowed(lm));

    // tyre stacks in the hairpin and at the Leap landing
    const tyre = new THREE.TorusGeometry(0.45, 0.22, 8, 16);
    tyre.rotateX(Math.PI / 2);
    const tyres: THREE.Matrix4[] = [];
    for (const c of [10.6, 11.0, 11.4, 5.4, 15.2]) {
      const i = t.cpToSample(c);
      const side = Math.sign(t.bank[i]) || 1;
      for (let s = 0; s < 6; s++) {
        const p = t.pointAt(i + s * 2, side * (t.halfW[i] + 3.2));
        for (let h = 0; h < 3; h++) tyres.push(yawM(p.x, ground(p.x, p.z) + 0.22 + h * 0.42, p.z, rng() * 6));
        colliders.push({ x: p.x, z: p.z, r: 0.9 });
      }
    }
    const tm = new THREE.InstancedMesh(tyre, pbr('#1b1b1c', 0.9), tyres.length);
    tyres.forEach((m, k) => tm.setMatrixAt(k, m));
    scene.add(shadowed(tm));

    // banners on poles along the straights, in hero colours
    const flagGeo = new THREE.PlaneGeometry(1.2, 4.2, 4, 8);
    flagGeo.translate(0.62, 4.6, 0);
    const poleGeo = new THREE.CylinderGeometry(0.07, 0.09, 7, 6);
    poleGeo.translate(0, 3.5, 0);
    const flagMat = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.75 });
    flagMat.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = flagTime;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          float w = clamp((transformed.x - 0.02) / 1.2, 0.0, 1.0);
          float ph = uTime * 6.0 + transformed.y * 1.3 + instanceMatrix[3].x * 0.37;
          transformed.z += sin(ph - w * 3.0) * 0.18 * w;`);
    };
    const cols = ['#d91f26', '#e8b923', '#1f4fd9', '#2aa84a', '#1d1d1f', '#7b3fd6', '#f0f0f0', '#ff7a1e'].map((c) => new THREE.Color(c));
    const fl: THREE.Matrix4[] = [];
    for (let i = 0; i < t.N; i += 7) {
      if (Math.abs(t.bank[i]) > 0.05 || t.wall[i]) continue;
      if (rng() < 0.45) continue;
      const side = rng() < 0.5 ? -1 : 1;
      const p = t.pointAt(i, side * (t.halfW[i] + 4.5));
      fl.push(yawM(p.x, ground(p.x, p.z), p.z, t.yawAt(i) + Math.PI / 2 + (rng() - 0.5) * 0.4));
    }
    const fm = new THREE.InstancedMesh(flagGeo, flagMat, fl.length);
    const pl = new THREE.InstancedMesh(poleGeo, legMat, fl.length);
    fl.forEach((m, k) => { fm.setMatrixAt(k, m); pl.setMatrixAt(k, m); fm.setColorAt(k, cols[k % cols.length]); });
    scene.add(shadowed(fm), shadowed(pl));
  }

  // --- Boost pads: glowing chevrons draped on the road
  const boostPadMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6,
    uniforms: { uTime: { value: 0 } },
    vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform float uTime; varying vec2 vUv;
      void main() {
        vec2 p = vec2(vUv.x * 2.0 - 1.0, vUv.y);
        float v = fract(p.y * 3.0 - abs(p.x) * 0.9 - uTime * 2.2);
        float chev = smoothstep(0.0, 0.08, v) * (1.0 - smoothstep(0.42, 0.52, v));
        float edge = smoothstep(0.92, 0.98, abs(p.x)) + smoothstep(0.03, 0.0, p.y) + smoothstep(0.97, 1.0, p.y);
        float a = chev * 0.9 + edge * 0.6 + 0.12;
        vec3 c = mix(vec3(0.2, 0.9, 2.4), vec3(2.6, 1.2, 0.2), chev);
        gl_FragColor = vec4(c * a, a);
      }`,
  });
  for (const pad of world.pads) {
    const L = 10, W = pad.w * 2, NL = 10, NW = 4;
    const pos: number[] = [], uv: number[] = [], idx: number[] = [];
    for (let a = 0; a <= NL; a++) {
      const i = pad.i - Math.round(L / 4) + Math.round((a / NL) * (L / 2));
      for (let b = 0; b <= NW; b++) {
        const lat = pad.lat - pad.w + (b / NW) * W;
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

  // --- Spice geysers: crusted craters with a glowing vent
  const geyserVents: THREE.MeshStandardMaterial[] = [];
  for (const gy of world.geysers) {
    const y = ground(gy.x, gy.z);
    const crust = new THREE.TorusGeometry(2.4, 0.9, 10, 28);
    crust.rotateX(Math.PI / 2);
    crust.scale(1, 0.35, 1);
    const cp = crust.attributes.position as THREE.BufferAttribute;
    for (let k = 0; k < cp.count; k++) cp.setY(k, cp.getY(k) + noise3(cp.getX(k) * 0.8, 0, cp.getZ(k) * 0.8) * 0.25);
    crust.computeVertexNormals();
    const c = new THREE.Mesh(crust, pbr('#8a3c1c', 0.85));
    c.position.set(gy.x, y + 0.05, gy.z);
    const ventMat = new THREE.MeshStandardMaterial({ color: '#2a0d04', emissive: '#ff6a10', emissiveIntensity: 1.2, roughness: 0.6 });
    const vent = new THREE.Mesh(new THREE.CircleGeometry(1.7, 24), ventMat);
    vent.rotation.x = -Math.PI / 2;
    vent.position.set(gy.x, y + 0.12, gy.z);
    geyserVents.push(ventMat);
    scene.add(shadowed(c, false, true), vent);
  }

  return {
    colliders, startLights, boostPadMat, geyserVents,
    update(time: number) {
      boostPadMat.uniforms.uTime.value = time;
      flagTime.value = time;
    },
  };
}

const flagTime = { value: 0 };
const xz = (v: THREE.Vector3) => ({ x: v.x, z: v.z });

// ---------------------------------------------------------------------------
// Canvas textures
// ---------------------------------------------------------------------------

function canvasTex(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void, redrawOnFonts = false) {
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const g = cv.getContext('2d')!;
  draw(g);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  if (redrawOnFonts && document.fonts) document.fonts.ready.then(() => { g.clearRect(0, 0, w, h); draw(g); tex.needsUpdate = true; });
  return tex;
}

export function bannerTexture(title: string, sub: string) {
  return canvasTex(2048, 160, (g) => {
    const grd = g.createLinearGradient(0, 0, 0, 160);
    grd.addColorStop(0, '#1c120c'); grd.addColorStop(1, '#2e1a0e');
    g.fillStyle = grd; g.fillRect(0, 0, 2048, 160);
    for (let x = 0; x < 2048; x += 40) { g.fillStyle = (x / 40) % 2 ? '#f2e8d8' : '#15110e'; g.fillRect(x, 0, 40, 14); g.fillRect(x + 20, 146, 40, 14); }
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = '900 92px "Bungee", "Russo One", Impact, sans-serif';
    const tg = g.createLinearGradient(0, 30, 0, 130);
    tg.addColorStop(0, '#ffe08a'); tg.addColorStop(0.55, '#ff9a2a'); tg.addColorStop(1, '#e8501a');
    g.lineWidth = 10; g.strokeStyle = '#140a04';
    g.strokeText(title, 640, 84); g.fillStyle = tg; g.fillText(title, 640, 84);
    g.font = '700 54px "Russo One", Impact, sans-serif';
    g.fillStyle = '#f6e7d0'; g.fillText(sub, 1500, 84);
  }, true);
}

function stripeTexture() {
  const t = canvasTex(32, 128, (g) => {
    for (let y = 0; y < 128; y += 32) { g.fillStyle = '#ff6a1a'; g.fillRect(0, y, 32, 16); g.fillStyle = '#f5f0e6'; g.fillRect(0, y + 16, 32, 16); }
  });
  return t;
}

function chevronTexture() {
  return canvasTex(512, 256, (g) => {
    g.fillStyle = '#161210'; g.fillRect(0, 0, 512, 256);
    g.fillStyle = '#ff7a1e';
    for (let k = 0; k < 3; k++) {
      const x = 70 + k * 140;
      g.beginPath(); g.moveTo(x, 30); g.lineTo(x + 90, 128); g.lineTo(x, 226); g.lineTo(x + 50, 226); g.lineTo(x + 140, 128); g.lineTo(x + 50, 30); g.closePath(); g.fill();
    }
    g.strokeStyle = '#f5ead8'; g.lineWidth = 10; g.strokeRect(5, 5, 502, 246);
  });
}
