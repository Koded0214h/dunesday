import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export type CarType = 'apex' | 'raptor' | 'viper' | 'mammoth';

export interface Livery {
  paint: string; // main body colour
  accent: string; // fenders, stripes, wing
  trim: string; // rims, cage
  glow: string; // exhaust flame / light colour
  number: number;
  emblem: string; // see drawEmblem
  matte?: boolean;
  metallic?: number;
}

export interface CarModel {
  root: THREE.Group; // positioned/oriented by physics
  body: THREE.Group; // tilts for roll/pitch juice
  wheels: THREE.Object3D[]; // spin around local X; userData.r = radius
  steer: THREE.Object3D[]; // front pivots, rotate around Y
  flame: THREE.Group; // boost exhaust
  tank: THREE.Mesh; // glowing spice canister
  seat: THREE.Object3D; // driver attaches here
  steeringWheel: THREE.Object3D;
  /** [lateral (+right), longitudinal (+forward)] wheel contact points for the physics. */
  wheelOffsets: [number, number][];
  type: CarType;
  accessories: THREE.Group; // hero-specific bits mounted on the car
}

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------

interface Sec { z: number; w: number; y0: number; y1: number; n?: number; tw?: number }

/**
 * Smooth body shell lofted through superellipse cross-sections.
 * w = half width, y0/y1 = bottom/top, n = squareness (2 round … 8 boxy), tw = width at the top.
 */
export function loft(secs: Sec[], rings = 40, radial = 32) {
  const A = new THREE.CatmullRomCurve3(secs.map((s) => new THREE.Vector3(s.z, s.w, s.y0)));
  const B = new THREE.CatmullRomCurve3(secs.map((s) => new THREE.Vector3(s.y1, s.n ?? 4, s.tw ?? 1)));
  const pos: number[] = [];
  const idx: number[] = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3();
  for (let r = 0; r <= rings; r++) {
    const t = r / rings;
    A.getPoint(t, a); B.getPoint(t, b);
    const z = a.x, w = Math.max(0.001, a.y), y0 = a.z, y1 = b.x, n = Math.max(1.5, b.y), tw = b.z;
    const mid = (y0 + y1) / 2, hh = (y1 - y0) / 2;
    const ex = 2 / n;
    for (let k = 0; k < radial; k++) {
      const th = (k / radial) * Math.PI * 2;
      const c = Math.cos(th), s = Math.sin(th);
      const yy = Math.sign(s) * Math.abs(s) ** ex;
      let x = Math.sign(c) * Math.abs(c) ** ex * w;
      if (yy > 0) x *= 1 + (tw - 1) * yy;
      pos.push(x, mid + yy * hh, z);
    }
  }
  for (let r = 0; r < rings; r++) {
    for (let k = 0; k < radial; k++) {
      const k2 = (k + 1) % radial;
      const i0 = r * radial + k, i1 = r * radial + k2, i2 = (r + 1) * radial + k, i3 = (r + 1) * radial + k2;
      idx.push(i0, i1, i2, i1, i3, i2);
    }
  }
  // end caps
  for (const [r, flip] of [[0, true], [rings, false]] as const) {
    const c = pos.length / 3;
    let cx = 0, cy = 0, cz = 0;
    for (let k = 0; k < radial; k++) { cx += pos[(r * radial + k) * 3]; cy += pos[(r * radial + k) * 3 + 1]; cz += pos[(r * radial + k) * 3 + 2]; }
    pos.push(cx / radial, cy / radial, cz / radial);
    for (let k = 0; k < radial; k++) {
      const i0 = r * radial + k, i1 = r * radial + ((k + 1) % radial);
      if (flip) idx.push(c, i1, i0); else idx.push(c, i0, i1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Cylinder spanning two points. */
export function tubeGeo(a: THREE.Vector3, b: THREE.Vector3, r: number, seg = 8) {
  const len = a.distanceTo(b);
  const g = new THREE.CylinderGeometry(r, r, len, seg, 1);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  g.applyQuaternion(q);
  const m = a.clone().add(b).multiplyScalar(0.5);
  g.translate(m.x, m.y, m.z);
  return g;
}

/** Bent tube through points (roll cages, headers, bumpers). */
export function bentTube(pts: THREE.Vector3[], r: number, segs = 24, closed = false) {
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, closed, 'catmullrom', 0.2), segs, r, 8, closed);
}

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const box = (w: number, h: number, d: number, x = 0, y = 0, z = 0) => { const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); return g; };
const cyl = (rt: number, rb: number, h: number, seg: number, x = 0, y = 0, z = 0, rx = 0, rz = 0) => {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg);
  if (rx) g.rotateX(rx);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  return g;
};
const mirrorX = (g: THREE.BufferGeometry) => {
  const m = g.clone();
  m.scale(-1, 1, 1);
  // flip winding back so normals stay outward
  const idx = m.index;
  if (idx) for (let i = 0; i < idx.count; i += 3) { const a = idx.getX(i + 1); idx.setX(i + 1, idx.getX(i + 2)); idx.setX(i + 2, a); }
  else {
    const p = m.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i += 3) {
      for (const attr of Object.values(m.attributes) as THREE.BufferAttribute[]) {
        const s = attr.itemSize;
        for (let c = 0; c < s; c++) { const t = attr.array[(i + 1) * s + c]; attr.array[(i + 1) * s + c] = attr.array[(i + 2) * s + c]; attr.array[(i + 2) * s + c] = t; }
      }
    }
  }
  m.computeVertexNormals();
  return m;
};
const both = (g: THREE.BufferGeometry) => [g, mirrorX(g)];

/** Merge geometries that may be indexed or not, with or without uvs. */
export function merge(geos: THREE.BufferGeometry[]) {
  const clean = geos.map((g) => {
    let x = g.index ? g.toNonIndexed() : g.clone();
    for (const k of Object.keys(x.attributes)) if (k !== 'position' && k !== 'normal') x.deleteAttribute(k);
    if (!x.attributes.normal) x.computeVertexNormals();
    return x;
  });
  return mergeGeometries(clean)!;
}

// ---------------------------------------------------------------------------
// Materials
// ---------------------------------------------------------------------------

const cache = new Map<string, THREE.Material>();
function m<T extends THREE.Material>(key: string, make: () => T): T {
  let x = cache.get(key) as T | undefined;
  if (!x) { x = make(); cache.set(key, x); }
  return x;
}
/** Car paint: coloured base coat (mostly diffuse, a little metal flake) under a glossy clear coat. */
export const carPaint = (color: string, matte = false, metal = 0.55) => m(`paint${color}${matte}${metal}`, () => new THREE.MeshPhysicalMaterial({
  color, metalness: matte ? 0.05 : metal * 0.45, roughness: matte ? 0.6 : 0.38, clearcoat: matte ? 0.2 : 1, clearcoatRoughness: matte ? 0.6 : 0.05,
}));
export const rubber = () => m('rubber', () => new THREE.MeshStandardMaterial({ color: '#17151a', roughness: 0.92, metalness: 0 }));
export const darkTrim = () => m('dark', () => new THREE.MeshStandardMaterial({ color: '#1d1e22', roughness: 0.55, metalness: 0.4 }));
export const carbon = () => m('carbon', () => new THREE.MeshPhysicalMaterial({ color: '#141518', roughness: 0.35, metalness: 0.3, clearcoat: 1, clearcoatRoughness: 0.1 }));
export const chrome = () => m('chrome', () => new THREE.MeshStandardMaterial({ color: '#e8e8ec', roughness: 0.12, metalness: 1 }));
export const steel = () => m('steel', () => new THREE.MeshStandardMaterial({ color: '#8d9096', roughness: 0.38, metalness: 0.9 }));
export const glass = () => m('glass', () => new THREE.MeshPhysicalMaterial({ color: '#1a2630', roughness: 0.04, metalness: 0.2, transparent: true, opacity: 0.45, clearcoat: 1 }));
const anodized = (c: string) => m(`anod${c}`, () => new THREE.MeshStandardMaterial({ color: c, roughness: 0.3, metalness: 0.85 }));
const emissive = (c: string, k = 2.2) => m(`emis${c}${k}`, () => new THREE.MeshStandardMaterial({ color: '#111', emissive: c, emissiveIntensity: k, roughness: 0.4 }));

// ---------------------------------------------------------------------------
// Wheels
// ---------------------------------------------------------------------------

const wheelGeoCache = new Map<string, { tyre: THREE.BufferGeometry; rim: THREE.BufferGeometry; bolts: THREE.BufferGeometry; disc: THREE.BufferGeometry }>();

/** Knobby off-road tyre + beadlock rim, axis along X. */
function wheelGeometry(R: number, W: number, paddle = false) {
  const key = `${R}${W}${paddle}`;
  const hit = wheelGeoCache.get(key);
  if (hit) return hit;
  // tyre: lathe a rounded cross-section, then raise tread blocks
  const prof: THREE.Vector2[] = [];
  const ri = R * 0.64;
  const steps = 14;
  for (let k = 0; k <= steps; k++) {
    const t = k / steps; // inner sidewall → tread → other sidewall
    const ang = Math.PI * t;
    const r = ri + (R - ri) * Math.pow(Math.sin(ang), 0.35);
    const y = -Math.cos(ang) * W * 0.5;
    prof.push(new THREE.Vector2(r, y));
  }
  let tyre: THREE.BufferGeometry = new THREE.LatheGeometry(prof, 96);
  tyre.deleteAttribute('uv');
  tyre = mergeVertices(tyre);
  const p = tyre.attributes.position as THREE.BufferAttribute;
  const blocks = paddle ? 14 : 26;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const r = Math.hypot(x, z);
    if (r < R * 0.9) continue;
    const phi = Math.atan2(z, x);
    const side = y > 0 ? 1 : 0;
    let f: number;
    if (paddle) f = Math.abs(Math.sin(phi * blocks)) > 0.82 ? 1 : 0;
    else {
      const u = (phi / (Math.PI * 2)) * blocks + side * 0.5;
      const fu = u - Math.floor(u);
      f = fu < 0.55 && Math.abs(y) > W * 0.06 ? 1 : 0;
    }
    const k = 1 + f * (paddle ? 0.07 : 0.035) * THREE.MathUtils.smoothstep(r, R * 0.9, R);
    p.setXYZ(i, x * k, y, z * k);
  }
  tyre.computeVertexNormals();
  tyre.rotateZ(Math.PI / 2);

  // rim: dish + beadlock ring + spokes + hub
  const rimR = ri * 0.98;
  const barrel = new THREE.CylinderGeometry(rimR, rimR, W * 0.78, 40, 1, true);
  barrel.rotateZ(Math.PI / 2);
  const rimParts: THREE.BufferGeometry[] = [
    barrel,
    (() => { const g = new THREE.TorusGeometry(rimR * 0.98, rimR * 0.08, 8, 40); g.rotateY(Math.PI / 2); g.translate(W * 0.39, 0, 0); return g; })(),
    cyl(rimR * 0.3, rimR * 0.34, W * 0.82, 20, 0, 0, 0, 0, Math.PI / 2),
  ];
  for (let s = 0; s < 6; s++) {
    const a = (s / 6) * Math.PI * 2;
    const sp = box(0.06, rimR * 0.68, rimR * 0.14, W * 0.36, 0, 0);
    sp.translate(0, rimR * 0.52, 0);
    sp.rotateX(a);
    rimParts.push(sp);
  }
  const rim = merge(rimParts);
  const boltParts: THREE.BufferGeometry[] = [];
  for (let s = 0; s < 16; s++) {
    const a = (s / 16) * Math.PI * 2;
    const b = cyl(0.018, 0.018, 0.04, 6, 0, 0, 0, 0, Math.PI / 2);
    b.translate(W * 0.43, Math.cos(a) * rimR * 0.95, Math.sin(a) * rimR * 0.95);
    boltParts.push(b);
  }
  const bolts = merge(boltParts);
  // brake rotor with a dark backing plate behind it so you can't see through the spokes
  const disc = merge([cyl(rimR * 0.72, rimR * 0.72, 0.04, 28, W * 0.12, 0, 0, 0, Math.PI / 2), cyl(rimR * 0.97, rimR * 0.97, 0.02, 28, -W * 0.2, 0, 0, 0, Math.PI / 2)]);
  const out = { tyre, rim, bolts, disc };
  wheelGeoCache.set(key, out);
  return out;
}

function addWheel(root: THREE.Group, x: number, z: number, R: number, W: number, liv: Livery, front: boolean, paddle: boolean) {
  const pivot = new THREE.Group();
  pivot.position.set(x, R, z);
  const spin = new THREE.Group();
  spin.userData.r = R;
  const g = wheelGeometry(R, W, paddle);
  const side = Math.sign(x) || 1; // outward
  const tyre = new THREE.Mesh(g.tyre, rubber());
  const rim = new THREE.Mesh(g.rim, anodized(liv.trim));
  const bolts = new THREE.Mesh(g.bolts, chrome());
  bolts.userData.noShadow = true;
  rim.scale.x = side; bolts.scale.x = side;
  spin.add(tyre, rim, bolts);
  const disc = new THREE.Mesh(g.disc, steel());
  disc.scale.x = side;
  spin.add(disc);
  pivot.add(spin);
  // brake caliper (doesn't spin)
  const cal = new THREE.Mesh(box(0.1, 0.22, 0.14), m(`cal${liv.accent}`, () => new THREE.MeshStandardMaterial({ color: liv.accent, roughness: 0.35, metalness: 0.4 })));
  cal.position.set(-side * W * 0.05, R * 0.38, -R * 0.2);
  pivot.add(cal);
  root.add(pivot);
  return { pivot, spin, front };
}

/** Coil-over shock between a chassis mount and the hub. */
function coilover(a: THREE.Vector3, b: THREE.Vector3, r: number) {
  const dir = b.clone().sub(a);
  const len = dir.length();
  const pts: THREE.Vector3[] = [];
  const turns = 7;
  for (let k = 0; k <= turns * 12; k++) {
    const t = k / (turns * 12);
    const ang = t * turns * Math.PI * 2;
    pts.push(V(Math.cos(ang) * r, t * len * 0.7 + len * 0.15, Math.sin(ang) * r));
  }
  const spring = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), turns * 12, r * 0.18, 5);
  const body = cyl(r * 0.55, r * 0.55, len * 0.6, 10, 0, len * 0.35, 0);
  const rod = cyl(r * 0.22, r * 0.22, len, 6, 0, len * 0.5, 0);
  const q = new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), dir.normalize());
  const parts = { spring, body: merge([body, rod]) };
  for (const g of Object.values(parts)) { g.applyQuaternion(q); g.translate(a.x, a.y, a.z); }
  return parts;
}

// ---------------------------------------------------------------------------
// Livery decals (canvas)
// ---------------------------------------------------------------------------

export function drawEmblem(g: CanvasRenderingContext2D, kind: string, cx: number, cy: number, s: number, color: string, accent: string) {
  g.save();
  g.translate(cx, cy);
  g.fillStyle = color;
  g.strokeStyle = accent;
  g.lineWidth = s * 0.08;
  const star = (r: number, inner = 0.42) => {
    g.beginPath();
    for (let k = 0; k < 10; k++) {
      const a = -Math.PI / 2 + (k * Math.PI) / 5;
      const rr = k % 2 ? r * inner : r;
      g.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
    }
    g.closePath();
  };
  switch (kind) {
    case 'star': star(s); g.fill(); break;
    case 'shieldstar':
      for (const [r, c] of [[1, accent], [0.78, color], [0.56, accent], [0.38, '#1f3d8f']] as const) { g.fillStyle = c; g.beginPath(); g.arc(0, 0, s * r, 0, Math.PI * 2); g.fill(); }
      g.fillStyle = '#f4f4f4'; star(s * 0.36); g.fill(); break;
    case 'bolt':
      g.beginPath(); g.moveTo(s * 0.2, -s); g.lineTo(-s * 0.45, s * 0.12); g.lineTo(0, s * 0.12); g.lineTo(-s * 0.2, s); g.lineTo(s * 0.5, -s * 0.18); g.lineTo(s * 0.05, -s * 0.18); g.closePath(); g.fill(); break;
    case 'reactor':
      g.lineWidth = s * 0.16; g.strokeStyle = color; g.beginPath(); g.arc(0, 0, s * 0.8, 0, Math.PI * 2); g.stroke();
      g.beginPath(); g.arc(0, 0, s * 0.42, 0, Math.PI * 2); g.fill();
      for (let k = 0; k < 10; k++) { const a = (k / 10) * Math.PI * 2; g.fillRect(Math.cos(a) * s * 0.6 - s * 0.05, Math.sin(a) * s * 0.6 - s * 0.05, s * 0.1, s * 0.1); }
      break;
    case 'fangs':
      for (const sx of [-1, 1]) { g.beginPath(); g.moveTo(sx * s * 0.75, -s * 0.6); g.lineTo(sx * s * 0.1, -s * 0.6); g.lineTo(sx * s * 0.32, s * 0.9); g.closePath(); g.fill(); }
      break;
    case 'arrow':
      g.beginPath(); g.moveTo(-s, s * 0.08); g.lineTo(s * 0.45, s * 0.08); g.lineTo(s * 0.45, s * 0.35); g.lineTo(s, 0); g.lineTo(s * 0.45, -s * 0.35); g.lineTo(s * 0.45, -s * 0.08); g.lineTo(-s, -s * 0.08); g.closePath(); g.fill();
      for (const dy of [-0.3, 0.3]) { g.beginPath(); g.moveTo(-s, 0); g.lineTo(-s * 1.0, dy * s); g.lineTo(-s * 0.6, 0); g.fill(); }
      break;
    case 'wolf':
      g.beginPath(); g.moveTo(0, s); g.lineTo(-s * 0.7, -s * 0.1); g.lineTo(-s * 0.55, -s); g.lineTo(-s * 0.2, -s * 0.45); g.lineTo(s * 0.2, -s * 0.45); g.lineTo(s * 0.55, -s); g.lineTo(s * 0.7, -s * 0.1); g.closePath(); g.fill(); break;
    case 'skull':
      g.beginPath(); g.arc(0, -s * 0.15, s * 0.75, Math.PI, 0); g.lineTo(s * 0.55, s * 0.5); g.lineTo(-s * 0.55, s * 0.5); g.closePath(); g.fill();
      g.fillStyle = accent; for (const sx of [-1, 1]) { g.beginPath(); g.arc(sx * s * 0.3, -s * 0.1, s * 0.18, 0, Math.PI * 2); g.fill(); }
      for (let k = -2; k <= 2; k++) g.fillRect(k * s * 0.18 - s * 0.05, s * 0.5, s * 0.1, s * 0.3);
      break;
    case 'sun':
      for (let k = 0; k < 12; k++) { g.save(); g.rotate((k / 12) * Math.PI * 2); g.beginPath(); g.moveTo(-s * 0.12, -s * 0.55); g.lineTo(0, -s); g.lineTo(s * 0.12, -s * 0.55); g.fill(); g.restore(); }
      g.beginPath(); g.arc(0, 0, s * 0.45, 0, Math.PI * 2); g.fill(); break;
    case 'glitch':
      for (let k = 0; k < 6; k++) g.fillRect(-s + ((k * 37) % 7) * s * 0.12, -s + k * s * 0.33, s * (1 + (k % 3) * 0.3), s * 0.22);
      break;
    case 'fist':
      g.beginPath(); g.roundRect(-s * 0.7, -s * 0.5, s * 1.4, s * 1.0, s * 0.25); g.fill();
      g.fillStyle = accent; for (let k = 0; k < 3; k++) g.fillRect(-s * 0.35 + k * s * 0.35, -s * 0.5, s * 0.06, s * 0.45);
      break;
    case 'hammer':
      g.fillRect(-s * 0.7, -s * 0.85, s * 1.4, s * 0.6); g.fillRect(-s * 0.12, -s * 0.3, s * 0.24, s * 1.25); break;
    default: star(s); g.fill();
  }
  g.restore();
}

function decalTexture(liv: Livery) {
  const cv = document.createElement('canvas');
  cv.width = 512; cv.height = 256;
  const g = cv.getContext('2d')!;
  const draw = () => {
    g.clearRect(0, 0, 512, 256);
    g.fillStyle = 'rgba(245,240,230,0.96)';
    g.beginPath(); g.roundRect(8, 8, 496, 240, 34); g.fill();
    g.lineWidth = 10; g.strokeStyle = liv.accent; g.stroke();
    drawEmblem(g, liv.emblem, 128, 128, 84, liv.paint, liv.accent);
    g.fillStyle = '#121014';
    g.font = 'italic 900 170px "Russo One", "Bungee", Impact, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(String(liv.number), 352, 140);
  };
  draw();
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  document.fonts?.ready.then(() => { draw(); tex.needsUpdate = true; });
  return tex;
}

function hoodTexture(liv: Livery) {
  const cv = document.createElement('canvas');
  cv.width = 256; cv.height = 256;
  const g = cv.getContext('2d')!;
  drawEmblem(g, liv.emblem, 128, 128, 110, liv.accent, liv.paint);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function decal(tex: THREE.Texture, w: number, h: number) {
  const d = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({
    map: tex, transparent: true, roughness: 0.35, metalness: 0.1, polygonOffset: true, polygonOffsetFactor: -2,
  }));
  d.userData.noShadow = true;
  return d;
}

// ---------------------------------------------------------------------------
// Body builders
// ---------------------------------------------------------------------------

interface Parts { [mat: string]: THREE.BufferGeometry[] }
function push(p: Parts, mat: string, ...g: THREE.BufferGeometry[]) { (p[mat] ??= []).push(...g); }

function flameMesh(color: string) {
  const geo = new THREE.ConeGeometry(0.16, 1.4, 12, 1, true);
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, 0, -0.7);
  const c = new THREE.Color(color);
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    uniforms: { uColor: { value: c }, uTime: flameTime },
    vertexShader: /* glsl */ `varying vec3 vP; void main() { vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uTime; varying vec3 vP;
      void main() {
        float t = clamp(-vP.z / 1.4, 0.0, 1.0);
        float flick = 0.75 + 0.25 * sin(uTime * 60.0 + vP.z * 20.0 + atan(vP.y, vP.x) * 3.0);
        vec3 core = vec3(2.8, 2.6, 2.3);
        vec3 col = mix(core, uColor * 3.0, smoothstep(0.0, 0.35, t));
        float a = (1.0 - t) * flick;
        gl_FragColor = vec4(col * a, a);
      }`,
  });
  return new THREE.Mesh(geo, mat);
}
export const flameTime = { value: 0 };

function finish(type: CarType, liv: Livery, parts: Parts, body: THREE.Group, root: THREE.Group,
  wheels: { x: number; z: number; R: number; W: number; front: boolean; paddle?: boolean }[],
  seat: THREE.Vector3, wheelPos: THREE.Vector3, exhausts: THREE.Vector3[]): CarModel {
  const matFor: Record<string, THREE.Material> = {
    paint: carPaint(liv.paint, liv.matte, liv.metallic),
    accent: carPaint(liv.accent, liv.matte, liv.metallic),
    dark: darkTrim(), carbon: carbon(), chrome: chrome(), steel: steel(), glass: glass(), rubber: rubber(),
    trim: anodized(liv.trim), light: emissive('#fff1d6', 3.2), tail: emissive('#ff2a1a', 2.4), glow: emissive(liv.glow, 2.6),
  };
  for (const [k, geos] of Object.entries(parts)) {
    if (!geos.length) continue;
    const mesh = new THREE.Mesh(merge(geos), matFor[k]);
    mesh.castShadow = k !== 'glass';
    mesh.receiveShadow = true;
    body.add(mesh);
  }
  const ws = wheels.map((w) => addWheel(root, w.x, w.z, w.R, w.W, liv, w.front, !!w.paddle));
  const flame = new THREE.Group();
  for (const e of exhausts) {
    const f = flameMesh(liv.glow);
    f.position.copy(e);
    flame.add(f);
  }
  flame.visible = false;
  body.add(flame);
  const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.55, 14),
    new THREE.MeshStandardMaterial({ color: '#ff8a1e', emissive: '#ff6a00', emissiveIntensity: 1.4, roughness: 0.25, transparent: true, opacity: 0.92 }));
  tank.rotation.z = Math.PI / 2;
  const seatObj = new THREE.Object3D();
  seatObj.position.copy(seat);
  body.add(seatObj);
  const sw = new THREE.Group();
  const swRing = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.025, 8, 24), darkTrim());
  const swHub = new THREE.Mesh(box(0.2, 0.04, 0.05), carbon());
  sw.add(swRing, swHub);
  sw.position.copy(wheelPos);
  sw.rotation.x = -0.35;
  body.add(sw);
  const accessories = new THREE.Group();
  body.add(accessories);
  root.traverse((o) => {
    const me = o as THREE.Mesh;
    if (me.isMesh) me.castShadow = !(me.material instanceof THREE.ShaderMaterial) && me.material !== matFor.glass && !me.userData.noShadow;
  });
  return {
    root, body, type, accessories, tank, flame, seat: seatObj, steeringWheel: sw,
    wheels: ws.map((w) => w.spin), steer: ws.filter((w) => w.front).map((w) => w.pivot),
    wheelOffsets: wheels.map((w) => [-w.x, w.z] as [number, number]),
  };
}

function apex(liv: Livery): CarModel {
  const root = new THREE.Group(), body = new THREE.Group();
  root.add(body);
  const P: Parts = {};
  const R = 0.6, W = 0.44, X = 1.2, ZF = 1.45, ZR = -1.38;
  // main tub: low nose, open cockpit, tall engine cover with a shark fin
  push(P, 'paint', loft([
    { z: 2.4, w: 0.45, y0: 0.36, y1: 0.5, n: 3 },
    { z: 2.1, w: 0.8, y0: 0.3, y1: 0.68, n: 3.6 },
    { z: 1.3, w: 0.92, y0: 0.28, y1: 0.86, n: 4.5, tw: 0.82 },
    { z: 0.55, w: 0.95, y0: 0.28, y1: 0.92, n: 5, tw: 0.78 },
    { z: 0.15, w: 0.95, y0: 0.28, y1: 0.74, n: 5, tw: 0.78 },
    { z: -0.45, w: 0.95, y0: 0.28, y1: 0.74, n: 5, tw: 0.78 },
    { z: -0.8, w: 0.95, y0: 0.28, y1: 1.12, n: 4.5, tw: 0.7 },
    { z: -1.6, w: 0.9, y0: 0.3, y1: 1.02, n: 4, tw: 0.75 },
    { z: -2.15, w: 0.72, y0: 0.36, y1: 0.8, n: 3.4 },
  ], 48, 36));
  // pontoon fenders over every wheel
  for (const [z, f] of [[ZF, 1], [ZR, 0]] as const) {
    const fender = loft([
      { z: z + 0.95, w: 0.12, y0: 0.32, y1: 0.55, n: 2.6 },
      { z: z + 0.6, w: 0.3, y0: 0.3, y1: R * 2 + 0.06, n: 2.8, tw: 0.8 },
      { z: z - 0.1, w: 0.33, y0: 0.3, y1: R * 2 + 0.14, n: 3, tw: 0.8 },
      { z: z - 0.75, w: 0.24, y0: 0.32, y1: R * 2 - 0.05, n: 2.6 },
      { z: z - 0.95, w: 0.08, y0: 0.4, y1: 0.7, n: 2.4 },
    ], 24, 24);
    fender.translate(X - 0.02, 0, 0);
    push(P, f ? 'paint' : 'accent', ...both(fender));
  }
  // splitter, diffuser, side intakes, wing
  push(P, 'carbon', box(2.0, 0.05, 0.6, 0, 0.3, 2.25), box(1.7, 0.06, 0.5, 0, 0.34, -2.1));
  for (const s of [-1, 1]) push(P, 'dark', box(0.08, 0.32, 0.9, s * 0.93, 0.6, -0.9));
  const wingG = new THREE.BoxGeometry(2.1, 0.06, 0.42);
  wingG.rotateX(-0.12);
  wingG.translate(0, 1.55, -2.0);
  push(P, 'accent', wingG);
  for (const s of [-1, 1]) push(P, 'carbon', box(0.04, 0.42, 0.52, s * 1.05, 1.42, -2.0), tubeGeo(V(s * 0.35, 1.0, -1.85), V(s * 0.35, 1.53, -2.0), 0.035));
  // shark fin + roof scoop
  push(P, 'paint', (() => { const g = loft([{ z: -0.8, w: 0.03, y0: 1.0, y1: 1.12, n: 2 }, { z: -1.4, w: 0.03, y0: 0.95, y1: 1.45, n: 2 }, { z: -1.95, w: 0.03, y0: 0.85, y1: 1.4, n: 2 }], 8, 8); return g; })());
  // halo bar over the cockpit + windscreen
  push(P, 'carbon', bentTube([V(-0.62, 0.85, -0.75), V(-0.5, 1.7, -0.5), V(0, 1.9, 0.0), V(0.5, 1.7, -0.5), V(0.62, 0.85, -0.75)], 0.055, 24));
  push(P, 'carbon', tubeGeo(V(0, 1.9, 0.0), V(0, 0.9, 0.75), 0.05));
  push(P, 'glass', loft([{ z: 0.62, w: 0.6, y0: 0.85, y1: 0.9, n: 3 }, { z: 0.42, w: 0.62, y0: 0.88, y1: 1.12, n: 3, tw: 0.8 }, { z: 0.3, w: 0.55, y0: 0.9, y1: 1.18, n: 3, tw: 0.75 }], 6, 16));
  // light strips
  for (const s of [-1, 1]) {
    push(P, 'light', box(0.42, 0.05, 0.05, s * 0.45, 0.64, 2.12));
    push(P, 'tail', box(0.4, 0.06, 0.04, s * 0.42, 0.88, -2.16));
    push(P, 'glow', box(0.03, 0.03, 1.6, s * 0.97, 0.5, 0.4));
  }
  // exhausts
  for (const s of [-1, 1]) push(P, 'chrome', cyl(0.07, 0.08, 0.35, 12, s * 0.22, 0.62, -2.15, Math.PI / 2));
  // suspension
  for (const [x, z] of [[X, ZF], [-X, ZF], [X, ZR], [-X, ZR]]) {
    const c = coilover(V(Math.sign(x) * 0.6, 0.95, z), V(x * 0.95, R, z), 0.07);
    push(P, 'accent', c.spring); push(P, 'steel', c.body);
    push(P, 'dark', tubeGeo(V(Math.sign(x) * 0.6, 0.45, z + 0.2), V(x * 0.92, R - 0.05, z), 0.035), tubeGeo(V(Math.sign(x) * 0.6, 0.45, z - 0.2), V(x * 0.92, R - 0.05, z), 0.035));
  }
  addDecals(body, liv, { side: [0.955, 0.6, 0.15, 0.95, 0.48], hood: [0, 0.875, 1.3, 0.7] });
  return finish('apex', liv, P, body, root, [
    { x: X, z: ZF, R, W, front: true }, { x: -X, z: ZF, R, W, front: true },
    { x: X, z: ZR, R: R * 1.03, W: W * 1.08, front: false }, { x: -X, z: ZR, R: R * 1.03, W: W * 1.08, front: false },
  ], V(0, 0.4, -0.15), V(0, 0.85, 0.32), [V(0.22, 0.62, -2.32), V(-0.22, 0.62, -2.32)]);
}

function raptor(liv: Livery): CarModel {
  const root = new THREE.Group(), body = new THREE.Group();
  root.add(body);
  const P: Parts = {};
  const R = 0.72, W = 0.52, X = 1.3, ZF = 1.6, ZR = -1.45;
  // hood + open cab
  push(P, 'paint', loft([
    { z: 2.6, w: 0.86, y0: 0.66, y1: 1.0, n: 4 },
    { z: 2.3, w: 0.98, y0: 0.62, y1: 1.24, n: 5.5, tw: 0.9 },
    { z: 1.2, w: 1.0, y0: 0.62, y1: 1.33, n: 6, tw: 0.9 },
    { z: 0.6, w: 1.0, y0: 0.62, y1: 1.42, n: 6, tw: 0.88 },
    { z: 0.25, w: 1.0, y0: 0.62, y1: 1.3, n: 6, tw: 0.9 },
    { z: -0.55, w: 1.0, y0: 0.62, y1: 1.3, n: 6, tw: 0.9 },
    { z: -0.7, w: 1.0, y0: 0.62, y1: 1.18, n: 6 },
  ], 40, 36));
  // bed
  push(P, 'paint', loft([
    { z: -0.7, w: 1.0, y0: 0.66, y1: 1.16, n: 7 },
    { z: -2.25, w: 1.0, y0: 0.66, y1: 1.16, n: 7 },
    { z: -2.45, w: 0.92, y0: 0.72, y1: 1.08, n: 5 },
  ], 10, 32));
  // flared fenders
  for (const [z, len] of [[ZF, 0.9], [ZR, 0.85]] as const) {
    const f = loft([
      { z: z + len * 1.15, w: 0.08, y0: 0.75, y1: 1.05, n: 2.5 },
      { z: z + len * 0.7, w: 0.26, y0: 0.68, y1: R * 2 + 0.1, n: 3, tw: 0.85 },
      { z: z - len * 0.1, w: 0.3, y0: 0.66, y1: R * 2 + 0.16, n: 3.2, tw: 0.85 },
      { z: z - len * 0.8, w: 0.24, y0: 0.7, y1: R * 2 + 0.02, n: 3 },
      { z: z - len * 1.1, w: 0.06, y0: 0.8, y1: 1.1, n: 2.4 },
    ], 24, 24);
    f.translate(X - 0.15, 0, 0);
    push(P, 'accent', ...both(f));
  }
  // grille, bumper, skid plate
  push(P, 'dark', box(1.5, 0.32, 0.06, 0, 0.98, 2.6));
  push(P, 'chrome', bentTube([V(-1.05, 0.8, 2.5), V(-0.9, 0.78, 2.78), V(0, 0.78, 2.86), V(0.9, 0.78, 2.78), V(1.05, 0.8, 2.5)], 0.06));
  push(P, 'steel', box(1.4, 0.06, 0.9, 0, 0.5, 2.25));
  // roll cage
  const cage = [
    [V(-0.85, 1.3, 0.62), V(-0.7, 2.45, -0.05)], [V(0.85, 1.3, 0.62), V(0.7, 2.45, -0.05)],
    [V(-0.7, 2.45, -0.05), V(0.7, 2.45, -0.05)], [V(-0.7, 2.45, -0.05), V(-0.75, 2.4, -0.6)], [V(0.7, 2.45, -0.05), V(0.75, 2.4, -0.6)],
    [V(-0.75, 2.4, -0.6), V(0.75, 2.4, -0.6)], [V(-0.75, 2.4, -0.6), V(-0.9, 1.2, -0.65)], [V(0.75, 2.4, -0.6), V(0.9, 1.2, -0.65)],
    [V(-0.75, 2.4, -0.6), V(0.75, 1.2, -0.65)], [V(-0.75, 2.4, -0.6), V(-0.8, 1.2, -2.2)], [V(0.75, 2.4, -0.6), V(0.8, 1.2, -2.2)],
    [V(-0.7, 2.45, -0.05), V(0.75, 2.4, -0.6)],
  ];
  for (const [a, b] of cage) push(P, 'trim', tubeGeo(a, b, 0.045));
  // light bar + spare tyre in the bed
  push(P, 'dark', box(1.4, 0.14, 0.14, 0, 2.55, 0.0));
  for (let k = 0; k < 6; k++) push(P, 'light', box(0.18, 0.08, 0.03, -0.6 + k * 0.24, 2.55, 0.08));
  for (const s of [-1, 1]) push(P, 'light', box(0.3, 0.12, 0.04, s * 0.65, 1.06, 2.61));
  for (const s of [-1, 1]) push(P, 'tail', box(0.12, 0.3, 0.04, s * 0.88, 0.95, -2.46));
  const spare = wheelGeometry(0.62, 0.42);
  const st = spare.tyre.clone(); st.rotateZ(Math.PI / 2); st.rotateX(-0.45); st.translate(0, 1.45, -1.55);
  push(P, 'rubber', st);
  // exhaust + mudflaps
  for (const s of [-1, 1]) push(P, 'chrome', cyl(0.08, 0.08, 0.5, 10, s * 0.4, 0.7, -2.5, Math.PI / 2));
  for (const s of [-1, 1]) push(P, 'rubber', box(0.5, 0.45, 0.03, s * 1.3, 0.45, -2.12));
  // suspension
  for (const [x, z] of [[X, ZF], [-X, ZF], [X, ZR], [-X, ZR]]) {
    const c = coilover(V(Math.sign(x) * 0.7, 1.35, z + 0.05), V(x * 0.92, R, z), 0.085);
    push(P, 'accent', c.spring); push(P, 'steel', c.body);
    push(P, 'dark', tubeGeo(V(Math.sign(x) * 0.5, 0.62, z + 0.25), V(x * 0.9, R - 0.05, z), 0.04), tubeGeo(V(Math.sign(x) * 0.5, 0.62, z - 0.25), V(x * 0.9, R - 0.05, z), 0.04));
  }
  addDecals(body, liv, { side: [1.005, 0.98, -0.1, 1.0, 0.5], hood: [0, 1.335, 1.45, 0.8] });
  return finish('raptor', liv, P, body, root, [
    { x: X, z: ZF, R, W, front: true }, { x: -X, z: ZF, R, W, front: true },
    { x: X, z: ZR, R, W, front: false }, { x: -X, z: ZR, R, W, front: false },
  ], V(0, 0.82, 0.0), V(0, 1.28, 0.45), [V(0.4, 0.7, -2.75), V(-0.4, 0.7, -2.75)]);
}

function viper(liv: Livery): CarModel {
  const root = new THREE.Group(), body = new THREE.Group();
  root.add(body);
  const P: Parts = {};
  const RF = 0.56, WF = 0.32, RR = 0.7, WR = 0.62, XF = 1.2, XR = 1.28, ZF = 1.45, ZR = -1.32;
  // low tub + nose
  push(P, 'paint', loft([
    { z: 2.25, w: 0.3, y0: 0.4, y1: 0.55, n: 3 },
    { z: 1.8, w: 0.55, y0: 0.32, y1: 0.75, n: 3.5, tw: 0.8 },
    { z: 0.7, w: 0.62, y0: 0.3, y1: 0.78, n: 4.5, tw: 0.8 },
    { z: -0.4, w: 0.66, y0: 0.3, y1: 0.66, n: 5 },
    { z: -1.0, w: 0.6, y0: 0.32, y1: 0.6, n: 4 },
  ], 30, 28));
  // side sail panels (livery)
  for (const s of [-1, 1]) push(P, 'accent', box(0.03, 0.5, 1.3, s * 0.74, 1.05, -0.25));
  // tube frame
  const T: [THREE.Vector3, THREE.Vector3][] = [];
  const hoop = (z: number, w: number, h: number) => [V(-w, 0.55, z), V(-w * 0.85, h, z), V(w * 0.85, h, z), V(w, 0.55, z)];
  const rollHoop = hoop(-0.45, 0.72, 1.9), frontHoop = hoop(0.75, 0.62, 1.55);
  push(P, 'trim', bentTube(rollHoop, 0.05), bentTube(frontHoop, 0.045));
  T.push([rollHoop[1], frontHoop[1]], [rollHoop[2], frontHoop[2]], [frontHoop[1], V(-0.3, 0.75, 2.0)], [frontHoop[2], V(0.3, 0.75, 2.0)],
    [rollHoop[1], V(-0.55, 0.85, -2.0)], [rollHoop[2], V(0.55, 0.85, -2.0)], [V(-0.55, 0.85, -2.0), V(0.55, 0.85, -2.0)],
    [V(-0.72, 0.55, -0.45), V(-0.6, 0.45, 0.75)], [V(0.72, 0.55, -0.45), V(0.6, 0.45, 0.75)], [rollHoop[1], rollHoop[3]], [V(-0.55, 0.85, -2.0), V(-0.5, 0.4, -1.4)], [V(0.55, 0.85, -2.0), V(0.5, 0.4, -1.4)]);
  for (const [a, b] of T) push(P, 'trim', tubeGeo(a, b, 0.04));
  push(P, 'accent', box(1.3, 0.05, 1.1, 0, 1.92, 0.15));
  // exposed V8: block, rocker covers, velocity stacks, headers
  push(P, 'steel', box(0.62, 0.42, 0.75, 0, 0.72, -1.45));
  for (const s of [-1, 1]) push(P, 'accent', box(0.16, 0.12, 0.72, s * 0.24, 0.98, -1.45));
  for (let k = 0; k < 8; k++) {
    const s = k < 4 ? -1 : 1;
    const z = -1.2 - (k % 4) * 0.17;
    push(P, 'chrome', cyl(0.05, 0.06, 0.32, 12, s * 0.09, 1.2, z));
    push(P, 'chrome', bentTube([V(s * 0.33, 0.78, z), V(s * 0.5, 0.7, z - 0.05), V(s * 0.45, 0.62, -1.95), V(s * 0.28, 0.66, -2.15)], 0.028, 12));
  }
  push(P, 'dark', box(0.5, 0.06, 0.8, 0, 1.06, -1.45));
  // seat
  push(P, 'dark', box(0.5, 0.08, 0.5, 0, 0.42, -0.2), box(0.5, 0.65, 0.08, 0, 0.75, -0.48));
  // lights
  for (const s of [-1, 1]) {
    push(P, 'dark', cyl(0.11, 0.11, 0.12, 14, s * 0.3, 1.62, 0.78, Math.PI / 2));
    push(P, 'light', cyl(0.09, 0.09, 0.02, 14, s * 0.3, 1.62, 0.85, Math.PI / 2));
    push(P, 'tail', box(0.12, 0.08, 0.03, s * 0.5, 0.82, -2.05));
  }
  // suspension
  for (const [x, z, r] of [[XF, ZF, RF], [-XF, ZF, RF], [XR, ZR, RR], [-XR, ZR, RR]]) {
    const c = coilover(V(Math.sign(x) * 0.55, 1.05, z), V(x * 0.92, r, z), 0.075);
    push(P, 'accent', c.spring); push(P, 'steel', c.body);
    push(P, 'dark', tubeGeo(V(Math.sign(x) * 0.45, 0.42, z + 0.2), V(x * 0.9, r - 0.05, z), 0.035), tubeGeo(V(Math.sign(x) * 0.45, 0.42, z - 0.2), V(x * 0.9, r - 0.05, z), 0.035));
  }
  addDecals(body, liv, { side: [0.76, 1.05, -0.25, 0.95, 0.42], hood: [0, 0.79, 1.2, 0.55] });
  return finish('viper', liv, P, body, root, [
    { x: XF, z: ZF, R: RF, W: WF, front: true }, { x: -XF, z: ZF, R: RF, W: WF, front: true },
    { x: XR, z: ZR, R: RR, W: WR, front: false, paddle: true }, { x: -XR, z: ZR, R: RR, W: WR, front: false, paddle: true },
  ], V(0, 0.44, -0.2), V(0, 0.88, 0.28), [V(0.28, 0.66, -2.25), V(-0.28, 0.66, -2.25)]);
}

function mammoth(liv: Livery): CarModel {
  const root = new THREE.Group(), body = new THREE.Group();
  root.add(body);
  const P: Parts = {};
  const R = 0.95, W = 0.8, X = 1.38, ZF = 1.6, ZR = -1.5;
  const lift = 0.55;
  push(P, 'paint', loft([
    { z: 2.55, w: 0.9, y0: 1.0 + lift, y1: 1.45 + lift, n: 6 },
    { z: 2.3, w: 1.0, y0: 0.95 + lift, y1: 1.6 + lift, n: 7, tw: 0.92 },
    { z: 1.0, w: 1.02, y0: 0.95 + lift, y1: 1.68 + lift, n: 7, tw: 0.9 },
    { z: 0.55, w: 1.02, y0: 0.95 + lift, y1: 1.8 + lift, n: 7, tw: 0.9 },
    { z: 0.2, w: 1.02, y0: 0.95 + lift, y1: 1.6 + lift, n: 7, tw: 0.92 },
    { z: -2.2, w: 1.02, y0: 0.95 + lift, y1: 1.6 + lift, n: 8 },
    { z: -2.45, w: 0.95, y0: 1.0 + lift, y1: 1.5 + lift, n: 6 },
  ], 36, 36));
  // chassis rails + huge bumpers with a winch
  for (const s of [-1, 1]) push(P, 'dark', box(0.16, 0.22, 4.8, s * 0.55, 1.2, 0));
  push(P, 'steel', box(2.3, 0.35, 0.3, 0, 1.25, 2.75), box(2.2, 0.32, 0.28, 0, 1.25, -2.6));
  push(P, 'dark', cyl(0.14, 0.14, 0.6, 14, 0, 1.25, 2.95, 0, Math.PI / 2));
  // black fender flares
  for (const z of [ZF, ZR]) {
    const f = loft([
      { z: z + 1.15, w: 0.08, y0: 1.3, y1: 1.6, n: 2.5 },
      { z: z + 0.8, w: 0.38, y0: 1.25, y1: R * 2 + 0.2, n: 3, tw: 0.8 },
      { z: z - 0.1, w: 0.42, y0: 1.25, y1: R * 2 + 0.3, n: 3.2, tw: 0.8 },
      { z: z - 0.95, w: 0.32, y0: 1.28, y1: R * 2 + 0.15, n: 3 },
      { z: z - 1.2, w: 0.06, y0: 1.35, y1: 1.65, n: 2.4 },
    ], 24, 24);
    f.translate(X - 0.12, 0, 0);
    push(P, 'carbon', ...both(f));
  }
  // armour plates with rivets
  for (const s of [-1, 1]) {
    push(P, 'accent', box(0.05, 0.42, 1.6, s * 1.04, 1.85, -1.0));
    for (let k = 0; k < 6; k++) push(P, 'chrome', cyl(0.025, 0.025, 0.03, 6, s * 1.075, 1.72 + (k % 2) * 0.26, -1.65 + Math.floor(k / 2) * 0.65, 0, Math.PI / 2));
  }
  // exhaust stacks behind the cab
  for (const s of [-1, 1]) {
    push(P, 'chrome', cyl(0.11, 0.11, 1.5, 14, s * 0.85, 2.8, -0.4));
    push(P, 'dark', cyl(0.13, 0.13, 0.1, 14, s * 0.85, 3.55, -0.4));
  }
  // roll bar + light rack
  push(P, 'trim', bentTube([V(-0.85, 2.15, -0.3), V(-0.75, 2.95, -0.2), V(0.75, 2.95, -0.2), V(0.85, 2.15, -0.3)], 0.06));
  push(P, 'dark', box(1.5, 0.15, 0.15, 0, 3.0, -0.12));
  for (let k = 0; k < 4; k++) push(P, 'light', cyl(0.09, 0.09, 0.03, 12, -0.54 + k * 0.36, 3.0, -0.03, Math.PI / 2));
  for (const s of [-1, 1]) {
    push(P, 'light', box(0.32, 0.14, 0.04, s * 0.62, 2.0, 2.56));
    push(P, 'tail', box(0.14, 0.3, 0.04, s * 0.9, 1.95, -2.46));
  }
  // suspension: four long-travel coilovers each side
  for (const [x, z] of [[X, ZF], [-X, ZF], [X, ZR], [-X, ZR]]) {
    for (const dz of [-0.15, 0.15]) {
      const c = coilover(V(Math.sign(x) * 0.65, 1.75, z + dz), V(x * 0.88, R, z + dz), 0.09);
      push(P, 'accent', c.spring); push(P, 'steel', c.body);
    }
    push(P, 'dark', tubeGeo(V(Math.sign(x) * 0.5, 1.15, z), V(x * 0.85, R, z), 0.07));
  }
  addDecals(body, liv, { side: [1.025, 1.92, 0.45, 1.0, 0.5], hood: [0, 1.685 + lift, 1.4, 0.85] });
  return finish('mammoth', liv, P, body, root, [
    { x: X, z: ZF, R, W, front: true }, { x: -X, z: ZF, R, W, front: true },
    { x: X, z: ZR, R, W, front: false }, { x: -X, z: ZR, R, W, front: false },
  ], V(0, 1.62, 0.0), V(0, 2.08, 0.45), [V(0.85, 3.6, -0.4), V(-0.85, 3.6, -0.4)]);
}

/** Number boards on both flanks + an emblem on the hood. */
function addDecals(body: THREE.Group, liv: Livery, at: { side: [number, number, number, number, number]; hood: [number, number, number, number] }) {
  const tex = decalTexture(liv);
  const [x, y, z, w, h] = at.side;
  for (const s of [-1, 1]) {
    const d = decal(tex, w, h);
    d.position.set(s * x, y, z);
    d.rotation.y = s * Math.PI / 2;
    body.add(d);
  }
  const ht = hoodTexture(liv);
  const hd = decal(ht, at.hood[3], at.hood[3]);
  hd.position.set(at.hood[0], at.hood[1] + 0.005, at.hood[2]);
  hd.rotation.x = -Math.PI / 2;
  body.add(hd);
}

export function buildCar(type: CarType, liv: Livery): CarModel {
  const model = type === 'apex' ? apex(liv) : type === 'raptor' ? raptor(liv) : type === 'viper' ? viper(liv) : mammoth(liv);
  // spice canister: a glowing tube behind the seat
  model.tank.position.set(0, model.seat.position.y + 0.35, model.seat.position.z - 0.85);
  model.body.add(model.tank);
  return model;
}
