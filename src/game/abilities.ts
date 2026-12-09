import * as THREE from 'three';
import type { Car } from './car';
import type { World } from './world';
import type { Particles } from './fx';
import { HEROES, shieldMesh, type Hero } from './heroes';
import { drawEmblem } from './cars';

/**
 * Hero abilities. Every hero has one charge meter and two ways to spend it:
 *   ATTACK (Q / d-pad up / ⚔ button) and DEFEND (E / d-pad down / 🛡 button).
 *
 * Networking follows the rest of the game: whoever uses an ability broadcasts an 'ab' event and
 * every screen plays it out (projectiles fly everywhere). A hit is only ever decided by the screen
 * that owns the car being hit, which then broadcasts 'abfx' so the others remove the projectile.
 */

export type AbMode = 'atk' | 'def';
export const CHARGE_TIME = 18; // seconds from empty to full
export const START_CHARGE = 0.35; // a little head start at GO

export interface AbDef { name: string; blurb: string }
export const ABILITIES: Record<string, { atk: AbDef; def: AbDef }> = {
  maverick: { atk: { name: 'MICRO-MISSILES', blurb: 'Three homing rockets at the cars ahead' }, def: { name: 'REPULSOR SHIELD', blurb: 'An energy shell that blocks every hit for 5 s' } },
  valor: { atk: { name: 'SHIELD THROW', blurb: 'The shield hits the car ahead, then ricochets to another' }, def: { name: 'SHIELD UP', blurb: 'Blocks every hit for 5 s; your rams hit twice as hard' } },
  thorvald: { atk: { name: 'THUNDERSTRIKE', blurb: 'Lightning strikes the three nearest racers' }, def: { name: 'STORM CALL', blurb: 'A speed surge, and anyone who touches you gets zapped' } },
  bulk: { atk: { name: 'THUNDERCLAP', blurb: 'A shockwave that throws every car around you' }, def: { name: 'RAGE', blurb: 'Unstoppable for 5 s: no damage, faster, rams hit 3× harder' } },
  viper: { atk: { name: 'VIPER STING', blurb: 'A shock dart that stuns the car ahead' }, def: { name: 'VANISH', blurb: 'Cloaked for 4 s: nothing can touch you' } },
  hawkshot: { atk: { name: 'EXPLOSIVE ARROW', blurb: 'A long-range homing arrow that hits hard' }, def: { name: 'SMOKE ARROW', blurb: 'A smoke cloud behind you slows whoever drives in' } },
  littleviper: { atk: { name: 'STICKY MINES', blurb: 'Three mines dropped behind you' }, def: { name: 'FIELD KIT', blurb: 'Full armour repair and a burst of speed' } },
  wolf: { atk: { name: 'ARM SLAM', blurb: 'The metal arm flattens the car beside you' }, def: { name: 'IRON GRIP', blurb: 'Blocks hits and can’t be knocked about for 5 s' } },
  guardsman: { atk: { name: 'SHIELD BASH', blurb: 'Charge: anything you touch goes flying' }, def: { name: 'RED ARMOUR', blurb: 'Armour restored and every hit blocked for 3 s' } },
  agent: { atk: { name: 'SHIELD STRIKE', blurb: 'A heavy shield throw that stuns' }, def: { name: 'SERUM RUSH', blurb: 'Super-soldier speed and no stuns for 5 s' } },
  glitch: { atk: { name: 'PHASE JUMP', blurb: 'Blink 45 m down the track' }, def: { name: 'INTANGIBLE', blurb: 'Out of phase for 4 s: everything passes through you' } },
  maskmaster: { atk: { name: 'MIMIC', blurb: 'Copies the attack of the racer ahead' }, def: { name: 'COUNTER', blurb: 'For 4 s every hit bounces back at whoever threw it' } },
  sentinel: { atk: { name: 'SOLAR FLARE', blurb: 'Blinding light that stuns everyone ahead' }, def: { name: 'GOLDEN AURA', blurb: 'Untouchable and faster for 4 s' } },
};

/** The hero's emblem for the ability dial. */
const iconCache = new Map<string, string>();
export function abilityIcon(hero: Hero) {
  let url = iconCache.get(hero.id);
  if (url) return url;
  const cv = document.createElement('canvas');
  cv.width = cv.height = 128;
  const g = cv.getContext('2d')!;
  g.shadowColor = hero.livery.glow;
  g.shadowBlur = 14;
  drawEmblem(g, hero.livery.emblem, 64, 64, 44, hero.livery.glow, '#1a0c04');
  url = cv.toDataURL('image/png');
  iconCache.set(hero.id, url);
  return url;
}

export interface Hit { dmg: number; knock: number; stun: number; slow?: number; blind?: number; dir: THREE.Vector3; name: string }
export type HitResult = 'hit' | 'blocked' | 'reflected';

/** A car a full lap (or more) ahead of the attacker can't be touched by its powers: no picking on the leaders from a lap down. */
export const lappedBy = (target: Car, by: Car) => target !== by && target.progress - by.progress >= 1;

export interface AbilityHost {
  scene: THREE.Scene;
  world: World;
  fx: Particles;
  cars(): Car[];
  byId(id: string): Car | undefined;
  send(m: unknown): void;
  /** Apply a hit to a car this screen owns. */
  hit(target: Car, by: Car, h: Hit, canReflect: boolean): HitResult;
  sound(kind: 'missile' | 'zap' | 'boom' | 'whoosh' | 'shield' | 'blink', at: THREE.Vector3): void;
  /** Toast for the local player driving `car`, if any. */
  feedback(car: Car, text: string, kind: 'good' | 'bad' | 'info'): void;
}

export interface AbilityEvent {
  t: 'ab'; id: string; m: AbMode; n: number;
  h?: string; // hero whose ability is used (Maskmaster's MIMIC borrows someone else's attack)
  tg?: string[]; // targets picked by the user's screen
  x: number; z: number; yaw: number; // where the user was
  pts?: [number, number][]; // positions picked by the user's screen (mines, smoke, blink)
}

type ProjKind = 'missile' | 'shield' | 'darkshield' | 'arrow' | 'sting';
interface Proj {
  id: string; kind: ProjKind; owner: Car; target: Car | null;
  pos: THREE.Vector3; vel: THREE.Vector3; speed: number; turn: number; life: number;
  hit: Omit<Hit, 'dir'>; bounces: number; mesh: THREE.Object3D; trail: THREE.Color;
}
interface Hazard { id: string; kind: 'mine' | 'smoke'; owner: Car; pos: THREE.Vector3; life: number; armed: number; r: number; mesh?: THREE.Object3D; hit: Set<string> }
interface Flash { obj: THREE.Object3D; life: number; max: number; grow?: number; onTick?: (k: number) => void }

const PROJ: Record<ProjKind, { speed: number; turn: number; life: number; hit: Omit<Hit, 'dir'>; bounces: number }> = {
  missile: { speed: 100, turn: 6, life: 3.2, bounces: 0, hit: { dmg: 26, knock: 9, stun: 0, name: 'MICRO-MISSILE' } },
  shield: { speed: 92, turn: 8, life: 3.6, bounces: 1, hit: { dmg: 38, knock: 13, stun: 0, name: 'SHIELD THROW' } },
  darkshield: { speed: 90, turn: 7, life: 3.4, bounces: 0, hit: { dmg: 52, knock: 15, stun: 0.6, name: 'SHIELD STRIKE' } },
  arrow: { speed: 150, turn: 9, life: 3, bounces: 0, hit: { dmg: 50, knock: 14, stun: 0, name: 'EXPLOSIVE ARROW' } },
  sting: { speed: 125, turn: 10, life: 2.6, bounces: 0, hit: { dmg: 16, knock: 0, stun: 2.2, slow: 2, name: 'VIPER STING' } },
};
/**
 * How far each power reaches (metres down the road for the ones that fly ahead). Long: a locked
 * shot follows the road round the bends to a rival well out of sight, then homes in.
 */
export const REACH = {
  missiles: 450, throw: 420, arrow: 650, sting: 420, mimic: 450, // down the road
  thunder: 240, clap: 46, slam: 24, flare: 170, ricochet: 140, blink: 34,
  homing: 75, // closer than this (straight line), a shot flies straight at its target
};

const C = (r: number, g: number, b: number) => new THREE.Color(r, g, b);
const FIRE = C(3, 1.4, 0.4), BOLT = C(1.4, 2.4, 4), GOLD = C(3.2, 2.5, 1), SMOKE = new THREE.Color('#8a8580'), CYAN = C(0.6, 3, 3.2), RED = C(3, 0.4, 0.3);

/** Soft fresnel shell for shields, rage, auras. */
function bubbleMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    uniforms: { uColor: { value: new THREE.Color(1, 1, 1) }, uTime: { value: 0 }, uAlpha: { value: 1 } },
    vertexShader: /* glsl */ `
      varying vec3 vN; varying vec3 vV; varying vec3 vP;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vN = normalize(mat3(modelMatrix) * normal); vV = normalize(cameraPosition - wp.xyz); vP = position;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uTime, uAlpha; varying vec3 vN; varying vec3 vV; varying vec3 vP;
      void main() {
        float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.2);
        float hex = 0.5 + 0.5 * sin(vP.y * 14.0 + uTime * 6.0) * sin(atan(vP.z, vP.x) * 10.0);
        float a = (f * 0.9 + hex * 0.12 * f + 0.04) * uAlpha;
        gl_FragColor = vec4(uColor * a, a);
      }`,
  });
}
const ghostMat = new THREE.MeshBasicMaterial({ color: '#9fd8ff', transparent: true, opacity: 0.16, depthWrite: false, blending: THREE.AdditiveBlending });

export class Abilities {
  private projs: Proj[] = [];
  private hazards: Hazard[] = [];
  private flashes: Flash[] = [];
  private bubbles = new Map<string, THREE.Mesh>();
  private ghosts = new Map<Car, Map<THREE.Mesh, THREE.Material | THREE.Material[]>>();
  private counter = new Map<string, number>();
  private time = 0;
  private aiHold = new Map<Car, number>();

  constructor(private h: AbilityHost) {}

  /** Wipe everything (new race). */
  clear() {
    for (const p of this.projs) this.h.scene.remove(p.mesh);
    for (const z of this.hazards) if (z.mesh) this.h.scene.remove(z.mesh);
    for (const f of this.flashes) this.h.scene.remove(f.obj);
    for (const b of this.bubbles.values()) this.h.scene.remove(b);
    for (const car of [...this.ghosts.keys()]) this.setGhost(car, false);
    this.projs = []; this.hazards = []; this.flashes = []; this.bubbles.clear();
  }

  // -------------------------------------------------------------------------
  // Using an ability
  // -------------------------------------------------------------------------

  ready(car: Car) { return car.ab.charge >= 1 && car.koT <= 0 && car.ride <= 0 && !car.finished; }

  /** The user's screen: pick targets, broadcast, play it out. Returns false if it isn't ready. */
  use(car: Car, mode: AbMode): boolean {
    if (!car.local || !this.ready(car)) return false;
    car.ab.charge = 0;
    const n = (this.counter.get(car.id) ?? 0) + 1;
    this.counter.set(car.id, n);
    const ev: AbilityEvent = { t: 'ab', id: car.id, m: mode, n, x: car.pos.x, z: car.pos.z, yaw: car.yaw };
    let heroId = car.hero.id;
    if (mode === 'atk' && heroId === 'maskmaster') {
      // MIMIC: borrow the attack of the racer ahead (or a random one)
      const ahead = this.pickAhead(car, REACH.mimic, 1)[0];
      heroId = ahead && ahead.hero.id !== 'maskmaster' ? ahead.hero.id : HEROES[Math.floor(Math.random() * 12)].id;
      if (heroId === 'maskmaster') heroId = 'maverick';
      ev.h = heroId;
    }
    this.plan(car, mode, heroId, ev);
    this.h.send(ev);
    this.apply(ev);
    return true;
  }

  /** Targets and positions are chosen once, on the user's screen, so every screen plays the same thing. */
  private plan(car: Car, mode: AbMode, heroId: string, ev: AbilityEvent) {
    const t = this.h.world.track;
    const back = (d: number, lat = 0) => { const p = t.pointAt(car.idx - Math.round(d / 2), lat); return [p.x, p.z] as [number, number]; };
    if (mode === 'atk') {
      if (heroId === 'maverick') ev.tg = this.pickAhead(car, REACH.missiles, 3).map((c) => c.id);
      else if (heroId === 'valor' || heroId === 'agent' || heroId === 'hawkshot' || heroId === 'viper')
        ev.tg = this.pickAhead(car, heroId === 'hawkshot' ? REACH.arrow : heroId === 'viper' ? REACH.sting : REACH.throw, 1).map((c) => c.id);
      else if (heroId === 'thorvald') ev.tg = this.pickNear(car, REACH.thunder, 3).map((c) => c.id);
      else if (heroId === 'wolf') ev.tg = this.pickNear(car, REACH.slam, 1).map((c) => c.id);
      else if (heroId === 'littleviper') ev.pts = [back(6, -3), back(9, 0), back(6, 3)];
      else if (heroId === 'glitch') { const p = t.pointAt(car.idx + REACH.blink, 0); ev.pts = [[p.x, p.z]]; }
    } else if (heroId === 'hawkshot') ev.pts = [back(8)];
  }

  /** Every screen: play out an ability event. */
  apply(ev: AbilityEvent) {
    const car = this.h.byId(ev.id);
    if (!car) return;
    const heroId = ev.h ?? car.hero.id;
    const ab = car.ab;
    const at = new THREE.Vector3(ev.x, this.ground(ev.x, ev.z), ev.z);
    const fwd = new THREE.Vector3(Math.sin(ev.yaw), 0, Math.cos(ev.yaw));
    const targets = (ev.tg ?? []).map((id) => this.h.byId(id)).filter((c): c is Car => !!c);
    const lock = ev.m === 'atk' && targets.length ? ` → ${targets[0].style.name.toUpperCase()}` : '';
    if (ev.h) this.h.feedback(car, `MIMIC: ${ABILITIES[heroId].atk.name}${lock}`, 'good');
    else this.h.feedback(car, ABILITIES[heroId][ev.m].name + lock, 'good');

    if (ev.m === 'def') {
      switch (heroId) {
        case 'maverick': ab.guard = 5; this.h.sound('shield', at); break;
        case 'valor': ab.guard = 5; this.h.sound('shield', at); break;
        case 'thorvald': ab.speed = 4; ab.aura = 4; if (car.local) car.miniBoost = Math.max(car.miniBoost, 1); this.h.sound('zap', at); break;
        case 'bulk': ab.rage = 5; this.h.sound('boom', at); break;
        case 'viper': ab.phase = 4; if (car.local) car.wormImmune = Math.max(car.wormImmune, 4); this.h.sound('blink', at); break;
        case 'hawkshot': this.smoke(car, ev); break;
        case 'littleviper': if (car.local) { car.armor = car.armorMax; car.stunned = 0; car.miniBoost = Math.max(car.miniBoost, 1.3); } this.h.sound('whoosh', at); break;
        case 'wolf': ab.guard = 5; ab.grip = 5; this.h.sound('shield', at); break;
        case 'guardsman': ab.guard = 3; if (car.local) car.armor = car.armorMax; this.h.sound('shield', at); break;
        case 'agent': ab.speed = 5; ab.grip = 5; if (car.local) car.miniBoost = Math.max(car.miniBoost, 0.8); this.h.sound('whoosh', at); break;
        case 'glitch': ab.phase = 4; if (car.local) car.wormImmune = Math.max(car.wormImmune, 4); this.h.sound('blink', at); break;
        case 'maskmaster': ab.reflect = 4; this.h.sound('shield', at); break;
        case 'sentinel': ab.guard = 4; ab.speed = 4; this.h.sound('shield', at); break;
      }
      return;
    }

    switch (heroId) {
      case 'maverick':
        for (let k = 0; k < 3; k++) this.spawn(ev, k, 'missile', car, targets[k % Math.max(1, targets.length)] ?? null, (k - 1) * 0.35);
        this.h.sound('missile', at);
        break;
      case 'valor': this.spawn(ev, 0, 'shield', car, targets[0] ?? null, 0); this.h.sound('whoosh', at); break;
      case 'agent': this.spawn(ev, 0, 'darkshield', car, targets[0] ?? null, 0); this.h.sound('whoosh', at); break;
      case 'hawkshot': this.spawn(ev, 0, 'arrow', car, targets[0] ?? null, 0); this.h.sound('whoosh', at); break;
      case 'viper': this.spawn(ev, 0, 'sting', car, targets[0] ?? null, 0); this.h.sound('zap', at); break;
      case 'thorvald':
        for (const tc of targets) {
          this.lightning(tc.pos.clone().add(new THREE.Vector3(0, 1, 0)));
          if (tc.local) this.strike(tc, car, { dmg: 30, knock: 4, stun: 1.2, name: 'THUNDERSTRIKE', dir: tc.pos.clone().sub(car.pos).setY(0).normalize() });
        }
        if (!targets.length) this.lightning(car.pos.clone().addScaledVector(fwd, 20));
        this.h.sound('zap', at);
        break;
      case 'bulk': {
        this.ring(at, REACH.clap, new THREE.Color(1.2, 2.6, 0.6));
        for (const c of this.h.cars()) {
          if (!c.local || c === car) continue;
          const d = c.pos.clone().sub(at).setY(0);
          if (d.length() > REACH.clap) continue;
          this.strike(c, car, { dmg: 34, knock: 17, stun: 0, name: 'THUNDERCLAP', dir: d.normalize() });
        }
        this.h.sound('boom', at);
        break;
      }
      case 'sentinel': {
        this.flare(at, fwd);
        for (const c of this.h.cars()) {
          if (!c.local || c === car) continue;
          const d = c.pos.clone().sub(at).setY(0);
          const L = d.length();
          if (L > REACH.flare || L < 0.1 || d.normalize().dot(fwd) < Math.cos(0.75)) continue;
          this.strike(c, car, { dmg: 22, knock: 0, stun: 1.4, blind: 0.9, name: 'SOLAR FLARE', dir: d });
        }
        this.h.sound('boom', at);
        break;
      }
      case 'wolf': {
        const tc = targets[0];
        if (tc) {
          this.ring(tc.pos.clone(), 7, new THREE.Color(1.6, 1.8, 2.2));
          if (tc.local) this.strike(tc, car, { dmg: 55, knock: 19, stun: 0.5, name: 'ARM SLAM', dir: tc.pos.clone().sub(car.pos).setY(0).normalize() });
        } else if (car.local) car.miniBoost = Math.max(car.miniBoost, 1); // nothing to hit: lunge forward
        this.h.sound('boom', at);
        break;
      }
      case 'guardsman': ab.bash = 1.8; if (car.local) car.miniBoost = Math.max(car.miniBoost, 1.8); this.h.sound('whoosh', at); break;
      case 'littleviper':
        (ev.pts ?? []).forEach(([x, z], k) => this.mine(`${ev.id}#${ev.n}#${k}`, car, x, z));
        this.h.sound('whoosh', at);
        break;
      case 'glitch': {
        const p = ev.pts?.[0];
        this.burst(at.clone().add(new THREE.Vector3(0, 1, 0)), CYAN, 40);
        if (p) {
          this.burst(new THREE.Vector3(p[0], this.ground(p[0], p[1]) + 1, p[1]), CYAN, 40);
          if (car.local) {
            car.pos.set(p[0], this.ground(p[0], p[1]) + 0.5, p[1]);
            car.yaw = this.h.world.track.yawAt(this.h.world.track.nearest(p[0], p[1], 40).i);
            const sp = car.speed;
            car.vel.set(Math.sin(car.yaw) * sp, 0, Math.cos(car.yaw) * sp);
          }
        }
        this.h.sound('blink', at);
        break;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Hits
  // -------------------------------------------------------------------------

  /** Hit a car this screen owns. A reflected area hit goes straight back at the attacker. */
  private strike(target: Car, by: Car, hit: Hit) {
    const r = this.h.hit(target, by, hit, true);
    if (r === 'hit') this.burst(target.pos.clone().add(new THREE.Vector3(0, 1, 0)), FIRE, 26);
    if (r === 'reflected') this.strikeBack(by, target, hit);
  }

  /** Send a hit back to `target` (who may live on another screen). */
  strikeBack(target: Car, by: Car, hit: Hit) {
    const dir = target.pos.clone().sub(by.pos).setY(0).normalize();
    if (target.local) this.h.hit(target, by, { ...hit, dir }, false);
    else this.h.send({ t: 'abhit', id: target.id, by: by.id, h: { dmg: hit.dmg, knock: hit.knock, stun: hit.stun, slow: hit.slow, name: hit.name }, dx: dir.x, dz: dir.z });
  }

  /** 'abhit': a reflected hit for a car this screen owns. */
  onRemoteHit(m: { id: string; by: string; h: Omit<Hit, 'dir'>; dx: number; dz: number }) {
    const target = this.h.byId(m.id), by = this.h.byId(m.by);
    if (!target?.local || !by) return;
    this.h.hit(target, by, { ...m.h, dir: new THREE.Vector3(m.dx, 0, m.dz) }, false);
  }

  /** 'abfx': another screen resolved a projectile or mine. */
  onFx(m: { p?: string; mine?: string; r?: HitResult; nt?: string | null; x?: number; y?: number; z?: number }) {
    if (m.p) {
      const p = this.projs.find((q) => q.id === m.p);
      if (p) this.resolve(p, m.r ?? 'hit', m.nt ? this.h.byId(m.nt) ?? null : null);
    }
    if (m.mine) {
      const z = this.hazards.find((q) => q.id === m.mine);
      if (z) { this.removeHazard(z); this.burst(z.pos.clone().add(new THREE.Vector3(0, 0.6, 0)), FIRE, 30); }
    }
  }

  // -------------------------------------------------------------------------
  // Per frame
  // -------------------------------------------------------------------------

  tick(dt: number, racing: boolean) {
    this.time += dt;
    for (const c of this.h.cars()) {
      const a = c.ab;
      a.guard = Math.max(0, a.guard - dt); a.phase = Math.max(0, a.phase - dt); a.aura = Math.max(0, a.aura - dt);
      a.reflect = Math.max(0, a.reflect - dt); a.rage = Math.max(0, a.rage - dt); a.bash = Math.max(0, a.bash - dt);
      a.speed = Math.max(0, a.speed - dt); a.slow = Math.max(0, a.slow - dt); a.grip = Math.max(0, a.grip - dt);
      if (racing && c.local && !c.finished && c.koT <= 0 && c.ride <= 0) a.charge = Math.min(1, a.charge + dt / CHARGE_TIME);
      this.statusVisuals(c, dt);
    }
    this.tickProjectiles(dt);
    this.tickHazards(dt);
    for (let i = this.flashes.length - 1; i >= 0; i--) {
      const f = this.flashes[i];
      f.life -= dt;
      const k = 1 - f.life / f.max;
      f.onTick?.(k);
      if (f.life <= 0) { this.h.scene.remove(f.obj); this.flashes.splice(i, 1); }
    }
  }

  private tickProjectiles(dt: number) {
    for (let i = this.projs.length - 1; i >= 0; i--) {
      const p = this.projs[i];
      p.life -= dt;
      const tgt = p.target && p.target.koT <= 0 ? p.target : null;
      const dir = p.vel.clone().normalize();
      if (tgt) {
        const aim = this.aimPoint(p, tgt);
        const close = aim.distanceTo(p.pos);
        const want = aim.sub(p.pos).normalize();
        // the last few metres: snap round onto it instead of circling past at 100+ m/s
        const turn = close < 30 ? p.turn * 3.5 : p.turn;
        dir.lerp(want, 1 - Math.exp(-turn * dt)).normalize();
        if (close < 40) p.life = Math.max(p.life, 0.5); // never fizzle out right next to it
      }
      p.vel.copy(dir).multiplyScalar(p.speed);
      p.pos.addScaledVector(p.vel, dt);
      const g = this.ground(p.pos.x, p.pos.z);
      if (!tgt) p.pos.y += (g + 1.6 - p.pos.y) * Math.min(1, 4 * dt);
      if (p.pos.y < g + 0.6) p.pos.y = g + 0.6;
      // looks
      p.mesh.position.copy(p.pos);
      if (p.kind === 'shield' || p.kind === 'darkshield') p.mesh.rotation.y += dt * 22;
      else p.mesh.lookAt(p.pos.clone().add(p.vel));
      if (Math.random() < 0.9) this.h.fx.emit(p.pos.x, p.pos.y, p.pos.z, -p.vel.x * 0.05, 0.5, -p.vel.z * 0.05, p.trail, 0.8, p.kind === 'missile' ? 0.55 : 0.35, 0.35, { gravity: -0.5, grow: 1.6, drag: 3 });
      if (p.kind === 'missile' && Math.random() < 0.5) this.h.fx.emit(p.pos.x, p.pos.y, p.pos.z, 0, 0.6, 0, SMOKE, 0.35, 0.8, 0.9, { grow: 2.4, gravity: -0.3 });
      // hits are decided by the screen that owns the car being hit
      for (const c of this.h.cars()) {
        if (!c.local || c === p.owner || c.koT > 0 || lappedBy(c, p.owner)) continue; // flies straight through a car a lap up
        const dx = c.pos.x - p.pos.x, dy = c.pos.y + 1 - p.pos.y, dz = c.pos.z - p.pos.z;
        const hr = c === p.target ? 4.2 : 3.4; // a locked shot is a little more forgiving on its own target
        if (dx * dx + dy * dy + dz * dz > hr * hr) continue;
        const hit: Hit = { ...p.hit, dir: new THREE.Vector3(p.vel.x, 0, p.vel.z).normalize() };
        const r = this.h.hit(c, p.owner, hit, true);
        let next: Car | null = null;
        if (r === 'hit' && p.bounces > 0) next = this.pickNear(c, REACH.ricochet, 1, [p.owner, c], p.owner)[0] ?? null;
        this.h.send({ t: 'abfx', p: p.id, r, nt: next?.id ?? null });
        this.resolve(p, r, next);
        break;
      }
      if (this.projs.includes(p) && p.life <= 0) { this.burst(p.pos.clone(), FIRE, 14); this.removeProj(p); }
    }
  }

  /** A projectile reached a car: explode, ricochet to the next car, or fly back at its thrower. */
  private resolve(p: Proj, r: HitResult, next: Car | null) {
    this.burst(p.pos.clone(), r === 'blocked' ? CYAN : FIRE, r === 'hit' ? 34 : 20);
    if (r === 'hit') this.h.sound('boom', p.pos);
    if (r === 'reflected') {
      const back = p.owner;
      p.owner = p.target ?? p.owner;
      p.target = back;
      p.vel.multiplyScalar(-1);
      if (p.target) p.life = Math.max(p.life, this.flightTime(p.pos, p.target, p.speed));
      return;
    }
    if (r === 'hit' && next && p.bounces > 0) {
      p.bounces--;
      p.target = next;
      p.life = Math.max(p.life, this.flightTime(p.pos, next, p.speed));
      return;
    }
    this.removeProj(p);
  }

  private removeProj(p: Proj) {
    this.h.scene.remove(p.mesh);
    this.projs.splice(this.projs.indexOf(p), 1);
  }

  private tickHazards(dt: number) {
    for (let i = this.hazards.length - 1; i >= 0; i--) {
      const z = this.hazards[i];
      z.life -= dt;
      z.armed -= dt;
      if (z.kind === 'mine' && z.mesh) {
        const light = z.mesh.children[1] as THREE.Mesh;
        (light.material as THREE.MeshStandardMaterial).emissiveIntensity = Math.sin(this.time * 12) > 0 ? 4 : 0.4;
      }
      if (z.kind === 'smoke' && Math.random() < 0.8) {
        const a = Math.random() * Math.PI * 2, r = Math.random() * z.r;
        this.h.fx.emit(z.pos.x + Math.cos(a) * r, z.pos.y + 0.5, z.pos.z + Math.sin(a) * r, (Math.random() - 0.5), 0.8, (Math.random() - 0.5), SMOKE, 0.55, 4 + Math.random() * 3, 2.2, { grow: 1.8, gravity: -0.2, drag: 1 });
      }
      if (z.armed <= 0) {
        for (const c of this.h.cars()) {
          if (!c.local || c.koT > 0 || z.hit.has(c.id) || (z.kind === 'mine' && c === z.owner)) continue;
          const d2 = (c.pos.x - z.pos.x) ** 2 + (c.pos.z - z.pos.z) ** 2;
          if (d2 > z.r * z.r) continue;
          if (z.kind === 'mine') {
            this.strike(c, z.owner, { dmg: 35, knock: 11, stun: 0, name: 'STICKY MINE', dir: new THREE.Vector3(c.pos.x - z.pos.x, 0, c.pos.z - z.pos.z).normalize() });
            this.h.send({ t: 'abfx', mine: z.id });
            this.burst(z.pos.clone().add(new THREE.Vector3(0, 0.6, 0)), FIRE, 30);
            this.h.sound('boom', z.pos);
            this.removeHazard(z);
            break;
          } else if (c !== z.owner) {
            z.hit.add(c.id);
            c.ab.slow = Math.max(c.ab.slow, 3);
            this.h.feedback(c, 'SMOKE! SLOWED', 'bad');
          }
        }
      }
      if (this.hazards.includes(z) && z.life <= 0) this.removeHazard(z);
    }
  }

  private removeHazard(z: Hazard) {
    if (z.mesh) this.h.scene.remove(z.mesh);
    const i = this.hazards.indexOf(z);
    if (i >= 0) this.hazards.splice(i, 1);
  }

  /** Shields, auras, rage glow and the cloak. */
  private statusVisuals(c: Car, dt: number) {
    const a = c.ab;
    const show = c.koT <= 0 && c.ride <= 0 && (a.reflect > 0 || a.rage > 0 || a.guard > 0 || a.aura > 0);
    let b = this.bubbles.get(c.id);
    if (show) {
      if (!b) {
        b = new THREE.Mesh(new THREE.SphereGeometry(3.4, 32, 20), bubbleMaterial());
        b.scale.set(1, 0.75, 1.25);
        b.renderOrder = 3;
        this.h.scene.add(b);
        this.bubbles.set(c.id, b);
      }
      const m = b.material as THREE.ShaderMaterial;
      const col = a.reflect > 0 ? C(2, 2, 2.4) : a.rage > 0 ? C(0.8, 2.8, 0.4) : a.guard > 0 ? new THREE.Color(c.hero.livery.glow).multiplyScalar(2) : BOLT;
      m.uniforms.uColor.value.copy(col);
      m.uniforms.uTime.value = this.time;
      const left = Math.max(a.reflect, a.rage, a.guard, a.aura);
      m.uniforms.uAlpha.value = left < 1 ? (Math.sin(this.time * 30) > 0 ? 1 : 0.3) : 1; // flickers as it runs out
      b.visible = true;
      b.position.set(c.pos.x, c.pos.y + 1.2, c.pos.z);
      b.rotation.y = c.yaw;
      const pulse = 1 + Math.sin(this.time * 6) * 0.03;
      b.scale.set(pulse, 0.75 * pulse, 1.25 * pulse);
    } else if (b) b.visible = false;
    // lightning crawling over a storm-called car, embers off a raging or charging one, speed streaks
    if (a.aura > 0 && Math.random() < 0.5) this.h.fx.emit(c.pos.x + (Math.random() - 0.5) * 4, c.pos.y + 0.5 + Math.random() * 2.5, c.pos.z + (Math.random() - 0.5) * 4, 0, 0, 0, BOLT, 1, 0.3, 0.12, { gravity: 0 });
    if ((a.rage > 0 || a.bash > 0) && Math.random() < 0.6) this.h.fx.emit(c.pos.x, c.pos.y + 1, c.pos.z, (Math.random() - 0.5) * 3, 2, (Math.random() - 0.5) * 3, a.rage > 0 ? C(0.8, 2.6, 0.4) : RED, 0.9, 0.5, 0.5, { gravity: -1 });
    if (a.speed > 0 && Math.random() < 0.6) {
      const f = c.forward;
      this.h.fx.emit(c.pos.x - f.x * 2.6, c.pos.y + 0.8, c.pos.z - f.z * 2.6, -f.x * 6, 0.2, -f.z * 6, c.hero.id === 'sentinel' ? GOLD : new THREE.Color(c.hero.livery.glow).multiplyScalar(2.2), 0.8, 0.5, 0.4, { gravity: 0, grow: 0.5 });
    }
    // phase / vanish: the car turns to a faint shimmer
    this.setGhost(c, a.phase > 0 && c.ride <= 0);
    void dt;
  }

  private setGhost(car: Car, on: boolean) {
    const had = this.ghosts.get(car);
    if (on && !had) {
      const map = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
      car.model.root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { map.set(m, m.material); m.material = ghostMat; } });
      this.ghosts.set(car, map);
    } else if (!on && had) {
      for (const [m, mat] of had) m.material = mat;
      this.ghosts.delete(car);
    }
  }

  // -------------------------------------------------------------------------
  // Spawning
  // -------------------------------------------------------------------------

  private spawn(ev: AbilityEvent, k: number, kind: ProjKind, owner: Car, target: Car | null, spread: number) {
    const spec = PROJ[kind];
    const yaw = ev.yaw + spread;
    const dir = new THREE.Vector3(Math.sin(yaw), 0.15, Math.cos(yaw)).normalize();
    const pos = new THREE.Vector3(ev.x, this.ground(ev.x, ev.z) + 1.8, ev.z).addScaledVector(dir, 3);
    const mesh = this.projMesh(kind);
    mesh.position.copy(pos);
    this.h.scene.add(mesh);
    const trail = kind === 'missile' ? FIRE : kind === 'arrow' ? C(1.8, 0.8, 3) : kind === 'sting' ? RED : kind === 'darkshield' ? C(1.4, 1.5, 1.8) : C(2.6, 2.6, 3);
    const life = target ? Math.max(spec.life, this.flightTime(pos, target, spec.speed)) : spec.life;
    this.projs.push({ id: `${ev.id}#${ev.n}#${k}`, kind, owner, target, pos, vel: dir.multiplyScalar(spec.speed), speed: spec.speed, turn: spec.turn, life, hit: spec.hit, bounces: spec.bounces, mesh, trail });
  }

  /** Long enough to get there the long way round (along the road), with a margin; never forever. */
  private flightTime(from: THREE.Vector3, target: Car, speed: number) {
    const t = this.h.world.track;
    const n = t.nearest(from.x, from.z, 60);
    const straight = Math.hypot(target.pos.x - from.x, target.pos.z - from.z);
    const road = n.i >= 0 ? this.roadGap(n.i, target.idx) : straight;
    return Math.min(10, Math.max(straight, road) / speed + 1.8);
  }

  /** Metres along the road between two samples, whichever way round is shorter. */
  private roadGap(i: number, j: number) {
    const t = this.h.world.track;
    const d = (j - i + t.N) % t.N;
    return Math.min(d, t.N - d) * (t.length / t.N);
  }

  /**
   * Where a homing shot steers: straight at a target that's close, otherwise down the road toward it
   * (round the bends, over the jumps), so it can reach a rival who's well out of sight.
   */
  private aimPoint(p: Proj, tgt: Car) {
    const aim = tgt.pos.clone().add(new THREE.Vector3(0, 1.1, 0));
    if (aim.distanceToSquared(p.pos) < REACH.homing * REACH.homing) return aim;
    const t = this.h.world.track;
    const n = t.nearest(p.pos.x, p.pos.z, 45);
    if (n.i < 0) return aim; // off the road: cut straight across
    const fwd = (tgt.idx - n.i + t.N) % t.N;
    const step = fwd < t.N / 2 ? 9 : -9; // the short way round
    const q = t.pointAt(n.i + step, n.lateral * 0.6);
    q.y = Math.max(q.y, this.ground(q.x, q.z)) + 1.8;
    return q;
  }

  private projMesh(kind: ProjKind): THREE.Object3D {
    if (kind === 'shield' || kind === 'darkshield') {
      const s = shieldMesh(kind === 'shield' ? 'valor' : 'agent', 0.75);
      const g = new THREE.Group();
      s.rotation.x = 0.25;
      g.add(s);
      return g;
    }
    const g = new THREE.Group();
    const mat = (c: string, e = '#000', k = 0) => new THREE.MeshStandardMaterial({ color: c, emissive: e, emissiveIntensity: k, roughness: 0.4, metalness: 0.5 });
    if (kind === 'missile') {
      const body = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.9, 10), mat('#d8d4cc'));
      body.rotation.x = Math.PI / 2;
      const nose = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.3, 10), mat('#b3121d'));
      nose.rotation.x = Math.PI / 2; nose.position.z = 0.6;
      const glow = new THREE.Mesh(new THREE.SphereGeometry(0.16, 8, 6), mat('#000', '#ffb050', 5));
      glow.position.z = -0.5;
      g.add(body, nose, glow);
    } else if (kind === 'arrow') {
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.6, 6), mat('#202024'));
      shaft.rotation.x = Math.PI / 2;
      const head = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.3, 6), mat('#6a2fb0', '#a060ff', 2));
      head.rotation.x = Math.PI / 2; head.position.z = 0.9;
      const fl = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.02, 0.3), mat('#6a2fb0'));
      fl.position.z = -0.7;
      g.add(shaft, head, fl);
    } else {
      const dart = new THREE.Mesh(new THREE.CapsuleGeometry(0.08, 0.5, 4, 8), mat('#000', '#ff3a2a', 5));
      dart.rotation.x = Math.PI / 2;
      g.add(dart);
    }
    return g;
  }

  private mine(id: string, owner: Car, x: number, z: number) {
    const y = this.ground(x, z);
    const g = new THREE.Group();
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.65, 0.22, 16), new THREE.MeshStandardMaterial({ color: '#2a2b2e', roughness: 0.5, metalness: 0.6 }));
    const light = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 6), new THREE.MeshStandardMaterial({ color: '#000', emissive: '#ff2a1a', emissiveIntensity: 3 }));
    light.position.y = 0.16;
    g.add(disc, light);
    g.position.set(x, y + 0.1, z);
    this.h.scene.add(g);
    this.hazards.push({ id, kind: 'mine', owner, pos: new THREE.Vector3(x, y, z), life: 40, armed: 0.6, r: 3.0, mesh: g, hit: new Set() });
  }

  private smoke(owner: Car, ev: AbilityEvent) {
    const p = ev.pts?.[0] ?? [ev.x, ev.z];
    const pos = new THREE.Vector3(p[0], this.ground(p[0], p[1]), p[1]);
    this.burst(pos.clone().add(new THREE.Vector3(0, 1, 0)), SMOKE, 30, false);
    this.hazards.push({ id: `${ev.id}#${ev.n}#s`, kind: 'smoke', owner, pos, life: 7, armed: 0.3, r: 11, hit: new Set() });
    this.h.sound('whoosh', pos);
  }

  private lightning(to: THREE.Vector3) {
    const pts: THREE.Vector3[] = [];
    const from = to.clone().add(new THREE.Vector3((Math.random() - 0.5) * 10, 60, (Math.random() - 0.5) * 10));
    for (let k = 0; k <= 14; k++) {
      const t = k / 14;
      const p = from.clone().lerp(to, t);
      if (k > 0 && k < 14) p.add(new THREE.Vector3((Math.random() - 0.5) * 5, 0, (Math.random() - 0.5) * 5));
      pts.push(p);
    }
    const mat = new THREE.LineBasicMaterial({ color: new THREE.Color(1.8, 2.6, 4), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), mat);
    this.h.scene.add(line);
    this.flashes.push({ obj: line, life: 0.35, max: 0.35, onTick: (k) => { mat.opacity = Math.random() < 0.5 ? 1 - k : 0.2; } });
    this.burst(to, BOLT, 30);
  }

  private ring(at: THREE.Vector3, radius: number, color: THREE.Color) {
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.85, 1, 64), mat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(at.x, this.ground(at.x, at.z) + 0.4, at.z);
    this.h.scene.add(ring);
    this.flashes.push({ obj: ring, life: 0.6, max: 0.6, onTick: (k) => { ring.scale.setScalar(1 + k * radius); mat.opacity = 1 - k; } });
    for (let k = 0; k < 50; k++) {
      const a = Math.random() * Math.PI * 2;
      this.h.fx.emit(at.x, at.y + 0.5, at.z, Math.cos(a) * radius * 1.4, 2 + Math.random() * 3, Math.sin(a) * radius * 1.4, new THREE.Color('#d9a467'), 0.7, 2.4, 1, { grow: 2, drag: 2.5, gravity: 2 });
    }
  }

  private flare(at: THREE.Vector3, fwd: THREE.Vector3) {
    const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(4, 3.4, 1.6), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
    const sun = new THREE.Mesh(new THREE.SphereGeometry(2, 20, 14), mat);
    sun.position.copy(at).add(new THREE.Vector3(0, 2.5, 0)).addScaledVector(fwd, 4);
    this.h.scene.add(sun);
    this.flashes.push({ obj: sun, life: 0.7, max: 0.7, onTick: (k) => { sun.scale.setScalar(1 + k * 14); mat.opacity = 1 - k; } });
    for (let k = 0; k < 60; k++) {
      const spread = (Math.random() - 0.5) * 1.2;
      const d = new THREE.Vector3(fwd.x * Math.cos(spread) - fwd.z * Math.sin(spread), 0, fwd.z * Math.cos(spread) + fwd.x * Math.sin(spread));
      this.h.fx.emit(sun.position.x, sun.position.y, sun.position.z, d.x * 60, (Math.random() - 0.3) * 6, d.z * 60, GOLD, 1, 0.8, 0.8, { gravity: 0, drag: 1.2, grow: 1.5 });
    }
  }

  private burst(at: THREE.Vector3, color: THREE.Color, n: number, glow = true) {
    for (let k = 0; k < n; k++) {
      const a = Math.random() * Math.PI * 2, v = 4 + Math.random() * 10;
      this.h.fx.emit(at.x, at.y, at.z, Math.cos(a) * v, 2 + Math.random() * 8, Math.sin(a) * v, color, glow ? 1 : 0.7, glow ? 0.5 + Math.random() * 0.6 : 3, 0.7, { gravity: 8, grow: glow ? 1 : 2, drag: 2, glow });
    }
  }

  // -------------------------------------------------------------------------
  // Targeting + AI
  // -------------------------------------------------------------------------

  private alive(c: Car) { return c.koT <= 0 && c.ride <= 0 && c.ab.phase <= 0 && !c.finished; }

  /**
   * The nearest rivals ahead of `car`: down the road within `range` metres (in sight or not), plus
   * anyone close and in front of the bonnet. Closest first.
   */
  pickAhead(car: Car, range: number, n: number) {
    const t = this.h.world.track;
    const ds = t.length / t.N;
    const f = car.forward;
    return this.h.cars()
      .filter((c) => c !== car && this.alive(c) && !lappedBy(c, car))
      .map((c) => {
        const dx = c.pos.x - car.pos.x, dz = c.pos.z - car.pos.z, d = Math.hypot(dx, dz);
        const along = ((c.idx - car.idx + t.N) % t.N) * ds;
        const seen = d > 1 && d < 70 && (dx * f.x + dz * f.z) / d > 0.34;
        return { c, key: seen ? Math.min(d, along) : along, ok: seen || (along > 2 && along < range) };
      })
      .filter((x) => x.ok)
      .sort((a, b) => a.key - b.key)
      .slice(0, n).map(({ c }) => c);
  }

  /** Nearest cars in any direction (that `by`, the attacker, is allowed to hit). */
  pickNear(car: Car, range: number, n: number, exclude: Car[] = [car], by = car) {
    return this.h.cars()
      .filter((c) => !exclude.includes(c) && c !== car && this.alive(c) && !lappedBy(c, by) && c.pos.distanceTo(car.pos) < range)
      .sort((a, b) => a.pos.distanceTo(car.pos) - b.pos.distanceTo(car.pos))
      .slice(0, n);
  }

  /** Is something aimed at this car right now? */
  incoming(car: Car) { return this.projs.some((p) => p.target === car && p.pos.distanceTo(car.pos) < 45); }

  /** AI: spend a full charge sensibly. */
  aiThink(car: Car, hunted: boolean, dt: number): AbMode | null {
    if (!this.ready(car)) { this.aiHold.set(car, 0); return null; }
    const held = (this.aiHold.get(car) ?? 0) + dt;
    this.aiHold.set(car, held);
    if (held < 0.6) return null; // a moment's hesitation
    if (hunted || this.incoming(car) || car.armor < 40) return 'def';
    const id = car.hero.id;
    const range = id === 'wolf' ? REACH.slam - 2 : id === 'bulk' ? REACH.clap - 6 : id === 'guardsman' ? 30 : id === 'littleviper' ? 0 : id === 'glitch' ? 0
      : id === 'sentinel' ? REACH.flare - 30 : id === 'thorvald' ? REACH.thunder - 40 : 300;
    if (range === 0) return Math.random() < dt * 0.5 ? 'atk' : null; // mines / blink: whenever
    const near = id === 'thorvald' || id === 'bulk' || id === 'wolf' ? this.pickNear(car, range, 1) : this.pickAhead(car, range, 1);
    if (near.length && Math.random() < dt * 2.5) return 'atk';
    if (held > 8) return 'def'; // sitting on it too long: use the defence for its speed/armour
    return null;
  }

  private ground(x: number, z: number) {
    return Math.abs(x) < 495 && Math.abs(z) < 495 ? this.h.world.height(x, z) : 0;
  }
}
