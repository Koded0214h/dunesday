import * as THREE from 'three';
import { GLSL_NOISE } from './terrain';

/**
 * The Leviathan (the Shattered World's hunter, in place of the sandworm): a colossal armoured
 * sky-serpent. Overlapping gunmetal plates ring the body with bronze edges, cold blue light burns in
 * the seams along its flanks, the belly is ribbed and pale, blades run down its back, it rows the air
 * with two pairs of fins and steers with a tail fluke. The head is a blunt armoured skull with a crest,
 * tusks, rows of glowing eyes and a hinged jaw full of teeth, lit from inside.
 *
 * Like the worm, every surface carries a stable coordinate `aUV` (x = around, in plates; y = along,
 * in rings) so the skin stays glued to the body as it bends.
 */

/** Shared clock for the glow running down the seams (set once a frame by whoever owns a leviathan). */
export const LEV_TIME = { value: 0 };

const SKIN_GLSL = /* glsl */ `
  ${GLSL_NOISE}
  // relief of the armour: 0 = deep seam between rings, ~1 = plate face, a lifted trailing lip
  float levH(vec2 uv) {
    float k = fract(uv.y);
    float plate = smoothstep(0.0, 0.07, k) * (1.0 - smoothstep(0.9, 1.0, k));
    float lip = smoothstep(0.5, 0.92, k) * 0.22;
    float fa = fract(uv.x + floor(uv.y) * 0.5);
    float seamA = smoothstep(0.0, 0.035, fa) * (1.0 - smoothstep(0.965, 1.0, fa));
    float h = plate * mix(0.68, 1.0, seamA) + lip * seamA;
    float detail = 1.0 - smoothstep(0.02, 0.08, fwidth(uv.y));
    h += detail * 0.035 * vnoise(uv * vec2(5.0, 9.0));
    return h;
  }
  vec3 bumpNormal(vec3 surfPos, vec3 n, float h, float depth, float faceDir) {
    vec3 sx = dFdx(surfPos), sy = dFdy(surfPos);
    vec3 r1 = cross(sy, n), r2 = cross(n, sx);
    float det = dot(sx, r1) * faceDir;
    vec2 dH = vec2(dFdx(h), dFdy(h)) * depth;
    vec3 grad = sign(det) * (dH.x * r1 + dH.y * r2);
    return normalize(abs(det) * n - grad);
  }
`;

/** Armour skin. `depth` = relief in metres; `glow` = how much the seams burn (0 for the head's inner parts). */
export function leviathanSkin(depth: number, glow = 1) {
  const m = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.45, metalness: 0.7, side: THREE.DoubleSide });
  m.customProgramCacheKey = () => `lev-skin-${glow}`;
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uDepth = { value: depth };
    sh.uniforms.uGlow = { value: glow };
    sh.uniforms.uTime = LEV_TIME;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 aUV;\nvarying vec2 vUV;\nvarying vec3 vWN;')
      .replace('#include <defaultnormal_vertex>', '#include <defaultnormal_vertex>\nvWN = normalize(mat3(modelMatrix) * objectNormal);\nvUV = aUV;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float uDepth, uGlow, uTime;
        varying vec2 vUV;
        varying vec3 vWN;
        float gH; float gRough; float gMetal; vec3 gGlow;
        ${SKIN_GLSL}`)
      .replace('#include <color_fragment>', /* glsl */ `#include <color_fragment>
        {
          float h = levH(vUV);
          gH = h;
          vec3 wn = normalize(vWN);
          float k = fract(vUV.y);
          // gunmetal, mottled and scorched, darker down in the seams
          vec3 c = mix(vec3(0.025, 0.028, 0.034), vec3(0.11, 0.12, 0.14), smoothstep(0.05, 0.6, h));
          c *= 0.7 + 0.6 * (vnoise(vUV * vec2(0.9, 0.45) + 3.0) * 0.5 + 0.5);
          // bronze along the plates' lifted edges
          float edge = smoothstep(0.78, 0.9, k) * (1.0 - smoothstep(0.9, 0.97, k));
          c = mix(c, vec3(0.5, 0.3, 0.12), edge * 0.85);
          // scratches and burns
          c *= 1.0 - 0.35 * smoothstep(0.6, 0.9, vnoise(vec2(vUV.x * 14.0, vUV.y * 1.5)));
          // pale, ribbed belly
          float belly = smoothstep(0.15, 0.75, -wn.y);
          c = mix(c, vec3(0.42, 0.4, 0.36) * (0.75 + 0.25 * sin(vUV.y * 6.2832 * 2.0)), belly * 0.7);
          if (!gl_FrontFacing) c = mix(vec3(0.12, 0.02, 0.03), vec3(0.32, 0.06, 0.05), vnoise(vUV * 4.0) * 0.5 + 0.5); // inside: flesh
          c *= mix(0.4, 1.0, smoothstep(0.0, 0.3, h));
          diffuseColor.rgb = c;
          gMetal = mix(0.45, 0.1, belly) * (1.0 - edge * 0.2) + edge * 0.35;
          gRough = gl_FrontFacing ? mix(0.78, 0.5, smoothstep(0.2, 0.9, h)) : 0.4;
          // cold light in the seams down the flanks, pulsing toward the tail
          float flank = 1.0 - smoothstep(0.2, 0.75, abs(wn.y));
          float seam = 1.0 - smoothstep(0.0, 0.06, k);
          float pulse = 0.55 + 0.45 * sin(vUV.y * 0.9 - uTime * 6.0);
          gGlow = vec3(0.3, 0.85, 1.6) * seam * flank * pulse * uGlow * (gl_FrontFacing ? 1.0 : 0.0);
        }`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = gRough;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = gMetal;')
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        normal = bumpNormal(-vViewPosition, normal, gH, uDepth, faceDirection);`)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += gGlow;');
  };
  return m;
}

/** Profile along the body (s: 0 head → 1 tail): radius multiplier. */
function bodyProfile(s: number) {
  const neck = s < 0.07 ? 0.86 + 0.14 * THREE.MathUtils.smoothstep(s, 0, 0.07) : 1;
  const swell = 1 + 0.08 * Math.exp(-(((s - 0.24) / 0.14) ** 2));
  const taper = s < 0.42 ? 1 : 1 - 0.78 * Math.pow((s - 0.42) / 0.58, 1.25);
  const end = s > 0.97 ? Math.sqrt(Math.max(0.05, (1 - s) / 0.03)) : 1;
  return neck * swell * taper * end;
}

/** One frame along the spine (for the fins and blades bolted onto it). */
export interface SpineFrame { c: THREE.Vector3; t: THREE.Vector3; n: THREE.Vector3; b: THREE.Vector3; r: number }

/**
 * The body: a plated tube re-skinned along the spine every frame (parallel-transport frames, "up"
 * kept as up as it can be), with blades down the back, two pairs of fins and a tail fluke attached
 * to the frames.
 */
export class LeviathanBody {
  readonly mesh: THREE.Group;
  private readonly tube: THREE.Mesh;
  private readonly geo: THREE.BufferGeometry;
  private readonly rings: number;
  private readonly radial = 44;
  private readonly prof: Float32Array;
  private readonly centres: THREE.Vector3[] = [];
  private readonly frames: SpineFrame[] = [];
  private readonly blades: THREE.InstancedMesh;
  private readonly fins: THREE.InstancedMesh;
  private readonly bladeAt: number[] = [];
  private readonly base: Float32Array; // body radius multiplier per ring
  private readonly rv: Float32Array; // how much of each ring is out in the world (0 = still inside a rift)
  private flap = 0;

  constructor(private R: number, segments: number) {
    this.rings = (segments - 1) * 5 + 1;
    const n = this.rings * (this.radial + 1);
    const pos = new Float32Array(n * 3);
    const uv = new Float32Array(n * 2);
    this.prof = new Float32Array(n);
    this.base = new Float32Array(this.rings);
    this.rv = new Float32Array(this.rings).fill(1);
    const NS = segments * 1.25; // armour rings along the body
    const NA = 9; // plates around
    for (let j = 0; j < this.rings; j++) {
      const s = j / (this.rings - 1);
      const base = bodyProfile(s);
      this.base[j] = base;
      const k = (s * NS) % 1;
      const ridge = 1 + 0.08 * Math.pow(k, 1.6) - 0.06 * THREE.MathUtils.smoothstep(k, 0.92, 1); // each plate lips over the next
      for (let a = 0; a <= this.radial; a++) {
        const th = (a / this.radial) * Math.PI * 2; // 0 = top
        const c = Math.cos(th), sn = Math.sin(th);
        // wider than tall, flatter underneath, a low crest along the spine
        const shape = 1 / Math.sqrt((c * 1.12) ** 2 + (sn * 0.92) ** 2) * (c < 0 ? 1 - 0.1 * c * c : 1) + 0.06 * Math.max(0, c) ** 12;
        const i = j * (this.radial + 1) + a;
        this.prof[i] = base * ridge * shape;
        uv[i * 2] = (a / this.radial) * NA;
        uv[i * 2 + 1] = s * NS;
      }
      this.centres.push(new THREE.Vector3());
      this.frames.push({ c: this.centres[j], t: new THREE.Vector3(), n: new THREE.Vector3(), b: new THREE.Vector3(), r: R * base });
    }
    const idx: number[] = [];
    const W = this.radial + 1;
    for (let j = 0; j < this.rings - 1; j++) {
      for (let a = 0; a < this.radial; a++) {
        const i0 = j * W + a, i1 = i0 + 1, i2 = i0 + W, i3 = i2 + 1;
        idx.push(i0, i2, i1, i1, i2, i3);
      }
    }
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aUV', new THREE.BufferAttribute(uv, 2));
    this.geo.setIndex(idx);
    const skin = leviathanSkin(R * 0.1);
    this.tube = new THREE.Mesh(this.geo, skin);
    this.tube.castShadow = true;
    this.tube.frustumCulled = false;

    // blades down the back: one every other armour ring from behind the head to the tail
    const plateMat = leviathanSkin(R * 0.04, 0);
    const blade = bladeGeometry();
    for (let s = 0.06; s < 0.9; s += 2 / NS) this.bladeAt.push(s);
    this.blades = new THREE.InstancedMesh(blade, plateMat, this.bladeAt.length);
    this.blades.castShadow = true;
    this.blades.frustumCulled = false;
    this.blades.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // fins: two pairs of pectorals and the two halves of the tail fluke
    this.fins = new THREE.InstancedMesh(finGeometry(), plateMat, 6);
    this.fins.castShadow = true;
    this.fins.frustumCulled = false;
    this.fins.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh = new THREE.Group();
    this.mesh.add(this.tube, this.blades, this.fins);
  }

  /** The frame at body position s (0 head → 1 tail), after `update`. */
  frameAt(s: number): SpineFrame { return this.frames[Math.min(this.rings - 1, Math.max(0, Math.round(s * (this.rings - 1))))]; }

  /**
   * Lay the body along `spine` (head first). `dt` drives the fin strokes. `vis` (per spine point,
   * 0..1) shrinks away the parts still inside a rift, so it pours out of one and into another.
   */
  update(spine: THREE.Vector3[], dt = 1 / 60, vis?: number[]) {
    const n = spine.length;
    const C = this.centres;
    for (let j = 0; j < this.rings; j++) {
      const u = (j / (this.rings - 1)) * (n - 1);
      const i = Math.min(n - 2, Math.floor(u)), f = u - i;
      this.rv[j] = vis ? vis[i] + (vis[i + 1] - vis[i]) * f : 1;
      this.frames[j].r = this.R * this.base[j] * this.rv[j];
      const p0 = spine[Math.max(0, i - 1)], p1 = spine[i], p2 = spine[i + 1], p3 = spine[Math.min(n - 1, i + 2)];
      const f2 = f * f, f3 = f2 * f;
      C[j].set(0, 0, 0)
        .addScaledVector(p0, -0.5 * f3 + f2 - 0.5 * f)
        .addScaledVector(p1, 1.5 * f3 - 2.5 * f2 + 1)
        .addScaledVector(p2, -1.5 * f3 + 2 * f2 + 0.5 * f)
        .addScaledVector(p3, 0.5 * f3 - 0.5 * f2);
    }
    const pos = this.geo.attributes.position as THREE.BufferAttribute;
    const nrm = this.geo.attributes.normal as THREE.BufferAttribute;
    const T = new THREE.Vector3(), N = new THREE.Vector3(), B = new THREE.Vector3();
    const W = this.radial + 1;
    const P = this.prof;
    for (let j = 0; j < this.rings; j++) {
      const a = C[Math.max(0, j - 1)], b = C[Math.min(this.rings - 1, j + 1)];
      T.subVectors(a, b);
      if (T.lengthSq() < 1e-8) T.set(0, 0, 1);
      T.normalize();
      // keep "up" up (a flying thing banks, it doesn't corkscrew): pull the frame back toward world up
      if (j === 0) N.set(0, 1, 0);
      else N.lerp(_UP, 0.08);
      if (Math.abs(N.dot(T)) > 0.98) N.set(1, 0, 0);
      N.addScaledVector(T, -N.dot(T)).normalize();
      B.crossVectors(T, N);
      const fr = this.frames[j];
      fr.t.copy(T); fr.n.copy(N); fr.b.copy(B);
      const cc = C[j];
      const j0 = Math.max(0, j - 1), j1 = Math.min(this.rings - 1, j + 1);
      const span = Math.max(1e-4, a.distanceTo(b));
      for (let k = 0; k <= this.radial; k++) {
        const th = (k / this.radial) * Math.PI * 2;
        const i = j * W + k;
        const r = this.R * P[i] * this.rv[j];
        const c = Math.cos(th), sn = Math.sin(th);
        const rx = N.x * c + B.x * sn, ry = N.y * c + B.y * sn, rz = N.z * c + B.z * sn;
        pos.setXYZ(i, cc.x + rx * r, cc.y + ry * r, cc.z + rz * r);
        const slope = (this.R * (P[j0 * W + k] - P[j1 * W + k])) / span;
        const nx = rx - T.x * slope, ny = ry - T.y * slope, nz = rz - T.z * slope;
        const il = 1 / Math.hypot(nx, ny, nz);
        nrm.setXYZ(i, nx * il, ny * il, nz * il);
      }
    }
    pos.needsUpdate = true;
    nrm.needsUpdate = true;

    // blades: standing up off the spine, raked back
    const m = _m, q = _q, s3 = _s;
    this.bladeAt.forEach((s, k) => {
      const fr = this.frameAt(s);
      const size = Math.max(1e-3, fr.r * (0.55 + 0.25 * Math.sin(s * 40)));
      basisTo(q, fr.b, fr.n, fr.t.clone().negate()); // x = side, y = up off the back, z = toward the tail
      _p.copy(fr.c).addScaledVector(fr.n, fr.r * 0.82);
      m.compose(_p, q, s3.set(size, size, size));
      this.blades.setMatrixAt(k, m);
    });
    this.blades.instanceMatrix.needsUpdate = true;

    // fins: rowing slowly; the fluke beats up and down
    this.flap += dt;
    const fins: [number, number, number, number][] = [[0.13, 1, 2.1, 0], [0.13, -1, 2.1, 0], [0.3, 1, 1.5, 0.9], [0.3, -1, 1.5, 0.9]];
    fins.forEach(([s, side, size, ph], k) => {
      const fr = this.frameAt(s);
      const beat = Math.sin(this.flap * 2.2 + ph) * 0.35;
      // out to the side, swept back, beating up and down
      const out = fr.b.clone().multiplyScalar(side);
      const up = fr.n.clone().multiplyScalar(Math.cos(beat)).addScaledVector(out, -Math.sin(beat) * side * side);
      const outB = out.clone().multiplyScalar(Math.cos(beat)).addScaledVector(fr.n, Math.sin(beat));
      basisTo(q, outB, up, fr.t.clone().negate());
      _p.copy(fr.c).addScaledVector(out, fr.r * 0.78).addScaledVector(fr.n, -fr.r * 0.2);
      const v = Math.max(1e-3, fr.r / (this.R * this.base[Math.round(s * (this.rings - 1))]));
      m.compose(_p, q, s3.set(this.R * size * v, this.R * size * 0.2 * v, this.R * size * v));
      this.fins.setMatrixAt(k, m);
    });
    {
      const fr = this.frameAt(0.985);
      const beat = Math.sin(this.flap * 2.6) * 0.3;
      for (const side of [1, -1]) {
        const k = side > 0 ? 4 : 5;
        const out = fr.b.clone().multiplyScalar(side);
        const outB = out.clone().multiplyScalar(Math.cos(beat)).addScaledVector(fr.n, Math.sin(beat));
        const up = fr.n.clone().multiplyScalar(Math.cos(beat)).addScaledVector(out, -Math.sin(beat));
        basisTo(q, outB, up, fr.t.clone().negate());
        const v = Math.max(1e-3, this.rv[Math.round(0.985 * (this.rings - 1))]);
        m.compose(fr.c, q, s3.set(this.R * 2.3 * v, this.R * 0.25 * v, this.R * 1.9 * v));
        this.fins.setMatrixAt(k, m);
      }
    }
    this.fins.instanceMatrix.needsUpdate = true;
  }
}

const _UP = new THREE.Vector3(0, 1, 0);
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3();
const _bm = new THREE.Matrix4();
/** Quaternion for a frame whose local x, y, z map to the given (roughly orthogonal) world axes. */
function basisTo(q: THREE.Quaternion, x: THREE.Vector3, y: THREE.Vector3, z: THREE.Vector3) {
  const zz = z.clone().normalize();
  const xx = y.clone().cross(zz).normalize();
  if (x.dot(xx) < 0) xx.negate();
  const yy = zz.clone().cross(xx).normalize();
  _bm.makeBasis(xx, yy, zz);
  if (_bm.determinant() < 0) { xx.negate(); _bm.makeBasis(xx, yy, zz); }
  return q.setFromRotationMatrix(_bm);
}

/** A dorsal blade: a curved, raked-back plate, base at the origin, standing up +y, trailing edge +z. */
function bladeGeometry() {
  const shape = new THREE.Shape();
  shape.moveTo(-0.55, 0);
  shape.quadraticCurveTo(-0.2, 0.55, 0.65, 1.05); // leading edge sweeps up and back to the tip
  shape.quadraticCurveTo(0.45, 0.45, 0.6, 0); // trailing edge curls back down
  shape.lineTo(-0.55, 0);
  const g = new THREE.ExtrudeGeometry(shape, { depth: 0.08, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.03, bevelSegments: 1, steps: 1, curveSegments: 8 });
  g.translate(0, 0, -0.04);
  // the shape was drawn in x/y with x toward the tail: turn it so the tail is +z and the blade is thin in x
  g.rotateY(-Math.PI / 2);
  withUV(g, 2.5);
  return g;
}

/** A fin: a swept wing-like plate along +x (out), thin in y, trailing back toward +z. */
function finGeometry() {
  const shape = new THREE.Shape();
  shape.moveTo(0, -0.35);
  shape.quadraticCurveTo(0.55, -0.2, 1.0, 0.55); // leading edge out to the tip, swept back
  shape.lineTo(0.88, 0.7);
  shape.quadraticCurveTo(0.45, 0.35, 0.05, 0.45); // ragged trailing edge back to the root
  shape.lineTo(0, -0.35);
  const g = new THREE.ExtrudeGeometry(shape, { depth: 0.25, bevelEnabled: true, bevelThickness: 0.08, bevelSize: 0.06, bevelSegments: 1, steps: 1, curveSegments: 8 });
  g.translate(0, 0, -0.125);
  g.rotateX(Math.PI / 2); // drawn in x/y: y (back) becomes z, thickness goes to y
  withUV(g, 3);
  return g;
}

/** A plain plate coordinate for small parts (so the skin shader has something to work with). */
function withUV(g: THREE.BufferGeometry, k: number) {
  const p = g.attributes.position as THREE.BufferAttribute;
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) { uv[i * 2] = (p.getX(i) + p.getY(i)) * k; uv[i * 2 + 1] = (p.getZ(i) + p.getY(i) * 0.5) * k + 0.5; }
  g.setAttribute('aUV', new THREE.BufferAttribute(uv, 2));
  g.computeVertexNormals();
}

export interface LeviathanHead {
  group: THREE.Group;
  /** 0 shut .. 1 roaring. */
  setOpen(k: number): void;
  /** The glow inside the mouth and the eyes (recoloured green when it's in hooking range). */
  glow: THREE.MeshStandardMaterial;
  eyes: THREE.MeshStandardMaterial;
}

/** Deform a unit sphere into a skull piece and give it a plate coordinate. */
function skullPiece(R: number, len: number, wid: number, hgt: number, top: boolean, crest: number) {
  const g = new THREE.SphereGeometry(1, 48, 28);
  const p = g.attributes.position as THREE.BufferAttribute;
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    // flat where the jaws meet
    if (top) y = Math.max(y, -0.12); else y = Math.min(y, 0.1);
    const fwd = Math.max(0, z); // narrower and lower toward the snout
    const w = wid * (1 - 0.38 * fwd * fwd), hh = hgt * (1 - 0.3 * fwd);
    // armour rings round the skull, a raised crest down the middle, brow ridges
    const ring = (((z + 1) * 3.2) % 1);
    const bump = 1 + 0.05 * Math.pow(ring, 2) + (top ? crest * Math.exp(-((x / 0.18) ** 2)) * Math.max(0, y) : 0)
      + (top ? 0.08 * Math.exp(-(((Math.abs(x) - 0.55) / 0.18) ** 2) - (((z - 0.15) / 0.3) ** 2)) * Math.max(0, y) : 0);
    p.setXYZ(i, x * R * w * bump, y * R * hh * bump, z * R * len);
    uv[i * 2] = (Math.atan2(x, y) / (Math.PI * 2)) * 6;
    uv[i * 2 + 1] = (z + 1) * 3.2;
  }
  g.setAttribute('aUV', new THREE.BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}

/** The head: armoured skull with crest and tusks, rows of eyes, and a jaw that drops open. Faces +z. */
export function buildLeviathanHead(R: number): LeviathanHead {
  const group = new THREE.Group();
  const skin = leviathanSkin(R * 0.08, 0.6);
  const glow = new THREE.MeshStandardMaterial({ color: '#05080c', emissive: '#55d8ff', emissiveIntensity: 1.2, roughness: 0.5, side: THREE.DoubleSide });
  const eyes = new THREE.MeshStandardMaterial({ color: '#000', emissive: '#9ff4ff', emissiveIntensity: 4 });
  const toothMat = new THREE.MeshStandardMaterial({ color: '#d8d2c2', roughness: 0.35, metalness: 0.2 });

  // the skull: long, broad and low, its back over the neck
  const skull = new THREE.Mesh(skullPiece(R, 1.55, 1.12, 0.82, true, 0.32), skin);
  skull.position.set(0, R * 0.12, R * 0.55);
  skull.castShadow = true;
  group.add(skull);
  // a battering crest over the snout
  {
    const g = new THREE.ConeGeometry(R * 0.32, R * 1.4, 6, 1);
    g.rotateX(Math.PI / 2 + 0.25);
    g.scale(0.55, 1, 1);
    withUV(g, 2);
    const crest = new THREE.Mesh(g, skin);
    crest.position.set(0, R * 0.62, R * 1.55);
    crest.castShadow = true;
    group.add(crest);
  }
  // tusks: curving forward and down from the corners of the jaw
  for (const side of [-1, 1]) {
    const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(side * R * 0.25, -R * 0.15, R * 0.8), new THREE.Vector3(side * R * 0.1, -R * 0.7, R * 1.25));
    const g = new THREE.TubeGeometry(curve, 10, R * 0.11, 8, false);
    const p = g.attributes.position as THREE.BufferAttribute;
    const n = p.count;
    for (let i = 0; i < n; i++) {
      // taper to a point
      const t = Math.floor(i / 9) / 10;
      const c = curve.getPoint(Math.min(1, t));
      p.setXYZ(i, c.x + (p.getX(i) - c.x) * (1 - t * 0.85), c.y + (p.getY(i) - c.y) * (1 - t * 0.85), c.z + (p.getZ(i) - c.z) * (1 - t * 0.85));
    }
    g.computeVertexNormals();
    const tusk = new THREE.Mesh(g, toothMat);
    tusk.position.set(side * R * 0.95, -R * 0.15, R * 0.35);
    group.add(tusk);
  }
  // eyes: three pairs, small and cold, along each side of the skull
  {
    const eg = new THREE.SphereGeometry(R * 0.075, 10, 8);
    for (const side of [-1, 1]) for (let k = 0; k < 3; k++) {
      const e = new THREE.Mesh(eg, eyes);
      e.position.set(side * R * (0.92 - k * 0.1), R * (0.42 - k * 0.04), R * (1.05 - k * 0.32));
      e.scale.setScalar(1 - k * 0.2);
      group.add(e);
    }
  }
  // upper teeth along the skull's rim
  const toothGeo = new THREE.ConeGeometry(R * 0.06, R * 0.3, 5);
  toothGeo.translate(0, -R * 0.15, 0); // base at the origin, pointing down
  const upper = new THREE.InstancedMesh(toothGeo, toothMat, 26);
  {
    const m = new THREE.Matrix4();
    for (let k = 0; k < 26; k++) {
      const u = k / 25;
      const a = (u - 0.5) * Math.PI * 0.95; // round the front of the snout
      const x = Math.sin(a) * R * 0.95, z = R * 0.55 + Math.cos(a) * R * 1.55 * 0.95;
      const s = 0.7 + 0.5 * Math.cos(a * 2) * Math.cos(a * 2);
      m.compose(new THREE.Vector3(x, R * 0.02, z), new THREE.Quaternion(), new THREE.Vector3(s, s, s));
      upper.setMatrixAt(k, m);
    }
  }
  group.add(upper);
  // the jaw, hinged at the back, with its own teeth, the mouth glowing inside
  const hinge = new THREE.Group();
  hinge.position.set(0, -R * 0.05, -R * 0.3);
  group.add(hinge);
  {
    const jaw = new THREE.Mesh(skullPiece(R, 1.45, 1.0, 0.55, false, 0), skin);
    jaw.position.set(0, -R * 0.02, R * 0.85);
    jaw.castShadow = true;
    hinge.add(jaw);
    const lower = new THREE.InstancedMesh(toothGeo, toothMat, 22);
    const m = new THREE.Matrix4();
    const flip = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI);
    for (let k = 0; k < 22; k++) {
      const u = k / 21;
      const a = (u - 0.5) * Math.PI * 0.9;
      const x = Math.sin(a) * R * 0.85, z = R * 0.85 + Math.cos(a) * R * 1.45 * 0.92;
      const s = 0.6 + 0.5 * Math.cos(a * 2) * Math.cos(a * 2);
      m.compose(new THREE.Vector3(x, R * 0.04, z), flip, new THREE.Vector3(s, s, s));
      lower.setMatrixAt(k, m);
    }
    hinge.add(lower);
    // the inside of the mouth: a glowing gullet
    const gullet = new THREE.Mesh(new THREE.SphereGeometry(R * 0.7, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), glow);
    gullet.rotation.x = Math.PI;
    gullet.scale.set(1.1, 0.5, 1.9);
    gullet.position.set(0, R * 0.05, R * 0.9);
    hinge.add(gullet);
  }
  const roof = new THREE.Mesh(new THREE.CircleGeometry(R * 0.85, 24), glow);
  roof.rotation.x = Math.PI / 2;
  roof.scale.set(1.05, 1.7, 1);
  roof.position.set(0, -R * 0.0, R * 0.6);
  group.add(roof);
  return {
    group, glow, eyes,
    setOpen(k: number) {
      hinge.rotation.x = 0.04 + Math.max(0, Math.min(1, k)) * 0.62;
      glow.emissiveIntensity = 0.8 + k * 2.4;
    },
  };
}
