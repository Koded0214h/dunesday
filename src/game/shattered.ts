import * as THREE from 'three';
import { createNoise3D } from 'simplex-noise';
import { mergeAll, boulderGeometry, shadowed, rockMaterial, pbr, aoColors, type Smashable } from './props';
import { mulberry32, type World, type Collider } from './world';
import { SHATTERED_CRATERS } from './maps';
import { GLSL_NOISE } from './terrain';
import type { Particles } from './fx';
import type { DuneWorld } from './dune';
import { instanceShow, objectShow } from './wreck';

/**
 * The Shattered World: a dead world at dusk, where a great battle broke the planet and pulled its
 * moon down. Everything is built from code, like Arrakis:
 *
 *  - the Great Arch: a standing piece of the fallen orbital ring the road runs under; more of the
 *    ring lies in the central basin and rises off the horizon
 *  - the Tower Graveyard: toppled towers, one lying across the road on two broken stumps
 *  - the Crash Site: a starship nose-down in the dust inside the hairpin, still burning
 *  - the Rift: girders of the ring wedged across the canyon, the fissure molten below
 *  - Moonfall: fresh craters with molten cores, ringed with cold grey moon rock
 *  - the Gravity Well: rock and ruin hanging in the air over the causeway
 *  - the Citadel and the Last Hall: broken walls and colonnades, and a start gate whose lintel floats
 *  - the sky: the broken moon's pieces keep falling, streaking down to impacts on the horizon
 */

const noise3 = createNoise3D(mulberry32(1919));
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const UP = V(0, 1, 0);
const sstep = THREE.MathUtils.smoothstep;

// ---------------------------------------------------------------------------
// Materials
// ---------------------------------------------------------------------------

/**
 * The ring's ancient alloy: dark bronze panels with seams, rust streaking down, dust settled on
 * anything facing up, and here and there a seam still glowing faintly. The vertex colour carries
 * (ambient occlusion, panel u, panel v) in metres, so the panels follow each piece's own shape.
 */
let alloy: THREE.MeshStandardMaterial | null = null;
function alloyMaterial() {
  if (alloy) return alloy;
  const m = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.74, metalness: 0.4, vertexColors: true });
  m.customProgramCacheKey = () => 'shattered-alloy';
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vAW;')
      .replace('#include <project_vertex>', `#include <project_vertex>
        vec4 awp = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          awp = instanceMatrix * awp;
        #endif
        vAW = (modelMatrix * awp).xyz;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vAW;
        float gSeamGlow;
        ${GLSL_NOISE}`)
      .replace('#include <color_fragment>', /* glsl */ `
        {
          float ao = vColor.r;
          vec2 pc = vColor.gb / vec2(7.0, 4.5);
          vec2 f = fract(pc), id = floor(pc);
          float e = min(min(f.x, 1.0 - f.x) * 7.0, min(f.y, 1.0 - f.y) * 4.5);
          float seam = 1.0 - smoothstep(0.05, 0.22, e);
          float tone = hash12(id);
          vec3 base = mix(vec3(0.11, 0.115, 0.125), vec3(0.24, 0.235, 0.24), tone); // weathered grey alloy
          // rust streaking down from the seams and pooling low
          float rust = smoothstep(0.15, 0.85, vnoise(vec2(vAW.x + vAW.z, vAW.y * 0.08) * 0.22) * 0.6 + vnoise(vAW.xz * 0.04 + vAW.y * 0.01) * 0.5);
          base = mix(base, vec3(0.3, 0.15, 0.07), rust * 0.45);
          // dust settled on anything facing up
          vec3 wN = normalize((vec4(vNormal, 0.0) * viewMatrix).xyz);
          float dust = smoothstep(0.55, 0.92, wN.y) * (0.6 + 0.4 * vnoise(vAW.xz * 0.3));
          base = mix(base, vec3(0.4, 0.31, 0.21), dust * 0.6);
          base *= 1.0 - seam * 0.6;
          diffuseColor.rgb = base * ao;
          // a few seams still smoulder, in broken stretches rather than whole outlines
          gSeamGlow = seam * step(0.95, tone) * smoothstep(0.15, 0.6, vnoise(vAW.xz * 0.11 + vAW.y * 0.09));
        }`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += vec3(2.2, 0.75, 0.22) * gSeamGlow * 0.32;`);
  };
  alloy = m;
  return m;
}

/** Molten rock: crusted over, glowing through the cracks, breathing. Unlit and blooming; `edge` fades the rim. */
function lavaMaterial(time: { value: number }) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: true,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), uTime: time },
    vertexShader: /* glsl */ `
      attribute float edge;
      varying vec3 vW; varying float vEdge;
      #include <fog_pars_vertex>
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vW = w.xyz; vEdge = edge;
        vec4 mvPosition = viewMatrix * w;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec3 vW; varying float vEdge;
      ${GLSL_NOISE}
      #include <fog_pars_fragment>
      void main() {
        vec2 p = vW.xz * 0.35;
        float n = abs(vnoise(p + vnoise(p * 0.7 + uTime * 0.05) * 1.5));
        float veins = 1.0 - smoothstep(0.0, 0.16, n);
        float heat = 0.55 + 0.45 * sin(uTime * 1.3 + vnoise(p * 0.3) * 6.0);
        vec3 crust = vec3(0.05, 0.025, 0.02);
        vec3 hot = mix(vec3(2.4, 0.55, 0.08), vec3(4.0, 2.0, 0.6), veins * heat);
        vec3 col = mix(crust, hot, max(veins, 0.18 + 0.12 * heat));
        gl_FragColor = vec4(col, smoothstep(0.0, 0.35, vEdge));
        #include <fog_fragment>
      }`,
  });
}

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

/** Alloy vertex colours on a non-indexed geometry: (1, u, v) from a per-triangle mapping. */
function panelize(geo: THREE.BufferGeometry, uv: (p: THREE.Vector3, centroid: THREE.Vector3) => [number, number]) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const pos = g.attributes.position as THREE.BufferAttribute;
  const col = new Float32Array(pos.count * 3);
  const a = V(0, 0, 0), b = V(0, 0, 0), c = V(0, 0, 0), cen = V(0, 0, 0);
  for (let i = 0; i < pos.count; i += 3) {
    a.fromBufferAttribute(pos, i); b.fromBufferAttribute(pos, i + 1); c.fromBufferAttribute(pos, i + 2);
    cen.copy(a).add(b).add(c).multiplyScalar(1 / 3);
    for (const [k, p] of [[0, a], [1, b], [2, c]] as const) {
      const [u, v] = uv(p, cen);
      col[(i + k) * 3] = 1; col[(i + k) * 3 + 1] = u; col[(i + k) * 3 + 2] = v;
    }
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

/** Panel mapping for anything round the Y axis: height and unwrapped angle. */
const aroundY = (R: number) => (p: THREE.Vector3, cen: THREE.Vector3): [number, number] => {
  const ac = Math.atan2(cen.z, cen.x);
  let a = Math.atan2(p.z, p.x);
  if (a - ac > Math.PI) a -= Math.PI * 2; else if (ac - a > Math.PI) a += Math.PI * 2;
  return [p.y, a * R];
};

/**
 * A curved girder of the fallen ring: a U-channel swept round an arc in the XY plane (centre at the
 * origin), thickening into a rib every few degrees. `broken` tears the far end ragged.
 */
function ringGirder(o: { R: number; a0: number; a1: number; w: number; d: number; ribEvery?: number; broken?: boolean; seed: number }) {
  const { R, a0, a1, w, d } = o;
  const step = Math.min(Math.PI / 240, 1.4 / R);
  const n = Math.max(2, Math.ceil((a1 - a0) / step));
  const prof: [number, number][] = [[-w / 2, 0], [w / 2, 0], [w / 2, d], [w * 0.3, d], [w * 0.3, d * 0.6], [-w * 0.3, d * 0.6], [-w * 0.3, d], [-w / 2, d]];
  const per: number[] = [0];
  for (let k = 0; k < prof.length; k++) {
    const p = prof[k], q = prof[(k + 1) % prof.length];
    per.push(per[k] + Math.hypot(q[0] - p[0], q[1] - p[1]));
  }
  const rib = o.ribEvery ?? 0.09;
  const Rin = R - d / 2;
  const pos: number[] = [], col: number[] = [], idx: number[] = [];
  const at = (j: number, s: number, t: number, k: number, out: number[]) => {
    const th = a0 + ((a1 - a0) * j) / n;
    const ph = (th - a0) / rib;
    const fr = ph - Math.floor(ph);
    let sc = 1 + 0.13 * (sstep(fr, 0.0, 0.04) - sstep(fr, 0.1, 0.14));
    if (o.broken) {
      const end = sstep(j / n, 0.9, 1);
      sc *= 1 - end * (0.35 + 0.55 * (0.5 + 0.5 * noise3(k * 1.7 + o.seed, j * 0.4, 3)));
    }
    const rr = Rin - ((sc - 1) * d) / 2 + t * sc;
    out.push(Math.cos(th) * rr, Math.sin(th) * rr, s * sc);
  };
  // one strip per profile edge, so the corners stay crisp
  for (let k = 0; k < prof.length; k++) {
    const [s0, t0] = prof[k], [s1, t1] = prof[(k + 1) % prof.length];
    const base = pos.length / 3;
    for (let j = 0; j <= n; j++) {
      at(j, s0, t0, k, pos); at(j, s1, t1, k + 1, pos);
      const u = R * (a0 + ((a1 - a0) * j) / n);
      col.push(1, u, per[k], 1, u, per[k + 1]);
    }
    for (let j = 0; j < n; j++) {
      const A = base + j * 2, B = A + 1, A2 = A + 2, B2 = A + 3;
      idx.push(A, B, A2, B, B2, A2);
    }
  }
  // end caps
  const contour = prof.map(([s, t]) => new THREE.Vector2(s, t));
  const tris = THREE.ShapeUtils.triangulateShape(contour, []);
  for (const [j, flip] of [[0, true], [n, false]] as const) {
    const base = pos.length / 3;
    prof.forEach(([s, t], k) => { at(j, s, t, k, pos); col.push(1, s, t); });
    for (const tr of tris) idx.push(...(flip ? [base + tr[0], base + tr[1], base + tr[2]] : [base + tr[0], base + tr[2], base + tr[1]]));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** A straight girder (the same U-channel), `len` long along X, centred. */
function straightGirder(len: number, w: number, d: number, seed: number) {
  // a ring of huge radius is straight enough
  const R = 4000;
  const half = len / 2 / R;
  const g = ringGirder({ R, a0: Math.PI / 2 - half, a1: Math.PI / 2 + half, w, d, ribEvery: 7 / R, seed });
  g.translate(0, -R, 0); // the arc's top: runs along X, centred on the origin
  return g;
}

/** A tower: flared foot, a shaft ringed with bands, a taper, a crown of fins and a spire. Faceted. */
function towerGeometry(rng: () => number, R: number, H: number, broken = 0) {
  const pts: THREE.Vector2[] = [];
  const top = broken ? H * broken : H;
  const add = (r: number, y: number) => { if (y <= top + 1e-3) pts.push(new THREE.Vector2(r, y)); };
  add(R * 1.5, -8); add(R * 1.45, 0); add(R * 1.15, H * 0.04); add(R * 1.02, H * 0.08);
  const bands = 5 + Math.floor(rng() * 4);
  for (let b = 1; b <= bands; b++) {
    const y = H * (0.1 + (0.62 * b) / bands);
    const r = R * (1 - 0.18 * (y / H));
    add(r, y - 2.2); add(r * 1.09, y - 1.6); add(r * 1.09, y); add(r, y + 0.6);
  }
  add(R * 0.82, H * 0.8); add(R * 0.95, H * 0.84); add(R * 0.6, H * 0.9); add(R * 0.35, H * 0.93);
  if (broken) {
    // a jagged break at `top`
    const r = pts[pts.length - 1]?.x ?? R;
    pts.push(new THREE.Vector2(r * 0.96, top), new THREE.Vector2(r * 0.5, top - 1.5), new THREE.Vector2(0.01, top - 2.5));
  } else {
    add(R * 0.12, H * 0.995); add(0.01, H * 1.06);
  }
  let g: THREE.BufferGeometry = new THREE.LatheGeometry(pts, 14);
  if (broken) {
    // rip the rim of the break
    const p = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i);
      if (y > top - 3) p.setY(i, y - Math.max(0, noise3(p.getX(i) * 0.4, p.getZ(i) * 0.4, rng() * 9)) * 6);
    }
  }
  g = panelize(g, aroundY(R));
  if (!broken) {
    // crown fins
    const fins: THREE.BufferGeometry[] = [];
    for (let k = 0; k < 4; k++) {
      const f = new THREE.BoxGeometry(R * 0.18, H * 0.16, R * 1.1);
      f.translate(0, H * 0.86, R * 0.75);
      f.rotateY((k / 4) * Math.PI * 2 + 0.4);
      fins.push(panelize(f, (p) => [p.y, p.x + p.z]));
    }
    g = mergeAll([g, ...fins]);
  }
  return g;
}

/** A lofted hull along +X: each section a rounded oval (half width, half height, centre height). */
function loft(sections: { x: number; w: number; h: number; y: number }[], radial = 20) {
  const pos: number[] = [], col: number[] = [], idx: number[] = [];
  sections.forEach((s) => {
    for (let a = 0; a <= radial; a++) {
      const t = (a / radial) * Math.PI * 2;
      const c = Math.cos(t), sn = Math.sin(t);
      // squarer than an ellipse: a superellipse
      const px = Math.sign(c) * Math.abs(c) ** 0.7, py = Math.sign(sn) * Math.abs(sn) ** 0.7;
      pos.push(s.x, s.y + py * s.h, px * s.w);
      col.push(1, s.x, t * (s.w + s.h) * 0.5);
    }
  });
  for (let k = 0; k < sections.length - 1; k++) {
    for (let a = 0; a < radial; a++) {
      const i0 = k * (radial + 1) + a, i1 = i0 + 1, i2 = i0 + radial + 1, i3 = i2 + 1;
      idx.push(i0, i2, i1, i1, i2, i3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** A plain box with alloy panels. */
function alloyBox(w: number, h: number, d: number) {
  return panelize(new THREE.BoxGeometry(w, h, d), (p, c) => [p.y + c.x * 0.3, p.x + p.z]);
}

/** Darken alloy toward the ground it stands on (the red channel is the occlusion). */
function groundAO(geo: THREE.BufferGeometry, world: World) {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const col = geo.attributes.color as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const inside = Math.abs(x) < 495 && Math.abs(z) < 495;
    const g = inside ? world.height(x, z) : 0;
    col.setX(i, col.getX(i) * (0.42 + 0.58 * sstep(y - g, -1, 14)));
  }
}

/** Soft textures drawn once: a round glow, and a billowing plume (base at the bottom). */
function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d')!);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
const glowTexture = () => canvasTexture(64, 64, (g) => {
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.25, 'rgba(255,255,255,0.55)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
});
const plumeTexture = () => canvasTexture(128, 256, (g) => {
  const r = mulberry32(5);
  for (let k = 0; k < 46; k++) {
    const t = r();
    const y = 250 - t * 230;
    const spread = 14 + t * 40; // narrow at the foot, billowing out higher up
    const x = 64 + (r() - 0.5) * spread;
    const rad = 14 + t * 30 + r() * 10;
    const gr = g.createRadialGradient(x, y, 0, x, y, rad);
    gr.addColorStop(0, `rgba(255,255,255,${0.22 + r() * 0.12})`); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 128, 256);
  }
});

// ---------------------------------------------------------------------------
// The world
// ---------------------------------------------------------------------------

interface Floater { mesh: THREE.InstancedMesh; k: number; base: THREE.Vector3; q: THREE.Quaternion; axis: THREE.Vector3; spin: number; amp: number; ph: number; per: number; s: THREE.Vector3 }
interface Meteor { streak: THREE.Mesh; head: THREE.Mesh; flash: THREE.Sprite; column: THREE.Sprite; state: 'wait' | 'fall' | 'boom'; t: number; dur: number; from: THREE.Vector3; to: THREE.Vector3 }

export function buildShattered(scene: THREE.Scene, world: World, fx: Particles, colliders: Collider[], smash: Smashable[], startLights: THREE.MeshStandardMaterial[]): DuneWorld {
  const t = world.track;
  const rng = mulberry32(2048);
  const ground = (x: number, z: number) => world.height(x, z);
  const S = (cp: number) => t.cpToSample(cp);
  const alloyParts: THREE.BufferGeometry[] = []; // near: casts shadows
  const farParts: THREE.BufferGeometry[] = []; // the horizon: no shadows
  const stoneParts: THREE.BufferGeometry[] = [];
  const moonParts: THREE.BufferGeometry[] = [];
  const lavaTime = { value: 0 };
  const flicker: { m: THREE.MeshStandardMaterial; base: number; ph: number; rate: number }[] = [];
  const smokeAt: { p: THREE.Vector3; rate: number; dark: boolean; size: number }[] = [];
  const emberAt: THREE.Vector3[] = [];
  const clearOfRoad = (x: number, z: number, pad: number) => {
    const n = t.nearest(x, z, 80);
    return n.i < 0 || n.dist > t.halfW[n.i] + pad;
  };
  /** Place a piece built in local space with a basis and position (and keep it). */
  const put = (list: THREE.BufferGeometry[], g: THREE.BufferGeometry, m: THREE.Matrix4) => { g.applyMatrix4(m); list.push(g); return g; };
  const basis = (x: THREE.Vector3, y: THREE.Vector3, z: THREE.Vector3, p: THREE.Vector3) => new THREE.Matrix4().makeBasis(x, y, z).setPosition(p);
  /** A right-handed frame standing upright: local X along the horizontal `x`, Y up, Z = X × Y. */
  const upright = (x: THREE.Vector3, p: THREE.Vector3) => { const xa = x.clone().setY(0).normalize(); return basis(xa, UP, xa.clone().cross(UP).normalize(), p); };
  /** A frame lying down: the piece's own Y axis (a tower's height) along the horizontal `dir`. */
  const lying = (dir: THREE.Vector3, p: THREE.Vector3) => { const d = dir.clone().setY(0).normalize(); return basis(UP, d, UP.clone().cross(d).normalize(), p); };

  // --- The Great Arch: a standing piece of the ring the road runs under
  {
    const i = S(6.0);
    const p = t.pts[i], r = t.right(i), tan = t.tan[i];
    const c = V(p.x, ground(p.x, p.z) - 86, p.z);
    void tan;
    const m = upright(r, c).multiply(new THREE.Matrix4().makeRotationX(0.12));
    put(alloyParts, ringGirder({ R: 140, a0: 0.47, a1: Math.PI - 0.47, w: 13, d: 10, seed: 1 }), m);
    // where its legs go into the ground: solid
    for (const th of [0.65, Math.PI - 0.65]) {
      const lp = V(Math.cos(th) * 140, Math.sin(th) * 140, 0).applyMatrix4(m);
      colliders.push({ x: lp.x, z: lp.z, r: 11 });
    }
    // a second, broken arc beside the road, its torn end hanging high over the sweeper
    const j = S(4.6);
    const q = t.pointAt(j, t.halfW[j] + 40), rj = t.right(j);
    // local +X points away from the road: the leg stands out there, the torn top reaches back over it
    const out = rj.clone().applyAxisAngle(UP, 0.5);
    const c2 = V(q.x, ground(q.x, q.z) - 30, q.z);
    const m2 = upright(out, c2);
    put(alloyParts, ringGirder({ R: 90, a0: 0.34, a1: 1.66, w: 9, d: 7, broken: true, seed: 2 }), m2);
    const leg = V(Math.cos(0.34) * 90, 0, 0).applyMatrix4(m2);
    colliders.push({ x: leg.x, z: leg.z, r: 8 });
  }

  // --- The fallen ring: a great curve of it lying tilted in the central basin
  {
    const [bx, bz] = SHATTERED_CRATERS[0];
    const m = new THREE.Matrix4().compose(V(bx, ground(bx, bz) - 22, bz),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2 + 0.5, 0.7, 0.12, 'YXZ')), V(1, 1, 1));
    put(alloyParts, ringGirder({ R: 118, a0: -0.25, a1: 2.45, w: 17, d: 12, broken: true, seed: 3 }), m);
    // and a shorter piece snapped off and stuck upright at its end
    const m2 = new THREE.Matrix4().compose(V(bx - 60, ground(bx - 60, bz + 70) - 30, bz + 70),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(0.25, 2.2, 0.2)), V(1, 1, 1));
    put(alloyParts, ringGirder({ R: 70, a0: 0.5, a1: 1.7, w: 10, d: 8, broken: true, seed: 4 }), m2);
  }

  // --- The horizon: the rest of the ring rising beyond the highlands, and towers taller than mountains
  {
    const arcs: [number, number, number, number, number][] = [ // angle, distance, radius, yaw offset, arc
      [0.4, 1250, 520, 0.3, 2.0], [2.1, 1500, 460, -0.5, 1.7], [3.6, 1100, 380, 0.9, 2.3], [4.9, 1650, 600, 0.1, 1.5],
    ];
    arcs.forEach(([a, d, R, yo, arc], k) => {
      const x = Math.cos(a) * d, z = Math.sin(a) * d;
      const toC = V(-x, 0, -z).normalize();
      const xAx = toC.clone().cross(UP).normalize().applyAxisAngle(UP, yo);
      const zAx = xAx.clone().cross(UP).normalize();
      const mid = Math.PI / 2 + (k % 2 ? 0.25 : -0.2);
      put(farParts, ringGirder({ R, a0: mid - arc / 2, a1: mid + arc / 2, w: 34, d: 24, ribEvery: 0.05, broken: k % 2 === 1, seed: 10 + k }),
        basis(xAx, UP, zAx, V(x, -R * 0.62, z)));
    });
    const towers: [number, number, number, number, number][] = [ // angle, distance, radius, height, lean
      [1.2, 1400, 26, 380, 0.12], [2.8, 1000, 18, 260, 0.32], [4.2, 1700, 30, 420, 0.06], [5.6, 1150, 20, 300, 0.4],
      [0.9, 720, 12, 170, 0.22], [3.1, 760, 11, 150, 0.5], [4.6, 700, 13, 190, 0.18], [5.9, 690, 10, 140, 0.62],
    ];
    towers.forEach(([a, d, R, H, lean]) => {
      const x = Math.cos(a) * d, z = Math.sin(a) * d;
      const g = towerGeometry(rng, R, H);
      const m = new THREE.Matrix4().compose(V(x, d < 900 ? 10 : -10, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(lean, rng() * 6, lean * 0.4, 'YXZ')), V(1, 1, 1));
      put(farParts, g, m);
    });
  }

  // --- The Tower Graveyard
  {
    // one lies right across the road on two broken stumps: drive underneath it
    const i = S(10.55), p = t.pts[i], r = t.right(i), tan = t.tan[i], hw = t.halfW[i];
    let top = -Infinity;
    for (const side of [-1, 1]) {
      const q = t.pointAt(i, side * (hw + 14));
      const gy = ground(q.x, q.z);
      const stump = towerGeometry(rng, 6, 60, 0.3);
      put(alloyParts, stump, new THREE.Matrix4().compose(V(q.x, gy - 3, q.z), new THREE.Quaternion().setFromAxisAngle(UP, rng() * 6), V(1, 1, 1)));
      colliders.push({ x: q.x, z: q.z, r: 9.5 });
      top = Math.max(top, gy - 3 + 60 * 0.3 - 2);
    }
    const shaft = towerGeometry(rng, 4.6, 130, 0.9);
    const y = Math.max(top + 4, p.y + 14);
    // lay it along the road's right-hand vector, its foot out past the left stump, sloping a touch
    void tan;
    put(alloyParts, shaft, lying(r, V(p.x, y, p.z).addScaledVector(r, -62)).multiply(new THREE.Matrix4().makeRotationZ(0.035)));

    // leaning towers beside the road, leaning away from it (one overhangs it, high up)
    const lean: [number, number, number, number, number][] = [ // cp, lateral, lean, radius, height
      [8.2, 58, 0.5, 6, 120], [9.25, -50, 0.85, 7, 140], [11.8, 62, 0.35, 5.5, 110], [12.35, -72, 0.6, 8, 160],
      [7.85, -44, 0.22, 5, 130], [9.9, 46, -0.48, 6.5, 170],
    ];
    for (const [cp, lat, ln, R, H] of lean) {
      const j = S(cp), q = t.pointAt(j, lat), rr = t.right(j);
      const gy = ground(q.x, q.z);
      const outward = Math.sign(lat) * ln; // positive: top moves away from the road
      const axis = t.tan[j].clone();
      const quat = new THREE.Quaternion().setFromAxisAngle(axis, -outward).multiply(new THREE.Quaternion().setFromAxisAngle(UP, rng() * 6));
      put(alloyParts, towerGeometry(rng, R, H), new THREE.Matrix4().compose(V(q.x, gy - 4, q.z), quat, V(1, 1, 1)));
      colliders.push({ x: q.x, z: q.z, r: R * 1.6 });
      void rr;
    }
    // fallen segments lying in the dust
    for (const [cp, lat, yaw, R, L] of [[8.6, -30, 0.3, 4, 44], [11.55, 28, -0.4, 3.6, 38], [12.0, -36, 1.2, 4.4, 50]] as const) {
      const j = S(cp), q = t.pointAt(j, lat);
      const seg = towerGeometry(rng, R, L, 0.95);
      const dir = t.tan[j].clone().applyAxisAngle(UP, yaw);
      const gy = ground(q.x, q.z);
      put(alloyParts, seg, lying(dir, V(q.x, gy + R * 0.35, q.z).addScaledVector(dir, -L / 2)));
      for (let k = 0; k <= 3; k++) {
        const cpos = V(q.x, 0, q.z).addScaledVector(dir, -L / 2 + (L * k) / 3);
        if (clearOfRoad(cpos.x, cpos.z, 2)) colliders.push({ x: cpos.x, z: cpos.z, r: R + 0.8 });
      }
    }
  }

  // --- The Crash Site: a starship nose-down in the dust inside the hairpin
  const shipFires: THREE.Vector3[] = [];
  let shipAt = { x: 0, z: 0, yaw: 0, sc: 1, score: 0 };
  {
    // hull: long and flat, nose at x = 0, a heavy engine block at the back
    const hull = loft([
      { x: 0, w: 0.15, h: 0.15, y: 0 }, { x: 2.5, w: 1.6, h: 0.7, y: 0.1 }, { x: 7, w: 3.6, h: 1.4, y: 0.3 },
      { x: 13, w: 5.6, h: 1.9, y: 0.5 }, { x: 20, w: 6.6, h: 2.2, y: 0.6 }, { x: 28, w: 6.8, h: 2.5, y: 0.8 },
      { x: 35, w: 6.0, h: 2.9, y: 1.0 }, { x: 40, w: 5.2, h: 2.9, y: 1.1 }, { x: 41.5, w: 4.4, h: 2.4, y: 1.1 }, { x: 41.8, w: 0.05, h: 0.05, y: 1.1 },
    ]);
    // the cockpit hump
    const hump = loft([{ x: 5, w: 0.1, h: 0.1, y: 1.3 }, { x: 8, w: 1.8, h: 1.0, y: 1.9 }, { x: 13, w: 2.3, h: 1.2, y: 2.1 }, { x: 18, w: 1.8, h: 0.9, y: 1.9 }, { x: 21, w: 0.1, h: 0.1, y: 1.6 }], 16);
    // a swept delta wing: x along the hull, span out to the side (side -1 = left, toward -z)
    const deltaWing = (side: number) => {
      const sh = new THREE.Shape();
      const pts: [number, number][] = [[0, 0], [17, 0], [29, 16], [24.5, 17], [7, 4.5]];
      sh.moveTo(pts[0][0], pts[0][1] * -side);
      for (const [x, y] of pts.slice(1)) sh.lineTo(x, y * -side);
      sh.closePath();
      const g = new THREE.ExtrudeGeometry(sh, { depth: 0.9, bevelEnabled: true, bevelThickness: 0.25, bevelSize: 0.3, bevelSegments: 1, steps: 1 });
      g.rotateX(-Math.PI / 2); // span along z, thickness up
      const fin = new THREE.BoxGeometry(5, 3.4, 0.4); fin.translate(26.5, 1.4, 16.5 * side);
      const w = mergeAll([panelize(g, (p) => [p.x, p.z + p.y]), panelize(fin, (p) => [p.x, p.y])]);
      w.translate(14, 0.2, 5.6 * side);
      return w;
    };
    const parts: THREE.BufferGeometry[] = [hull, hump];
    // the left wing still on, bent up where it hit
    const left = deltaWing(-1);
    left.rotateX(-0.22);
    parts.push(left);
    // twin nacelles on top at the back, a tall swept tail fin between them
    for (const s2 of [-1, 1]) {
      const eng = panelize(new THREE.CylinderGeometry(2.0, 2.3, 12, 18), aroundY(2.1));
      eng.rotateZ(Math.PI / 2); eng.translate(36, 3.6, s2 * 3.4);
      const intake = panelize(new THREE.CylinderGeometry(2.45, 2.45, 1.2, 18), aroundY(2.4));
      intake.rotateZ(Math.PI / 2); intake.translate(30.4, 3.6, s2 * 3.4);
      parts.push(eng, intake);
    }
    const tail = alloyBox(9, 7, 0.7);
    const tp = tail.attributes.position as THREE.BufferAttribute;
    for (let k = 0; k < tp.count; k++) if (tp.getY(k) > 0) tp.setX(k, tp.getX(k) + 3.5);
    tail.computeVertexNormals();
    tail.translate(34, 7, 0);
    parts.push(tail);
    const ship = mergeAll(parts);

    // find the spot inside the hairpin where it fits best: most clearance from the road all round
    const clearance = (x: number, z: number) => { const n = t.nearest(x, z, 60); return n.i < 0 ? 60 : n.dist - t.halfW[n.i]; };
    const foot: [number, number][] = [[-1, 0], [10, 0], [21, 0], [32, 0], [42, 0], [22, -21], [31, -23], [16, 8], [36, 8]];
    const place = (cx: number, cz: number, yaw: number, sc: number) => foot.map(([x, z]) => V(x * sc, 0, z * sc).applyAxisAngle(UP, yaw).add(V(cx, 0, cz)));
    let best = { cx: 232, cz: -290, yaw: -2.25, score: -Infinity };
    for (let gx = -48; gx <= 48; gx += 8) for (let gz = -48; gz <= 48; gz += 8) for (let k = 0; k < 8; k++) {
      const cx = 232 + gx, cz = -290 + gz, yaw = (k / 8) * Math.PI * 2;
      const score = Math.min(...place(cx, cz, yaw, 1.55).map((q) => clearance(q.x, q.z)));
      if (score > best.score) best = { cx, cz, yaw, score };
    }
    let sc = 1.55;
    while (sc > 0.7 && Math.min(...place(best.cx, best.cz, best.yaw, sc).map((q) => clearance(q.x, q.z))) < 7) sc -= 0.05;
    const yaw = best.yaw;
    const home = V(best.cx, 0, best.cz);
    shipAt = { x: home.x, z: home.z, yaw, sc, score: best.score };
    // bed it in: the belly below the ground along its whole length, the nose ploughed deeper
    const along = place(home.x, home.z, yaw, sc).slice(0, 5).map((q) => ground(q.x, q.z));
    const gy = along.reduce((a, b) => a + b, 0) / along.length;
    const pitch = Math.atan2(along[4] - along[0], 43 * sc) + 0.05; // follow the slope, tail a touch up
    const m = new THREE.Matrix4().compose(V(home.x, Math.min(gy, along[0]) - 0.9 * sc, home.z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0.12, yaw, pitch, 'YZX')), V(sc, sc, sc));
    put(alloyParts, ship, m);
    const fp = place(home.x, home.z, yaw, sc);
    for (const q of fp.slice(0, 5)) colliders.push({ x: q.x, z: q.z, r: 6.5 * sc });
    colliders.push({ x: fp[5].x, z: fp[5].z, r: 5 * sc }); // the wing still on
    // the right wing, torn off and flung clear
    const lost = deltaWing(1);
    const wingAt = V(18 * sc, 0, 30 * sc).applyAxisAngle(UP, yaw).add(home);
    if (clearance(wingAt.x, wingAt.z) > 12) {
      put(alloyParts, lost, new THREE.Matrix4().compose(V(wingAt.x, ground(wingAt.x, wingAt.z) + 0.4, wingAt.z).add(V(-14, 0, -12).applyAxisAngle(UP, yaw + 0.9).multiplyScalar(sc)),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(0.35, yaw + 0.9, 0.25)), V(sc, sc, sc)));
      colliders.push({ x: wingAt.x, z: wingAt.z, r: 7 * sc });
    }
    // hull plates strewn back along the furrow it ploughed coming in
    for (let k = 0; k < 16; k++) {
      const q = V(46 + k * 3.8 + rng() * 3, 0, (rng() - 0.5) * 10).multiplyScalar(sc).applyAxisAngle(UP, yaw).add(home);
      if (clearance(q.x, q.z) < 3) continue;
      const plate = alloyBox(1.5 + rng() * 3, 0.3, 1 + rng() * 2);
      put(alloyParts, plate, new THREE.Matrix4().compose(V(q.x, ground(q.x, q.z) + 0.1, q.z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rng() * 0.6, rng() * 6, rng() * 0.6)), V(1, 1, 1)));
    }
    // canopy glass, engine glow, fires
    const shipRoot = new THREE.Group();
    shipRoot.matrixAutoUpdate = false;
    shipRoot.matrix.copy(m);
    const glass = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), pbr('#0c1014', 0.08, 0.2, { clearcoat: 1, clearcoatRoughness: 0.05 }));
    glass.scale.set(4.4, 1.3, 2.0);
    glass.position.set(11.5, 3.0, 0);
    shipRoot.add(glass);
    for (const s2 of [-1, 1]) {
      const em = new THREE.MeshStandardMaterial({ color: '#000', emissive: '#ff6a2a', emissiveIntensity: 1.4 });
      flicker.push({ m: em, base: 1.4, ph: s2 * 2, rate: 13 });
      const glow = new THREE.Mesh(new THREE.CircleGeometry(1.8, 20), em);
      glow.rotation.y = Math.PI / 2;
      glow.position.set(42.05, 3.6, s2 * 3.4);
      shipRoot.add(glow);
    }
    shipRoot.updateMatrixWorld(true);
    scene.add(shadowed(shipRoot));
    for (const lp of [V(12, 3.2, 3), V(24, 3.4, -5), V(37, 5.5, 3.4), V(30, 1.5, -14)]) {
      const w = lp.applyMatrix4(m);
      shipFires.push(w);
      smokeAt.push({ p: w, rate: 3, dark: true, size: 4.5 });
    }
    emberAt.push(shipFires[1], shipFires[2]);
  }

  // --- The Rift: ring girders wedged across the canyon, the fissure molten below
  {
    for (const [cp, yo, roll] of [[16.35, 0.18, 0.06], [17.45, -0.22, -0.05]] as const) {
      const i = S(cp), p = t.pts[i], r = t.right(i);
      const g = straightGirder(74, 6, 5, 20 + cp);
      g.rotateX(roll);
      put(alloyParts, g, upright(r.clone().applyAxisAngle(UP, yo), V(p.x, p.y + 25, p.z)));
    }
    // chunks of the moon wedged in the canyon rims
    for (const [cp, side, s] of [[16.9, 1, 8], [17.9, -1, 6.5], [15.9, -1, 7]] as const) {
      const i = S(cp), q = t.pointAt(i, side * (t.halfW[i] + 12));
      const b = boulderGeometry(30 + cp, 2);
      put(moonParts, b, new THREE.Matrix4().compose(V(q.x, t.pts[i].y + 19, q.z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rng(), rng() * 6, rng())), V(s, s * 0.8, s)));
    }
    // the fissure's floor: molten
    const ch = t.chasm;
    const n = (ch.b - ch.a + t.N) % t.N;
    const pos: number[] = [], edge: number[] = [], idx: number[] = [];
    const NW = 8;
    for (let j = -2; j <= n + 2; j++) {
      const i = t.wrap(ch.a + j), hw = t.halfW[i] + 5;
      for (let k = 0; k <= NW; k++) {
        const lat = -hw + (2 * hw * k) / NW;
        const q = t.pointAt(i, lat);
        pos.push(q.x, ch.floor + 0.25, q.z);
        edge.push(Math.min(1, (1 - Math.abs(lat / hw)) * 2.5));
      }
    }
    for (let a = 0; a < n + 4; a++) for (let k = 0; k < NW; k++) {
      const i0 = a * (NW + 1) + k, i1 = i0 + 1, i2 = i0 + NW + 1, i3 = i2 + 1;
      idx.push(i0, i1, i2, i1, i3, i2); // facing up
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('edge', new THREE.Float32BufferAttribute(edge, 1));
    g.setIndex(idx);
    const lava = new THREE.Mesh(g, lavaMaterial(lavaTime));
    lava.renderOrder = 1;
    scene.add(lava);
    const mid = t.pts[t.wrap(ch.a + Math.round(n / 2))];
    smokeAt.push({ p: V(mid.x, ch.floor + 1, mid.z), rate: 2.5, dark: false, size: 5 });
    const haze = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: new THREE.Color(1.8, 0.55, 0.12), blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.6, fog: true }));
    haze.position.set(mid.x, ch.floor + 5, mid.z);
    haze.scale.set(46, 16, 1);
    scene.add(haze);
    emberAt.push(V(mid.x, ch.floor + 1, mid.z));
  }

  // --- Moonfall: fresh craters with molten cores, ringed by cold grey moon rock
  const heatMat = new THREE.SpriteMaterial({ map: glowTexture(), color: new THREE.Color(1.6, 0.5, 0.12), blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.55, fog: true });
  {
    const moonRocks: THREE.Matrix4[] = [];
    const solid: [Collider, number][] = [];
    SHATTERED_CRATERS.forEach(([cx, cz, r], k) => {
      if (k === 0) return; // the great basin is old
      const fresh = cx < -100 && cz < -90; // the ones along Moonfall
      if (fresh) {
        // a molten pool following the crater floor
        const R = r * 0.5, NR = 10, NA = 28;
        const pos: number[] = [], edge: number[] = [], idx: number[] = [];
        for (let a = 0; a <= NR; a++) for (let b = 0; b < NA; b++) {
          const rr = (a / NR) * R * (1 + 0.18 * noise3(Math.cos((b / NA) * 6.283) * 2, Math.sin((b / NA) * 6.283) * 2, k));
          const x = cx + Math.cos((b / NA) * Math.PI * 2) * rr, z = cz + Math.sin((b / NA) * Math.PI * 2) * rr;
          pos.push(x, ground(x, z) + 0.12, z);
          edge.push(1 - a / NR);
        }
        for (let a = 0; a < NR; a++) for (let b = 0; b < NA; b++) {
          const b2 = (b + 1) % NA;
          const i0 = a * NA + b, i1 = a * NA + b2, i2 = (a + 1) * NA + b, i3 = (a + 1) * NA + b2;
          idx.push(i0, i1, i2, i1, i3, i2); // facing up
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        g.setAttribute('edge', new THREE.Float32BufferAttribute(edge, 1));
        g.setIndex(idx);
        g.computeBoundingSphere();
        const m = new THREE.Mesh(g, lavaMaterial(lavaTime));
        m.renderOrder = 1;
        scene.add(m);
        smokeAt.push({ p: V(cx, ground(cx, cz) + 1, cz), rate: 2, dark: false, size: 4 });
        emberAt.push(V(cx, ground(cx, cz) + 1, cz));
        // heat glowing up off the pool
        const glow = new THREE.Sprite(heatMat);
        glow.position.set(cx, ground(cx, cz) + R * 0.35, cz);
        glow.scale.set(R * 3.2, R * 1.5, 1);
        scene.add(glow);
      }
      // the rim: pale moon rock thrown out by the impact
      const count = fresh ? 12 : 6;
      for (let j = 0; j < count; j++) {
        const a = (j / count) * Math.PI * 2 + rng() * 0.4;
        const rr = r * (0.95 + rng() * 0.3);
        const x = cx + Math.cos(a) * rr, z = cz + Math.sin(a) * rr;
        if (!clearOfRoad(x, z, 4)) continue;
        const s = (fresh ? 1.2 : 0.8) + rng() * (fresh ? 2.6 : 1.8);
        moonRocks.push(new THREE.Matrix4().compose(V(x, ground(x, z) - s * 0.25, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rng(), rng() * 6, rng())), V(s, s * (0.6 + rng() * 0.4), s)));
        if (s > 1.6) { const c = { x, z, r: s * 0.8 }; colliders.push(c); solid.push([c, moonRocks.length - 1]); }
      }
    });
    const inst = new THREE.InstancedMesh(boulderGeometry(41, 2), rockMaterial(4), moonRocks.length);
    moonRocks.forEach((m, k) => inst.setMatrixAt(k, m));
    scene.add(shadowed(inst));
    const GREY = new THREE.Color('#6a6c74');
    for (const [c, k] of solid) smash.push({ c, show: instanceShow(inst, k), tint: GREY });
  }

  // --- Ruins: the Citadel round the start, the Dead Road, the colonnade over the Last Hall
  {
    const wallRun = (cp0: number, cp1: number, side: number, lat0: number, every = 7) => {
      const a = S(cp0), n = (S(cp1) - a + t.N) % t.N;
      for (let j = 0; j <= n; j += every) {
        const i = t.wrap(a + j);
        const lat = side * (t.halfW[i] + lat0 + noise3(i * 0.05, side, 1) * 2);
        const q = t.pointAt(i, lat), yaw = t.yawAt(i);
        const gy = ground(q.x, q.z);
        const h = 6 + rng() * 10;
        if (rng() < 0.18) continue; // collapsed
        const pier = new THREE.BoxGeometry(2.2, h, 2.6);
        pier.translate(0, h / 2 - 1, 0);
        pier.applyMatrix4(new THREE.Matrix4().compose(V(q.x, gy, q.z), new THREE.Quaternion().setFromAxisAngle(UP, yaw), V(1, 1, 1)));
        stoneParts.push(pier);
        colliders.push({ x: q.x, z: q.z, r: 1.8 });
        // an arch to the next pier, if both still stand that high
        if (h > 9 && rng() < 0.7) {
          const i2 = t.wrap(i + every), q2 = t.pointAt(i2, side * (t.halfW[i2] + lat0));
          const span = Math.hypot(q2.x - q.x, q2.z - q.z);
          const arch = new THREE.TorusGeometry(span / 2, 0.9, 6, 14, Math.PI);
          arch.scale(1, 1.25, 1.6);
          const mid = V((q.x + q2.x) / 2, gy + 7.5, (q.z + q2.z) / 2);
          const dir = Math.atan2(q2.x - q.x, q2.z - q.z);
          arch.applyMatrix4(new THREE.Matrix4().compose(mid, new THREE.Quaternion().setFromAxisAngle(UP, dir - Math.PI / 2), V(1, 1, 1)));
          stoneParts.push(arch);
        }
      }
    };
    wallRun(35.2, 0.35, 1, 16); wallRun(1.15, 1.9, -1, 18); wallRun(35.0, 35.9, -1, 18); wallRun(0.4, 1.8, 1, 18, 8);
    wallRun(2.0, 3.6, -1, 34, 9); wallRun(2.4, 3.4, 1, 40, 10);
    // the colonnade along the rims of the Last Hall, and around the Citadel
    const colonnade = (cp0: number, cp1: number, side: number, lat0: number, every: number, onRim: boolean) => {
      const a = S(cp0), n = (S(cp1) - a + t.N) % t.N;
      let prev: THREE.Vector3 | null = null;
      for (let j = 0; j <= n; j += every) {
        const i = t.wrap(a + j), q = t.pointAt(i, side * (t.halfW[i] + lat0));
        const gy = onRim ? ground(q.x, q.z) : ground(q.x, q.z);
        const h = rng() < 0.3 ? 3 + rng() * 4 : 10 + rng() * 6;
        const col = new THREE.CylinderGeometry(1.1, 1.25, h, 14);
        col.translate(0, h / 2 - 0.5, 0);
        const cap = new THREE.BoxGeometry(3, 1, 3); cap.translate(0, h, 0);
        const base = new THREE.BoxGeometry(3.2, 1.2, 3.2); base.translate(0, 0, 0);
        const g = mergeAll(h > 9 ? [col, cap, base] : [col, base]);
        g.applyMatrix4(new THREE.Matrix4().compose(V(q.x, gy, q.z), new THREE.Quaternion().setFromEuler(new THREE.Euler((rng() - 0.5) * 0.08, rng() * 6, (rng() - 0.5) * 0.08)), V(1, 1, 1)));
        stoneParts.push(g);
        if (clearOfRoad(q.x, q.z, 1)) colliders.push({ x: q.x, z: q.z, r: 1.6 });
        const top = V(q.x, gy + h + 0.5, q.z);
        if (prev && h > 9 && prev.y > top.y - 6 && rng() < 0.6) {
          const L = Math.hypot(top.x - prev.x, top.z - prev.z);
          const lintel = new THREE.BoxGeometry(L + 2, 1.6, 2.6);
          lintel.applyMatrix4(new THREE.Matrix4().compose(V((top.x + prev.x) / 2, Math.min(top.y, prev.y) + 0.8, (top.z + prev.z) / 2),
            new THREE.Quaternion().setFromAxisAngle(UP, Math.atan2(top.x - prev.x, top.z - prev.z) + Math.PI / 2), V(1, 1, 1)));
          stoneParts.push(lintel);
        }
        prev = h > 9 ? top : null;
      }
    };
    colonnade(30.6, 35.2, 1, 15, 9, true); colonnade(30.8, 35.0, -1, 15, 10, true);
    colonnade(35.4, 0.3, -1, 26, 8, false);
    // fallen drums lying across the road: something to swerve round (a ridden worm smashes them)
    const STONE = new THREE.Color('#7b6f68');
    for (const [cp, lat, yaw] of [[2.6, 0.35, 0.3], [21.4, -0.4, -0.5], [29.75, 0.3, 0.9]] as const) {
      const i = S(cp), q = t.pointAt(i, lat * t.halfW[i]);
      const g = new THREE.CylinderGeometry(1.6, 1.6, 6, 16);
      g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 3).fill(0.8), 3));
      const drum = new THREE.Mesh(g, rockMaterial(1));
      drum.position.set(q.x, ground(q.x, q.z) + 1.3, q.z);
      drum.rotation.set(0, t.yawAt(i) + yaw, Math.PI / 2, 'YXZ');
      scene.add(shadowed(drum));
      const c = { x: q.x, z: q.z, r: 3.2 };
      colliders.push(c);
      smash.push({ c, show: objectShow(drum, 2), tint: STONE });
    }
  }

  // --- Ring fragments half-buried along the Fallen Ring sweepers
  for (const [cp, lat, s] of [[3.6, -48, 1], [4.9, -60, 1.3], [6.8, 44, 0.9], [5.6, -38, 0.8], [7.3, -52, 1.1]] as const) {
    const i = S(cp), q = t.pointAt(i, lat);
    if (!clearOfRoad(q.x, q.z, 16 * s)) continue;
    const g = ringGirder({ R: 40 * s, a0: 0.3, a1: 2.0, w: 6 * s, d: 4.5 * s, broken: true, seed: 50 + cp });
    put(alloyParts, g, new THREE.Matrix4().compose(V(q.x, ground(q.x, q.z) - 26 * s, q.z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0.2, rng() * 6, 0.15)), V(1, 1, 1)));
    colliders.push({ x: q.x, z: q.z, r: 6 * s });
  }

  // --- The start gate: two monoliths, and a lintel that floats between them carrying the start lights
  const lintel = new THREE.Group();
  const orbit: THREE.Mesh[] = [];
  {
    const p = t.pts[0], hw = t.halfW[0], yaw = t.yawAt(0);
    const g = new THREE.Group();
    g.position.copy(p);
    g.rotation.y = yaw;
    const parts: THREE.BufferGeometry[] = [];
    for (const side of [-1, 1]) {
      const mono = new THREE.BoxGeometry(6.5, 30, 6.5, 1, 6, 1);
      const mp = mono.attributes.position as THREE.BufferAttribute;
      for (let k = 0; k < mp.count; k++) {
        const y = mp.getY(k);
        const taper = 1 - (y + 15) / 30 * 0.38;
        mp.setX(k, mp.getX(k) * taper); mp.setZ(k, mp.getZ(k) * taper);
      }
      mono.translate(side * (hw + 6), 13, 0);
      // a sharp pyramidion
      const tip = new THREE.ConeGeometry(2.9, 5, 4); tip.rotateY(Math.PI / 4); tip.translate(side * (hw + 6), 30.5, 0);
      const plinth = new THREE.BoxGeometry(11, 2.4, 11); plinth.translate(side * (hw + 6), -0.6, 0);
      parts.push(mono, tip, plinth);
      colliders.push({ x: p.x + Math.cos(yaw) * side * (hw + 6), z: p.z - Math.sin(yaw) * side * (hw + 6), r: 5 });
    }
    const gm = mergeAll(parts);
    aoColors(gm, (_x, y) => 0.5 + 0.5 * sstep(y, -1, 14));
    g.add(new THREE.Mesh(gm, rockMaterial(1)));
    // glowing glyph bands up the inner faces
    const glyphM = new THREE.MeshStandardMaterial({ color: '#000', emissive: '#ff7a2a', emissiveIntensity: 1.6 });
    flicker.push({ m: glyphM, base: 1.6, ph: 0, rate: 1.2 });
    for (const side of [-1, 1]) for (let k = 0; k < 5; k++) {
      const b = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.35, 3.2 - k * 0.3), glyphM);
      b.position.set(side * (hw + 6) - side * (3.05 - k * 0.24), 4 + k * 4.5, 0);
      g.add(b);
    }
    // the floating lintel
    const lg = new THREE.BoxGeometry(hw * 2 + 18, 3.6, 7, 8, 1, 1);
    const lp = lg.attributes.position as THREE.BufferAttribute;
    for (let k = 0; k < lp.count; k++) lp.setY(k, lp.getY(k) - Math.abs(lp.getX(k)) * 0.04 * (lp.getY(k) < 0 ? 1 : 0));
    lg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(lp.count * 3).fill(0.85), 3));
    lintel.add(new THREE.Mesh(lg, rockMaterial(1)));
    for (let k = 0; k < 5; k++) for (let r = 0; r < 2; r++) {
      const m = new THREE.MeshStandardMaterial({ color: '#1a0c06', emissive: '#ff5a10', emissiveIntensity: 0 });
      const lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.3, 20), m);
      lamp.rotation.x = Math.PI / 2;
      lamp.position.set((k - 2) * 2.2, -0.2 - r * 1.5, -3.6);
      lintel.add(lamp);
      startLights.push(m);
    }
    lintel.position.set(0, 39, 0);
    g.add(lintel);
    // stones orbiting the monolith tips
    const stoneG = boulderGeometry(77, 1);
    for (let k = 0; k < 8; k++) {
      const st = new THREE.Mesh(stoneG, rockMaterial(4));
      st.scale.setScalar(0.5 + rng() * 0.6);
      st.userData = { side: k % 2 ? 1 : -1, a: rng() * 6, r: 4.5 + rng() * 2.5, y: 31 + rng() * 6, sp: 0.3 + rng() * 0.3 };
      g.add(st);
      orbit.push(st);
    }
    g.userData.hw = hw;
    scene.add(shadowed(g));
  }

  // --- Floating debris: rock and ruin hanging over the Gravity Well (and drifting high over the basin)
  const floaters: Floater[] = [];
  {
    const rockG = boulderGeometry(91, 2), moonG = boulderGeometry(92, 2);
    const slabG = new THREE.BoxGeometry(1, 1, 1, 2, 1, 2);
    slabG.setAttribute('color', new THREE.BufferAttribute(new Float32Array(slabG.attributes.position.count * 3).fill(0.85), 3));
    const chunkG = ringGirder({ R: 20, a0: 1.2, a1: 1.9, w: 3, d: 2.4, broken: true, seed: 60 });
    const kinds: [THREE.BufferGeometry, THREE.Material][] = [[rockG, rockMaterial(2)], [moonG, rockMaterial(4)], [slabG, rockMaterial(1)], [chunkG, alloyMaterial()]];
    const plans: { kind: number; p: THREE.Vector3; s: THREE.Vector3 }[] = [];
    const a = S(25.8), n = (S(30.2) - a + t.N) % t.N;
    for (let k = 0; k < 46; k++) {
      const i = t.wrap(a + Math.floor(rng() * n));
      const lat = (rng() < 0.5 ? -1 : 1) * (6 + rng() * 70);
      const q = t.pointAt(i, lat);
      const over = Math.abs(lat) < t.halfW[i] + 8;
      const y = ground(q.x, q.z) + (over ? 14 + rng() * 55 : 6 + rng() * 70);
      const r = rng();
      const kind = r < 0.55 ? 0 : r < 0.72 ? 1 : r < 0.88 ? 2 : 3;
      const s = kind === 2 ? V(4 + rng() * 6, 1 + rng() * 1.2, 3 + rng() * 4) : kind === 3 ? V(1, 1, 1).multiplyScalar(0.8 + rng() * 0.8) : V(1, 1, 1).multiplyScalar(1.5 + rng() * 5.5);
      plans.push({ kind, p: V(q.x, y, q.z), s });
    }
    for (let k = 0; k < 28; k++) {
      const [bx, bz] = SHATTERED_CRATERS[0];
      const a2 = rng() * Math.PI * 2, d = rng() * 170;
      const x = bx + Math.cos(a2) * d, z = bz + Math.sin(a2) * d;
      const r = rng();
      const kind = r < 0.5 ? 0 : r < 0.75 ? 1 : 3;
      plans.push({ kind, p: V(x, ground(x, z) + 45 + rng() * 100, z), s: kind === 3 ? V(1, 1, 1).multiplyScalar(1 + rng()) : V(1, 1, 1).multiplyScalar(3 + rng() * 9) });
    }
    kinds.forEach(([g, mat], kind) => {
      const mine = plans.filter((pl) => pl.kind === kind);
      if (!mine.length) return;
      const inst = new THREE.InstancedMesh(g, mat, mine.length);
      inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      inst.frustumCulled = false;
      scene.add(shadowed(inst));
      mine.forEach((pl, k) => {
        const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rng() * 6, rng() * 6, rng() * 6));
        floaters.push({ mesh: inst, k, base: pl.p, q, axis: V(rng() - 0.5, rng() - 0.5, rng() - 0.5).normalize(), spin: (rng() - 0.5) * 0.25, amp: 0.6 + rng() * 1.8, ph: rng() * 6, per: 5 + rng() * 6, s: pl.s });
        inst.setMatrixAt(k, new THREE.Matrix4().compose(pl.p, q, pl.s));
      });
    });
  }

  // --- Merge and add the static pieces
  if (alloyParts.length) {
    const g = mergeAll(alloyParts);
    groundAO(g, world);
    scene.add(shadowed(new THREE.Mesh(g, alloyMaterial())));
  }
  if (farParts.length) {
    const g = mergeAll(farParts);
    const m = new THREE.Mesh(g, alloyMaterial());
    m.userData.noChunk = true; // round the horizon: always in view
    scene.add(m);
  }
  if (stoneParts.length) {
    const g = mergeAll(stoneParts);
    aoColors(g, (x, y, z) => 0.5 + 0.5 * sstep(y - ground(x, z), -0.5, 5));
    scene.add(shadowed(new THREE.Mesh(g, rockMaterial(1))));
  }
  if (moonParts.length) {
    const g = mergeAll(moonParts);
    scene.add(shadowed(new THREE.Mesh(g, rockMaterial(4))));
  }

  // --- Meteors: pieces of the moon streaking down to the horizon
  const meteors: Meteor[] = [];
  {
    const streakG = new THREE.CylinderGeometry(0.15, 1, 1, 8, 1, true);
    streakG.translate(0, -0.5, 0); // the head at y = 0, the tail hanging down -y
    const sc = new Float32Array(streakG.attributes.position.count * 3);
    const sp = streakG.attributes.position as THREE.BufferAttribute;
    for (let k = 0; k < sp.count; k++) { const v = 1 + sp.getY(k); sc[k * 3] = 3.2 * v; sc[k * 3 + 1] = 1.2 * v; sc[k * 3 + 2] = 0.35 * v; }
    streakG.setAttribute('color', new THREE.BufferAttribute(sc, 3));
    const add = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false } as const;
    const glowTex = glowTexture(), plumeTex = plumeTexture();
    for (let k = 0; k < 3; k++) {
      const streak = new THREE.Mesh(streakG, new THREE.MeshBasicMaterial({ ...add, vertexColors: true }));
      const head = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), new THREE.MeshBasicMaterial({ ...add, color: new THREE.Color(4, 2.2, 0.8) }));
      const flash = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color(3, 1.3, 0.4), blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
      const column = new THREE.Sprite(new THREE.SpriteMaterial({ map: plumeTex, color: '#7a4c3a', depthWrite: false, opacity: 0, fog: true }));
      column.center.set(0.5, 0.02); // stands on the impact
      for (const o of [streak, head, flash, column]) { o.visible = false; o.frustumCulled = false; scene.add(o); }
      meteors.push({ streak, head, flash, column, state: 'wait', t: 1.5 + k * 3.5, dur: 1, from: V(0, 0, 0), to: V(0, 0, 0) });
    }
  }
  const launch = (m: Meteor) => {
    // come in from the moon's side of the sky, land beyond the highlands
    const a = 4.8 + (Math.random() - 0.5) * 2.4; // ~north-east, where the broken moon hangs
    const d = 900 + Math.random() * 900;
    m.to.set(Math.cos(a) * d, 0, Math.sin(a) * d);
    const side = V(-Math.sin(a), 0, Math.cos(a)).multiplyScalar((Math.random() - 0.5) * 900);
    m.from.copy(m.to).add(side).add(V(Math.cos(a) * 600, 1100 + Math.random() * 500, Math.sin(a) * 600));
    m.dur = 2.2 + Math.random() * 1.5;
    m.t = 0;
    m.state = 'fall';
  };

  // --- Animation
  const tmpM = new THREE.Matrix4(), tmpQ = new THREE.Quaternion(), tmpP = V(0, 0, 0);
  const SMOKE = new THREE.Color('#2e2522'), STEAM = new THREE.Color('#8a6a5c'), EMBER = new THREE.Color(3, 1.1, 0.3);
  let low = false;
  let frame = 0;
  return {
    debug: { floaters, meteors, shipAt },
    setLowDetail(v) { low = v; },
    update(dt, time, focus) {
      frame++;
      lavaTime.value = time;
      for (const f of flicker) f.m.emissiveIntensity = f.base * (0.75 + 0.25 * Math.sin(time * f.rate + f.ph) * Math.sin(time * f.rate * 0.37 + 1.3));
      // the lintel breathes up and down; stones circle the monolith tips
      lintel.position.y = 39 + Math.sin(time * 0.8) * 0.7;
      lintel.rotation.z = Math.sin(time * 0.5) * 0.015;
      const hw = (lintel.parent?.userData.hw as number) ?? 12;
      for (const st of orbit) {
        const u = st.userData as { side: number; a: number; r: number; y: number; sp: number };
        const a = u.a + time * u.sp;
        st.position.set(u.side * (hw + 6) + Math.cos(a) * u.r, u.y + Math.sin(time * 0.9 + u.a) * 0.8, Math.sin(a) * u.r);
        st.rotation.set(time * 0.4 + u.a, time * 0.3, 0);
      }
      // floating debris (every other frame on phones)
      if (!low || frame % 2 === 0) {
        const touched = new Set<THREE.InstancedMesh>();
        for (const f of floaters) {
          tmpP.copy(f.base); tmpP.y += Math.sin((time / f.per) * Math.PI * 2 + f.ph) * f.amp;
          tmpQ.setFromAxisAngle(f.axis, time * f.spin).multiply(f.q);
          f.mesh.setMatrixAt(f.k, tmpM.compose(tmpP, tmpQ, f.s));
          touched.add(f.mesh);
        }
        for (const m of touched) m.instanceMatrix.needsUpdate = true;
      }
      // smoke from the wreck and the molten places, embers near them (close to the action only)
      const keep = low ? 0.4 : 1;
      for (const s of smokeAt) {
        if (s.p.distanceToSquared(focus) > 260 * 260) continue;
        if (Math.random() < s.rate * dt * keep) {
          fx.emit(s.p.x + (Math.random() - 0.5) * 2, s.p.y, s.p.z + (Math.random() - 0.5) * 2, 0.8, 2 + Math.random() * 1.5, 0.4,
            s.dark ? SMOKE : STEAM, s.dark ? 0.5 : 0.22, s.size * (0.7 + Math.random() * 0.6), 4 + Math.random() * 2, { grow: 3, gravity: -0.25, drag: 0.3 });
        }
      }
      for (const e of emberAt) {
        if (e.distanceToSquared(focus) > 160 * 160 || Math.random() > 3 * dt * keep) continue;
        fx.emit(e.x + (Math.random() - 0.5) * 6, e.y + Math.random() * 2, e.z + (Math.random() - 0.5) * 6, (Math.random() - 0.5) * 2, 2 + Math.random() * 3, (Math.random() - 0.5) * 2,
          EMBER, 1, 0.18 + Math.random() * 0.15, 2.2, { gravity: -0.6, drag: 0.6, grow: 0.5, glow: true });
      }
      // meteors: wait, fall, land
      for (const m of meteors) {
        if (m.state === 'wait') {
          m.t -= dt;
          if (m.t <= 0) launch(m);
          continue;
        }
        m.t += dt;
        if (m.state === 'fall') {
          const k = Math.min(1, m.t / m.dur);
          tmpP.lerpVectors(m.from, m.to, k * k * 0.3 + k * 0.7);
          const dir = m.to.clone().sub(m.from).normalize();
          m.head.visible = m.streak.visible = true;
          m.head.position.copy(tmpP);
          m.head.scale.setScalar(5 + k * 4);
          m.streak.position.copy(tmpP);
          m.streak.quaternion.setFromUnitVectors(V(0, -1, 0), dir.clone().negate());
          m.streak.scale.set(5, 160 + k * 120, 5);
          if (k >= 1) {
            m.state = 'boom';
            m.t = 0;
            m.head.visible = m.streak.visible = false;
            m.flash.visible = m.column.visible = true;
            m.flash.position.copy(m.to);
            m.column.position.copy(m.to);
          }
        } else {
          const fl = Math.min(1, m.t / 1.6);
          m.flash.scale.setScalar(60 + fl * 260);
          m.flash.material.opacity = (1 - fl) ** 2;
          m.flash.visible = fl < 1;
          const c = Math.min(1, m.t / 10);
          m.column.scale.set(50 + c * 170, 70 + c * 330, 1);
          m.column.material.opacity = Math.sin(Math.PI * Math.min(1, c * 1.15)) * 0.6;
          if (c >= 1) {
            m.column.visible = false;
            m.state = 'wait';
            m.t = 3 + Math.random() * 6; // the next one in a few seconds
          }
        }
      }
    },
  };
}
