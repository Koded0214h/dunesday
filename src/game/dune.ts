import * as THREE from 'three';
import { createNoise2D } from 'simplex-noise';
import { loft, merge } from './cars';
import { rockMaterial, pbr, type Smashable } from './props';
import { objectShow } from './wreck';
import { buildFremen } from './heroes';
import { WormBody, buildHead, type Hunter } from './worm';
import { mulberry32, type World, type Collider } from './world';
import { GLSL_NOISE } from './terrain';
import type { Particles } from './fx';

const n2 = createNoise2D(mulberry32(777));
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const SPICE_DUST = new THREE.Color(0.85, 0.42, 0.18);
const SAND = new THREE.Color('#d9a467');
const SAND_PALE = new THREE.Color('#ecc996');
const GLOW = new THREE.Color(2.4, 1.0, 0.25);

function colorAttr(g: THREE.BufferGeometry, f: (x: number, y: number, z: number) => number) {
  const p = g.attributes.position as THREE.BufferAttribute;
  const c = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) { const v = f(p.getX(i), p.getY(i), p.getZ(i)); c[i * 3] = c[i * 3 + 1] = c[i * 3 + 2] = v; }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return g;
}
const shadow = <T extends THREE.Object3D>(o: T) => { o.traverse((c) => { if ((c as THREE.Mesh).isMesh) { c.castShadow = true; c.receiveShadow = true; } }); return o; };

// ---------------------------------------------------------------------------
// The Shield Wall: a colossal escarpment across the northern horizon
// ---------------------------------------------------------------------------

function buildShieldWall(scene: THREE.Scene) {
  const NA = 280, NR = 30, NT = 6;
  const a0 = -Math.PI + 0.32, a1 = -0.32;
  const rows = NR + NT;
  const pos = new Float32Array(NA * rows * 3);
  for (let c = 0; c < NA; c++) {
    const u = c / (NA - 1);
    const th = a0 + (a1 - a0) * u;
    const ends = THREE.MathUtils.smoothstep(u, 0, 0.18) * THREE.MathUtils.smoothstep(1 - u, 0, 0.18);
    const R0 = 840 + 80 * n2(th * 2.5, 1) + 30 * n2(th * 9, 2);
    const H = (190 + 120 * (n2(th * 4, 3) * 0.5 + 0.5)) * (0.25 + 0.75 * ends);
    for (let r = 0; r < rows; r++) {
      let rad: number, y: number;
      if (r < NR) {
        const v = r / (NR - 1);
        y = -15 + (H + 15) * v;
        const buttress = 34 * n2(th * 16, v * 2.2) + 14 * Math.abs(Math.sin(th * 120 + n2(th * 30, v) * 2));
        const talus = -80 * (1 - THREE.MathUtils.smoothstep(v, 0, 0.14));
        const lean = 45 * v * v;
        const ledge = -8 * THREE.MathUtils.smoothstep((v * 5 + n2(th * 6, 9) * 0.3) % 1, 0.8, 0.98);
        rad = R0 + buttress + talus + lean + ledge;
      } else {
        const k = (r - NR + 1) / NT;
        rad = R0 + 45 + 34 * n2(th * 16, 2.2) + k * k * 520;
        y = H + 10 * n2(th * 12, k * 3) - k * 30;
      }
      const i = (r * NA + c) * 3;
      pos[i] = Math.cos(th) * rad; pos[i + 1] = y; pos[i + 2] = Math.sin(th) * rad;
    }
  }
  const idx: number[] = [];
  for (let r = 0; r < rows - 1; r++) for (let c = 0; c < NA - 1; c++) {
    const i0 = r * NA + c, i1 = i0 + 1, i2 = i0 + NA, i3 = i2 + 1;
    idx.push(i0, i1, i2, i1, i3, i2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  colorAttr(g, (_x, y) => 0.5 + 0.5 * THREE.MathUtils.smoothstep(y, -10, 120));
  const m = new THREE.Mesh(g, rockMaterial(3));
  m.receiveShadow = true;
  scene.add(m);
}

// ---------------------------------------------------------------------------
// Arrakeen: the Keep — a stepped megastructure — and the city at the wall's foot
// ---------------------------------------------------------------------------

function buildArrakeen(scene: THREE.Scene, world: World) {
  const rng = mulberry32(99);
  const th = -1.72, R = 690;
  const cx = Math.cos(th) * R, cz = Math.sin(th) * R;
  const by = world.dunes(cx, cz) - 6;
  const yaw = Math.atan2(-cx, -cz); // the Keep faces the desert (toward the circuit)
  const parts: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0) => {
    g.rotateY(ry); g.translate(x, y, z); parts.push(g);
  };
  // the Keep: six slanted tiers, Teotihuacan by way of brutalism
  let y = 0;
  for (let k = 0; k < 6; k++) {
    const rb = 100 - k * 14, h = 17 - k;
    const tier = new THREE.CylinderGeometry((rb - 7) * Math.SQRT2 / 1.41, rb * Math.SQRT2 / 1.41, h, 4, 1);
    tier.rotateY(Math.PI / 4);
    add(tier, 0, y + h / 2, 0);
    y += h;
  }
  add(new THREE.BoxGeometry(26, 26, 34), 0, y + 13, 0);
  for (const s of [-1, 1]) add(new THREE.BoxGeometry(5, 60, 5), s * 12, y + 30, -6);
  // slab towers and wedge blocks
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2 + 0.3;
    const d = 125 + rng() * 40;
    const h = 60 + rng() * 70;
    const tw = new THREE.BoxGeometry(14 + rng() * 10, h, 9 + rng() * 6, 1, 3, 1);
    const tp = tw.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < tp.count; i++) if (tp.getY(i) > 0) tp.setX(i, tp.getX(i) * 0.55);
    add(tw, Math.cos(a) * d, h / 2, Math.sin(a) * d, -a);
  }
  for (let k = 0; k < 70; k++) {
    const a = rng() * Math.PI * 2, d = 110 + rng() * 170;
    const w = 12 + rng() * 34, h = 8 + rng() * 40, dd = 12 + rng() * 30;
    add(new THREE.BoxGeometry(w, h, dd), Math.cos(a) * d, h / 2 - 2, Math.sin(a) * d, rng() * 0.3);
  }
  // the long wall the city shelters behind
  add(new THREE.BoxGeometry(520, 22, 8), 0, 11, 210);
  const g = merge(parts);
  colorAttr(g, (_x, yy) => 0.55 + 0.45 * THREE.MathUtils.smoothstep(yy, -2, 40));
  const city = new THREE.Mesh(g, rockMaterial(1));
  city.position.set(cx, by, cz);
  city.rotation.y = yaw;
  scene.add(city);
  // window slits glowing in the dusk haze
  const win = new THREE.InstancedMesh(new THREE.BoxGeometry(2.6, 0.7, 0.4), new THREE.MeshStandardMaterial({ color: '#000', emissive: '#ffcf8a', emissiveIntensity: 2.2 }), 520);
  const mm = new THREE.Matrix4();
  for (let k = 0; k < 520; k++) {
    const tier = Math.floor(rng() * 6);
    const rb = 100 - tier * 14 - 3;
    const side = Math.floor(rng() * 4);
    const along = (rng() - 0.5) * rb * 1.6;
    const yy = tier * 15.5 + 4 + rng() * 9;
    const local = side === 0 ? V(along, yy, rb) : side === 1 ? V(rb, yy, along) : side === 2 ? V(along, yy, -rb) : V(-rb, yy, along);
    mm.compose(local, new THREE.Quaternion().setFromAxisAngle(V(0, 1, 0), side % 2 ? Math.PI / 2 : 0), V(1, 1, 1));
    win.setMatrixAt(k, mm);
  }
  win.position.copy(city.position);
  win.rotation.y = yaw;
  scene.add(win);
}

// ---------------------------------------------------------------------------
// Ornithopter: an insect-winged aircraft
// ---------------------------------------------------------------------------

export interface Thopter { root: THREE.Group; wings: { pivot: THREE.Group; side: number; phase: number }[]; folded: number }

export function buildThopter(): Thopter {
  const root = new THREE.Group();
  const hull = pbr('#b7ad9c', 0.45, 0.5), dark = pbr('#3a3632', 0.6, 0.4);
  const glassM = new THREE.MeshPhysicalMaterial({ color: '#1c242c', roughness: 0.05, metalness: 0.3, clearcoat: 1, transparent: true, opacity: 0.8 });
  const body = loft([
    { z: -8.5, w: 0.22, y0: 2.0, y1: 2.35, n: 2.4 },
    { z: -4.5, w: 0.45, y0: 1.75, y1: 2.45, n: 2.6 },
    { z: -1.4, w: 1.25, y0: 0.95, y1: 2.85, n: 3.2, tw: 0.8 },
    { z: 1.8, w: 1.35, y0: 0.85, y1: 2.95, n: 3.2, tw: 0.75 },
    { z: 4.0, w: 0.95, y0: 1.05, y1: 2.5, n: 2.6 },
    { z: 5.2, w: 0.25, y0: 1.6, y1: 2.0, n: 2.2 },
  ], 40, 28);
  root.add(new THREE.Mesh(body, hull));
  const canopy = loft([
    { z: 1.6, w: 1.05, y0: 2.0, y1: 2.9, n: 2.6, tw: 0.7 },
    { z: 3.6, w: 0.85, y0: 1.7, y1: 2.6, n: 2.4, tw: 0.7 },
    { z: 5.0, w: 0.3, y0: 1.6, y1: 2.1, n: 2.2 },
  ], 12, 20);
  root.add(new THREE.Mesh(canopy, glassM));
  const det: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) {
    const pod = new THREE.CylinderGeometry(0.42, 0.5, 2.8, 14); pod.rotateX(Math.PI / 2); pod.translate(s * 1.55, 1.7, -1.6); det.push(pod);
    for (const z of [2.2, -2.4]) { const leg = new THREE.BoxGeometry(0.12, 1.1, 0.12); leg.translate(s * 0.95, 0.5, z); det.push(leg); }
    const skid = new THREE.BoxGeometry(0.16, 0.12, 6.4); skid.translate(s * 1.0, 0.0, 0); det.push(skid);
  }
  const fin = new THREE.BoxGeometry(0.08, 1.4, 1.6); fin.translate(0, 2.9, -7.4); det.push(fin);
  root.add(new THREE.Mesh(merge(det), dark));
  // wings: four per side, in two layers, beating out of phase like a dragonfly
  const wingGeo = new THREE.PlaneGeometry(7.2, 1.0, 10, 1);
  const wp = wingGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < wp.count; i++) {
    const x = wp.getX(i) + 3.6, yv = wp.getY(i);
    const t = x / 7.2;
    wp.setXYZ(i, x, yv * (1 - 0.55 * t) * (t > 0.92 ? 1 - (t - 0.92) * 9 : 1), 0);
  }
  wingGeo.rotateX(-Math.PI / 2);
  const membrane = new THREE.MeshStandardMaterial({ color: '#cfc7b8', roughness: 0.45, metalness: 0.35, side: THREE.DoubleSide, transparent: true, opacity: 0.82 });
  const wings: Thopter['wings'] = [];
  for (const side of [-1, 1]) for (const [z, layer] of [[1.0, 0], [-0.9, 0], [1.0, 1], [-0.9, 1]] as const) {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.85, 2.92 + layer * 0.16, z);
    const w = new THREE.Mesh(wingGeo, membrane);
    const holder = new THREE.Group();
    holder.add(w);
    if (side < 0) holder.scale.x = -1;
    holder.rotation.y = side * (layer ? -0.12 : 0.12);
    pivot.add(holder);
    root.add(pivot);
    wings.push({ pivot, side, phase: (z > 0 ? 0 : Math.PI) + layer * 0.6 });
  }
  shadow(root);
  return { root, wings, folded: 0 };
}

function animateThopter(t: Thopter, time: number, fold: number) {
  for (const w of t.wings) {
    const beat = Math.sin(time * 44 + w.phase) * 0.5;
    w.pivot.rotation.z = w.side * ((0.12 + beat) * (1 - fold) - 0.08 * fold);
    w.pivot.rotation.y = -w.side * 1.25 * fold;
  }
}

// ---------------------------------------------------------------------------
// Spice harvester + carryall
// ---------------------------------------------------------------------------

function buildHarvester() {
  const g = new THREE.Group();
  const hull = pbr('#a39072', 0.75, 0.35), dark = pbr('#2b2622', 0.9, 0.2), rust = pbr('#7a4c32', 0.8, 0.4);
  const body = loft([
    { z: -17, w: 9, y0: 6, y1: 14, n: 5 },
    { z: -12, w: 10.5, y0: 5, y1: 17, n: 7, tw: 0.85 },
    { z: 10, w: 10.5, y0: 5, y1: 17, n: 7, tw: 0.85 },
    { z: 17, w: 9, y0: 4, y1: 12, n: 5 },
  ], 16, 28);
  g.add(new THREE.Mesh(body, hull));
  const parts: THREE.BufferGeometry[] = [];
  const top = new THREE.BoxGeometry(13, 6, 18); top.translate(0, 20, -3); parts.push(top);
  const cab = new THREE.BoxGeometry(9, 4.5, 7); cab.translate(0, 24.5, 6); parts.push(cab);
  for (let k = 0; k < 3; k++) { const st = new THREE.CylinderGeometry(1.5, 1.8, 9, 12); st.translate(-4 + k * 4, 27, -9); parts.push(st); }
  const scoop = new THREE.BoxGeometry(20, 4, 9); scoop.rotateX(0.5); scoop.translate(0, 2.5, 20); parts.push(scoop);
  g.add(new THREE.Mesh(merge(parts), hull));
  const trk: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) {
    const tr = loft([{ z: -18, w: 2.4, y0: 0.5, y1: 5, n: 2.4 }, { z: -16, w: 2.6, y0: 0, y1: 6, n: 6 }, { z: 16, w: 2.6, y0: 0, y1: 6, n: 6 }, { z: 18, w: 2.4, y0: 0.5, y1: 5, n: 2.4 }], 8, 16);
    tr.translate(s * 12.5, 0, 0);
    trk.push(tr);
    for (let k = 0; k < 18; k++) { const r = new THREE.BoxGeometry(5.4, 0.5, 0.8); r.translate(s * 12.5, 6.1, -16 + k * 1.9); trk.push(r); }
  }
  g.add(new THREE.Mesh(merge(trk), dark));
  const pipes: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) for (let k = 0; k < 3; k++) { const p = new THREE.CylinderGeometry(0.7, 0.7, 26, 8); p.rotateX(Math.PI / 2); p.translate(s * 10.8, 9 + k * 2.2, -1); pipes.push(p); }
  g.add(new THREE.Mesh(merge(pipes), rust));
  const win = new THREE.Mesh(new THREE.BoxGeometry(8, 1.2, 0.2), new THREE.MeshStandardMaterial({ color: '#000', emissive: '#ffcf8a', emissiveIntensity: 2 }));
  win.position.set(0, 25.2, 9.6);
  g.add(win);
  shadow(g);
  return g;
}

function buildCarryall() {
  const g = new THREE.Group();
  const hull = pbr('#4b4e53', 0.5, 0.55), dark = pbr('#26282b', 0.6, 0.5);
  const parts: THREE.BufferGeometry[] = [];
  parts.push(loft([{ z: -18, w: 4, y0: -1, y1: 2, n: 3 }, { z: -10, w: 7, y0: -2, y1: 3, n: 4 }, { z: 12, w: 7, y0: -2, y1: 3, n: 4 }, { z: 20, w: 3, y0: -0.5, y1: 1.5, n: 2.6 }], 16, 20));
  for (const z of [-8, 8]) { const arm = new THREE.BoxGeometry(62, 1.6, 5); arm.translate(0, 1, z); parts.push(arm); }
  for (const [x, z] of [[-14, -11], [14, -11], [-14, 11], [14, 11]]) { const leg = new THREE.BoxGeometry(1.4, 9, 1.4); leg.translate(x, -6, z); parts.push(leg); const claw = new THREE.BoxGeometry(3, 1, 3); claw.translate(x, -10.5, z); parts.push(claw); }
  g.add(new THREE.Mesh(merge(parts), hull));
  const rotors: THREE.Object3D[] = [];
  for (const [x, z] of [[-31, -8], [31, -8], [-31, 8], [31, 8]]) {
    const duct = new THREE.Mesh(new THREE.CylinderGeometry(6.4, 6.4, 2.6, 28, 1, true), dark);
    duct.material.side = THREE.DoubleSide;
    duct.position.set(x, 1, z);
    g.add(duct);
    const rot = new THREE.Group();
    for (let k = 0; k < 3; k++) { const b = new THREE.Mesh(new THREE.BoxGeometry(11.6, 0.15, 1.2), dark); b.rotation.y = (k / 3) * Math.PI; rot.add(b); }
    rot.position.set(x, 1.2, z);
    g.add(rot);
    rotors.push(rot);
  }
  shadow(g);
  return { root: g, rotors };
}

/**
 * A harvester working the open sand with its carryall on station overhead. Every so often
 * there is wormsign: the carryall drops, grabs the harvester and lifts it clear just before
 * the worm takes the spot — then sets it back down to carry on.
 */
class SpiceHarvest {
  readonly harvester = buildHarvester();
  readonly carry = buildCarryall();
  readonly spot: THREE.Vector3;
  private t = 30;
  private wormDone = false;
  particleRate = 1;

  constructor(scene: THREE.Scene, private world: World, private fx: Particles, private colossus: Hunter, colliders: Collider[]) {
    const tr = world.track;
    const i = tr.cpToSample(29.5);
    let best = tr.pointAt(i, 140);
    for (const lat of [140, -140, 120, -120]) {
      const p = tr.pointAt(i, lat);
      if (Math.abs(p.x) < 430 && Math.abs(p.z) < 430 && tr.nearest(p.x, p.z, 70).i < 0 && Math.hypot(p.x, p.z) > Math.hypot(best.x, best.z) - 1) best = p;
    }
    this.spot = new THREE.Vector3(best.x, world.height(best.x, best.z), best.z);
    this.harvester.position.copy(this.spot);
    this.harvester.rotation.y = tr.yawAt(i) + 0.6;
    scene.add(this.harvester, this.carry.root);
    colliders.push({ x: this.spot.x, z: this.spot.z, r: 22 });
  }

  update(dt: number, time: number, near: THREE.Vector3) {
    const C = 100;
    // wall clock, so every screen in a session sees the same harvester run
    this.t = ((Date.now() / 1000 + 30) % C + C) % C;
    const t = this.t;
    const h = this.harvester, c = this.carry.root, s = this.spot;
    const hover = new THREE.Vector3(s.x + Math.cos(time * 0.2) * 25, s.y + 88 + Math.sin(time * 0.7) * 2, s.z + Math.sin(time * 0.2) * 25);
    const grab = new THREE.Vector3(h.position.x, h.position.y + 39, h.position.z);
    const away = new THREE.Vector3(s.x + 90, s.y + 70, s.z + 40);
    let lifted = 0;
    if (t < 55) { c.position.lerp(hover, 1 - Math.exp(-1.5 * dt)); h.position.lerp(s, 1 - Math.exp(-2 * dt)); this.wormDone = false; }
    else if (t < 61) { c.position.lerp(grab, 1 - Math.exp(-2.5 * dt)); }
    else if (t < 86) {
      lifted = 1;
      c.position.lerp(away, 1 - Math.exp(-0.6 * dt));
      h.position.set(c.position.x, c.position.y - 39, c.position.z);
      if (t > 63 && !this.wormDone) {
        this.wormDone = true;
        const a = Math.random() * Math.PI * 2;
        this.colossus.ambientBreach(s.clone(), new THREE.Vector3(Math.cos(a), 0, Math.sin(a)));
      }
    } else if (t < 93) {
      lifted = 1;
      const down = new THREE.Vector3(s.x, s.y + 39, s.z);
      c.position.lerp(down, 1 - Math.exp(-1.2 * dt));
      h.position.set(c.position.x, c.position.y - 39, c.position.z);
    } else { c.position.lerp(hover, 1 - Math.exp(-1.0 * dt)); h.position.lerp(s, 1 - Math.exp(-3 * dt)); }
    c.rotation.y = h.rotation.y + Math.sin(time * 0.3) * 0.05;
    for (const r of this.carry.rotors) r.rotation.y += dt * 30;
    // dust and spice: plumes from the stacks, a cloud around the treads, a ring of wormsign
    const close = near.distanceToSquared(s) < 600 * 600;
    if (!close || Math.random() > this.particleRate) return;
    const hp = h.position;
    if (!lifted) {
      for (let k = 0; k < 2; k++) {
        const q = new THREE.Vector3(-4 + Math.floor(Math.random() * 3) * 4, 32, -9).applyAxisAngle(V(0, 1, 0), h.rotation.y).add(hp);
        this.fx.emit(q.x, q.y, q.z, 3 + Math.random() * 2, 5 + Math.random() * 3, 2, SPICE_DUST, 0.55, 5 + Math.random() * 4, 4, { grow: 3, gravity: -0.4, drag: 0.4 });
      }
      if (Math.random() < 0.7) this.fx.emit(hp.x + (Math.random() - 0.5) * 34, hp.y + 1, hp.z + (Math.random() - 0.5) * 34, (Math.random() - 0.5) * 4, 2 + Math.random() * 3, (Math.random() - 0.5) * 4, SAND, 0.5, 6, 3, { grow: 2.5, gravity: 0.5 });
    }
    if (t > 50 && t < 63) {
      const a = Math.random() * Math.PI * 2, r = 40 + (63 - t) * 6;
      this.fx.emit(s.x + Math.cos(a) * r, s.y + 0.5, s.z + Math.sin(a) * r, 0, 3 + Math.random() * 4, 0, SAND_PALE, 0.6, 5, 2, { grow: 2.4, gravity: 2 });
    }
  }
}

// ---------------------------------------------------------------------------
// A worm cruising the deep desert with Fremen riders on its back
// ---------------------------------------------------------------------------

class CruisingWorm {
  private body: WormBody;
  private head = buildHead(8);
  private riders: THREE.Group[] = [];
  readonly segs: THREE.Vector3[] = [];
  private s = 0;
  private readonly R = 8;
  private readonly SEG = 34;
  private readonly SP = 3.8;
  particleRate = 1;

  constructor(scene: THREE.Scene, private world: World, private fx: Particles) {
    this.body = new WormBody(this.R, this.SEG);
    for (let i = 0; i < this.SEG; i++) this.segs.push(new THREE.Vector3());
    scene.add(this.body.mesh, this.head.group);
    for (let k = 0; k < 3; k++) {
      const f = buildFremen(k + 7, k === 1 ? 'watch' : 'hooks');
      f.scale.setScalar(1.6);
      scene.add(f);
      this.riders.push(f);
    }
    // cruising with its mouth shut: no teeth on show
    for (const p of this.head.petals) p.rotation.x = 0.06;
    this.head.group.traverse((o) => { if ((o as THREE.InstancedMesh).isInstancedMesh) o.visible = false; });
  }

  private path(s: number, out = new THREE.Vector3()) {
    const ph = s / 440;
    out.set(Math.cos(ph) * (448 + 18 * Math.sin(ph * 3)), 0, Math.sin(ph) * (440 + 16 * Math.cos(ph * 2)));
    const g = Math.abs(out.x) < 495 && Math.abs(out.z) < 495 ? this.world.height(out.x, out.z) : this.world.dunes(out.x, out.z);
    out.y = g;
    return out;
  }

  update(_dt: number, time: number, near: THREE.Vector3, reshape = true) {
    this.s = (Date.now() / 1000) * 26; // wall clock: the riders are in the same place on every screen
    const R = this.R;
    for (let i = 0; i < this.SEG; i++) {
      const p = this.path(this.s - i * this.SP, this.segs[i]);
      p.y += -0.42 * R + 0.12 * R * Math.sin(time * 1.3 - i * 0.35);
    }
    this.segs[0].y += 0.5 * R;
    this.segs[1].y += 0.25 * R;
    if (reshape) this.body.update(this.segs);
    const fwd = this.segs[0].clone().sub(this.segs[1]).normalize();
    this.head.group.position.copy(this.segs[0]);
    this.head.group.lookAt(this.segs[0].clone().add(fwd));
    const yaw = Math.atan2(fwd.x, fwd.z);
    this.riders.forEach((f, k) => {
      const sp = this.segs[3 + k];
      f.position.set(sp.x, sp.y + R * 1.02, sp.z);
      f.rotation.y = yaw + (k === 1 ? 0.3 : 0);
    });
    // sand thrown off where the body ploughs through the dunes
    if (near.distanceToSquared(this.segs[6]) > 700 * 700 || Math.random() > this.particleRate) return;
    for (let k = 0; k < 3; k++) {
      const i = Math.floor(Math.random() * 12);
      const a = this.segs[i], b = this.segs[i + 1];
      const d = a.clone().sub(b).normalize();
      const side = Math.random() < 0.5 ? -1 : 1;
      const rx = -d.z * side, rz = d.x * side;
      const g = a.y + 0.42 * R;
      this.fx.emit(a.x + rx * R, g, a.z + rz * R, rx * 7 + d.x * 4, 5 + Math.random() * 6, rz * 7 + d.z * 4, Math.random() < 0.5 ? SAND : SAND_PALE, 0.6, 4 + Math.random() * 3, 2, { grow: 2.4, gravity: 6 });
    }
  }
}

// ---------------------------------------------------------------------------
// Coriolis storm on the eastern horizon
// ---------------------------------------------------------------------------

function buildStorm(scene: THREE.Scene) {
  const geo = new THREE.CylinderGeometry(1750, 1750, 700, 96, 1, true, Math.PI / 2 - 0.62, 1.24);
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false,
    uniforms: { uTime: { value: 0 } },
    vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform float uTime; varying vec2 vUv;
      ${GLSL_NOISE}
      void main() {
        vec2 q = vec2(vUv.x * 9.0, vUv.y * 4.0);
        float d = fbm(q + vec2(uTime * 0.012, -uTime * 0.02)) + 0.5 * fbm(q * 2.3 - vec2(uTime * 0.03, uTime * 0.01));
        float top = 0.55 + 0.25 * fbm(vec2(vUv.x * 5.0 + uTime * 0.01, 3.0));
        float a = smoothstep(-0.25, 0.55, d) * (1.0 - smoothstep(top - 0.15, top + 0.05, vUv.y));
        a *= smoothstep(0.0, 0.18, vUv.x) * smoothstep(1.0, 0.82, vUv.x) * 0.85;
        vec3 c = mix(vec3(0.42, 0.28, 0.18), vec3(0.95, 0.74, 0.52), smoothstep(0.0, 0.7, vUv.y) * (0.6 + 0.4 * d));
        gl_FragColor = vec4(c * a, a);
        #include <colorspace_fragment>
      }`,
  });
  mat.blending = THREE.CustomBlending;
  mat.blendSrc = THREE.OneFactor;
  mat.blendDst = THREE.OneMinusSrcAlphaFactor;
  const m = new THREE.Mesh(geo, mat);
  m.position.y = 240;
  m.renderOrder = -5;
  m.frustumCulled = false;
  scene.add(m);
  return mat;
}

// ---------------------------------------------------------------------------
// Spaceport beside the start, thumpers in the deep desert
// ---------------------------------------------------------------------------

function buildSpaceport(scene: THREE.Scene, world: World, colliders: Collider[], parked: Thopter[]) {
  const t = world.track;
  const concrete = rockMaterial(1);
  const pads: [number, number][] = [[0.15, 38], [0.6, 46], [35.9, 40]];
  pads.forEach(([cp, lat], k) => {
    const i = t.cpToSample(cp);
    const p = t.pointAt(i, t.halfW[i] + lat);
    let hi = -Infinity;
    for (let a = 0; a < 8; a++) hi = Math.max(hi, world.height(p.x + Math.cos(a) * 12, p.z + Math.sin(a) * 12));
    const pad = new THREE.CylinderGeometry(12.5, 13.5, 2.4, 8);
    colorAttr(pad, () => 0.8);
    const m = new THREE.Mesh(pad, concrete);
    m.position.set(p.x, hi - 0.6, p.z);
    m.receiveShadow = true;
    scene.add(m);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(10.5, 0.12, 6, 48), new THREE.MeshStandardMaterial({ color: '#000', emissive: '#ffb05a', emissiveIntensity: 2.2 }));
    ring.rotation.x = Math.PI / 2;
    ring.position.set(p.x, hi + 0.62, p.z);
    scene.add(ring);
    colliders.push({ x: p.x, z: p.z, r: 12 });
    if (k < 2) {
      const th = buildThopter();
      th.root.position.set(p.x, hi + 0.6, p.z);
      th.root.rotation.y = t.yawAt(i) + 2.2 + k;
      animateThopter(th, 0, 1);
      scene.add(th.root);
      parked.push(th);
    }
  });
  // hangar and control tower
  const i = t.cpToSample(0.35);
  const p = t.pointAt(i, t.halfW[i] + 95);
  const gy = world.height(p.x, p.z);
  const hangar = new THREE.BoxGeometry(46, 18, 28, 1, 2, 1);
  const hp = hangar.attributes.position as THREE.BufferAttribute;
  for (let k = 0; k < hp.count; k++) if (hp.getY(k) > 0 && hp.getZ(k) > 0) hp.setY(k, hp.getY(k) - 7);
  hangar.translate(0, 7, 0);
  const tower = new THREE.BoxGeometry(9, 34, 9); tower.translate(34, 15, -6);
  const cab = new THREE.BoxGeometry(14, 5, 14); cab.translate(34, 34, -6);
  const g = merge([hangar, tower, cab]);
  colorAttr(g, (_x, y) => 0.55 + 0.45 * THREE.MathUtils.smoothstep(y, -2, 14));
  const hm = new THREE.Mesh(g, concrete);
  hm.position.set(p.x, gy - 1, p.z);
  hm.rotation.y = t.yawAt(i);
  scene.add(shadow(hm));
  const mouth = new THREE.Mesh(new THREE.PlaneGeometry(30, 10), pbr('#0e0b09', 1));
  mouth.position.set(0, 6, 14.05);
  hm.add(mouth);
  const cabWin = new THREE.Mesh(new THREE.BoxGeometry(14.2, 1.4, 14.2), new THREE.MeshStandardMaterial({ color: '#000', emissive: '#ffcf8a', emissiveIntensity: 1.8 }));
  cabWin.position.set(34, 34.5, -6);
  hm.add(cabWin);
  colliders.push({ x: p.x, z: p.z, r: 26 });
}

interface Thumper { head: THREE.Mesh; base: THREE.Vector3; ph: number }

function buildThumpers(scene: THREE.Scene, world: World): Thumper[] {
  const t = world.track;
  const out: Thumper[] = [];
  const metal = pbr('#5a554e', 0.5, 0.7);
  for (const [cp, lat] of [[28.3, 24], [29.9, -30], [31.6, 28], [32.8, -26]] as const) {
    const i = t.cpToSample(cp);
    const p = t.pointAt(i, (t.halfW[i] + Math.abs(lat)) * Math.sign(lat));
    const y = world.height(p.x, p.z);
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.14, 2.6, 8), metal);
    post.position.set(p.x, y + 1.0, p.z);
    post.rotation.z = 0.12;
    const head = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.7, 12), pbr('#3a3632', 0.6, 0.6));
    head.position.set(p.x, y + 2.2, p.z);
    scene.add(shadow(post), shadow(head));
    out.push({ head, base: new THREE.Vector3(p.x, y, p.z), ph: Math.random() });
  }
  return out;
}

// ---------------------------------------------------------------------------

export interface DuneWorld {
  update(dt: number, time: number, focus: THREE.Vector3, leader: THREE.Vector3): void;
  /** Low tier (phones): cheaper worm reshaping, fewer particles, one less ornithopter. */
  setLowDetail(low: boolean): void;
  /** Parked behind the driver pedestal in the lobby (Arrakis). */
  showroomThopter?: Thopter;
  debug: Record<string, unknown>;
}

/** Crashed ornithopters lying across the road: something to swerve around on the fast stretches. */
function buildWrecks(scene: THREE.Scene, world: World, colliders: Collider[], smash: Smashable[]) {
  const t = world.track;
  const out: THREE.Vector3[] = [];
  const METAL = new THREE.Color('#6a5644');
  for (const [cp, lat, tilt] of [[2.6, 0.35, 0.5], [13.05, -0.4, -0.35], [30.45, -0.3, 0.6]] as const) {
    const i = t.cpToSample(cp);
    const p = t.pointAt(i, lat * t.halfW[i]);
    const th = buildThopter();
    animateThopter(th, 0, 0.35);
    th.wings.forEach((w, k) => { if (k % 2) w.pivot.rotation.z += 0.9 * w.side; }); // snapped wings
    th.root.traverse((o) => { // scorched, dusty
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const mat = (m.material as THREE.MeshStandardMaterial).clone();
      if (mat.color) mat.color.multiplyScalar(0.62).lerp(new THREE.Color('#8a6a4a'), 0.25);
      m.material = mat;
    });
    th.root.position.set(p.x, world.height(p.x, p.z) - 0.4, p.z);
    th.root.rotation.set(0.12, t.yawAt(i) + 1.2 + tilt, tilt * 0.6);
    th.root.scale.setScalar(0.9);
    scene.add(th.root);
    const c = { x: p.x, z: p.z, r: 4.2 };
    colliders.push(c);
    smash.push({ c, show: objectShow(th.root, 4), tint: METAL });
    out.push(new THREE.Vector3(p.x, world.height(p.x, p.z) + 1.5, p.z));
  }
  return out;
}

export function buildDune(scene: THREE.Scene, world: World, fx: Particles, colossus: Hunter, colliders: Collider[], smash: Smashable[]): DuneWorld {
  buildShieldWall(scene);
  buildArrakeen(scene, world);
  const stormMat = buildStorm(scene);
  const parked: Thopter[] = [];
  buildSpaceport(scene, world, colliders, parked);
  const harvest = new SpiceHarvest(scene, world, fx, colossus, colliders);
  const cruiser = new CruisingWorm(scene, world, fx);
  const thumpers = buildThumpers(scene, world);
  const wrecks = buildWrecks(scene, world, colliders, smash);
  const SMOKE = new THREE.Color('#3a332c');

  // three thopters on patrol: over Arrakeen, spotting for the harvester, and shadowing the race
  const flyers = [0, 1, 2].map(() => { const th = buildThopter(); scene.add(th.root); return th; });
  const fState = flyers.map(() => ({ pos: new THREE.Vector3(0, 120, 0), vel: new THREE.Vector3(), yawRate: 0 }));
  const showroomThopter = buildThopter();
  animateThopter(showroomThopter, 0, 1);
  scene.add(showroomThopter.root);

  const target = new THREE.Vector3();
  let low = false;
  let frame = 0;
  return {
    showroomThopter,
    setLowDetail(v) {
      low = v;
      flyers[0].root.visible = !v;
      harvest.particleRate = cruiser.particleRate = v ? 0.4 : 1;
    },
    debug: { cruiser, harvest },
    update(dt, time, focus, leader) {
      stormMat.uniforms.uTime.value = time;
      frame++;
      harvest.update(dt, time, focus);
      // the wrecks are still smouldering
      for (const w of wrecks) {
        if (w.distanceToSquared(focus) > 220 * 220 || Math.random() > (low ? 0.15 : 0.4)) continue;
        fx.emit(w.x + (Math.random() - 0.5) * 2, w.y, w.z + (Math.random() - 0.5) * 2, 0.6, 2.5 + Math.random() * 1.5, 0.3, SMOKE, 0.55, 1.6 + Math.random(), 3.2, { grow: 2.6, gravity: -0.3, drag: 0.4 });
      }
      cruiser.update(dt, time, focus, !low || frame % 3 === 0);
      flyers.forEach((th, k) => {
        if (!th.root.visible) return;
        const st = fState[k];
        if (k === 0) target.set(-120 + Math.cos(time * 0.12) * 190, 120 + Math.sin(time * 0.3) * 10, -560 + Math.sin(time * 0.12) * 120);
        else if (k === 1) target.set(harvest.spot.x + Math.cos(time * 0.25 + 2) * 110, harvest.spot.y + 70, harvest.spot.z + Math.sin(time * 0.25 + 2) * 110);
        else target.set(leader.x + Math.cos(time * 0.17) * 40, leader.y + 34, leader.z + Math.sin(time * 0.17) * 40);
        const desired = target.clone().sub(st.pos);
        const dist = desired.length();
        desired.setLength(Math.min(k === 2 ? 70 : 38, dist * 0.8));
        st.vel.lerp(desired, 1 - Math.exp(-0.9 * dt));
        st.pos.addScaledVector(st.vel, dt);
        const yaw = Math.atan2(st.vel.x, st.vel.z);
        const prevYaw = th.root.rotation.y;
        let dy = yaw - prevYaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        st.yawRate += (dy / Math.max(dt, 1e-3) - st.yawRate) * Math.min(1, 3 * dt);
        th.root.position.copy(st.pos);
        th.root.rotation.set(-st.vel.y * 0.01 + 0.08, prevYaw + dy * Math.min(1, 4 * dt), -st.yawRate * 0.25, 'YXZ');
        animateThopter(th, time + k, 0);
      });
      for (const th of thumpers) {
        const c = (time * 1.1 + th.ph) % 1;
        // the piston winds up slowly, then slams down: thump
        th.head.position.y = th.base.y + 2.2 + (c < 0.85 ? (c / 0.85) * 0.6 : 0.6 * (1 - (c - 0.85) / 0.15));
        if (c > 0.97 && focus.distanceToSquared(th.base) < 250 * 250) {
          for (let k = 0; k < 2; k++) fx.emit(th.base.x + (Math.random() - 0.5), th.base.y + 0.3, th.base.z + (Math.random() - 0.5), (Math.random() - 0.5) * 3, 1.5, (Math.random() - 0.5) * 3, SAND, 0.5, 1.2, 0.9, { grow: 2, gravity: 2 });
        }
      }
      void GLOW;
    },
  };
}
