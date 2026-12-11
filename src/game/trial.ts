import * as THREE from 'three';
import { MAP } from './maps';
import type { Car } from './car';
import type { World } from './world';
import type { Particles } from './fx';
import { WormBody, buildHead, type WormHead } from './wormModel';

/**
 * The Maker Trial: how a real player earns the Water of Life.
 *  1. Honour: daring driving fills it (big air, clean runs through the hard sections, escaping
 *     the worm, near misses, knockouts). Getting knocked out costs honour. AI racers never earn it.
 *  2. The thumper: at full honour YOU choose when to plant it (T / d-pad left-right / the THUMPER
 *     button). Shai-Hulud answers: you watch it surge toward you across the sand, humps breaking the
 *     surface. Flee to rock and the trial is over.
 *  3. The hook: once it's within GREEN_DIST everything turns green (the worm's marker, a ring of light
 *     round its head, the HUD, the phone's buttons). Any tap then sinks your maker hooks and you ride it.
 *     Taps before green are ignored, and it never takes you without a tap: it rears in front of you and
 *     waits (WAIT_TIME), then sinks away if you leave it. Your meter stays full, so call it again when you
 *     like. Running onto rock or getting knocked out just holds it back.
 * This file draws it (the thumper and the approaching worm, on every screen); the rules live in game.ts.
 */
export const HONOUR_MAX = 100;
export const CALL_TIME = 6; // seconds from the thumper to the worm arriving
const START_DIST = 125; // metres away when it first breaks the surface
const END_DIST = 9; // it rears up this far in front of you
/** Within this many metres it's GREEN: tap and you ride it. */
export const GREEN_DIST = 50;
/** Seconds after the thumper when it reaches GREEN_DIST. */
export const GREEN_TIME = CALL_TIME * (1 - (GREEN_DIST - END_DIST) / (START_DIST - END_DIST));
/** Seconds it waits in front of you once it has arrived, for your tap. Then it sinks away (your meter stays full). */
export const WAIT_TIME = 4;
/** The ring on the HUD closes over the whole green window: the last of its approach, then the wait. */
export const RING_TIME = CALL_TIME - GREEN_TIME + WAIT_TIME;
const RISE = 1.5; // the head rears up over the last seconds
const R = 6; // body radius (the hunting worm is 7.2)
const SEG = 22;
const SP = 3.3; // spacing between spine points

const BREACH = [0.95, 0.85, 0.62, 0.38, 0.18, 0.05]; // how far each front segment rides above the sand

/** A glowing down-chevron drawn once: the "it's over there" marker. */
let markerTex: THREE.CanvasTexture | null = null;
export function markerTexture() {
  if (markerTex) return markerTex;
  const cv = document.createElement('canvas');
  cv.width = cv.height = 128;
  const g = cv.getContext('2d')!;
  g.lineJoin = 'round';
  const chevron = () => { g.beginPath(); g.moveTo(22, 34); g.lineTo(64, 96); g.lineTo(106, 34); g.lineTo(64, 58); g.closePath(); };
  g.shadowColor = 'rgba(255,90,20,0.9)';
  g.shadowBlur = 18;
  chevron();
  g.fillStyle = '#ff6a1f';
  g.fill();
  g.shadowBlur = 0;
  g.lineWidth = 7;
  g.strokeStyle = '#2a0e04';
  g.stroke();
  markerTex = new THREE.CanvasTexture(cv);
  markerTex.colorSpace = THREE.SRGBColorSpace;
  return markerTex;
}
/** The same chevron in green: it's in range, tap to ride. */
let goTex: THREE.CanvasTexture | null = null;
export function goTexture() {
  if (goTex) return goTex;
  const cv = document.createElement('canvas');
  cv.width = cv.height = 128;
  const g = cv.getContext('2d')!;
  g.lineJoin = 'round';
  g.beginPath(); g.moveTo(22, 34); g.lineTo(64, 96); g.lineTo(106, 34); g.lineTo(64, 58); g.closePath();
  g.shadowColor = 'rgba(40,255,110,1)';
  g.shadowBlur = 22;
  g.fillStyle = '#3dff7a';
  g.fill();
  g.shadowBlur = 0;
  g.lineWidth = 7;
  g.strokeStyle = '#03250f';
  g.stroke();
  goTex = new THREE.CanvasTexture(cv);
  goTex.colorSpace = THREE.SRGBColorSpace;
  return goTex;
}
const GO = new THREE.Color(0.35, 3.2, 0.9); // over-bright: it blooms on the graphics tiers that have bloom
const GO_THROAT = new THREE.Color('#38ff7a');

const SAND = new THREE.Color(MAP.dust.sand);
const SAND_PALE = new THREE.Color(MAP.dust.pale);
const DUST = new THREE.Color(MAP.dust.dark).lerp(new THREE.Color(MAP.dust.pale), 0.5);

interface Active {
  car: Car;
  t: number;
  thumper: THREE.Group;
  head: THREE.Mesh;
  side: number; // which side it comes from
  lastThump: number;
  ending: number; // ≥ 0: fading out
  ok: boolean; // ended with a hook (the ride takes over) or not taken up (it sinks away)
  body: WormBody;
  maw: WormHead;
  spine: THREE.Vector3[];
  headPos: THREE.Vector3;
  marker: THREE.Sprite;
  /** Progress toward you (seconds): stops while you're held up (on rock, knocked out). `t` keeps the animation going. */
  prog: number;
  hold: boolean;
  go: boolean;
  ring: THREE.Mesh; // a ring of green light on the sand round its head, once it's in range
  beam: THREE.Mesh; // and a pillar of it, visible over the dunes and other cars
}

export class MakerTrials {
  private active = new Map<Car, Active>();
  /** Called on each thump of a thumper (for sound/haptics). */
  onThump: (car: Car) => void = () => {};

  constructor(private scene: THREE.Scene, private world: World, private fx: Particles) {}

  isOn(car: Car) { return this.active.has(car) && this.active.get(car)!.ending < 0; }
  /** Hold the worm where it is (the player ran onto rock or was knocked out). */
  hold(car: Car, v: boolean) { const a = this.active.get(car); if (a) a.hold = v; }
  /** Metres between the worm's head and the car (for the HUD). */
  distance(car: Car) {
    const a = this.active.get(car);
    return a ? Math.hypot(a.headPos.x - car.pos.x, a.headPos.z - car.pos.z) : 0;
  }

  begin(car: Car) {
    this.remove(car);
    const base = car.pos.clone().addScaledVector(car.forward, -3);
    base.y = this.world.height(base.x, base.z);
    const thumper = new THREE.Group();
    const metal = new THREE.MeshStandardMaterial({ color: '#5a554e', roughness: 0.5, metalness: 0.7 });
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.18, 3, 8), metal);
    post.position.y = 1.2;
    const head = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.8, 12), new THREE.MeshStandardMaterial({ color: '#3a3632', roughness: 0.6, metalness: 0.6 }));
    head.position.y = 2.6;
    const light = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 1.2, 0.3) }));
    light.position.y = 3.15;
    thumper.add(post, head, light);
    thumper.position.copy(base);
    thumper.rotation.z = 0.08;
    const body = new WormBody(R, SEG);
    const maw = buildHead(R);
    maw.group.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.castShadow = true; });
    // no haze on it: a dark shape against the sand reads from far off (fogged, it melts into the dunes)
    for (const root of [body.mesh, maw.group]) root.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      if (m) for (const x of Array.isArray(m) ? m : [m]) (x as THREE.MeshStandardMaterial).fog = false;
    });
    const spine = Array.from({ length: SEG }, () => new THREE.Vector3());
    const marker = new THREE.Sprite(new THREE.SpriteMaterial({ map: markerTexture(), depthTest: false, depthWrite: false, sizeAttenuation: false, fog: false, transparent: true }));
    marker.renderOrder = 1000;
    marker.visible = false;
    const glow = (m: THREE.Material) => Object.assign(m, { transparent: true, depthWrite: false, fog: false, toneMapped: false, blending: THREE.AdditiveBlending });
    const ringGeo = new THREE.RingGeometry(R * 1.7, R * 2.3, 56);
    ringGeo.rotateX(-Math.PI / 2);
    const ring = new THREE.Mesh(ringGeo, glow(new THREE.MeshBasicMaterial({ color: GO, side: THREE.DoubleSide })));
    const beamGeo = new THREE.CylinderGeometry(R * 0.55, R * 1.1, 60, 20, 1, true);
    beamGeo.translate(0, 30, 0);
    const beam = new THREE.Mesh(beamGeo, glow(new THREE.MeshBasicMaterial({ color: GO, side: THREE.DoubleSide, opacity: 0.22 })));
    ring.visible = beam.visible = false;
    ring.renderOrder = beam.renderOrder = 999;
    this.scene.add(thumper, body.mesh, maw.group, marker, ring, beam);
    const a: Active = { car, t: 0, thumper, head, side: Math.random() < 0.5 ? -1 : 1, lastThump: -1, ending: -1, ok: false, body, maw, spine, headPos: new THREE.Vector3(), marker,
      prog: 0, hold: false, go: false, ring, beam };
    this.active.set(car, a);
    this.pose(a, 0);
    // the thumper drives into the sand
    for (let k = 0; k < 20; k++) {
      const ang = Math.random() * Math.PI * 2;
      this.fx.emit(base.x, base.y + 0.3, base.z, Math.cos(ang) * 4, 2 + Math.random() * 3, Math.sin(ang) * 4, SAND, 0.8, 1.2, 1, { grow: 1.5, gravity: 8 });
    }
    // far off, the sand erupts as it turns toward the drumming
    const h = a.headPos;
    for (let k = 0; k < 60; k++) {
      const ang = Math.random() * Math.PI * 2, v = 5 + Math.random() * 12;
      this.fx.emit(h.x + Math.cos(ang) * 6, this.ground(h.x, h.z), h.z + Math.sin(ang) * 6, Math.cos(ang) * v, 10 + Math.random() * 16, Math.sin(ang) * v, Math.random() < 0.5 ? SAND : SAND_PALE, 0.85, 4 + Math.random() * 4, 2.2, { grow: 2.4, gravity: 7, drag: 1 });
    }
  }

  /** The trial is over. Hooked: the ride takes over at once. Not taken up: it sinks back into the sand. */
  end(car: Car, ok: boolean) {
    const a = this.active.get(car);
    if (!a || a.ending >= 0) return;
    a.ending = 0;
    a.ok = ok;
    a.marker.visible = a.ring.visible = a.beam.visible = false;
    if (ok) this.scene.remove(a.body.mesh, a.maw.group);
  }

  clear() { for (const car of [...this.active.keys()]) this.remove(car); }

  private remove(car: Car) {
    const a = this.active.get(car);
    if (!a) return;
    this.scene.remove(a.thumper, a.body.mesh, a.maw.group, a.marker, a.ring, a.beam);
    a.marker.material.dispose();
    for (const m of [a.ring, a.beam]) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); }
    this.active.delete(car);
  }

  private ground(x: number, z: number) { return Math.abs(x) < 495 && Math.abs(z) < 495 ? this.world.height(x, z) : 0; }

  update(dt: number) {
    for (const a of [...this.active.values()]) {
      a.t += dt;
      if (!a.hold && a.ending < 0) a.prog += dt;
      // thump, thump: a sharp strike every 0.55 s
      const ph = (a.t % 0.55) / 0.55;
      a.head.position.y = 2.6 + (ph < 0.15 ? -0.5 * (1 - ph / 0.15) : 0.25 * Math.sin(Math.PI * (ph - 0.15) / 0.85));
      const beat = Math.floor(a.t / 0.55);
      if (beat !== a.lastThump) {
        a.lastThump = beat;
        const b = a.thumper.position;
        for (let k = 0; k < 6; k++) {
          const ang = Math.random() * Math.PI * 2;
          this.fx.emit(b.x + Math.cos(ang) * 0.6, b.y + 0.2, b.z + Math.sin(ang) * 0.6, Math.cos(ang) * 2.5, 1 + Math.random(), Math.sin(ang) * 2.5, SAND_PALE, 0.6, 0.8, 0.8, { grow: 1.4, gravity: 4 });
        }
        if (a.ending < 0) this.onThump(a.car);
      }
      if (a.ending >= 0) {
        a.ending += dt;
        if (!a.ok && a.ending < 2) this.pose(a, dt); // the dive
        if (a.ending > 2.5) {
          a.thumper.position.y -= dt * 2; // sinks into the sand
          if (a.ending > 4) this.remove(a.car);
        }
        continue;
      }
      this.pose(a, dt);
    }
  }

  /**
   * Where the worm is: always placed relative to the car (so it closes in however fast you go),
   * coming from ahead and to one side and swinging round to meet you head-on. The back rolls through
   * the sand in humps; in the last moments the head rears up, maw blooming open.
   */
  private pose(a: Active, dt: number) {
    const c = a.car.pos, f = a.car.forward;
    const tt = a.ending >= 0 ? CALL_TIME + a.ending : a.prog;
    const k = Math.max(0, 1 - tt / CALL_TIME);
    const rear = THREE.MathUtils.smoothstep(tt, CALL_TIME - RISE, CALL_TIME);
    const dive = a.ending >= 0 ? THREE.MathUtils.smoothstep(a.ending, 0.2, 1.6) : 0; // left: it sinks away (never at you)
    const dist = END_DIST + (START_DIST - END_DIST) * k;
    const ang = a.side * 0.6 * k;
    const ax = f.x * Math.cos(ang) - f.z * Math.sin(ang), az = f.z * Math.cos(ang) + f.x * Math.sin(ang); // car → head
    const hx = c.x + ax * dist, hz = c.z + az * dist;
    a.headPos.set(hx, 0, hz);
    // spine: the head, then back along the line it came in on, swaying side to side
    const rx = -az, rz = ax;
    for (let i = 0; i < SEG; i++) {
      const s = a.spine[i];
      const sway = Math.sin(a.t * 2.1 + i * 0.42) * 2.2 * Math.min(1, i / 4);
      s.x = hx + ax * i * SP + rx * sway;
      s.z = hz + az * i * SP + rz * sway;
      const g = this.ground(s.x, s.z);
      // head and shoulders plough along above the sand, big humps roll down the back; the head rears at the end
      const hump = Math.max(0, Math.sin(a.t * 2.6 - i * 0.5)) * R * 1.25 * Math.min(1, i / 3);
      const neck = i === 0 ? 1 : i === 1 ? 0.7 : i === 2 ? 0.35 : i === 3 ? 0.12 : 0;
      const breach = i < BREACH.length ? BREACH[i] : 0;
      const up = -R * 0.25 + (breach * R * 0.9 + hump * 0.9) * (1 - rear * neck) + rear * neck * R * 2.4 - dive * R * 3;
      s.y = g + up;
    }
    a.body.update(a.spine);
    const h0 = a.spine[0], h1 = a.spine[1];
    a.maw.group.position.copy(h0);
    // face the car (and tip up as it rears)
    // (charging in, it noses down so you see its armoured crown rather than straight down its throat)
    a.maw.group.lookAt(h0.x + (h0.x - h1.x), h0.y + (h0.y - h1.y) + rear * 3 - (1 - rear) * 1.6, h0.z + (h0.z - h1.z));
    // a marker over its head on the player's own screen (cars ahead can hide the body): orange while it's
    // coming, GREEN once it's in range (with a ring and a pillar of green light), and it stays until you're on
    const go = tt >= GREEN_TIME && a.ending < 0;
    if (go !== a.go) {
      a.go = go;
      a.marker.material.map = go ? goTexture() : markerTexture();
      a.marker.material.needsUpdate = true;
      a.maw.throat.emissive.copy(go ? GO_THROAT : new THREE.Color('#ff6a1a'));
    }
    const mine = a.car.local && a.ending < 0;
    a.marker.visible = mine && (go || rear < 0.6);
    if (a.marker.visible) {
      a.marker.position.set(h0.x, h0.y + R * (go ? 3.2 : 2.6) + Math.sin(a.t * 6) * 0.8, h0.z);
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
    const open = rear * (1 - dive);
    for (const p of a.maw.petals) p.rotation.x = -open * 1.05 - 0.05;
    a.maw.throat.emissiveIntensity = 0.5 + open * 2 + (go ? 1.5 : 0);
    if (dt <= 0) return;
    // sand: a bow wave thrown off the head, walls of spray where the back breaks the surface, a dust trail
    const n = a.ending >= 0 ? 0.4 : 1;
    const g0 = this.ground(hx, hz);
    for (let q = 0; q < 4 * n; q++) {
      const side = Math.random() < 0.5 ? -1 : 1;
      this.fx.emit(hx + rx * side * R * 1.1 - ax * 2, g0 + 0.5, hz + rz * side * R * 1.1 - az * 2,
        rx * side * (8 + Math.random() * 6) - ax * 6, 6 + Math.random() * 9, rz * side * (8 + Math.random() * 6) - az * 6,
        Math.random() < 0.5 ? SAND : SAND_PALE, 0.85, 2.4 + Math.random() * 2.4, 1.4, { grow: 2.4, gravity: 9, drag: 0.8 });
    }
    for (let i = 2; i < SEG; i += 3) {
      const s = a.spine[i];
      const g = this.ground(s.x, s.z);
      if (s.y + R < g + 0.6 || Math.random() > 0.55 * n) continue; // only where it breaks the surface
      const side = Math.random() < 0.5 ? -1 : 1;
      this.fx.emit(s.x + rx * side * R, g + 0.3, s.z + rz * side * R, rx * side * 5, 3 + Math.random() * 5, rz * side * 5,
        Math.random() < 0.5 ? SAND : SAND_PALE, 0.7, 2 + Math.random() * 2, 1.2, { grow: 2, gravity: 8 });
    }
    if (Math.random() < 0.6 * n) {
      const s = a.spine[SEG - 3];
      this.fx.emit(s.x, this.ground(s.x, s.z) + 1.5, s.z, (Math.random() - 0.5) * 3, 2 + Math.random() * 2, (Math.random() - 0.5) * 3, DUST, 0.45, 5 + Math.random() * 3, 3, { grow: 2.8, gravity: -0.2, drag: 0.6 });
    }
  }
}
