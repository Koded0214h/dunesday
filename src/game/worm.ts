import * as THREE from 'three';
import type { World } from './world';
import type { Car } from './car';
import type { Particles } from './fx';

type State = 'idle' | 'stalk' | 'tell' | 'breach';

/** Worm decisions, made by the session leader and mirrored on every other screen. */
export type WormEvent =
  | { e: 'hunt'; id: string; side: number; st: number }
  | { e: 'tell'; x: number; z: number; sx: number; sz: number }
  | { e: 'giveup' }
  | { e: 'amb'; x: number; z: number; a: number };

const SAND = new THREE.Color('#d9a066');
const SAND_DARK = new THREE.Color('#a8703f');
const SAND_PALE = new THREE.Color('#ecc996');

// ---------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------

function wormSkin() {
  const m = new THREE.MeshStandardMaterial({ color: '#ffffff', vertexColors: true, roughness: 0.82, metalness: 0.05 });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWN;')
      .replace('#include <defaultnormal_vertex>', '#include <defaultnormal_vertex>\nvWN = normalize(mat3(modelMatrix) * objectNormal);');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWN;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        // sand settles on the upper surfaces; the inside of the mouth is raw flesh
        float dust = smoothstep(0.35, 0.95, vWN.y);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.78, 0.55, 0.33), dust * 0.55);
        if (!gl_FrontFacing) diffuseColor.rgb = vec3(0.42, 0.11, 0.07);`);
  };
  m.side = THREE.DoubleSide;
  return m;
}

/** Tube that is re-skinned along the spine every frame (parallel-transport frames). */
export class WormBody {
  readonly mesh: THREE.Mesh;
  private readonly geo: THREE.BufferGeometry;
  private readonly rings: number;
  private readonly radial = 40;
  private readonly prof: Float32Array; // radius multiplier per vertex
  private readonly centres: THREE.Vector3[] = [];

  constructor(private R: number, segments: number) {
    this.rings = (segments - 1) * 4 + 1;
    const n = this.rings * this.radial;
    const pos = new Float32Array(n * 3);
    const col = new Float32Array(n * 3);
    this.prof = new Float32Array(n);
    const base = new THREE.Color('#6e5440'), plate = new THREE.Color('#8f7458'), groove = new THREE.Color('#2e2018'), belly = new THREE.Color('#a48a6c');
    const c = new THREE.Color();
    const NS = segments * 1.1; // armour rings along the body
    for (let j = 0; j < this.rings; j++) {
      const s = j / (this.rings - 1);
      const taper = (1 - 0.48 * Math.pow(s, 1.25)) * (s > 0.93 ? Math.sqrt(Math.max(0.02, (1 - s) / 0.07)) : 1);
      const k = (s * NS) % 1;
      const ridge = 1 + 0.085 * (1 - k) ** 2.2 - 0.035 * THREE.MathUtils.smoothstep(k, 0.9, 1);
      for (let a = 0; a < this.radial; a++) {
        const th = (a / this.radial) * Math.PI * 2;
        const plates = 1 + 0.03 * Math.abs(Math.sin(th * 6 + Math.floor(s * NS) * 0.9));
        const lump = 1 + 0.025 * Math.sin(th * 13 + s * 40) * Math.sin(s * 23 + th * 3);
        const i = j * this.radial + a;
        this.prof[i] = taper * ridge * plates * lump;
        c.copy(base).lerp(plate, Math.abs(Math.sin(th * 6 + Math.floor(s * NS) * 0.9)) * 0.6);
        c.lerp(groove, THREE.MathUtils.smoothstep(k, 0.86, 1) * 0.75);
        c.lerp(belly, THREE.MathUtils.smoothstep(Math.sin(th), 0.5, 1) * 0.35);
        col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
      }
      this.centres.push(new THREE.Vector3());
    }
    const idx: number[] = [];
    for (let j = 0; j < this.rings - 1; j++) {
      for (let a = 0; a < this.radial; a++) {
        const a2 = (a + 1) % this.radial;
        const i0 = j * this.radial + a, i1 = j * this.radial + a2, i2 = (j + 1) * this.radial + a, i3 = (j + 1) * this.radial + a2;
        idx.push(i0, i2, i1, i1, i2, i3);
      }
    }
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.geo.setIndex(idx);
    this.mesh = new THREE.Mesh(this.geo, wormSkin());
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
      // Catmull-Rom
      const f2 = f * f, f3 = f2 * f;
      C[j].set(0, 0, 0)
        .addScaledVector(p0, -0.5 * f3 + f2 - 0.5 * f)
        .addScaledVector(p1, 1.5 * f3 - 2.5 * f2 + 1)
        .addScaledVector(p2, -1.5 * f3 + 2 * f2 + 0.5 * f)
        .addScaledVector(p3, 0.5 * f3 - 0.5 * f2);
    }
    const pos = this.geo.attributes.position as THREE.BufferAttribute;
    const T = new THREE.Vector3(), N = new THREE.Vector3(), B = new THREE.Vector3();
    for (let j = 0; j < this.rings; j++) {
      const a = C[Math.max(0, j - 1)], b = C[Math.min(this.rings - 1, j + 1)];
      T.subVectors(a, b); // points toward the head
      if (T.lengthSq() < 1e-8) T.set(0, 0, 1);
      T.normalize();
      if (j === 0) {
        N.set(0, 1, 0);
        if (Math.abs(T.y) > 0.95) N.set(1, 0, 0);
      }
      N.addScaledVector(T, -N.dot(T)).normalize();
      B.crossVectors(T, N);
      const cc = C[j];
      for (let k = 0; k < this.radial; k++) {
        const th = (k / this.radial) * Math.PI * 2;
        const r = this.R * this.prof[j * this.radial + k];
        const cs = Math.cos(th) * r, sn = Math.sin(th) * r;
        pos.setXYZ(j * this.radial + k, cc.x + N.x * cs + B.x * sn, cc.y + N.y * cs + B.y * sn, cc.z + N.z * cs + B.z * sn);
      }
    }
    pos.needsUpdate = true;
    this.geo.computeVertexNormals();
  }
}

export interface WormHead { group: THREE.Group; petals: THREE.Group[]; throat: THREE.MeshStandardMaterial }

export function buildHead(R: number): WormHead {
  const group = new THREE.Group();
  const skin = wormSkin();
  const toothMat = new THREE.MeshPhysicalMaterial({ color: '#efe6d2', roughness: 0.25, metalness: 0, clearcoat: 1, emissive: '#ffb070', emissiveIntensity: 0.08 });
  // lip ring
  const lip = new THREE.Mesh(new THREE.TorusGeometry(R * 1.02, R * 0.16, 12, 48), new THREE.MeshStandardMaterial({ color: '#5a4030', roughness: 0.85 }));
  group.add(lip);
  // three petals: curved shells that bloom outward
  const petals: THREE.Group[] = [];
  const L = R * 1.9;
  const pg = new THREE.BufferGeometry();
  {
    const NU = 18, NV = 16;
    const pos: number[] = [], col: number[] = [], idx: number[] = [];
    for (let v = 0; v <= NV; v++) {
      const t = v / NV;
      const span = (Math.PI / 3) * 0.98 * (1 - 0.55 * t * t);
      const rr = R * (1 + 0.18 * t - 0.55 * t * t);
      for (let u = 0; u <= NU; u++) {
        const a = Math.PI / 2 + (u / NU - 0.5) * 2 * span;
        const ridge = 1 + 0.05 * Math.sin((u / NU) * Math.PI * 5) * (1 - t);
        pos.push(Math.cos(a) * rr * ridge, Math.sin(a) * rr * ridge, t * L);
        const g = 0.35 + 0.25 * (1 - t) + 0.12 * Math.sin(t * 30);
        col.push(g * 1.15, g * 0.92, g * 0.72);
      }
    }
    for (let v = 0; v < NV; v++) for (let u = 0; u < NU; u++) {
      const i0 = v * (NU + 1) + u, i1 = i0 + 1, i2 = i0 + NU + 1, i3 = i2 + 1;
      idx.push(i0, i1, i2, i1, i3, i2);
    }
    pg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    pg.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    pg.setIndex(idx);
    pg.computeVertexNormals();
  }
  const toothGeo = new THREE.ConeGeometry(R * 0.045, R * 0.32, 5);
  toothGeo.rotateX(-Math.PI / 2); // points along -z (into the mouth)
  for (let k = 0; k < 3; k++) {
    const hinge = new THREE.Group();
    hinge.rotation.z = (k / 3) * Math.PI * 2;
    const inner = new THREE.Group();
    inner.position.y = R; // hinge at the rim
    const petal = new THREE.Mesh(pg, skin);
    petal.position.y = -R;
    petal.castShadow = true;
    inner.add(petal);
    // teeth lining the inside of the petal
    const rows = 7, per = 9;
    const teeth = new THREE.InstancedMesh(toothGeo, toothMat, rows * per);
    let n = 0;
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
    for (let r = 0; r < rows; r++) {
      const t = 0.12 + (r / rows) * 0.8;
      const span = (Math.PI / 3) * 0.85 * (1 - 0.55 * t * t);
      const rr = R * (1 + 0.18 * t - 0.55 * t * t) * 0.97;
      for (let c = 0; c < per; c++) {
        const a = Math.PI / 2 + (c / (per - 1) - 0.5) * 2 * span;
        const p = new THREE.Vector3(Math.cos(a) * rr, Math.sin(a) * rr - R, t * L);
        e.set(0.5, 0, a - Math.PI / 2);
        q.setFromEuler(e);
        // aim inward toward the mouth axis
        const inward = new THREE.Vector3(-Math.cos(a), -Math.sin(a), -0.6).normalize();
        q.setFromUnitVectors(new THREE.Vector3(0, 0, -1), inward);
        const s = 0.7 + 0.6 * Math.random() * (1 - t * 0.5);
        m.compose(p, q, new THREE.Vector3(s, s, s));
        teeth.setMatrixAt(n++, m);
      }
    }
    inner.add(teeth);
    hinge.add(inner);
    group.add(hinge);
    petals.push(inner);
  }
  // throat: rings of crystal teeth receding into a glowing gullet
  const throatTeeth = new THREE.InstancedMesh(toothGeo, toothMat, 6 * 26);
  {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion();
    let n = 0;
    for (let ring = 0; ring < 6; ring++) {
      const rr = R * (0.92 - ring * 0.08);
      const z = -ring * R * 0.42;
      for (let k = 0; k < 26; k++) {
        const a = (k / 26) * Math.PI * 2 + ring * 0.2;
        const p = new THREE.Vector3(Math.cos(a) * rr, Math.sin(a) * rr, z);
        q.setFromUnitVectors(new THREE.Vector3(0, 0, -1), new THREE.Vector3(-Math.cos(a), -Math.sin(a), -0.9).normalize());
        const s = 1.2 - ring * 0.1;
        m.compose(p, q, new THREE.Vector3(s, s, s));
        throatTeeth.setMatrixAt(n++, m);
      }
    }
  }
  group.add(throatTeeth);
  const throat = new THREE.MeshStandardMaterial({ color: '#2a0a05', emissive: '#ff6a1a', emissiveIntensity: 0.6, roughness: 0.6, side: THREE.BackSide });
  const gullet = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.95, R * 0.25, R * 3, 32, 1, true), throat);
  gullet.rotation.x = Math.PI / 2;
  gullet.position.z = -R * 1.5;
  group.add(gullet);
  return { group, petals, throat };
}

// ---------------------------------------------------------------------------
// Sandworm
// ---------------------------------------------------------------------------

/**
 * It hunts whatever made the most vibration (the car whose tremor maxed out):
 *  stalk  — a travelling sand bulge closes in on the target for a few seconds
 *  tell   — the spot is locked and the sand starts to swirl: swerve now
 *  breach — it erupts where the target was heading, arcs over and dives
 * Rock is safe: reach rock while being stalked and the worm gives up.
 * A `colossal` worm is spectacle only: it breaches far away and never hits anyone.
 */
export class Worm {
  readonly model: { root: THREE.Group };
  readonly mound: THREE.Mesh;
  state: State = 'idle';
  target: Car | null = null;
  ambient = false;
  private t = 0;
  private stalkTime = 2.6;
  private side = new THREE.Vector3();
  private p0 = new THREE.Vector3();
  private dir = new THREE.Vector3();
  private readonly head = new THREE.Vector3();
  private readonly segs: THREE.Vector3[] = [];
  private hit = new Set<Car>();
  private body: WormBody;
  private headModel: WormHead;
  private moundBase: Float32Array;
  readonly moundPos = new THREE.Vector3(0, -100, 0);
  cooldown = 6;
  onHit: (car: Car) => void = () => {};
  onBreach: (pos: THREE.Vector3, colossal: boolean) => void = () => {};
  onGiveUp: (car: Car) => void = () => {};
  /** Authority (the session leader) decides transitions; other screens just mirror them. */
  authority = true;
  /** Fired on the authority for every decision, so it can be broadcast. */
  onEvent: (e: WormEvent) => void = () => {};
  /** Where the last breach erupted (for near-miss checks). */
  readonly lastBreach = new THREE.Vector3(0, -999, 0);

  private readonly R: number;
  private readonly SEG: number;
  private readonly SP: number;
  private readonly arc: number;
  private readonly run: number;
  private readonly dur: number;

  constructor(private world: World, private fx: Particles, readonly colossal = false) {
    this.R = colossal ? 24 : 7.2;
    this.SEG = colossal ? 30 : 38;
    this.SP = colossal ? 13 : 4.2;
    this.arc = colossal ? 150 : 40;
    this.run = colossal ? 420 : 118;
    this.dur = colossal ? 7.5 : 3.6;
    this.body = new WormBody(this.R, this.SEG);
    this.headModel = buildHead(this.R);
    const root = new THREE.Group();
    root.add(this.body.mesh, this.headModel.group);
    root.visible = false;
    this.model = { root };
    for (let i = 0; i < this.SEG; i++) this.segs.push(new THREE.Vector3(0, -400, 0));

    // the travelling sand bulge: a polar grid draped on the dunes every frame
    const NR = 12, NA = 36;
    const pos: number[] = [], col: number[] = [], idx: number[] = [];
    pos.push(0, 0, 0); col.push(0.85, 0.62, 0.4);
    for (let r = 1; r <= NR; r++) for (let a = 0; a < NA; a++) {
      const ang = (a / NA) * Math.PI * 2, rr = r / NR;
      pos.push(Math.cos(ang) * rr, 0, Math.sin(ang) * rr);
      const crack = Math.abs(Math.sin(ang * 7 + r * 1.7)) > 0.93 && r < NR - 1 ? 0.55 : 1;
      col.push(0.87 * crack, 0.63 * crack, 0.4 * crack);
    }
    for (let a = 0; a < NA; a++) idx.push(0, 1 + ((a + 1) % NA), 1 + a);
    for (let r = 1; r < NR; r++) for (let a = 0; a < NA; a++) {
      const a2 = (a + 1) % NA;
      const i0 = 1 + (r - 1) * NA + a, i1 = 1 + (r - 1) * NA + a2, i2 = 1 + r * NA + a, i3 = 1 + r * NA + a2;
      idx.push(i0, i3, i2, i0, i1, i3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    this.moundBase = new Float32Array(pos);
    this.mound = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }));
    this.mound.frustumCulled = false;
    this.mound.receiveShadow = true;
    this.mound.castShadow = true;
    this.mound.visible = false;
  }

  get active() { return this.state !== 'idle'; }
  get dangerPos() { return this.state === 'breach' ? this.head : this.moundPos; }
  get telling() { return this.state === 'tell'; }

  hunt(car: Car, sideSign = Math.random() < 0.5 ? -1 : 1, stalkTime = 2.4 + Math.random() * 0.8) {
    if (this.state !== 'idle' || this.colossal || car.wormImmune > 0) return false;
    this.state = 'stalk';
    this.target = car;
    this.ambient = false;
    this.t = 0;
    this.stalkTime = stalkTime;
    const f = car.forward;
    this.side.set(-f.z * sideSign, 0, f.x * sideSign);
    this.mound.visible = true;
    if (this.authority) this.onEvent({ e: 'hunt', id: car.id, side: sideSign, st: stalkTime });
    return true;
  }

  /** Mirror an event decided by the authority. */
  apply(ev: WormEvent, carById: (id: string) => Car | undefined) {
    if (ev.e === 'hunt') {
      const car = carById(ev.id);
      if (!car) return;
      this.forceIdle();
      const imm = car.wormImmune;
      car.wormImmune = 0;
      this.hunt(car, ev.side, ev.st);
      car.wormImmune = imm;
    } else if (ev.e === 'tell') {
      this.beginTell(new THREE.Vector3(ev.x, 0, ev.z), new THREE.Vector3(ev.sx, 0, ev.sz));
    } else if (ev.e === 'giveup') {
      const t = this.target;
      this.giveUp();
      if (t) this.onGiveUp(t);
    } else if (ev.e === 'amb') {
      this.forceIdle();
      this.ambient = true;
      this.target = null;
      this.startBreach(new THREE.Vector3(ev.x, 0, ev.z), new THREE.Vector3(Math.cos(ev.a), 0, Math.sin(ev.a)));
    }
  }

  /** Drop whatever it was doing (new race / resync). */
  forceIdle() {
    this.state = 'idle';
    this.mound.visible = false;
    this.model.root.visible = false;
    this.target = null;
  }

  /** Spectacle breach somewhere visible but not on top of anyone. */
  ambientBreach(at: THREE.Vector3, dir?: THREE.Vector3) {
    if (this.state !== 'idle') return;
    if (!this.colossal && this.world.inRock(at.x, at.z, 12)) return;
    this.ambient = true;
    this.target = null;
    const a = dir ? Math.atan2(dir.z, dir.x) : Math.random() * Math.PI * 2;
    this.startBreach(at, new THREE.Vector3(Math.cos(a), 0, Math.sin(a)));
    // the colossus is local scenery; ordinary worms are shared with the session
    if (this.authority && !this.colossal) this.onEvent({ e: 'amb', x: Math.round(at.x), z: Math.round(at.z), a: +a.toFixed(3) });
  }

  private startBreach(p: THREE.Vector3, dir: THREE.Vector3) {
    this.state = 'breach';
    this.t = 0;
    this.p0.copy(p);
    this.dir.copy(dir).setY(0).normalize();
    this.hit.clear();
    this.mound.visible = false;
    const g = this.groundAt(p.x, p.z);
    const deep = this.R * 2.2;
    for (let i = 0; i < this.SEG; i++) this.segs[i].set(p.x - this.dir.x * i * 0.3, g - deep - i * this.SP, p.z - this.dir.z * i * 0.3);
    this.head.set(p.x, g - deep, p.z);
    this.model.root.visible = true;
    this.lastBreach.set(p.x, g, p.z);
    const burstAt = new THREE.Vector3(p.x, g, p.z);
    const k = this.colossal ? 3 : 1;
    this.fx.burst(burstAt, 110, 30 * k, SAND, 3.5 * k);
    this.fx.burst(burstAt, 50, 18 * k, SAND_DARK, 5 * k);
    this.fx.burst(burstAt, 40, 40 * k, SAND_PALE, 2 * k);
    this.onBreach(burstAt, this.colossal);
  }

  private groundAt(x: number, z: number) {
    return Math.abs(x) < 490 && Math.abs(z) < 490 ? this.world.height(x, z) : 8;
  }

  update(dt: number, cars: Car[]) {
    this.cooldown = Math.max(0, this.cooldown - dt);
    if (this.state === 'stalk') this.updateStalk(dt);
    else if (this.state === 'tell') this.updateTell(dt);
    else if (this.state === 'breach') this.updateBreach(dt, cars);
  }

  private drapeMound(x: number, z: number, size: number, height: number, wobble: number) {
    const pos = this.mound.geometry.attributes.position as THREE.BufferAttribute;
    const b = this.moundBase;
    for (let i = 0; i < pos.count; i++) {
      const lx = b[i * 3], lz = b[i * 3 + 2];
      const r = Math.hypot(lx, lz);
      const wx = x + lx * size, wz = z + lz * size;
      const bulge = height * (1 - r * r) ** 2 * (1 + 0.12 * Math.sin(r * 18 - this.t * 22 + Math.atan2(lz, lx) * 3) * wobble);
      pos.setXYZ(i, wx, this.groundAt(wx, wz) + bulge + 0.05, wz);
    }
    pos.needsUpdate = true;
    this.mound.geometry.computeVertexNormals();
  }

  private updateStalk(dt: number) {
    const car = this.target!;
    this.t += dt;
    const k = this.t / this.stalkTime;
    const lead = 0.85;
    const dist = 85 * (1 - k) + 5;
    this.moundPos.set(car.pos.x + car.vel.x * lead * k + this.side.x * dist, 0, car.pos.z + car.vel.z * lead * k + this.side.z * dist);
    const g = this.groundAt(this.moundPos.x, this.moundPos.z);
    this.moundPos.y = g;
    const s = 5 + k * 6;
    this.drapeMound(this.moundPos.x, this.moundPos.z, s, 1.4 + k * 2.4, 1);
    for (let i = 0; i < 5; i++) {
      this.fx.emit(
        this.moundPos.x + (Math.random() - 0.5) * s * 1.6, g + 0.6, this.moundPos.z + (Math.random() - 0.5) * s * 1.6,
        (Math.random() - 0.5) * 5, 3 + Math.random() * 5, (Math.random() - 0.5) * 5,
        SAND, 0.6, 2.5 + Math.random() * 2.5, 1.3, { grow: 2.2, gravity: 4 },
      );
    }
    if (!this.authority) return; // transitions come from the leader
    if (this.world.inRock(car.pos.x, car.pos.z, -4) || car.wormImmune > 0) {
      this.giveUp(); this.onGiveUp(car); this.onEvent({ e: 'giveup' }); return;
    }
    if (this.t >= this.stalkTime) {
      const p = new THREE.Vector3(car.pos.x + car.vel.x * 0.75, 0, car.pos.z + car.vel.z * 0.75);
      if (this.world.inRock(p.x, p.z, 8)) { this.giveUp(); this.onGiveUp(car); this.onEvent({ e: 'giveup' }); return; }
      this.beginTell(p, this.side);
      this.onEvent({ e: 'tell', x: +p.x.toFixed(2), z: +p.z.toFixed(2), sx: +this.side.x.toFixed(3), sz: +this.side.z.toFixed(3) });
    }
  }

  /** Lock the spot and show a swirling sand vortex: the player's cue to swerve. */
  private beginTell(p: THREE.Vector3, side: THREE.Vector3) {
    this.state = 'tell';
    this.t = 0;
    this.side.copy(side);
    this.p0.set(p.x, this.groundAt(p.x, p.z), p.z);
    this.moundPos.copy(this.p0);
    this.mound.visible = true;
  }

  private updateTell(dt: number) {
    this.t += dt;
    const k = this.t / 0.75;
    this.drapeMound(this.p0.x, this.p0.z, 11 + k * 4, 1 + k * 3.5, 2);
    for (let i = 0; i < 8; i++) {
      const a = Math.random() * Math.PI * 2, r = 4 + Math.random() * 9;
      this.fx.emit(
        this.p0.x + Math.cos(a) * r, this.p0.y + 0.4, this.p0.z + Math.sin(a) * r,
        -Math.sin(a) * 11 - Math.cos(a) * 3, 1 + Math.random() * 4, Math.cos(a) * 11 - Math.sin(a) * 3,
        SAND, 0.6, 1.6 + Math.random() * 1.8, 0.8, { grow: 1.8, gravity: 2 },
      );
    }
    if (this.t >= 0.75) this.startBreach(this.p0, this.side.clone().negate());
  }

  private giveUp() {
    this.state = 'idle';
    this.mound.visible = false;
    this.target = null;
    this.cooldown = 4;
  }

  private updateBreach(dt: number, cars: Car[]) {
    this.t += dt;
    const T = this.dur, A = this.arc, run = this.run;
    const u = this.t / T;
    const hx = this.p0.x + this.dir.x * run * u;
    const hz = this.p0.z + this.dir.z * run * u;
    const g = this.groundAt(hx, hz);
    const deep = this.R * 2.2;
    const rise = u < 1 ? Math.sin(Math.PI * Math.pow(u, 0.72)) : -Math.sin(Math.PI * Math.min(1, (u - 1) * 0.8)) * 1.5;
    const prev = this.head.clone();
    this.head.set(hx, g - deep + (A + deep) * rise, hz);

    // rope-follow body
    this.segs[0].copy(this.head);
    for (let i = 1; i < this.SEG; i++) {
      const a = this.segs[i - 1], b = this.segs[i];
      const d = b.distanceTo(a);
      if (d > this.SP) b.lerp(a, 1 - this.SP / d);
    }
    this.body.update(this.segs);

    // head faces where it is going; the mouth blooms open at the top of the arc
    const v = this.head.clone().sub(prev);
    const hm = this.headModel;
    hm.group.position.copy(this.head);
    if (v.lengthSq() > 1e-6) hm.group.lookAt(this.head.clone().add(v));
    const open = u < 0.12 ? u / 0.12 : u < 0.6 ? 1 : Math.max(0, 1 - (u - 0.6) / 0.3);
    const flex = Math.sin(this.t * 9) * 0.05;
    for (const p of hm.petals) p.rotation.x = -open * 1.05 - flex;
    hm.throat.emissiveIntensity = 0.4 + open * 1.6;

    // sand pouring where the body breaks the surface, and off the exposed body
    const R = this.R;
    const pourRate = this.colossal ? 0.5 : 0.4;
    for (let i = 0; i < this.SEG; i++) {
      const sp = this.segs[i];
      const sg = this.groundAt(sp.x, sp.z);
      if (Math.abs(sp.y - sg) < R && Math.random() < pourRate) {
        const sz = this.colossal ? 3 : 1;
        this.fx.emit(
          sp.x + (Math.random() - 0.5) * R * 1.6, sg + 0.5, sp.z + (Math.random() - 0.5) * R * 1.6,
          (Math.random() - 0.5) * 8 * sz, (5 + Math.random() * 8) * sz, (Math.random() - 0.5) * 8 * sz,
          Math.random() < 0.5 ? SAND : SAND_DARK, 0.75, (3 + Math.random() * 4) * sz, 1.8, { grow: 2.4, gravity: 7 },
        );
      }
      if (sp.y > sg + R && Math.random() < 0.18) {
        const a = Math.random() * Math.PI * 2;
        this.fx.emit(sp.x + Math.cos(a) * R * 0.8, sp.y - R * 0.6, sp.z + Math.sin(a) * R * 0.8, 0, -2, 0,
          SAND_PALE, 0.65, this.colossal ? 4 : 1.8, 1.5, { gravity: 16, grow: 1.6 });
      }
    }

    // collisions (never for the colossus)
    if (!this.colossal) {
      for (const car of cars) {
        if (this.hit.has(car) || car.wormImmune > 0) continue;
        for (let i = 0; i < this.SEG; i += 2) {
          const sp = this.segs[i];
          const r = R * (1 - (i / this.SEG) * 0.48) + car.radius + (i === 0 ? 1.5 : 0);
          if (sp.distanceToSquared(car.pos) < r * r) {
            this.hit.add(car);
            const away = car.pos.clone().sub(sp).setY(0);
            if (away.lengthSq() < 0.01) away.copy(this.dir);
            away.normalize();
            car.knock(away, 17);
            this.onHit(car);
            break;
          }
        }
      }
    }

    // finished when the tail is back under the sand
    const tail = this.segs[this.SEG - 1];
    if (this.t > T && tail.y < this.groundAt(tail.x, tail.z) - R - 1) {
      this.state = 'idle';
      this.model.root.visible = false;
      this.target = null;
      this.cooldown = 5 + Math.random() * 4;
    }
  }
}
