import * as THREE from 'three';
import { loft, merge, type CarType, type Livery, drawEmblem } from './cars';

// ---------------------------------------------------------------------------
// Roster
// ---------------------------------------------------------------------------

export interface HeroStats { speed: number; accel: number; handling: number; boost: number }
export interface Hero {
  id: string;
  name: string;
  tagline: string;
  car: CarType;
  livery: Livery;
  stats: HeroStats;
  ui: { a: string; b: string }; // card gradient
}

export const HEROES: Hero[] = [
  { id: 'maverick', name: 'IRON MAVERICK', tagline: 'Genius. Billionaire. Speed demon.', car: 'apex',
    livery: { paint: '#b3121d', accent: '#d9a440', trim: '#d9a440', glow: '#7fd8ff', number: 3, emblem: 'reactor', metallic: 0.75 },
    stats: { speed: 5, accel: 4, handling: 3, boost: 4 }, ui: { a: '#b3121d', b: '#d9a440' } },
  { id: 'valor', name: 'CAPTAIN VALOR', tagline: 'The shield never breaks.', car: 'raptor',
    livery: { paint: '#1d3a8a', accent: '#c8102e', trim: '#e8e8ea', glow: '#ffb347', number: 1, emblem: 'shieldstar' },
    stats: { speed: 4, accel: 4, handling: 4, boost: 4 }, ui: { a: '#1d3a8a', b: '#c8102e' } },
  { id: 'thorvald', name: 'THORVALD', tagline: 'The storm rides with him.', car: 'mammoth',
    livery: { paint: '#3a3d44', accent: '#a8140f', trim: '#c9ccd2', glow: '#8fd0ff', number: 7, emblem: 'bolt', metallic: 0.7 },
    stats: { speed: 4, accel: 3, handling: 3, boost: 5 }, ui: { a: '#2b2e35', b: '#a8140f' } },
  { id: 'bulk', name: 'THE BULK', tagline: 'Smash first. Steer later.', car: 'mammoth',
    livery: { paint: '#3f7d2a', accent: '#5b2a86', trim: '#2b2b2b', glow: '#9dff5a', number: 9, emblem: 'fist' },
    stats: { speed: 3, accel: 5, handling: 2, boost: 5 }, ui: { a: '#3f7d2a', b: '#5b2a86' } },
  { id: 'viper', name: 'BLACK VIPER', tagline: 'Silent. Precise. Gone.', car: 'viper',
    livery: { paint: '#141416', accent: '#b0161b', trim: '#2a2c30', glow: '#ff4a2a', number: 6, emblem: 'fangs', matte: true },
    stats: { speed: 4, accel: 4, handling: 5, boost: 3 }, ui: { a: '#141416', b: '#b0161b' } },
  { id: 'hawkshot', name: 'HAWKSHOT', tagline: 'Never misses an apex.', car: 'raptor',
    livery: { paint: '#2a2b31', accent: '#6a2fb0', trim: '#6a2fb0', glow: '#c58bff', number: 11, emblem: 'arrow' },
    stats: { speed: 4, accel: 3, handling: 5, boost: 3 }, ui: { a: '#2a2b31', b: '#6a2fb0' } },
  { id: 'littleviper', name: 'LITTLE VIPER', tagline: 'Pockets full of trouble.', car: 'viper',
    livery: { paint: '#5d6a3a', accent: '#1b1b1d', trim: '#d6c27a', glow: '#ffd27a', number: 2, emblem: 'fangs', matte: true },
    stats: { speed: 3, accel: 5, handling: 4, boost: 3 }, ui: { a: '#5d6a3a', b: '#d6c27a' } },
  { id: 'wolf', name: 'WINTER WOLF', tagline: 'Metal arm. Cold heart.', car: 'viper',
    livery: { paint: '#23262b', accent: '#9aa3ad', trim: '#9aa3ad', glow: '#a9d8ff', number: 5, emblem: 'wolf' },
    stats: { speed: 4, accel: 4, handling: 4, boost: 4 }, ui: { a: '#23262b', b: '#9aa3ad' } },
  { id: 'guardsman', name: 'RED GUARDSMAN', tagline: 'Retired? Never.', car: 'raptor',
    livery: { paint: '#c21a1a', accent: '#e2b23c', trim: '#e2b23c', glow: '#ffb347', number: 8, emblem: 'star' },
    stats: { speed: 3, accel: 4, handling: 3, boost: 5 }, ui: { a: '#c21a1a', b: '#e2b23c' } },
  { id: 'agent', name: 'AGENT VALOR', tagline: 'Earn the shield.', car: 'raptor',
    livery: { paint: '#16181c', accent: '#7a8794', trim: '#7a8794', glow: '#ff8a3a', number: 4, emblem: 'star', metallic: 0.7 },
    stats: { speed: 4, accel: 4, handling: 3, boost: 4 }, ui: { a: '#16181c', b: '#7a8794' } },
  { id: 'glitch', name: 'GLITCH', tagline: 'Here. Not here. Ahead.', car: 'apex',
    livery: { paint: '#d6dbe0', accent: '#5f6a76', trim: '#e8ecef', glow: '#7ffcff', number: 0, emblem: 'glitch' },
    stats: { speed: 4, accel: 5, handling: 4, boost: 3 }, ui: { a: '#9aa4ae', b: '#7ffcff' } },
  { id: 'maskmaster', name: 'MASKMASTER', tagline: 'Learns your line. Takes it.', car: 'apex',
    livery: { paint: '#3a3f46', accent: '#16181b', trim: '#8a929c', glow: '#ff5a2a', number: 13, emblem: 'skull', metallic: 0.8 },
    stats: { speed: 4, accel: 3, handling: 4, boost: 4 }, ui: { a: '#3a3f46', b: '#ff5a2a' } },
  { id: 'sentinel', name: 'SENTINEL', tagline: 'A thousand suns of horsepower.', car: 'apex',
    livery: { paint: '#e0a92a', accent: '#1b2a55', trim: '#f2d27a', glow: '#ffe9a0', number: 10, emblem: 'sun', metallic: 0.85 },
    stats: { speed: 5, accel: 3, handling: 3, boost: 5 }, ui: { a: '#1b2a55', b: '#e0a92a' } },
];

// ---------------------------------------------------------------------------
// Materials
// ---------------------------------------------------------------------------

const mc = new Map<string, THREE.Material>();
const mk = <T extends THREE.Material>(k: string, f: () => T) => { let x = mc.get(k) as T; if (!x) { x = f(); mc.set(k, x); } return x; };
const fabric = (c: string, r = 0.75) => mk(`fab${c}${r}`, () => new THREE.MeshPhysicalMaterial({ color: c, roughness: r, metalness: 0, sheen: 0.6, sheenColor: new THREE.Color(c).lerp(new THREE.Color('#ffffff'), 0.3), sheenRoughness: 0.6 }));
const leather = (c: string) => mk(`lea${c}`, () => new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.42, metalness: 0, clearcoat: 0.35, clearcoatRoughness: 0.4 }));
const armor = (c: string, metal = 0.75, rough = 0.28) => mk(`arm${c}${metal}${rough}`, () => new THREE.MeshPhysicalMaterial({ color: c, roughness: rough, metalness: metal, clearcoat: 1, clearcoatRoughness: 0.08 }));
const metal = (c: string, rough = 0.3) => mk(`met${c}${rough}`, () => new THREE.MeshStandardMaterial({ color: c, roughness: rough, metalness: 1 }));
const skin = (c: string) => mk(`skin${c}`, () => new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.55, metalness: 0, sheen: 0.4, sheenColor: new THREE.Color('#ffb0a0'), sheenRoughness: 0.5 }));
const hairM = (c: string) => mk(`hair${c}`, () => new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.5, metalness: 0, sheen: 1, sheenColor: new THREE.Color(c).lerp(new THREE.Color('#fff'), 0.4), sheenRoughness: 0.35 }));
const glowM = (c: string, k = 3) => mk(`glow${c}${k}`, () => new THREE.MeshStandardMaterial({ color: '#000', emissive: c, emissiveIntensity: k }));
const plain = (c: string, r = 0.6) => mk(`pl${c}${r}`, () => new THREE.MeshStandardMaterial({ color: c, roughness: r }));

export const capeTime = { value: 0 };
const capeMats = new Map<string, THREE.MeshPhysicalMaterial>();
function capeMat(c: string) {
  let m = capeMats.get(c);
  if (m) return m;
  m = new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.75, sheen: 0.8, sheenColor: new THREE.Color(c).lerp(new THREE.Color('#fff'), 0.35), side: THREE.DoubleSide });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = capeTime;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        float k = clamp(-transformed.y / 0.9, 0.0, 1.0);
        float ph = uTime * 7.0 - k * 6.0 + transformed.x * 4.0;
        transformed.z += -(sin(ph) * 0.07 + sin(ph * 2.3 + 1.0) * 0.03) * k * k * 1.6;
        transformed.x += sin(ph * 0.7) * 0.02 * k;`);
  };
  capeMats.set(c, m);
  return m;
}

// ---------------------------------------------------------------------------
// Rig
// ---------------------------------------------------------------------------

export interface Rig {
  root: THREE.Group;
  hips: THREE.Group; spine: THREE.Group; chest: THREE.Group; neck: THREE.Group; head: THREE.Group;
  sh: [THREE.Group, THREE.Group]; el: [THREE.Group, THREE.Group]; hand: [THREE.Group, THREE.Group];
  hip: [THREE.Group, THREE.Group]; knee: [THREE.Group, THREE.Group]; foot: [THREE.Group, THREE.Group];
  b: number; // bulk
  cape?: THREE.Mesh;
}

/** Rounded limb hanging down from its joint (y=0) to y=-len. */
function limb(len: number, r0: number, r1: number, bulge = 0.12, seg = 16) {
  const pts: THREE.Vector2[] = [];
  for (let k = 0; k <= 5; k++) { const a = (Math.PI / 2) * (k / 5); pts.push(new THREE.Vector2(Math.sin(a) * r1, -len - Math.cos(a) * r1)); }
  for (let k = 1; k < 8; k++) { const t = k / 8; const r = r1 + (r0 - r1) * t + Math.sin(Math.PI * t) * bulge * r0; pts.push(new THREE.Vector2(r, -len + len * t)); }
  for (let k = 0; k <= 5; k++) { const a = (Math.PI / 2) * (k / 5); pts.push(new THREE.Vector2(Math.cos(a) * r0, Math.sin(a) * r0)); }
  return new THREE.LatheGeometry(pts, seg);
}

function torso(b: number, belly = 0, chest = 1) {
  const g = loft([
    { z: -0.07, w: 0.11 * b, y0: -0.075, y1: 0.07, n: 2.4 },
    { z: 0.05, w: 0.135 * b, y0: -0.09 - belly * 0.03, y1: 0.085, n: 2.6 },
    { z: 0.16, w: (0.125 + belly * 0.05) * b, y0: -0.085 - belly * 0.12, y1: 0.075, n: 2.6 },
    { z: 0.3, w: 0.165 * b * chest, y0: -0.115 * chest - belly * 0.07, y1: 0.08, n: 2.9 },
    { z: 0.42, w: 0.2 * b * chest, y0: -0.1, y1: 0.075, n: 3.2, tw: 0.8 },
    { z: 0.475, w: 0.11 * b, y0: -0.055, y1: 0.055, n: 2.4 },
  ], 24, 24);
  g.rotateX(-Math.PI / 2);
  return g;
}

function M(geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) {
  const o = new THREE.Mesh(geo, mat);
  o.position.set(x, y, z);
  o.castShadow = true;
  return o;
}
const sph = (r: number, ws = 20, hs = 14) => new THREE.SphereGeometry(r, ws, hs);
const bx = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
const cy = (rt: number, rb: number, h: number, s = 16) => new THREE.CylinderGeometry(rt, rb, h, s);
/** Partial sphere shell (helmets, hair, cowls). */
const shell = (r: number, phiS: number, phiL: number, thS: number, thL: number) => new THREE.SphereGeometry(r, 28, 20, phiS, phiL, thS, thL);

interface Skin { torso: THREE.Material; arm: THREE.Material; fore?: THREE.Material; hand: THREE.Material; thigh: THREE.Material; shin?: THREE.Material; foot: THREE.Material; neck?: THREE.Material; head: THREE.Material; pelvis?: THREE.Material }

function buildRig(s: Skin, b = 1, belly = 0, chestK = 1, headK = 1): Rig {
  const G = () => new THREE.Group();
  const root = G(), hips = G(), spine = G(), chest = G(), neck = G(), head = G();
  root.add(hips); hips.position.set(0, 0.86, 0);
  hips.add(spine); spine.add(chest); chest.position.set(0, 0.29, 0);
  chest.add(neck); neck.position.set(0, 0.19, 0);
  neck.add(head); head.position.set(0, 0.06, 0);
  spine.add(M(torso(b, belly, chestK), s.torso));
  neck.add(M(cy(0.045 * b, 0.05 * b, 0.1), s.neck ?? s.head, 0, 0.0, 0));
  const hg = sph(0.118, 28, 22);
  hg.scale(0.86, 1.0, 0.94);
  head.add(M(hg, s.head, 0, 0.11 * headK, 0.005));
  head.scale.setScalar(headK);
  const mkArm = (side: number) => {
    const sh = G(), el = G(), hand = G();
    chest.add(sh); sh.position.set(side * 0.2 * b, 0.115, -0.005);
    sh.add(M(sph(0.058 * b), s.arm));
    sh.add(M(limb(0.26, 0.052 * b, 0.042 * b), s.arm));
    sh.add(el); el.position.set(0, -0.26, 0);
    el.add(M(limb(0.24, 0.043 * b, 0.034 * b), s.fore ?? s.arm));
    el.add(hand); hand.position.set(0, -0.255, 0);
    const hgeo = sph(0.046 * Math.sqrt(b), 14, 10); hgeo.scale(0.8, 1.15, 0.95);
    hand.add(M(hgeo, s.hand));
    return [sh, el, hand] as const;
  };
  const mkLeg = (side: number) => {
    const hip = G(), knee = G(), foot = G();
    hips.add(hip); hip.position.set(side * 0.095 * b, -0.02, 0);
    hip.add(M(limb(0.42, 0.072 * b, 0.052 * b, 0.1), s.thigh));
    hip.add(knee); knee.position.set(0, -0.42, 0);
    knee.add(M(limb(0.4, 0.052 * b, 0.04 * b, 0.15), s.shin ?? s.thigh));
    knee.add(foot); foot.position.set(0, -0.41, 0);
    const fg = loft([{ z: -0.05, w: 0.045 * b, y0: -0.035, y1: 0.05, n: 3 }, { z: 0.06, w: 0.05 * b, y0: -0.035, y1: 0.04, n: 3.5 }, { z: 0.16, w: 0.04 * b, y0: -0.035, y1: 0.015, n: 2.6 }], 10, 14);
    foot.add(M(fg, s.foot, 0, -0.01, 0));
    return [hip, knee, foot] as const;
  };
  const [shL, elL, haL] = mkArm(1), [shR, elR, haR] = mkArm(-1);
  const [hiL, knL, ftL] = mkLeg(1), [hiR, knR, ftR] = mkLeg(-1);
  return { root, hips, spine, chest, neck, head, sh: [shL, shR], el: [elL, elR], hand: [haL, haR], hip: [hiL, hiR], knee: [knL, knR], foot: [ftL, ftR], b };
}

// ---------------------------------------------------------------------------
// Faces + common gear
// ---------------------------------------------------------------------------

function face(rig: Rig, o: { eye?: string; brow?: string; lips?: string; glow?: boolean; skinMat?: THREE.Material; brows?: number } = {}) {
  const h = rig.head;
  const eyeY = 0.122, eyeZ = 0.098;
  for (const s of [-1, 1]) {
    if (o.glow) {
      h.add(M(sph(0.016, 10, 8), glowM(o.eye ?? '#ffe28a', 4), s * 0.036, eyeY, eyeZ + 0.004));
    } else {
      h.add(M(sph(0.017, 12, 10), plain('#f4efe8', 0.3), s * 0.036, eyeY, eyeZ));
      h.add(M(sph(0.0095, 10, 8), plain(o.eye ?? '#3b2a1e', 0.2), s * 0.036, eyeY, eyeZ + 0.011));
    }
    const brow = M(bx(0.036, 0.008 * (o.brows ?? 1), 0.012), plain(o.brow ?? '#3a2a1f', 0.8), s * 0.037, eyeY + 0.026, eyeZ + 0.006);
    brow.rotation.z = s * -0.12;
    h.add(brow);
  }
  if (o.skinMat) {
    const nose = new THREE.ConeGeometry(0.014, 0.04, 8); nose.rotateX(Math.PI / 2 + 0.5);
    h.add(M(nose, o.skinMat, 0, eyeY - 0.024, eyeZ + 0.016));
    h.add(M(bx(0.008, 0.012, 0.02), o.skinMat, 0, eyeY + 0.005, eyeZ + 0.008));
  }
  h.add(M(bx(0.04, 0.007, 0.01), plain(o.lips ?? '#7a3a32', 0.5), 0, eyeY - 0.058, eyeZ + 0.008));
}

function hairCap(rig: Rig, mat: THREE.Material, o: { r?: number; back?: number; length?: number; front?: number } = {}) {
  const r = o.r ?? 0.124;
  const cap = shell(r, 0, Math.PI * 2, 0, Math.PI * (o.front ?? 0.38));
  cap.scale(0.9, 1.0, 0.98);
  rig.head.add(M(cap, mat, 0, 0.115, -0.005));
  if (o.length) {
    const back = shell(r * 1.02, Math.PI * 0.1 + Math.PI, Math.PI * 0.8, Math.PI * 0.3, Math.PI * 0.55);
    back.scale(0.95, 1 + o.length, 1.0);
    rig.head.add(M(back, mat, 0, 0.11 - o.length * 0.08, -0.01));
  }
}

function star3d(r: number, depth = 0.01, inner = 0.42) {
  const sh = new THREE.Shape();
  for (let k = 0; k < 10; k++) {
    const a = Math.PI / 2 + (k * Math.PI) / 5;
    const rr = k % 2 ? r * inner : r;
    if (k === 0) sh.moveTo(Math.cos(a) * rr, Math.sin(a) * rr); else sh.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
  }
  return new THREE.ExtrudeGeometry(sh, { depth, bevelEnabled: false });
}

function shieldTexture(kind: 'valor' | 'guardsman' | 'agent' | 'mask') {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 512;
  const g = cv.getContext('2d')!;
  const rings: Record<string, string[]> = {
    valor: ['#b5122a', '#f2f2f2', '#b5122a', '#1d3a8a'],
    guardsman: ['#9a1414', '#c9a03a', '#b51818', '#b51818'],
    agent: ['#2a2d33', '#4a5058', '#2a2d33', '#1b1d21'],
    mask: ['#4a4f57', '#2b2f35', '#5b616a', '#2b2f35'],
  };
  rings[kind].forEach((c, k) => {
    g.fillStyle = c; g.beginPath(); g.arc(256, 256, 256 * (1 - k * 0.2), 0, Math.PI * 2); g.fill();
  });
  if (kind !== 'mask') drawEmblem(g, 'star', 256, 256, 100, kind === 'guardsman' ? '#f0c040' : kind === 'agent' ? '#c7cdd4' : '#f6f6f6', '#000');
  // scuffs
  for (let k = 0; k < 240; k++) { g.fillStyle = `rgba(255,255,255,${Math.random() * 0.05})`; g.fillRect(Math.random() * 512, Math.random() * 512, Math.random() * 30, 1); }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function shield(kind: 'valor' | 'guardsman' | 'agent' | 'mask', r = 0.3) {
  const g = new THREE.CylinderGeometry(r, r, 0.035, 48, 1);
  const face = new THREE.MeshPhysicalMaterial({ map: shieldTexture(kind), roughness: 0.32, metalness: 0.55, clearcoat: 1, clearcoatRoughness: 0.15 });
  const back = metal('#8d9298', 0.4);
  const m = new THREE.Mesh(g, [back, face, back]);
  m.castShadow = true;
  m.userData.keep = true;
  // dish it slightly toward the viewer
  return m;
}

function hammer(scale = 1) {
  const g = new THREE.Group();
  g.add(M(cy(0.022 * scale, 0.024 * scale, 0.34 * scale, 10), leather('#5a3b22'), 0, -0.17 * scale, 0));
  const head = bx(0.22 * scale, 0.12 * scale, 0.13 * scale);
  g.add(M(head, metal('#9aa0a6', 0.45), 0, 0.02 * scale, 0));
  g.add(M(bx(0.23 * scale, 0.02 * scale, 0.14 * scale), metal('#6c7177', 0.5), 0, 0.02 * scale, 0));
  g.add(M(cy(0.03 * scale, 0.03 * scale, 0.04 * scale, 10), metal('#7d8288'), 0, -0.36 * scale, 0));
  return g;
}

function cape(rig: Rig, color: string, len = 0.9, width = 0.44) {
  const g = new THREE.PlaneGeometry(width, len, 6, 14);
  g.translate(0, -len / 2, 0);
  const p = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) { const k = -p.getY(i) / len; p.setX(i, p.getX(i) * (1 + k * 0.6)); p.setZ(i, -Math.abs(p.getX(i)) * 0.15); }
  g.computeVertexNormals();
  const m = M(g, capeMat(color), 0, 0.16, -0.085);
  m.userData.keep = true;
  rig.chest.add(m);
  rig.cape = m;
  return m;
}

// ---------------------------------------------------------------------------
// Costumes
// ---------------------------------------------------------------------------

type Dress = (variant: 'drive' | 'stand') => { rig: Rig; extras?: THREE.Object3D[]; carAccessory?: (acc: THREE.Group, seatY: number) => void };

const DRESS: Record<string, Dress> = {
  maverick: () => {
    const red = armor('#b3121d', 0.7, 0.24), gold = armor('#d9a440', 1, 0.3), glow = glowM('#c8f4ff', 5);
    const rig = buildRig({ torso: red, arm: gold, fore: red, hand: red, thigh: gold, shin: red, foot: red, neck: metal('#3a3a3e'), head: red }, 1.05);
    // helmet: red shell + gold faceplate with glowing eye slits
    const helm = sph(0.128, 28, 22); helm.scale(0.9, 1.02, 0.98);
    rig.head.add(M(helm, red, 0, 0.112, -0.005));
    const fp = shell(0.131, -Math.PI * 0.32 + Math.PI / 2 - Math.PI / 2, Math.PI * 0.64, Math.PI * 0.22, Math.PI * 0.6);
    fp.rotateY(Math.PI / 2 - Math.PI * 0.0); fp.scale(0.88, 1.0, 1.0);
    rig.head.add(M(fp, gold, 0, 0.106, 0.004));
    for (const s of [-1, 1]) {
      const e = M(bx(0.042, 0.011, 0.012), glow, s * 0.036, 0.13, 0.131);
      e.rotation.z = s * 0.2;
      rig.head.add(e);
    }
    rig.head.add(M(bx(0.05, 0.005, 0.012), metal('#3a2a10'), 0, 0.07, 0.127));
    // chest emitter + abdomen plates + pauldrons + palm repulsors
    const em = cy(0.034, 0.034, 0.012, 24); em.rotateX(Math.PI / 2);
    rig.spine.add(M(em, glow, 0, 0.34, 0.118));
    const ring = new THREE.TorusGeometry(0.042, 0.01, 8, 24);
    rig.spine.add(M(ring, gold, 0, 0.34, 0.116));
    for (let k = 0; k < 3; k++) rig.spine.add(M(bx(0.15 - k * 0.012, 0.03, 0.03), gold, 0, 0.2 - k * 0.045, 0.098 + k * 0.002));
    for (const s of [0, 1]) {
      const pd = shell(0.075, 0, Math.PI * 2, 0, Math.PI * 0.5); pd.scale(1.1, 0.8, 1.1);
      rig.sh[s].add(M(pd, red, 0, 0.012, 0));
      rig.hand[s].add(M(sph(0.016, 10, 8), glow, 0, -0.03, 0.03));
    }
    return { rig };
  },

  valor: (v) => {
    const navy = fabric('#1f3466', 0.7), red = fabric('#b22234', 0.6), white = fabric('#f1f1f1', 0.5), brown = leather('#5a3b22'), sk = skin('#e2ae8b');
    const rig = buildRig({ torso: navy, arm: navy, hand: brown, thigh: navy, foot: brown, head: sk, neck: navy }, 1.1, 0, 1.08);
    face(rig, { eye: '#3a6ea8', brow: '#7a5a34', skinMat: sk });
    // cowl: covers top/back, leaves the jaw; white "V" + temple wings
    const cowl = shell(0.126, 0, Math.PI * 2, 0, Math.PI * 0.43); cowl.scale(0.9, 1.0, 0.98);
    rig.head.add(M(cowl, navy, 0, 0.108, -0.004));
    const cowlBack = shell(0.126, Math.PI * 0.85, Math.PI * 1.3, Math.PI * 0.4, Math.PI * 0.38); cowlBack.scale(0.9, 1.0, 0.98);
    rig.head.add(M(cowlBack, navy, 0, 0.108, -0.004));
    for (const s of [-1, 1]) {
      const vb = M(bx(0.012, 0.045, 0.01), white, s * 0.011, 0.19, 0.105); vb.rotation.z = s * 0.38; rig.head.add(vb);
      const wing = new THREE.ConeGeometry(0.018, 0.07, 3); wing.rotateZ(s * -1.9); wing.scale(1, 1, 0.3);
      rig.head.add(M(wing, white, s * 0.108, 0.15, 0.0));
    }
    // star + stripes + harness
    const st = star3d(0.05, 0.012); rig.spine.add(M(st, white, 0, 0.35, 0.108));
    for (let k = 0; k < 6; k++) rig.spine.add(M(bx(0.018, 0.13, 0.012), k % 2 ? white : red, -0.045 + k * 0.018, 0.2, 0.094));
    for (const s of [-1, 1]) { const st2 = M(bx(0.02, 0.36, 0.012), brown, s * 0.07, 0.3, 0.1); st2.rotation.z = s * 0.35; rig.spine.add(st2); }
    rig.spine.add(M(bx(0.29, 0.035, 0.2), brown, 0, 0.05, 0));
    // shield on the back
    const sh = shield('valor', 0.27);
    sh.rotation.x = -Math.PI / 2;
    sh.position.set(0, 0.28, -0.13);
    rig.spine.add(sh);
    return {
      rig,
      carAccessory: (acc) => {
        const s2 = shield('valor', 0.42);
        s2.rotation.x = Math.PI / 2;
        s2.position.set(0, 1.0, 2.66);
        acc.add(s2);
      },
      extras: v === 'stand' ? [] : undefined,
    };
  },

  thorvald: () => {
    const dark = leather('#2a2b30'), silver = metal('#c9ccd2', 0.25), sk = skin('#e8b896'), blond = hairM('#d4ae58');
    const rig = buildRig({ torso: dark, arm: dark, fore: silver, hand: sk, thigh: dark, foot: dark, head: sk, neck: sk }, 1.18, 0, 1.12);
    face(rig, { eye: '#4a86c8', brow: '#a8843c', skinMat: sk });
    hairCap(rig, blond, { length: 1.1 });
    const beard = shell(0.121, Math.PI * 0.08, Math.PI * 0.84, Math.PI * 0.6, Math.PI * 0.24);
    beard.scale(0.9, 1.05, 1.0);
    rig.head.add(M(beard, hairM('#9c7a34'), 0, 0.11, 0.004));
    for (let r = 0; r < 2; r++) for (let c = 0; c < 3; c++) {
      const d = cy(0.026, 0.026, 0.012, 18); d.rotateX(Math.PI / 2);
      rig.spine.add(M(d, silver, (r ? 1 : -1) * 0.06, 0.38 - c * 0.07, 0.11));
    }
    rig.spine.add(M(bx(0.3, 0.04, 0.2), leather('#3a2a1c'), 0, 0.06, 0));
    for (const s of [-1, 1]) rig.chest.add(M(cy(0.03, 0.03, 0.02, 16).rotateX(Math.PI / 2), silver, s * 0.15, 0.13, -0.06));
    cape(rig, '#8f1010', 0.95, 0.5);
    return {
      rig,
      carAccessory: (acc, seatY) => {
        const h = hammer(2.2);
        h.rotation.set(0.5, 0, Math.PI / 2);
        h.position.set(0, seatY + 0.6, -1.9);
        acc.add(h);
      },
    };
  },

  bulk: () => {
    const green = skin('#4f8a2c'), purple = fabric('#5b2a86', 0.8), hair = hairM('#151515');
    const rig = buildRig({ torso: green, arm: green, hand: green, thigh: purple, shin: green, foot: green, head: green }, 1.65, 0, 1.25, 1.05);
    face(rig, { eye: '#5aff3a', brow: '#122a0a', skinMat: green, brows: 2, lips: '#1a3010' });
    rig.head.add(M(bx(0.11, 0.025, 0.04), green, 0, 0.152, 0.088)); // brow ridge
    hairCap(rig, hair, { front: 0.38 });
    // torn shorts hem
    for (const s of [0, 1]) for (let k = 0; k < 5; k++) {
      const t = new THREE.ConeGeometry(0.02, 0.06, 4); t.rotateX(Math.PI);
      const a = (k / 5) * Math.PI * 2;
      rig.hip[s].add(M(t, purple, Math.cos(a) * 0.075, -0.3, Math.sin(a) * 0.075));
    }
    return { rig };
  },

  viper: () => {
    const black = leather('#121214'), belt = leather('#1d1d20'), sk = skin('#f0c8b0'), red = hairM('#a3261a');
    const rig = buildRig({ torso: black, arm: black, hand: black, thigh: black, foot: black, head: sk, neck: black }, 0.92, 0, 0.95);
    face(rig, { eye: '#3f7a4a', brow: '#7a2416', lips: '#a2443c', skinMat: sk });
    hairCap(rig, red, { length: 0.75 });
    for (const s of [-1, 1]) { const side = shell(0.13, s > 0 ? -Math.PI * 0.1 : Math.PI * 0.7, Math.PI * 0.4, Math.PI * 0.25, Math.PI * 0.5); rig.head.add(M(side, red, 0, 0.1, 0)); }
    rig.spine.add(M(bx(0.25, 0.035, 0.18), belt, 0, 0.07, 0));
    const fang = new THREE.ConeGeometry(0.022, 0.05, 3); fang.rotateZ(Math.PI);
    for (const s of [-1, 1]) rig.spine.add(M(fang, glowM('#ff2a1a', 1.6), s * 0.016, 0.07, 0.095));
    for (const s of [0, 1]) {
      rig.el[s].add(M(cy(0.04, 0.04, 0.07, 14), metal('#2a2c30'), 0, -0.2, 0));
      rig.el[s].add(M(cy(0.041, 0.041, 0.012, 14), glowM('#4ab8ff', 3), 0, -0.2, 0));
      rig.hip[s].add(M(bx(0.05, 0.12, 0.08), belt, (s ? -1 : 1) * 0.07, -0.18, 0));
    }
    return { rig };
  },

  hawkshot: () => {
    const vest = leather('#26272c'), purple = fabric('#6a2fb0', 0.55), sk = skin('#e3b08d'), pants = fabric('#2b2d33');
    const rig = buildRig({ torso: vest, arm: sk, fore: leather('#18181b'), hand: sk, thigh: pants, foot: leather('#141416'), head: sk, neck: sk }, 1.02);
    face(rig, { eye: '#7f97a8', brow: '#8a7046', skinMat: sk });
    const hair = hairM('#b89a62');
    hairCap(rig, hair, { front: 0.36 });
    for (let k = 0; k < 9; k++) { const sp = new THREE.ConeGeometry(0.018, 0.05, 5); const a = (k / 9) * Math.PI * 1.6 - 0.8; rig.head.add(M(sp, hair, Math.sin(a) * 0.05, 0.225, Math.cos(a) * 0.04 - 0.01)); }
    rig.spine.add(M(bx(0.03, 0.4, 0.012), purple, 0, 0.27, 0.112));
    const glasses = M(bx(0.105, 0.022, 0.012), new THREE.MeshPhysicalMaterial({ color: '#2a0f40', roughness: 0.05, metalness: 0.6, clearcoat: 1 }), 0, 0.124, 0.112);
    rig.head.add(glasses);
    // quiver on the back
    const q = new THREE.Group();
    q.add(M(cy(0.05, 0.045, 0.42, 14), leather('#1b1b1e'), 0, 0, 0));
    q.add(M(cy(0.052, 0.052, 0.025, 14), purple, 0, 0.2, 0));
    for (let k = 0; k < 5; k++) {
      q.add(M(cy(0.004, 0.004, 0.2, 5), plain('#2a2a2a'), (k - 2) * 0.014, 0.3, (k % 2) * 0.012));
      q.add(M(bx(0.012, 0.05, 0.002), purple, (k - 2) * 0.014, 0.38, (k % 2) * 0.012));
    }
    q.rotation.z = -0.4; q.position.set(0.04, 0.3, -0.13);
    rig.spine.add(q);
    return {
      rig,
      carAccessory: (acc) => {
        const bow = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.025, 6, 24, Math.PI * 0.9), carbonBow());
        bow.rotation.set(0, Math.PI / 2, Math.PI / 2 + 0.15);
        bow.position.set(0, 2.5, -0.6);
        acc.add(bow);
      },
    };
  },

  littleviper: () => {
    const shirt = fabric('#17171b'), olive = fabric('#5d6a3a', 0.85), sk = skin('#f2c9b0'), blonde = hairM('#dfc27c');
    const rig = buildRig({ torso: olive, arm: shirt, hand: sk, thigh: shirt, foot: leather('#141416'), head: sk, neck: shirt }, 0.94, 0.15, 0.95);
    face(rig, { eye: '#4f8f86', brow: '#6a5530', skinMat: sk });
    hairCap(rig, blonde, { front: 0.44 });
    const tail = new THREE.CapsuleGeometry(0.03, 0.12, 4, 10);
    const pt = M(tail, blonde, 0, 0.1, -0.12); pt.rotation.x = 0.5; rig.head.add(pt);
    // pockets everywhere
    for (let k = 0; k < 10; k++) {
      const row = Math.floor(k / 4), col = k % 4;
      rig.spine.add(M(bx(0.045, 0.04, 0.02), olive, -0.075 + col * 0.05, 0.36 - row * 0.09, 0.1 + (row === 0 ? 0.004 : 0)));
    }
    return { rig };
  },

  wolf: () => {
    const black = fabric('#18191c', 0.65), vest = leather('#202226'), steelArm = metal('#aab2bb', 0.28), sk = skin('#e8c4ac'), hair = hairM('#2b2018');
    const rig = buildRig({ torso: vest, arm: black, hand: leather('#151517'), thigh: black, foot: leather('#111113'), head: sk, neck: black }, 1.08);
    face(rig, { eye: '#7a92a4', brow: '#2b2018', skinMat: sk });
    hairCap(rig, hair, { length: 0.5 });
    // left arm is metal: replace the sleeve with segmented plates
    const L = 0; // model +x side
    rig.sh[L].clear();
    rig.sh[L].add(M(sph(0.064), steelArm));
    for (let k = 0; k < 7; k++) rig.sh[L].add(M(cy(0.05 - k * 0.002, 0.052 - k * 0.002, 0.034, 18), steelArm, 0, -0.02 - k * 0.036, 0));
    const st = star3d(0.03, 0.006); st.rotateY(Math.PI / 2);
    rig.sh[L].add(M(st, glowM('#c0141a', 0.6), 0.05, -0.09, 0));
    const el = new THREE.Group(); el.position.set(0, -0.26, 0); rig.sh[L].add(el); rig.el[L] = el;
    for (let k = 0; k < 7; k++) el.add(M(cy(0.042 - k * 0.002, 0.044 - k * 0.002, 0.032, 18), steelArm, 0, -0.02 - k * 0.034, 0));
    const hand = new THREE.Group(); hand.position.set(0, -0.255, 0); el.add(hand); rig.hand[L] = hand;
    const hg = sph(0.048, 14, 10); hg.scale(0.8, 1.15, 0.95); hand.add(M(hg, steelArm));
    // bandolier
    const band = M(bx(0.025, 0.42, 0.012), leather('#2b2b2f'), 0, 0.27, 0.105); band.rotation.z = 0.6; rig.spine.add(band);
    return { rig };
  },

  guardsman: () => {
    const red = new THREE.MeshPhysicalMaterial({ color: '#c21a1a', roughness: 0.45, clearcoat: 0.5, sheen: 0.4, sheenColor: new THREE.Color('#ff8080') });
    const gold = metal('#e2b23c', 0.35), sk = skin('#e8a58a'), grey = hairM('#7a6a5c');
    const rig = buildRig({ torso: red, arm: red, hand: red, thigh: red, foot: leather('#151515'), head: sk, neck: red }, 1.2, 1, 1.05);
    face(rig, { eye: '#3a2a1e', brow: '#5a4a3c', skinMat: sk, brows: 1.8 });
    hairCap(rig, grey, { length: 0.6 });
    const beard = shell(0.13, 0, Math.PI, Math.PI * 0.48, Math.PI * 0.42); beard.scale(0.95, 1.15, 1.08);
    rig.head.add(M(beard, grey, 0, 0.1, 0.008));
    const helm = shell(0.132, 0, Math.PI * 2, 0, Math.PI * 0.4); helm.scale(0.92, 1.0, 1.0);
    rig.head.add(M(helm, red, 0, 0.116, -0.004));
    const hs = star3d(0.022, 0.006); rig.head.add(M(hs, gold, 0, 0.2, 0.086));
    const st = star3d(0.065, 0.012); rig.spine.add(M(st, gold, 0, 0.33, 0.115));
    const sh = shield('guardsman', 0.26); sh.rotation.x = -Math.PI / 2; sh.position.set(0, 0.28, -0.14); rig.spine.add(sh);
    return {
      rig,
      carAccessory: (acc) => {
        for (const s of [-1, 1]) {
          const d = shield('guardsman', 0.36); d.rotation.z = -s * Math.PI / 2; d.position.set(s * 1.04, 1.0, -1.5); acc.add(d);
        }
      },
    };
  },

  agent: () => {
    const black = armor('#17191d', 0.3, 0.5), plate = armor('#262a30', 0.6, 0.35), silver = metal('#b8c0c8', 0.25), sk = skin('#e8b896'), blond = hairM('#d9bf7a');
    const rig = buildRig({ torso: plate, arm: black, hand: black, thigh: black, foot: leather('#101012'), head: sk, neck: black }, 1.1, 0, 1.08);
    face(rig, { eye: '#9ec3dc', brow: '#b49a5c', skinMat: sk });
    hairCap(rig, blond, { front: 0.34, r: 0.12 });
    const st = star3d(0.052, 0.012); rig.spine.add(M(st, silver, 0, 0.34, 0.114));
    for (let k = 0; k < 4; k++) rig.spine.add(M(bx(0.018, 0.11, 0.01), fabric(k % 2 ? '#d8d2c8' : '#5e1f24'), -0.027 + k * 0.018, 0.19, 0.092));
    for (const s of [0, 1]) { const pd = shell(0.072, 0, Math.PI * 2, 0, Math.PI * 0.5); rig.sh[s].add(M(pd, plate, 0, 0.012, 0)); }
    const sh = shield('agent', 0.27); sh.rotation.x = -Math.PI / 2; sh.position.set(0, 0.28, -0.13); rig.spine.add(sh);
    return { rig };
  },

  glitch: () => {
    const pale = armor('#cfd4da', 0.35, 0.32), under = fabric('#9aa2ab', 0.6), seam = glowM('#8ff6ff', 3.2);
    const rig = buildRig({ torso: pale, arm: under, fore: pale, hand: under, thigh: pale, shin: under, foot: pale, head: pale, neck: under }, 0.94);
    const hood = shell(0.14, Math.PI * 0.75, Math.PI * 1.5, 0, Math.PI * 0.62); hood.scale(0.95, 1.05, 1.05);
    rig.head.add(M(hood, fabric('#bfc5cc', 0.7), 0, 0.105, -0.012));
    const mask = shell(0.123, Math.PI * 0.2, Math.PI * 0.6, Math.PI * 0.18, Math.PI * 0.65);
    rig.head.add(M(mask, armor('#eef1f4', 0.2, 0.2), 0, 0.108, 0.006));
    rig.head.add(M(bx(0.085, 0.012, 0.012), seam, 0, 0.125, 0.112));
    // glowing seams
    for (const s of [-1, 1]) rig.spine.add(M(bx(0.006, 0.38, 0.008), seam, s * 0.06, 0.25, 0.1));
    rig.spine.add(M(bx(0.2, 0.006, 0.008), seam, 0, 0.36, 0.107));
    for (const s of [0, 1]) {
      rig.sh[s].add(M(bx(0.006, 0.22, 0.008), seam, 0, -0.13, 0.05));
      rig.el[s].add(M(bx(0.006, 0.2, 0.008), seam, 0, -0.12, 0.042));
      rig.hip[s].add(M(bx(0.006, 0.34, 0.008), seam, 0, -0.2, 0.07));
    }
    return { rig };
  },

  maskmaster: () => {
    const gun = armor('#3a3f46', 0.6, 0.45), black = fabric('#141518'), silver = metal('#8a929c', 0.35), hoodM = fabric('#1d1f23', 0.85);
    const rig = buildRig({ torso: gun, arm: black, fore: gun, hand: black, thigh: black, shin: gun, foot: leather('#101012'), head: gun, neck: black }, 1.05);
    const helm = sph(0.128, 28, 22); helm.scale(0.9, 1.02, 0.98);
    rig.head.add(M(helm, gun, 0, 0.112, -0.005));
    const face = shell(0.132, Math.PI * 0.18, Math.PI * 0.64, Math.PI * 0.2, Math.PI * 0.62);
    rig.head.add(M(face, armor('#bdb7aa', 0.2, 0.5), 0, 0.106, 0.004));
    rig.head.add(M(bx(0.1, 0.03, 0.02), glowM('#ff5a2a', 0.9), 0, 0.128, 0.118));
    for (let k = 0; k < 7; k++) rig.head.add(M(bx(0.006, 0.035, 0.012), silver, -0.027 + k * 0.009, 0.068, 0.118));
    const hood = shell(0.145, Math.PI * 0.75, Math.PI * 1.5, 0, Math.PI * 0.62);
    rig.head.add(M(hood, hoodM, 0, 0.1, -0.015));
    for (const s of [0, 1]) { const pd = shell(0.075, 0, Math.PI * 2, 0, Math.PI * 0.5); pd.scale(1.15, 0.85, 1.15); rig.sh[s].add(M(pd, gun, 0, 0.012, 0)); }
    const sh = shield('mask', 0.25); sh.rotation.x = -Math.PI / 2; sh.position.set(0, 0.26, -0.13); rig.spine.add(sh);
    const sword = new THREE.Group();
    sword.add(M(cy(0.012, 0.012, 0.14, 8), leather('#1a1a1a'), 0, 0, 0));
    sword.add(M(bx(0.1, 0.015, 0.02), silver, 0, -0.07, 0));
    sword.add(M(sph(0.016, 8, 6), silver, 0, 0.075, 0));
    sword.rotation.z = 0.5; sword.position.set(-0.12, 0.5, -0.15);
    rig.spine.add(sword);
    return { rig };
  },

  sentinel: () => {
    const gold = armor('#e0a92a', 0.85, 0.24), navy = fabric('#1b2a55', 0.55), sk = skin('#f0c890'), hair = hairM('#f2d27a');
    const rig = buildRig({ torso: gold, arm: navy, hand: gold, thigh: navy, foot: gold, head: sk, neck: navy }, 1.08, 0, 1.08);
    face(rig, { eye: '#fff0b0', brow: '#c8a04a', skinMat: sk, glow: true });
    hairCap(rig, hair, { front: 0.4 });
    const swoop = shell(0.13, Math.PI * 0.25, Math.PI * 0.5, 0, Math.PI * 0.3);
    rig.head.add(M(swoop, hair, 0, 0.125, -0.01));
    for (const s of [-1, 1]) rig.spine.add(M(bx(0.05, 0.3, 0.16), navy, s * 0.13, 0.25, 0));
    for (let k = 0; k < 7; k++) {
      const ray = M(bx(0.008, 0.07, 0.006), glowM('#ffe9a0', 2.4), 0, 0.34, 0.112);
      ray.rotation.z = (k - 3) * 0.32; ray.translateY(0.04);
      rig.spine.add(ray);
    }
    for (const s of [0, 1]) rig.el[s].add(M(cy(0.044, 0.04, 0.12, 14), gold, 0, -0.18, 0));
    cape(rig, '#1b2a55', 0.62, 0.42);
    // aura
    const aura = new THREE.Mesh(new THREE.SphereGeometry(0.5, 16, 12), new THREE.MeshBasicMaterial({ color: '#ffd76a', transparent: true, opacity: 0.08, blending: THREE.AdditiveBlending, depthWrite: false }));
    aura.position.y = 0.3;
    rig.spine.add(aura);
    return { rig };
  },
};

function carbonBow() { return new THREE.MeshPhysicalMaterial({ color: '#141418', roughness: 0.3, metalness: 0.4, clearcoat: 1 }); }

// ---------------------------------------------------------------------------
// Poses
// ---------------------------------------------------------------------------

function poseDrive(r: Rig) {
  r.spine.rotation.x = -0.12;
  for (const s of [0, 1]) {
    const side = s === 0 ? 1 : -1;
    r.hip[s].rotation.set(-1.5, 0, side * 0.08);
    r.knee[s].rotation.x = 1.35;
    r.foot[s].rotation.x = 0.2;
    r.sh[s].rotation.set(-1.05, 0, side * 0.12);
    r.el[s].rotation.set(-0.75, 0, 0);
  }
  r.neck.rotation.x = 0.08;
  if (r.cape) { r.cape.rotation.x = 1.25; r.cape.position.y = 0.2; }
}

function poseStand(r: Rig, id: string) {
  for (const s of [0, 1]) {
    const side = s === 0 ? 1 : -1;
    r.hip[s].rotation.set(0, 0, side * 0.1);
    r.foot[s].rotation.set(0, side * 0.25, 0);
    r.sh[s].rotation.set(0.05, 0, side * 0.28);
    r.el[s].rotation.set(-0.35, 0, 0);
  }
  // fists on hips for the swaggering ones
  if (['maverick', 'guardsman', 'littleviper', 'sentinel', 'valor'].includes(id)) {
    for (const s of [0, 1]) { const side = s === 0 ? 1 : -1; r.sh[s].rotation.set(0.25, 0, side * 0.62); r.el[s].rotation.set(-1.9, side * 0.4, 0); }
  }
  if (id === 'bulk') { for (const s of [0, 1]) { const side = s === 0 ? 1 : -1; r.sh[s].rotation.set(0.2, 0, side * 0.45); r.el[s].rotation.set(-0.9, 0, side * 0.2); } r.spine.rotation.x = 0.18; r.neck.rotation.x = 0.2; }
  if (id === 'thorvald') {
    const h = hammer(1.1);
    h.rotation.set(Math.PI, 0, 0);
    h.position.set(0, -0.06, 0);
    r.hand[1].add(h);
    r.sh[1].rotation.set(0.1, 0, -0.18);
  }
  if (id === 'hawkshot') {
    const bow = new THREE.Mesh(new THREE.TorusGeometry(0.45, 0.014, 6, 24, Math.PI * 0.9), carbonBow());
    bow.rotation.set(0, Math.PI / 2, Math.PI / 2 - Math.PI * 0.45);
    bow.position.set(0, -0.04, 0.02);
    r.hand[0].add(bow);
  }
  if (id === 'viper' || id === 'maskmaster' || id === 'wolf') {
    r.hip[0].rotation.z = 0.25; r.hip[1].rotation.z = -0.25; r.knee[0].rotation.x = 0.3; r.hips.position.y -= 0.03;
  }
  if (r.cape) { r.cape.rotation.x = 0.12; }
}


/**
 * Collapse each joint's static meshes into one mesh per material, so a hero costs a handful
 * of draw calls instead of dozens. Joints keep their transforms, so posing still works.
 */
function mergeRig(root: THREE.Object3D) {
  const groups: THREE.Object3D[] = [];
  root.traverse((o) => { if (!(o as THREE.Mesh).isMesh) groups.push(o); });
  for (const g of groups) {
    const byMat = new Map<THREE.Material, THREE.Mesh[]>();
    for (const c of g.children) {
      const me = c as THREE.Mesh;
      if (!me.isMesh || me.children.length || me.userData.keep || Array.isArray(me.material)) continue;
      if (!byMat.has(me.material as THREE.Material)) byMat.set(me.material as THREE.Material, []);
      byMat.get(me.material as THREE.Material)!.push(me);
    }
    for (const [mat, list] of byMat) {
      if (list.length < 2) continue;
      const geos = list.map((me) => { me.updateMatrix(); const x = me.geometry.clone(); x.applyMatrix4(me.matrix); return x; });
      const merged = new THREE.Mesh(merge(geos), mat);
      merged.castShadow = true;
      for (const me of list) g.remove(me);
      g.add(merged);
    }
  }
}

export interface HeroFigure { root: THREE.Group; rig: Rig }

/** A hero sitting at the wheel. Attach `root` to the car's seat. */
export function buildDriver(hero: Hero, car: { seat: THREE.Object3D; accessories: THREE.Group; steeringWheel: THREE.Object3D }) {
  const d = DRESS[hero.id]('drive');
  poseDrive(d.rig);
  const r = d.rig.root;
  // kart-racer proportions: drivers are oversized so you can read them at speed
  const S = hero.id === 'bulk' ? 1.62 : 1.45;
  r.scale.setScalar(S);
  r.position.set(0, -0.84 * S, hero.id === 'bulk' ? -0.12 : -0.06); // hips onto the seat
  mergeRig(r);
  car.seat.add(r);
  // put the steering wheel where the hands ended up
  car.seat.parent!.updateMatrixWorld(true);
  const a = new THREE.Vector3(), b = new THREE.Vector3();
  d.rig.hand[0].getWorldPosition(a); d.rig.hand[1].getWorldPosition(b);
  const mid = a.add(b).multiplyScalar(0.5);
  car.steeringWheel.parent!.worldToLocal(mid);
  car.steeringWheel.position.copy(mid);
  car.steeringWheel.scale.setScalar(S * 0.85);
  d.carAccessory?.(car.accessories, car.seat.position.y);
  r.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.castShadow = true; });
  return d.rig;
}

/** A hero standing in a heroic pose, for the select screen. */
export function buildStanding(hero: Hero): HeroFigure {
  const d = DRESS[hero.id]('stand');
  poseStand(d.rig, hero.id);
  mergeRig(d.rig.root);
  const root = new THREE.Group();
  root.add(d.rig.root);
  root.traverse((o) => { if ((o as THREE.Mesh).isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return { root, rig: d.rig };
}

// ---------------------------------------------------------------------------
// Fremen (set dressing): stillsuit, hooded cloak, face mask, blue-in-blue eyes
// ---------------------------------------------------------------------------

/** A Fremen in a stillsuit. `pose` 'watch' stands still, 'hooks' holds two maker hooks. */
export function buildFremen(seed: number, pose: 'watch' | 'hooks' = 'watch') {
  const tones = ['#4a4038', '#3d3a36', '#554a3e', '#463c33'];
  const cloaks = ['#8a7458', '#6f5e4a', '#9a8466', '#5f4f40'];
  const suit = fabric(tones[seed % tones.length], 0.8);
  const cloak = cloaks[(seed * 3) % cloaks.length];
  const sk = skin(['#c99a78', '#a8785a', '#d8ae8c'][seed % 3]);
  const rig = buildRig({ torso: suit, arm: suit, hand: leather('#2e2925'), thigh: suit, foot: leather('#2a241f'), head: sk, neck: suit }, 0.98);
  // ribbed stillsuit seams
  for (let k = 0; k < 5; k++) rig.spine.add(M(bx(0.27, 0.012, 0.21), leather('#2f2a26'), 0, 0.08 + k * 0.08, 0));
  // eyes: the blue-within-blue of spice addiction
  for (const s of [-1, 1]) rig.head.add(M(sph(0.016, 10, 8), glowM('#3aa8ff', 2.4), s * 0.036, 0.122, 0.1));
  // hood + mask with a nose tube
  const hood = shell(0.142, Math.PI * 0.72, Math.PI * 1.56, 0, Math.PI * 0.6); hood.scale(0.95, 1.06, 1.06);
  rig.head.add(M(hood, fabric(cloak, 0.85), 0, 0.105, -0.01));
  const mask = shell(0.124, Math.PI * 0.12, Math.PI * 0.76, Math.PI * 0.55, Math.PI * 0.3);
  rig.head.add(M(mask, leather('#2e2925'), 0, 0.11, 0.005));
  const tube = new THREE.TorusGeometry(0.03, 0.007, 6, 12, Math.PI);
  const tm = M(tube, plain('#1c1916', 0.5), 0, 0.085, 0.118); tm.rotation.z = Math.PI; rig.head.add(tm);
  cape(rig, cloak, 1.05, 0.5);
  // pose
  for (const s of [0, 1]) { const side = s === 0 ? 1 : -1; rig.hip[s].rotation.z = side * 0.06; rig.sh[s].rotation.set(0.1, 0, side * 0.12); rig.el[s].rotation.x = -0.3; }
  if (pose === 'hooks') {
    for (const s of [0, 1]) {
      const side = s === 0 ? 1 : -1;
      rig.sh[s].rotation.set(-0.9, 0, side * 0.35);
      rig.el[s].rotation.set(-0.6, 0, 0);
      const pole = new THREE.Group();
      pole.add(M(cy(0.014, 0.014, 2.6, 6), leather('#5a4630'), 0, -0.6, 0));
      const hook = new THREE.TorusGeometry(0.12, 0.014, 6, 12, Math.PI * 1.2);
      pole.add(M(hook, metal('#8d9096'), 0, -1.95, 0.1));
      pole.rotation.x = 0.5;
      rig.hand[s].add(pole);
    }
  }
  if (rig.cape) rig.cape.rotation.x = 0.18;
  mergeRig(rig.root);
  const root = new THREE.Group();
  root.add(rig.root);
  root.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.castShadow = true; });
  return root;
}

// ---------------------------------------------------------------------------
// Ability props + worm riding
// ---------------------------------------------------------------------------

/** A shield on its own (thrown by Captain Valor / Agent Valor). Face is +Y. */
export function shieldMesh(kind: 'valor' | 'agent' | 'guardsman', r = 0.55) {
  const m = shield(kind, r);
  m.userData.keep = true;
  return m;
}

/**
 * A hero standing on a sandworm's back the way the Fremen do: wide stance, knees bent, leaning back
 * against two maker hooks planted in the worm, cape streaming behind.
 */
export function buildRider(hero: Hero): HeroFigure {
  const d = DRESS[hero.id]('stand');
  const r = d.rig;
  r.hips.position.y -= 0.14;
  r.spine.rotation.x = -0.22;
  r.neck.rotation.x = 0.12;
  for (const s of [0, 1]) {
    const side = s === 0 ? 1 : -1;
    r.hip[s].rotation.set(-0.42 + (s ? 0.5 : 0), 0, side * 0.3); // one foot forward, one back
    r.knee[s].rotation.x = 0.75;
    r.foot[s].rotation.x = -0.3;
    r.sh[s].rotation.set(-1.15, 0, side * 0.32);
    r.el[s].rotation.set(-0.3, 0, 0);
    // a maker hook in each hand, driven into the worm ahead
    const pole = new THREE.Group();
    pole.add(M(cy(0.016, 0.016, 2.4, 6), leather('#5a4630'), 0, -0.9, 0));
    const hook = new THREE.TorusGeometry(0.13, 0.016, 6, 12, Math.PI * 1.2);
    pole.add(M(hook, metal('#8d9096'), 0, -2.1, 0.1));
    pole.rotation.x = 0.9;
    pole.userData.keep = true;
    r.hand[s].add(pole);
  }
  if (r.cape) r.cape.rotation.x = 1.15;
  mergeRig(r.root);
  const root = new THREE.Group();
  root.add(r.root);
  root.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.castShadow = true; });
  return { root, rig: r };
}
