import * as THREE from 'three';
import { GLSL_NOISE } from './terrain';

/**
 * Sandworm model, shared by the hunting worm, the colossus on the horizon, the worm the Fremen ride
 * and the one the Water of Life lets you ride.
 *
 * Every part carries a stable surface coordinate `aUV` (x = around, in armour plates; y = along, in
 * armour rings), so the procedural skin stays glued to the worm as it bends instead of swimming:
 * overlapping ring plates with deep seams, cracks and wrinkles, a paler belly, sand caked along the
 * top and packed into the seams, and raw wet flesh inside the mouth.
 */

const SKIN_GLSL = /* glsl */ `
  ${GLSL_NOISE}
  // relief of the armour (0 = deep seam, ~1 = plate crest), in plate/ring units
  float wormH(vec2 uv, float plates) {
    float k = fract(uv.y);
    float ring = floor(uv.y);
    // each ring swells out of the seam, crests, and rolls over into the next one
    float plate = smoothstep(0.0, 0.3, k) * (1.0 - smoothstep(0.76, 1.0, k));
    plate = pow(plate, 0.6) * (0.8 + 0.2 * k);
    float a = uv.x + hash12(vec2(ring, 3.7)) * plates;
    float fa = fract(a);
    float seamA = smoothstep(0.0, 0.1, fa) * (1.0 - smoothstep(0.9, 1.0, fa));
    float h = plate * mix(0.62, 1.0, seamA);
    // domed, weathered plates and long wrinkles
    h += 0.15 * vnoise(vec2(floor(a) * 7.1, ring * 3.3)) * plate;
    h += 0.06 * vnoise(vec2(uv.x * 3.0, uv.y * 5.0));
    // pitted, leathery surface, faded out with distance so it never shimmers
    float detail = 1.0 - smoothstep(0.02, 0.07, fwidth(uv.y));
    h += detail * 0.05 * fbm(vec2(uv.x * 7.0, uv.y * 3.5));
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

/** Worm skin. `plates` = armour plates around the circumference; `depth` = relief in metres. */
export function wormSkin(plates: number, depth: number) {
  const m = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.85, metalness: 0.02, side: THREE.DoubleSide });
  m.customProgramCacheKey = () => 'worm-skin';
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uPlates = { value: plates };
    sh.uniforms.uDepth = { value: depth };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 aUV;\nvarying vec2 vUV;\nvarying vec3 vWN;')
      .replace('#include <defaultnormal_vertex>', '#include <defaultnormal_vertex>\nvWN = normalize(mat3(modelMatrix) * objectNormal);\nvUV = aUV;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float uPlates, uDepth;
        varying vec2 vUV;
        varying vec3 vWN;
        float gH; float gRough;
        ${SKIN_GLSL}`)
      .replace('#include <color_fragment>', /* glsl */ `#include <color_fragment>
        {
          float h = wormH(vUV, uPlates);
          gH = h;
          vec3 wn = normalize(vWN);
          // weathered grey-brown armour, darker in the seams, mottled
          vec3 c = mix(vec3(0.04, 0.03, 0.022), vec3(0.2, 0.15, 0.11), smoothstep(0.05, 0.7, h));
          c = mix(c, vec3(0.3, 0.24, 0.18), smoothstep(0.8, 1.1, h) * 0.7);
          c *= 0.75 + 0.5 * (vnoise(vUV * vec2(1.3, 0.7) + 11.0) * 0.5 + 0.5);
          // paler, softer belly
          c = mix(c, vec3(0.3, 0.23, 0.17), smoothstep(0.2, 0.8, -wn.y) * 0.5);
          // sand caked in patches along the top and packed into the seams
          float patchy = smoothstep(-0.1, 0.6, vnoise(vUV * vec2(1.6, 0.8) + 4.0));
          float top = smoothstep(0.35, 0.95, wn.y) * patchy;
          float seam = (1.0 - smoothstep(0.08, 0.3, h)) * smoothstep(-0.2, 0.6, wn.y);
          c = mix(c, vec3(0.6, 0.42, 0.25), clamp(top * 0.6 + seam * 0.45, 0.0, 0.8));
          // inside the mouth: raw, veined flesh
          if (!gl_FrontFacing) {
            float vein = smoothstep(0.75, 0.98, 1.0 - abs(vnoise(vUV * vec2(3.0, 6.0))));
            c = mix(vec3(0.22, 0.03, 0.02), vec3(0.48, 0.12, 0.06), vnoise(vUV * 4.0) * 0.5 + 0.5);
            c = mix(c, vec3(0.2, 0.02, 0.03), vein * 0.6);
          }
          c *= mix(0.45, 1.0, smoothstep(0.0, 0.35, h)); // occlusion down in the seams
          diffuseColor.rgb = c;
          gRough = gl_FrontFacing ? mix(0.55, 0.92, smoothstep(0.1, 0.6, h)) : 0.32;
        }`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = gRough;')
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        normal = bumpNormal(-vViewPosition, normal, gH, uDepth, faceDirection);`);
  };
  return m;
}

/** A tube re-skinned along the spine every frame (parallel-transport frames). */
export class WormBody {
  readonly mesh: THREE.Mesh;
  private readonly geo: THREE.BufferGeometry;
  private readonly rings: number;
  private readonly radial = 64;
  private readonly prof: Float32Array; // radius multiplier per vertex
  private readonly centres: THREE.Vector3[] = [];

  constructor(private R: number, segments: number) {
    this.rings = (segments - 1) * 6 + 1;
    const n = this.rings * (this.radial + 1);
    const pos = new Float32Array(n * 3);
    const uv = new Float32Array(n * 2);
    this.prof = new Float32Array(n);
    const NS = segments * 1.15; // armour rings along the body
    const NA = 10; // plates around
    for (let j = 0; j < this.rings; j++) {
      const s = j / (this.rings - 1);
      // a long, slow taper and a rounded tail
      const taper = (1 - 0.46 * Math.pow(s, 1.3)) * (s > 0.93 ? Math.sqrt(Math.max(0.02, (1 - s) / 0.07)) : 1);
      const k = (s * NS) % 1;
      const ridge = 1 + 0.1 * (1 - k) ** 2.4 - 0.05 * THREE.MathUtils.smoothstep(k, 0.86, 1);
      for (let a = 0; a <= this.radial; a++) {
        const th = (a / this.radial) * Math.PI * 2;
        const fa = ((th / (Math.PI * 2)) * NA + Math.floor(s * NS) * 0.37) % 1;
        const plates = 1 + 0.025 * Math.sin(Math.PI * fa) - 0.02 * (fa < 0.05 || fa > 0.95 ? 1 : 0);
        const belly = 1 - 0.06 * Math.max(0, Math.sin(th)) ** 2; // flatter underneath
        const i = j * (this.radial + 1) + a;
        this.prof[i] = taper * ridge * plates * belly;
        uv[i * 2] = (a / this.radial) * NA;
        uv[i * 2 + 1] = s * NS;
      }
      this.centres.push(new THREE.Vector3());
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
    this.mesh = new THREE.Mesh(this.geo, wormSkin(NA, R * 0.13));
    this.mesh.castShadow = true;
    this.mesh.frustumCulled = false;
  }

  update(spine: THREE.Vector3[]) {
    const n = spine.length;
    const C = this.centres;
    for (let j = 0; j < this.rings; j++) {
      const u = (j / (this.rings - 1)) * (n - 1);
      const i = Math.min(n - 2, Math.floor(u)), f = u - i;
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
      if (j === 0) {
        N.set(0, 1, 0);
        if (Math.abs(T.y) > 0.95) N.set(1, 0, 0);
      }
      N.addScaledVector(T, -N.dot(T)).normalize();
      B.crossVectors(T, N);
      const cc = C[j];
      // normals straight from the shape (cheaper than recomputing them from triangles every frame):
      // the radial direction, tilted by how fast the radius changes along the body (the ring ridges)
      const j0 = Math.max(0, j - 1), j1 = Math.min(this.rings - 1, j + 1);
      const span = Math.max(1e-4, a.distanceTo(b));
      for (let k = 0; k <= this.radial; k++) {
        const th = (k / this.radial) * Math.PI * 2;
        const i = j * W + k;
        const r = this.R * P[i];
        const c = Math.cos(th), sn = Math.sin(th);
        const rx = N.x * c + B.x * sn, ry = N.y * c + B.y * sn, rz = N.z * c + B.z * sn;
        pos.setXYZ(i, cc.x + rx * r, cc.y + ry * r, cc.z + rz * r);
        const slope = (this.R * (P[j0 * W + k] - P[j1 * W + k])) / span; // radius change per metre toward the head
        const nx = rx - T.x * slope, ny = ry - T.y * slope, nz = rz - T.z * slope;
        const il = 1 / Math.hypot(nx, ny, nz);
        nrm.setXYZ(i, nx * il, ny * il, nz * il);
      }
    }
    pos.needsUpdate = true;
    nrm.needsUpdate = true;
  }
}

export interface WormHead { group: THREE.Group; petals: THREE.Group[]; throat: THREE.MeshStandardMaterial }

/** Crystalline teeth, faintly lit from inside. */
const toothMat = () => new THREE.MeshPhysicalMaterial({ color: '#efe4cf', roughness: 0.18, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.1, emissive: '#ffb070', emissiveIntensity: 0.12, sheen: 0.4 });

/** The maw: fleshy lips, three plated lobes that bloom open, rings of crystal teeth down a glowing throat. */
export function buildHead(R: number): WormHead {
  const group = new THREE.Group();
  const skin = wormSkin(3, R * 0.1);
  const teethMat = toothMat();

  // lips: a thick, ridged ring of flesh
  {
    const g = new THREE.TorusGeometry(R * 1.0, R * 0.2, 18, 72);
    const p = g.attributes.position as THREE.BufferAttribute;
    const uvA = new Float32Array(p.count * 2);
    const uv = g.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      const ang = Math.atan2(y, x);
      const k = 1 + 0.08 * Math.sin(ang * 21) + 0.04 * Math.sin(ang * 7 + 1);
      const r = Math.hypot(x, y);
      const cx = Math.cos(ang) * R, cy = Math.sin(ang) * R;
      p.setXYZ(i, cx + (x - cx) * k, cy + (y - cy) * k, z * k + (r > R ? 0 : -R * 0.05));
      uvA[i * 2] = uv.getX(i) * 18;
      uvA[i * 2 + 1] = uv.getY(i) * 2;
    }
    g.setAttribute('aUV', new THREE.BufferAttribute(uvA, 2));
    g.computeVertexNormals();
    const lip = new THREE.Mesh(g, skin);
    lip.castShadow = true;
    group.add(lip);
  }

  // three lobes: curved shells, armoured outside and fleshy inside, that bloom outward
  const petals: THREE.Group[] = [];
  const L = R * 2.0;
  const NU = 30, NV = 28;
  const lobe = new THREE.BufferGeometry();
  {
    const pos: number[] = [], uv: number[] = [], idx: number[] = [];
    for (let v = 0; v <= NV; v++) {
      const t = v / NV;
      const span = (Math.PI / 3) * 0.99 * (1 - 0.6 * t * t);
      const rr = R * (1 + 0.22 * t - 0.62 * t * t); // swells, then curls in to a point
      for (let u = 0; u <= NU; u++) {
        const fu = u / NU;
        const a = Math.PI / 2 + (fu - 0.5) * 2 * span;
        const plates = 1 + 0.06 * Math.abs(Math.sin(fu * Math.PI * 3)) * (1 - t * 0.6) + 0.035 * Math.sin(t * 34);
        pos.push(Math.cos(a) * rr * plates, Math.sin(a) * rr * plates, t * L);
        uv.push(fu * 3, t * 6);
      }
    }
    for (let v = 0; v < NV; v++) for (let u = 0; u < NU; u++) {
      const i0 = v * (NU + 1) + u, i1 = i0 + 1, i2 = i0 + NU + 1, i3 = i2 + 1;
      idx.push(i0, i1, i2, i1, i3, i2);
    }
    lobe.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    lobe.setAttribute('aUV', new THREE.Float32BufferAttribute(uv, 2));
    lobe.setIndex(idx);
    lobe.computeVertexNormals();
  }
  // long, slightly curved baleen teeth
  const toothGeo = new THREE.ConeGeometry(R * 0.034, R * 0.36, 6, 3);
  {
    const p = toothGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) { const y = p.getY(i) / (R * 0.36) + 0.5; p.setZ(i, p.getZ(i) + y * y * R * 0.05); }
    toothGeo.computeVertexNormals();
  }
  toothGeo.translate(0, R * 0.18, 0); // base at the root, not the middle (or half of every tooth pokes out the back)
  toothGeo.rotateX(-Math.PI / 2); // points along -z
  const m = new THREE.Matrix4(), q = new THREE.Quaternion();
  for (let k = 0; k < 3; k++) {
    const hinge = new THREE.Group();
    hinge.rotation.z = (k / 3) * Math.PI * 2;
    const inner = new THREE.Group();
    inner.position.y = R;
    const shell = new THREE.Mesh(lobe, skin);
    shell.position.y = -R;
    shell.castShadow = true;
    inner.add(shell);
    const rows = 11, per = 15;
    const teeth = new THREE.InstancedMesh(toothGeo, teethMat, rows * per);
    let n = 0;
    for (let r = 0; r < rows; r++) {
      const t = 0.08 + (r / rows) * 0.84;
      const span = (Math.PI / 3) * 0.9 * (1 - 0.6 * t * t);
      const rr = R * (1 + 0.22 * t - 0.62 * t * t) * 0.96;
      for (let c = 0; c < per; c++) {
        const a = Math.PI / 2 + (c / (per - 1) - 0.5) * 2 * span;
        const p = new THREE.Vector3(Math.cos(a) * rr, Math.sin(a) * rr - R, t * L);
        q.setFromUnitVectors(new THREE.Vector3(0, 0, -1), new THREE.Vector3(-Math.cos(a), -Math.sin(a), -0.75).normalize());
        const s = (0.55 + 0.6 * Math.random()) * (1.15 - t * 0.6);
        m.compose(p, q, new THREE.Vector3(s, s, s));
        teeth.setMatrixAt(n++, m);
      }
    }
    inner.add(teeth);
    hinge.add(inner);
    group.add(hinge);
    petals.push(inner);
  }

  // the throat: rings of teeth receding into a glowing gullet (kept short: the body bends behind the head)
  const RINGS = 7, PER = 40;
  const throatTeeth = new THREE.InstancedMesh(toothGeo, teethMat, RINGS * PER);
  {
    let n = 0;
    for (let ring = 0; ring < RINGS; ring++) {
      const depth = ring / RINGS;
      const rr = R * (0.9 - depth * 0.38);
      const z = -depth * R * 1.15;
      for (let k = 0; k < PER; k++) {
        const a = (k / PER) * Math.PI * 2 + ring * 0.13;
        const p = new THREE.Vector3(Math.cos(a) * rr, Math.sin(a) * rr, z);
        q.setFromUnitVectors(new THREE.Vector3(0, 0, -1), new THREE.Vector3(-Math.cos(a), -Math.sin(a), -1.2).normalize());
        const s = (0.85 - depth * 0.4) * (0.7 + 0.4 * Math.random());
        m.compose(p, q, new THREE.Vector3(s, s, s));
        throatTeeth.setMatrixAt(n++, m);
      }
    }
  }
  group.add(throatTeeth);
  const throat = new THREE.MeshStandardMaterial({ color: '#1c0604', emissive: '#ff6a1a', emissiveIntensity: 0.6, roughness: 0.4, side: THREE.BackSide });
  throat.onBeforeCompile = (sh) => {
    // dark flesh at the lips, spice-orange light deep down, ridged rings all the way
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying float vDepth;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvDepth = uv.y;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vDepth;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        float ringz = 0.6 + 0.4 * sin(vDepth * 90.0);
        totalEmissiveRadiance *= pow(1.0 - vDepth, 2.2) * ringz * 1.6;
        diffuseColor.rgb *= 0.6 + 0.4 * ringz;`);
  };
  const gullet = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.96, R * 0.35, R * 1.7, 40, 16, true), throat);
  gullet.rotation.x = Math.PI / 2; // uv.y = 1 at the lips, 0 deep down
  gullet.position.z = -R * 0.85;
  // the dark beyond, so you never see out through the back of the throat
  const deep = new THREE.Mesh(new THREE.CircleGeometry(R * 0.36, 24), new THREE.MeshBasicMaterial({ color: '#120302' }));
  deep.position.z = -R * 1.69;
  group.add(deep);
  group.add(gullet);
  return { group, petals, throat };
}
