import * as THREE from 'three';
import { MAP } from './maps';
import type { World } from './world';
import type { Car } from './car';
import type { Particles } from './fx';
import type { WormEvent, Hunter } from './worm';
import { LeviathanBody, buildLeviathanHead, LEV_TIME, type LeviathanHead } from './leviathanModel';
import { VoidRift } from './portalFx';
import { buildRider, type HeroFigure } from './heroes';
import { HEAD_AHEAD } from './ride';
import { CALL_TIME, GREEN_DIST, GREEN_TIME, markerTexture, goTexture } from './trial';

/**
 * The Shattered World's hunter: the Leviathan. Same rules as the sandworm (it hunts whoever makes the
 * most noise and loves the leader; cover saves you; the same events go over the network), but it
 * comes from the sky:
 *  stalk  — a rift tears open and it pours out of it, swimming down through the air toward you
 *  tell   — it picks its spot (a red ring on the ground) and rears up to dive: swerve now
 *  breach — it dives across the spot, skimming the ground, and climbs away into another rift
 * The colossus is the same creature, enormous, crossing the far sky. Spectacle only.
 */

type State = 'idle' | 'stalk' | 'tell' | 'breach';

const DUST = new THREE.Color(MAP.dust.sand);
const DUST_DARK = new THREE.Color(MAP.dust.dark);
const DUST_PALE = new THREE.Color(MAP.dust.pale);
const UP = new THREE.Vector3(0, 1, 0);
const easeInOut = (t: number) => t * t * (3 - 2 * t);

/** A warning ring on the ground where something is about to strike, draped over the terrain. */
export function strikeMarker(color = new THREE.Color(3.0, 0.45, 0.18)) {
  const NR = 8, NA = 56;
  const pos: number[] = [], pol: number[] = [], idx: number[] = [];
  pos.push(0, 0, 0); pol.push(0, 0);
  for (let r = 1; r <= NR; r++) for (let a = 0; a < NA; a++) {
    const ang = (a / NA) * Math.PI * 2, rr = r / NR;
    pos.push(Math.cos(ang) * rr, 0, Math.sin(ang) * rr);
    pol.push(rr, ang);
  }
  for (let a = 0; a < NA; a++) idx.push(0, 1 + ((a + 1) % NA), 1 + a);
  for (let r = 1; r < NR; r++) for (let a = 0; a < NA; a++) {
    const a2 = (a + 1) % NA;
    const i0 = 1 + (r - 1) * NA + a, i1 = 1 + (r - 1) * NA + a2, i2 = 1 + r * NA + a, i3 = 1 + r * NA + a2;
    idx.push(i0, i3, i2, i0, i1, i3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aPolar', new THREE.Float32BufferAttribute(pol, 2));
  g.setIndex(idx);
  const mat = new THREE.ShaderMaterial({
    uniforms: { uT: { value: 0 }, uTime: { value: 0 }, uColor: { value: color } },
    vertexShader: /* glsl */ `
      attribute vec2 aPolar; varying vec2 vP;
      void main() { vP = aPolar; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform float uT, uTime; uniform vec3 uColor; varying vec2 vP;
      void main() {
        float r = vP.x, a = vP.y;
        float ring = exp(-pow((r - 0.92) / 0.035, 2.0));
        float inner = exp(-pow((r - mix(0.9, 0.12, fract(uTime * 1.6))) / 0.03, 2.0)) * 0.8; // closing in
        float ticks = step(0.8, fract(a / 6.2832 * 12.0 + uTime * 0.3)) * exp(-pow((r - 0.8) / 0.05, 2.0));
        float cross_ = (exp(-pow(sin(a * 2.0 + 0.785) * r / 0.025, 2.0))) * step(r, 0.6) * step(0.15, r);
        float fill = 0.12 * (1.0 - r);
        float v = ring + inner + ticks + cross_ * 0.7 + fill;
        float pulse = 0.65 + 0.35 * sin(uTime * 18.0);
        gl_FragColor = vec4(uColor * v * pulse * uT, 1.0);
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    polygonOffset: true, polygonOffsetFactor: -4,
  });
  const m = new THREE.Mesh(g, mat);
  m.frustumCulled = false;
  m.visible = false;
  m.renderOrder = 5;
  return m;
}

/** Lay a strike marker over the ground at p, `size` metres across, `k` = brightness, `time` = animation clock. */
export function drapeRing(m: THREE.Mesh, world: World, p: THREE.Vector3, size: number, k: number, time: number) {
  const u = (m.material as THREE.ShaderMaterial).uniforms;
  u.uT.value = k;
  u.uTime.value = time;
  const pos = m.geometry.attributes.position as THREE.BufferAttribute;
  const pol = m.geometry.attributes.aPolar as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const r = pol.getX(i), a = pol.getY(i);
    const x = p.x + Math.cos(a) * r * size, z = p.z + Math.sin(a) * r * size;
    const g = Math.abs(x) < 490 && Math.abs(z) < 490 ? world.height(x, z) : 0;
    pos.setXYZ(i, x, g + 0.15, z);
  }
  pos.needsUpdate = true;
}

export class Leviathan implements Hunter {
  readonly model: { root: THREE.Group };
  /** The strike marker (the worm's travelling mound becomes the leviathan's target ring). */
  readonly mound: THREE.Mesh;
  state: State = 'idle';
  target: Car | null = null;
  ambient = false;
  cooldown = 6;
  authority = true;
  onHit: (car: Car) => void = () => {};
  onBreach: (pos: THREE.Vector3, colossal: boolean) => void = () => {};
  onGiveUp: (car: Car) => void = () => {};
  onEvent: (e: WormEvent) => void = () => {};
  readonly lastBreach = new THREE.Vector3(0, -999, 0);
  readonly moundPos = new THREE.Vector3(0, -100, 0);

  private t = 0;
  private time = 0;
  private stalkTime = 2.6;
  private readonly side = new THREE.Vector3();
  private readonly p0 = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();
  private readonly head = new THREE.Vector3();
  private readonly segs: THREE.Vector3[] = [];
  private readonly show: THREE.Vector3[] = [];
  private readonly vis: number[] = [];
  private readonly hit = new Set<Car>();
  private readonly creature = new THREE.Group();
  private readonly body: LeviathanBody;
  private readonly headModel: LeviathanHead;
  private readonly riftIn: VoidRift;
  private readonly riftOut: VoidRift;
  private inOn = false; private outOn = false;
  private readonly inP = new THREE.Vector3(); private readonly inN = new THREE.Vector3();
  private readonly outP = new THREE.Vector3(); private readonly outN = new THREE.Vector3();
  private readonly W = new THREE.Vector3(); private readonly E = new THREE.Vector3();
  private readonly tellFrom = new THREE.Vector3();
  private uL = 0.3; private dived = false;
  private leaving = false;
  private jaw = 0;
  private readonly prevHead = new THREE.Vector3();

  private readonly R: number;
  private readonly SEG: number;
  private readonly SP: number;
  private readonly back: number;
  private readonly run: number;
  private readonly dur: number;

  constructor(private world: World, private fx: Particles, readonly colossal = false) {
    this.R = colossal ? 24 : 5.6;
    this.SEG = colossal ? 30 : 30;
    this.SP = colossal ? 13 : 4.0;
    this.back = colossal ? 520 : 58;
    this.run = colossal ? 520 : 120;
    this.dur = colossal ? 15 : 2.9;
    this.body = new LeviathanBody(this.R, this.SEG);
    this.headModel = buildLeviathanHead(this.R * 1.35);
    this.creature.add(this.body.mesh, this.headModel.group);
    this.creature.visible = false;
    this.riftIn = new VoidRift(fx);
    this.riftOut = new VoidRift(fx);
    const root = new THREE.Group();
    root.add(this.creature, this.riftIn.root, this.riftOut.root);
    if (colossal) {
      // far off in the haze it would melt away: keep the silhouette
      this.creature.traverse((o) => { const m = (o as THREE.Mesh).material as THREE.Material | undefined; if (m) (m as THREE.MeshStandardMaterial).fog = false; });
    }
    this.model = { root };
    for (let i = 0; i < this.SEG; i++) { this.segs.push(new THREE.Vector3(0, -400, 0)); this.show.push(new THREE.Vector3(0, -400, 0)); this.vis.push(0); }
    this.mound = strikeMarker();
  }

  get active() { return this.state !== 'idle'; }
  get dangerPos() { return this.state === 'breach' ? this.show[0] : this.moundPos; }
  get telling() { return this.state === 'tell'; }

  private ground(x: number, z: number) {
    return Math.abs(x) < 490 && Math.abs(z) < 490 ? this.world.height(x, z) : this.world.dunes(x, z);
  }

  /** Open the way in at p, facing n, with the body waiting behind it. */
  private emerge(p: THREE.Vector3, n: THREE.Vector3) {
    this.inP.copy(p);
    this.inN.copy(n).normalize();
    this.inOn = true;
    this.riftIn.place(p, this.inN, this.R * 2.6);
    this.riftIn.open = Math.max(this.riftIn.open, 0.05);
    this.outOn = false;
    this.riftOut.open = 0;
    this.head.copy(p);
    for (let i = 0; i < this.SEG; i++) this.segs[i].copy(p).addScaledVector(this.inN, -i * this.SP - 0.5);
    this.creature.visible = true;
    this.leaving = false;
  }

  /** Open the way out at p, facing n: what goes through it is gone. */
  private exitAt(p: THREE.Vector3, n: THREE.Vector3) {
    this.outP.copy(p);
    this.outN.copy(n).normalize();
    this.outOn = true;
    this.riftOut.place(p, this.outN, this.R * 2.6);
  }

  hunt(car: Car, sideSign = Math.random() < 0.5 ? -1 : 1, stalkTime = 2.4 + Math.random() * 0.8) {
    if (this.state !== 'idle' || this.colossal || car.wormImmune > 0) return false;
    this.state = 'stalk';
    this.target = car;
    this.ambient = false;
    this.t = 0;
    this.stalkTime = stalkTime;
    const f = car.forward;
    this.side.set(-f.z * sideSign, 0, f.x * sideSign);
    const p = this.stalkGoal(car, 0);
    const toward = new THREE.Vector3(car.pos.x - p.x, -20, car.pos.z - p.z);
    this.emerge(p, toward);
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

  forceIdle() {
    this.state = 'idle';
    this.mound.visible = false;
    this.creature.visible = false;
    this.target = null;
    this.leaving = false;
    this.inOn = this.outOn = false;
    this.riftIn.open = this.riftOut.open = 0;
  }

  ambientBreach(at: THREE.Vector3, dir?: THREE.Vector3) {
    if (this.state !== 'idle' || this.leaving) return;
    if (!this.colossal && this.world.inRock(at.x, at.z, 12)) return;
    this.ambient = true;
    this.target = null;
    const a = dir ? Math.atan2(dir.z, dir.x) : Math.random() * Math.PI * 2;
    this.startBreach(at, new THREE.Vector3(Math.cos(a), 0, Math.sin(a)));
    if (this.authority && !this.colossal) this.onEvent({ e: 'amb', x: Math.round(at.x), z: Math.round(at.z), a: +a.toFixed(3) });
  }

  /** Where it's swimming while it stalks (k: 0 → 1 over the stalk): off to one side, coming down and in. */
  private stalkGoal(car: Car, k: number, out = new THREE.Vector3()) {
    const dist = 150 * (1 - k) + 34;
    const f = car.forward;
    const weave = Math.sin(this.t * 1.6) * 14 * (1 - k);
    out.set(car.pos.x + car.vel.x * 0.85 * k + this.side.x * dist + f.x * weave, 0, car.pos.z + car.vel.z * 0.85 * k + this.side.z * dist + f.z * weave);
    out.y = this.ground(out.x, out.z) + 26 + 62 * (1 - k) + Math.sin(this.t * 2.3) * 3;
    return out;
  }

  private updateStalk(dt: number) {
    const car = this.target!;
    this.t += dt;
    const k = Math.min(1, this.t / this.stalkTime);
    const goal = this.stalkGoal(car, k);
    this.head.lerp(goal, 1 - Math.exp(-5 * dt));
    this.moundPos.set(this.head.x, this.ground(this.head.x, this.head.z), this.head.z);
    this.jaw = 0.15 + 0.1 * Math.sin(this.t * 3);
    if (!this.authority) return;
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

  /** The spot is picked: a red ring on the ground, and it rears up to dive. */
  private beginTell(p: THREE.Vector3, side: THREE.Vector3) {
    if (!this.creature.visible) {
      // we never saw it stalk (joined late): it comes out right where it would be
      const w = new THREE.Vector3(p.x + side.x * 60, 0, p.z + side.z * 60);
      w.y = this.ground(w.x, w.z) + 40;
      this.emerge(w, new THREE.Vector3(-side.x, -0.3, -side.z));
    }
    this.state = 'tell';
    this.t = 0;
    this.side.copy(side).setY(0).normalize();
    this.p0.set(p.x, this.ground(p.x, p.z), p.z);
    this.moundPos.copy(this.p0);
    this.tellFrom.copy(this.head);
    this.mound.visible = true;
  }

  private updateTell(dt: number) {
    this.t += dt;
    const k = Math.min(1, this.t / 0.75);
    const w = this.windUp(this.p0, this.side.clone().negate());
    this.head.lerpVectors(this.tellFrom, w, easeInOut(k));
    this.jaw = 0.3 + 0.7 * k; // a scream before the dive
    this.drapeMarker(this.p0, 9 + 2 * Math.sin(this.time * 9), Math.min(1, k * 2));
    if (this.t >= 0.75) this.startBreach(this.p0, this.side.clone().negate());
  }

  /** Where a dive along `dir` through `p` starts. */
  private windUp(p: THREE.Vector3, dir: THREE.Vector3, out = new THREE.Vector3()) {
    out.set(p.x - dir.x * this.back, 0, p.z - dir.z * this.back);
    out.y = this.ground(out.x, out.z) + (this.colossal ? 260 : 34);
    return out;
  }

  private startBreach(p: THREE.Vector3, dir: THREE.Vector3) {
    const fromTell = this.state === 'tell' && this.creature.visible;
    this.state = 'breach';
    this.t = 0;
    this.dived = false;
    this.p0.set(p.x, this.ground(p.x, p.z), p.z);
    this.dir.copy(dir).setY(0).normalize();
    this.hit.clear();
    this.windUp(this.p0, this.dir, this.W);
    this.E.set(this.p0.x + this.dir.x * this.run, 0, this.p0.z + this.dir.z * this.run);
    this.E.y = this.ground(this.E.x, this.E.z) + (this.colossal ? 300 : 70);
    this.uL = this.back / (this.back + this.run);
    if (!fromTell) {
      // straight out of a rift at the top of the dive
      const n = new THREE.Vector3().subVectors(this.p0, this.W).normalize();
      this.emerge(this.W, n);
    }
    this.lastBreach.copy(this.p0);
    this.mound.visible = !this.colossal && !this.ambient;
  }

  /** The dive: down from W to skim the ground at p0, then up and away toward E (and beyond, u > 1). */
  private divePath(u: number, out: THREE.Vector3) {
    const W = this.W, E = this.E, uL = this.uL;
    out.set(W.x + (E.x - W.x) * u, 0, W.z + (E.z - W.z) * u);
    const g = this.ground(out.x, out.z);
    const low = this.colossal ? 140 : this.R * 0.62;
    const wh = W.y - this.ground(W.x, W.z), eh = E.y - this.ground(E.x, E.z);
    const h = u < uL ? low + (wh - low) * ((uL - u) / uL) ** 2 : low + (eh - low) * ((u - uL) / (1 - uL)) ** 2;
    out.y = g + h;
    return out;
  }

  private updateBreach(dt: number, cars: Car[]) {
    this.t += dt;
    const u = this.t / this.dur;
    if (this.t < 0.6 && this.creature.visible && this.head.distanceToSquared(this.W) > 4) {
      // ease from wherever it was into the dive line
      const target = this.divePath(u, new THREE.Vector3());
      this.head.lerp(target, Math.min(1, this.t / 0.6));
    } else this.divePath(u, this.head);
    this.jaw = u < this.uL + 0.1 ? 1 : Math.max(0.2, 1 - (u - this.uL - 0.1) * 3);
    if (!this.dived && u >= this.uL) {
      this.dived = true;
      const at = new THREE.Vector3(this.head.x, this.ground(this.head.x, this.head.z), this.head.z);
      this.lastBreach.copy(at);
      this.onBreach(at, this.colossal);
      if (!this.colossal) {
        this.fx.burst(at, 70, 22, DUST, 3);
        this.fx.burst(at, 30, 14, DUST_DARK, 4);
      }
    }
    if (u > 0.55 && !this.outOn) {
      const n = this.divePath(1.04, new THREE.Vector3()).sub(this.divePath(1, new THREE.Vector3()));
      this.exitAt(this.divePath(1, new THREE.Vector3()), n);
    }
    this.drapeMarker(this.p0, 9, Math.max(0, 1 - u * 2.5));
    if (u * 2.5 >= 1) this.mound.visible = false;

    // wind and grit thrown up where it skims the ground
    if (!this.colossal) {
      for (let i = 0; i < this.SEG; i += 3) {
        const sp = this.show[i];
        if (this.vis[i] < 0.5) continue;
        const g = this.ground(sp.x, sp.z);
        if (sp.y - g > this.R * 2.2 || Math.random() > 0.5) continue;
        const a = Math.random() * Math.PI * 2;
        this.fx.emit(sp.x + Math.cos(a) * this.R, g + 0.4, sp.z + Math.sin(a) * this.R, Math.cos(a) * 10, 3 + Math.random() * 5, Math.sin(a) * 10,
          Math.random() < 0.5 ? DUST : DUST_PALE, 0.7, 2.5 + Math.random() * 2.5, 1.4, { grow: 2.4, gravity: 3 });
      }
      // collisions
      for (const car of cars) {
        if (this.hit.has(car) || car.wormImmune > 0) continue;
        for (let i = 0; i < this.SEG; i += 2) {
          if (this.vis[i] < 0.5) continue;
          const sp = this.show[i];
          const r = this.R * (1 - (i / this.SEG) * 0.6) + car.radius + (i === 0 ? 2 : 0);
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

    // finished once the tail has gone through the way out
    if (this.outOn && this.vis[this.SEG - 1] <= 0 && u > 1) {
      this.state = 'idle';
      this.target = null;
      this.creature.visible = false;
      this.inOn = false;
      this.cooldown = 5 + Math.random() * 4;
    }
  }

  private giveUp() {
    this.state = 'idle';
    this.mound.visible = false;
    this.target = null;
    this.cooldown = 4;
    if (this.creature.visible) {
      // it peels away, climbing, and goes back where it came from
      this.leaving = true;
      this.t = 0;
      const d = new THREE.Vector3().subVectors(this.head, this.segs[1]).setY(0).normalize();
      this.dir.copy(d);
      const p = this.head.clone().addScaledVector(d, 60);
      p.y += 45;
      this.exitAt(p, d.clone().setY(0.6));
    }
  }

  private updateLeave(dt: number) {
    this.t += dt;
    const goal = this.outP.clone().addScaledVector(this.outN, 200);
    const step = this.colossal ? 70 : 55;
    const to = goal.sub(this.head);
    if (to.lengthSq() > 1) this.head.addScaledVector(to.normalize(), step * dt);
    if (this.vis[this.SEG - 1] <= 0 || this.t > 8) { this.leaving = false; this.creature.visible = false; this.inOn = false; }
  }

  private drapeMarker(p: THREE.Vector3, size: number, k: number) {
    drapeRing(this.mound, this.world, p, size, k, this.time);
  }

  update(dt: number, cars: Car[]) {
    this.time += dt;
    LEV_TIME.value = this.time;
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.prevHead.copy(this.head);
    if (this.state === 'stalk') this.updateStalk(dt);
    else if (this.state === 'tell') this.updateTell(dt);
    else if (this.state === 'breach') this.updateBreach(dt, cars);
    else if (this.leaving) this.updateLeave(dt);
    // the rifts: open while something's coming through, close behind it
    const inWant = this.inOn && this.creature.visible && this.vis[this.SEG - 1] < 1 ? 1 : 0;
    const outWant = this.outOn && this.creature.visible && (this.state === 'breach' || this.leaving) && this.vis[this.SEG - 1] > 0 ? 1 : 0;
    this.riftIn.open += (inWant - this.riftIn.open) * Math.min(1, dt * (inWant ? 5 : 3));
    this.riftOut.open += (outWant - this.riftOut.open) * Math.min(1, dt * (outWant ? 5 : 3));
    this.riftIn.update(this.time, !this.colossal);
    this.riftOut.update(this.time, !this.colossal);
    if (!this.creature.visible) return;
    this.pose(dt);
  }

  /** Rope the body behind the head, hide what's still behind a rift, and dress it. */
  private pose(dt: number) {
    this.segs[0].copy(this.head);
    for (let i = 1; i < this.SEG; i++) {
      const a = this.segs[i - 1], b = this.segs[i];
      const d = b.distanceTo(a);
      if (d > this.SP) b.lerp(a, 1 - this.SP / d);
    }
    // a slow swimming undulation side to side (not on the head: it aims)
    const tmp = new THREE.Vector3();
    for (let i = 0; i < this.SEG; i++) {
      const s = this.segs[i];
      let v = 1;
      if (this.inOn) v = Math.min(v, THREE.MathUtils.clamp(tmp.subVectors(s, this.inP).dot(this.inN) / (this.SP * 0.8), 0, 1));
      if (this.outOn) v = Math.min(v, THREE.MathUtils.clamp(-tmp.subVectors(s, this.outP).dot(this.outN) / (this.SP * 0.8), 0, 1));
      this.vis[i] = v;
      const sh = this.show[i];
      if (v <= 0) sh.copy(this.inOn && tmp.subVectors(s, this.inP).dot(this.inN) < 0 ? this.inP : this.outP);
      else {
        sh.copy(s);
        if (i > 2) {
          const n = this.segs[Math.max(0, i - 1)], m = this.segs[Math.min(this.SEG - 1, i + 1)];
          const tx = n.x - m.x, tz = n.z - m.z, l = Math.hypot(tx, tz) || 1;
          const sway = Math.sin(this.time * 2.4 - i * 0.45) * this.R * 0.25 * Math.min(1, (i - 2) / 4);
          sh.x += (-tz / l) * sway; sh.z += (tx / l) * sway;
          sh.y += Math.sin(this.time * 1.7 - i * 0.3) * this.R * 0.12;
        }
      }
    }
    this.body.update(this.show, dt, this.vis);
    const hm = this.headModel;
    hm.group.visible = this.vis[0] > 0.3;
    hm.group.position.copy(this.show[0]);
    const look = tmp.subVectors(this.show[0], this.show[1]);
    if (look.lengthSq() > 1e-4) hm.group.lookAt(look.add(this.show[0]));
    hm.group.scale.setScalar(Math.max(0.01, this.vis[0]));
    hm.setOpen(this.jaw + Math.sin(this.time * 7) * 0.04);
    void UP;
  }
}

// ---------------------------------------------------------------------------
// Riding the leviathan (the reward on the Shattered World)
// ---------------------------------------------------------------------------

const RR = 4.4; // rideable leviathan radius
const RSEG = 22;
const RSP = 3.1;
const ARRIVE = 0.9; // seconds to drop out of the sky onto you
const LEAVE = 1.6; // seconds to climb away once the ride is over
const GLOW = new THREE.Color(0.6, 1.8, 3.2);

class Ride {
  readonly body = new LeviathanBody(RR, RSEG);
  readonly head: LeviathanHead = buildLeviathanHead(RR * 1.3);
  readonly segs: THREE.Vector3[] = [];
  readonly trail: THREE.Vector3[] = [];
  readonly vis: number[] = [];
  readonly rift: VoidRift;
  t = 0;
  dive = -1;
  readonly exitP = new THREE.Vector3();
  readonly exitN = new THREE.Vector3();
  constructor(readonly car: Car, readonly rider: HeroFigure, fx: Particles) {
    for (let i = 0; i < RSEG; i++) { this.segs.push(new THREE.Vector3()); this.vis.push(1); }
    const f = car.forward;
    for (let k = 0; k < 40; k++) this.trail.push(car.pos.clone().addScaledVector(f, -k * 1.5));
    this.rift = new VoidRift(fx);
  }
}

/** Same API as the sandworm rides: the car keeps driving; on screen it's a leviathan with the hero on its back. */
export class RideLeviathans {
  private active = new Map<Car, Ride>();
  private riders = new Map<string, HeroFigure>();
  private cars: Car[] = [];
  private time = 0;

  constructor(private scene: THREE.Scene, private world: World, private fx: Particles) {}

  isActive(car: Car) { return this.active.has(car); }

  headOf(car: Car, out = new THREE.Vector3()) {
    return out.copy(car.pos).addScaledVector(car.forward, HEAD_AHEAD);
  }

  start(car: Car) {
    const old = this.active.get(car);
    if (old) { old.dive = -1; return; }
    let rider = this.riders.get(car.id);
    if (!rider) {
      rider = buildRider(car.hero);
      rider.root.scale.setScalar(2.1);
      this.riders.set(car.id, rider);
    }
    const w = new Ride(car, rider, this.fx);
    this.scene.add(w.body.mesh, w.head.group, rider.root, w.rift.root);
    rider.root.visible = true;
    this.active.set(car, w);
    // a rift tears open overhead and it drops out of it onto the car
    const p = car.pos.clone().addScaledVector(car.forward, 20);
    p.y += RR * 7;
    w.rift.place(p, new THREE.Vector3(car.forward.x, -0.9, car.forward.z), RR * 2.8);
    w.rift.open = 0.05;
    for (let k = 0; k < 40; k++) {
      const a = Math.random() * Math.PI * 2, v = 5 + Math.random() * 10;
      this.fx.emit(car.pos.x, car.pos.y + 1, car.pos.z, Math.cos(a) * v, 2 + Math.random() * 5, Math.sin(a) * v, GLOW, 1, 0.5, 1, { gravity: 2 });
    }
  }

  clear() {
    for (const w of this.active.values()) this.remove(w);
    this.active.clear();
  }

  private remove(w: Ride) {
    this.scene.remove(w.body.mesh, w.head.group, w.rider.root, w.rift.root);
    w.car.model.root.visible = true;
  }

  update(dt: number, time: number, cars: Car[], focus: THREE.Vector3) {
    this.cars = cars;
    this.time += dt;
    LEV_TIME.value = this.time;
    for (const car of cars) if (car.ride > 0 && !this.active.has(car)) this.start(car);
    for (const [car, w] of this.active) {
      w.t += dt;
      if (car.ride <= 0 && w.dive < 0) {
        w.dive = 0;
        car.model.root.visible = true;
        w.rider.root.visible = false;
        // it pulls up and away into a rift ahead
        const f = car.forward;
        w.exitN.set(f.x, 0.85, f.z).normalize();
        w.exitP.copy(w.segs[0]).addScaledVector(w.exitN, 34);
        w.rift.place(w.exitP, w.exitN, RR * 2.8);
        w.rift.open = 0.05;
        for (let k = 0; k < 30; k++) {
          const a = Math.random() * Math.PI * 2;
          this.fx.emit(car.pos.x, car.pos.y + 0.5, car.pos.z, Math.cos(a) * 8, 2 + Math.random() * 5, Math.sin(a) * 8, DUST, 0.7, 2.5, 1.3, { grow: 2.2, gravity: 4 });
        }
      }
      if (w.dive >= 0) {
        w.dive += dt;
        if (w.dive > LEAVE) { this.remove(w); this.active.delete(car); continue; }
      } else {
        car.model.root.visible = false;
        const last = w.trail[0];
        if (last.distanceToSquared(car.pos) > 0.8 * 0.8) {
          w.trail.unshift(car.pos.clone());
          if (w.trail.length > 140) w.trail.pop();
        }
      }
      const want = w.dive >= 0 ? (w.dive < LEAVE * 0.8 ? 1 : 0) : w.t < ARRIVE ? 1 : 0;
      w.rift.open += (want - w.rift.open) * Math.min(1, dt * (want ? 6 : 4));
      w.rift.update(time, true);
      this.pose(w, time, dt);
      if (w.dive < 0 && focus.distanceToSquared(car.pos) < 260 * 260) this.spray(w);
    }
  }

  private ground(x: number, z: number) { return Math.abs(x) < 495 && Math.abs(z) < 495 ? this.world.height(x, z) : 0; }

  private pose(w: Ride, time: number, dt: number) {
    const car = w.car;
    const f = car.forward;
    const arrive = Math.min(1, w.t / ARRIVE);
    if (w.dive >= 0) {
      // climbing away: the head drives up the exit line, the body follows
      const k = w.dive / LEAVE;
      w.segs[0].lerp(w.exitP.clone().addScaledVector(w.exitN, 60 * k), Math.min(1, dt * 6));
      for (let i = 1; i < RSEG; i++) {
        const a = w.segs[i - 1], b = w.segs[i];
        const d = b.distanceTo(a);
        if (d > RSP) b.lerp(a, 1 - RSP / d);
      }
    } else {
      const head = car.pos.clone().addScaledVector(f, HEAD_AHEAD);
      w.segs[0].copy(head);
      let i = 1, acc = 0, want = RSP;
      const pts = [car.pos.clone(), ...w.trail];
      for (let k = 0; k < pts.length - 1 && i < RSEG; k++) {
        const a = pts[k], b = pts[k + 1];
        const L = a.distanceTo(b);
        while (i < RSEG && want <= acc + L) {
          const t = L > 1e-4 ? (want - acc) / L : 0;
          w.segs[i].copy(a).lerp(b, t);
          i++;
          want = i * RSP;
        }
        acc += L;
      }
      const back = pts[pts.length - 1];
      for (; i < RSEG; i++) w.segs[i].copy(back).addScaledVector(f, -(i * RSP - acc));
      // flying low over the ground, rolling gently; it drops in from the rift overhead
      const drop = (1 - (1 - (1 - arrive) * (1 - arrive))) * RR * 7;
      for (let k = 0; k < RSEG; k++) {
        const s = w.segs[k];
        const g = this.ground(s.x, s.z);
        const lift = (k === 0 ? 0.85 : 1.05) * RR + Math.sin(time * 2.2 - k * 0.5) * 0.18 * RR;
        s.y = g + lift + drop * Math.max(0, 1 - k * 0.04);
      }
    }
    // hide what is still (or already) inside the rift
    const tmp = new THREE.Vector3();
    const rp = w.rift.root.position;
    const rn = tmp.set(0, 0, 1).applyQuaternion(w.rift.root.quaternion).clone();
    for (let k = 0; k < RSEG; k++) {
      const d = tmp.subVectors(w.segs[k], rp).dot(rn);
      w.vis[k] = w.dive >= 0 ? THREE.MathUtils.clamp(-d / RSP, 0, 1) : w.t < ARRIVE * 1.5 ? THREE.MathUtils.clamp((d + RR * 9) / RSP, 0, 1) : 1;
    }
    w.body.update(w.segs, dt, w.vis);
    const d = w.segs[0].clone().sub(w.segs[1]);
    w.head.group.position.copy(w.segs[0]);
    if (d.lengthSq() > 1e-4) w.head.group.lookAt(w.segs[0].clone().add(d));
    w.head.group.visible = w.vis[0] > 0.3;
    const open = w.dive < 0 && this.preyAhead(car) ? 1 : 0.1;
    w.head.setOpen(open + Math.sin(time * 6) * 0.03);
    // the rider stands on its back behind the head
    const s2 = w.segs[2], s3 = w.segs[3];
    const dx = s2.x - s3.x, dy = s2.y - s3.y, dz = s2.z - s3.z;
    w.rider.root.position.set(s2.x, s2.y + RR * 0.86, s2.z);
    w.rider.root.rotation.order = 'YXZ';
    w.rider.root.rotation.set(-Math.atan2(dy, Math.hypot(dx, dz)) * 0.6, Math.atan2(dx, dz), Math.sin(time * 3) * 0.04 - car.yawRate * 0.05);
  }

  private preyAhead(car: Car) {
    return this.cars.some((c) => c !== car && c.koT <= 0 && c.pos.distanceToSquared(car.pos) < 55 * 55 &&
      (c.pos.x - car.pos.x) * Math.sin(car.yaw) + (c.pos.z - car.pos.z) * Math.cos(car.yaw) > 0);
  }

  private spray(w: Ride) {
    // the downwash off its fins whips up the dust
    for (let k = 0; k < 2; k++) {
      const i = 2 + Math.floor(Math.random() * 6);
      const a = w.segs[i], b = w.segs[i + 1];
      const d = a.clone().sub(b).normalize();
      const side = Math.random() < 0.5 ? -1 : 1;
      const rx = -d.z * side, rz = d.x * side;
      const g = this.ground(a.x, a.z);
      this.fx.emit(a.x + rx * RR * 1.3, g + 0.3, a.z + rz * RR * 1.3, rx * 9, 2 + Math.random() * 4, rz * 9,
        Math.random() < 0.5 ? DUST : DUST_PALE, 0.45, 1.8 + Math.random() * 1.8, 1.0, { grow: 2.2, gravity: 2 });
    }
  }
}

// ---------------------------------------------------------------------------
// The beacon (the Shattered World's thumper): calling the leviathan down to ride it
// ---------------------------------------------------------------------------

const START_DIST = 125;
const END_DIST = 9;
const RISE = 1.4;
const TR = 5; // the called leviathan's radius
const TSEG = 22;
const TSP = 3.4;
const GO = new THREE.Color(0.35, 3.2, 0.9);
const GO_GLOW = new THREE.Color('#38ff7a');
const CALL_GLOW = new THREE.Color('#55d8ff');
const BEAM = new THREE.Color(0.5, 1.6, 3.0);

interface Call {
  car: Car;
  t: number;
  beacon: THREE.Group;
  core: THREE.MeshBasicMaterial;
  pillar: THREE.Mesh;
  side: number;
  lastPulse: number;
  ending: number;
  ok: boolean;
  body: LeviathanBody;
  head: LeviathanHead;
  spine: THREE.Vector3[];
  vis: number[];
  headPos: THREE.Vector3;
  marker: THREE.Sprite;
  prog: number;
  hold: boolean;
  go: boolean;
  ring: THREE.Mesh;
  beam: THREE.Mesh;
  rift: VoidRift;
}

/** Same API and timing as the Maker Trial (see trial.ts): only the look is different. */
export class BeaconTrials {
  private active = new Map<Car, Call>();
  onThump: (car: Car) => void = () => {};
  private time = 0;

  constructor(private scene: THREE.Scene, private world: World, private fx: Particles) {}

  isOn(car: Car) { return this.active.has(car) && this.active.get(car)!.ending < 0; }
  hold(car: Car, v: boolean) { const a = this.active.get(car); if (a) a.hold = v; }
  distance(car: Car) {
    const a = this.active.get(car);
    return a ? Math.hypot(a.headPos.x - car.pos.x, a.headPos.z - car.pos.z) : 0;
  }

  begin(car: Car) {
    this.remove(car);
    const base = car.pos.clone().addScaledVector(car.forward, -3);
    base.y = this.ground(base.x, base.z);
    // the beacon: a spike driven into the rock, a core of cold light, a pillar of it up into the sky
    const beacon = new THREE.Group();
    const metal = new THREE.MeshStandardMaterial({ color: '#3d4148', roughness: 0.4, metalness: 0.8 });
    const spike = new THREE.Mesh(new THREE.ConeGeometry(0.35, 3.4, 6), metal);
    spike.position.y = 1.2;
    spike.rotation.x = Math.PI;
    const collar = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.12, 6, 18), metal);
    collar.rotation.x = Math.PI / 2;
    collar.position.y = 2.4;
    const core = new THREE.MeshBasicMaterial({ color: BEAM.clone(), toneMapped: false });
    const orb = new THREE.Mesh(new THREE.OctahedronGeometry(0.4, 0), core);
    orb.position.y = 3.2;
    const pillarGeo = new THREE.CylinderGeometry(0.5, 1.2, 160, 12, 1, true);
    pillarGeo.translate(0, 80, 0);
    const pillar = new THREE.Mesh(pillarGeo, new THREE.MeshBasicMaterial({ color: BEAM, transparent: true, opacity: 0.25, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, toneMapped: false, side: THREE.DoubleSide }));
    pillar.position.y = 3.2;
    beacon.add(spike, collar, orb, pillar);
    beacon.position.copy(base);
    const body = new LeviathanBody(TR, TSEG);
    const head = buildLeviathanHead(TR * 1.3);
    for (const root of [body.mesh, head.group]) root.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      if (m) for (const x of Array.isArray(m) ? m : [m]) (x as THREE.MeshStandardMaterial).fog = false;
    });
    const spine = Array.from({ length: TSEG }, () => new THREE.Vector3());
    const marker = new THREE.Sprite(new THREE.SpriteMaterial({ map: markerTexture(), depthTest: false, depthWrite: false, sizeAttenuation: false, fog: false, transparent: true }));
    marker.renderOrder = 1000;
    marker.visible = false;
    const glow = (m: THREE.Material) => Object.assign(m, { transparent: true, depthWrite: false, fog: false, toneMapped: false, blending: THREE.AdditiveBlending });
    const ringGeo = new THREE.RingGeometry(TR * 1.7, TR * 2.3, 56);
    ringGeo.rotateX(-Math.PI / 2);
    const ring = new THREE.Mesh(ringGeo, glow(new THREE.MeshBasicMaterial({ color: GO, side: THREE.DoubleSide })));
    const beamGeo = new THREE.CylinderGeometry(TR * 0.55, TR * 1.1, 60, 20, 1, true);
    beamGeo.translate(0, 30, 0);
    const beam = new THREE.Mesh(beamGeo, glow(new THREE.MeshBasicMaterial({ color: GO, side: THREE.DoubleSide, opacity: 0.22 })));
    ring.visible = beam.visible = false;
    ring.renderOrder = beam.renderOrder = 999;
    const rift = new VoidRift(this.fx);
    this.scene.add(beacon, body.mesh, head.group, marker, ring, beam, rift.root);
    const a: Call = { car, t: 0, beacon, core, pillar, side: Math.random() < 0.5 ? -1 : 1, lastPulse: -1, ending: -1, ok: false, body, head, spine, vis: spine.map(() => 1),
      headPos: new THREE.Vector3(), marker, prog: 0, hold: false, go: false, ring, beam, rift };
    this.active.set(car, a);
    this.pose(a, 0);
    for (let k = 0; k < 24; k++) {
      const ang = Math.random() * Math.PI * 2;
      this.fx.emit(base.x, base.y + 0.3, base.z, Math.cos(ang) * 5, 2 + Math.random() * 4, Math.sin(ang) * 5, BEAM, 1, 0.4, 0.8, { gravity: 4 });
    }
  }

  end(car: Car, ok: boolean) {
    const a = this.active.get(car);
    if (!a || a.ending >= 0) return;
    a.ending = 0;
    a.ok = ok;
    a.marker.visible = a.ring.visible = a.beam.visible = false;
    if (ok) this.scene.remove(a.body.mesh, a.head.group);
  }

  clear() { for (const car of [...this.active.keys()]) this.remove(car); }

  private remove(car: Car) {
    const a = this.active.get(car);
    if (!a) return;
    this.scene.remove(a.beacon, a.body.mesh, a.head.group, a.marker, a.ring, a.beam, a.rift.root);
    a.marker.material.dispose();
    for (const m of [a.ring, a.beam]) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); }
    this.active.delete(car);
  }

  private ground(x: number, z: number) { return Math.abs(x) < 495 && Math.abs(z) < 495 ? this.world.height(x, z) : 0; }

  update(dt: number) {
    this.time += dt;
    LEV_TIME.value = this.time;
    for (const a of [...this.active.values()]) {
      a.t += dt;
      if (!a.hold && a.ending < 0) a.prog += dt;
      // the beacon pulses: a flash every 0.55 s, the pillar breathing with it
      const ph = (a.t % 0.55) / 0.55;
      const flash = ph < 0.2 ? 1 - ph / 0.2 : 0;
      a.core.color.copy(BEAM).multiplyScalar(0.6 + flash * 1.6);
      (a.pillar.material as THREE.MeshBasicMaterial).opacity = (0.12 + flash * 0.3) * (a.ending >= 0 ? Math.max(0, 1 - a.ending) : 1);
      const beat = Math.floor(a.t / 0.55);
      if (beat !== a.lastPulse) {
        a.lastPulse = beat;
        const b = a.beacon.position;
        for (let k = 0; k < 8; k++) {
          const ang = Math.random() * Math.PI * 2;
          this.fx.emit(b.x + Math.cos(ang) * 0.6, b.y + 0.3, b.z + Math.sin(ang) * 0.6, Math.cos(ang) * 6, 0.5, Math.sin(ang) * 6, BEAM, 0.8, 0.35, 0.6, { gravity: 0, drag: 2 });
        }
        if (a.ending < 0) this.onThump(a.car);
      }
      const riftWant = a.ending < 0 && a.vis[TSEG - 1] < 1 ? 1 : 0;
      a.rift.open += (riftWant - a.rift.open) * Math.min(1, dt * (riftWant ? 5 : 3));
      a.rift.update(this.time, a.car.local);
      if (a.ending >= 0) {
        a.ending += dt;
        if (!a.ok && a.ending < 2) this.pose(a, dt);
        if (a.ending > 2.5) {
          a.beacon.position.y -= dt * 2;
          if (a.ending > 4) this.remove(a.car);
        }
        continue;
      }
      this.pose(a, dt);
    }
  }

  /**
   * Where it is: placed relative to the car (so it closes in however fast you go), coming out of a
   * rift ahead and off to one side, swooping down to fly in low and swinging round to meet you
   * head-on; at the end it rears up, jaws open.
   */
  private pose(a: Call, dt: number) {
    const c = a.car.pos, f = a.car.forward;
    const tt = a.ending >= 0 ? CALL_TIME + a.ending : a.prog;
    const k = Math.max(0, 1 - tt / CALL_TIME);
    const rear = THREE.MathUtils.smoothstep(tt, CALL_TIME - RISE, CALL_TIME);
    const lunge = a.ending >= 0 ? Math.min(1, a.ending / 0.5) : 0;
    const climb = a.ending >= 0 ? THREE.MathUtils.smoothstep(a.ending, 0.6, 1.8) : 0; // missed: it pulls up and away
    const dist = Math.max(0, END_DIST + (START_DIST - END_DIST) * k - lunge * END_DIST);
    const ang = a.side * 0.6 * k;
    const ax = f.x * Math.cos(ang) - f.z * Math.sin(ang), az = f.z * Math.cos(ang) + f.x * Math.sin(ang);
    const hx = c.x + ax * dist, hz = c.z + az * dist;
    a.headPos.set(hx, 0, hz);
    const rx = -az, rz = ax;
    // the rift it came out of, out where the call began, high up
    const rp = new THREE.Vector3(c.x + ax * START_DIST, 0, c.z + az * START_DIST);
    rp.y = this.ground(rp.x, rp.z) + 30;
    for (let i = 0; i < TSEG; i++) {
      const s = a.spine[i];
      const sway = Math.sin(a.t * 2.0 + i * 0.4) * 2.6 * Math.min(1, i / 4);
      const along = dist + i * TSP;
      s.x = c.x + ax * along + rx * sway;
      s.z = c.z + az * along + rz * sway;
      const g = this.ground(s.x, s.z);
      // high near the rift, swooping down to skim in low; the head rears at the end
      const swoop = 30 * THREE.MathUtils.smoothstep(along, 50, START_DIST);
      const neck = i === 0 ? 1 : i === 1 ? 0.6 : i === 2 ? 0.25 : 0;
      s.y = g + TR * 1.15 + swoop + Math.sin(a.t * 1.8 - i * 0.35) * TR * 0.2 + rear * neck * TR * 1.8 + climb * (40 - i);
      a.vis[i] = THREE.MathUtils.clamp((START_DIST - along) / TSP + 1, 0, 1);
    }
    a.rift.place(rp, new THREE.Vector3(-ax, -0.4, -az), TR * 2.8);
    a.body.update(a.spine, dt || 1 / 60, a.vis);
    const h0 = a.spine[0], h1 = a.spine[1];
    a.head.group.position.copy(h0);
    a.head.group.visible = a.vis[0] > 0.3;
    a.head.group.lookAt(h0.x + (h0.x - h1.x), h0.y + (h0.y - h1.y) + rear * 3 - (1 - rear) * 1.2, h0.z + (h0.z - h1.z));
    const go = tt >= GREEN_TIME && a.ending < 0;
    if (go !== a.go) {
      a.go = go;
      a.marker.material.map = go ? goTexture() : markerTexture();
      a.marker.material.needsUpdate = true;
      a.head.glow.emissive.copy(go ? GO_GLOW : CALL_GLOW);
      a.head.eyes.emissive.copy(go ? GO_GLOW : new THREE.Color('#9ff4ff'));
    }
    const mine = a.car.local && a.ending < 0;
    a.marker.visible = mine && (go || rear < 0.6) && a.vis[0] > 0.5;
    if (a.marker.visible) {
      a.marker.position.set(h0.x, h0.y + TR * (go ? 3.2 : 2.6) + Math.sin(a.t * 6) * 0.8, h0.z);
      const s = (go ? 0.19 : 0.13) * (1 + 0.12 * Math.sin(a.t * (go ? 14 : 9)));
      a.marker.scale.set(s, s, 1);
      a.marker.material.opacity = go ? 1 : 1 - THREE.MathUtils.smoothstep(rear, 0.2, 0.6);
    }
    a.ring.visible = a.beam.visible = mine && go;
    if (a.ring.visible) {
      const pulse = 0.5 + 0.5 * Math.sin(a.t * 12);
      a.ring.position.set(h0.x, this.ground(h0.x, h0.z) + 0.4, h0.z);
      a.ring.scale.setScalar(1 + 0.12 * pulse);
      (a.ring.material as THREE.MeshBasicMaterial).opacity = 0.6 + 0.4 * pulse;
      a.beam.position.set(h0.x, this.ground(h0.x, h0.z), h0.z);
      (a.beam.material as THREE.MeshBasicMaterial).opacity = 0.14 + 0.12 * pulse;
    }
    const open = Math.max(rear, lunge * (1 - climb));
    a.head.setOpen(open);
    if (go) a.head.glow.emissiveIntensity += 1.5;
    if (dt <= 0) return;
    // the downwash: dust whipped up under it as it comes in low
    const n = a.ending >= 0 ? 0.4 : 1;
    for (let i = 0; i < TSEG; i += 3) {
      const s = a.spine[i];
      if (a.vis[i] < 0.5) continue;
      const g = this.ground(s.x, s.z);
      if (s.y - g > TR * 2.5 || Math.random() > 0.5 * n) continue;
      const side = Math.random() < 0.5 ? -1 : 1;
      this.fx.emit(s.x + rx * side * TR * 1.2, g + 0.3, s.z + rz * side * TR * 1.2, rx * side * 7, 2 + Math.random() * 4, rz * side * 7,
        Math.random() < 0.5 ? DUST : DUST_PALE, 0.6, 2 + Math.random() * 2, 1.2, { grow: 2.2, gravity: 2 });
    }
  }
}
