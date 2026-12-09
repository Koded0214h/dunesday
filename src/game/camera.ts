import * as THREE from 'three';
import { MAP } from './maps';

const LEV = MAP.creature === 'leviathan';
import type { Car } from './car';
import type { World } from './world';

/** How high the chase camera sits for each car class (monster rigs are tall). */
const camHeight = (c: Car) => (c.hero.car === 'mammoth' ? 4.1 : c.hero.car === 'raptor' ? 3.4 : 3.0);

/** Chase camera for one local player (split-screen gives each player their own). */
export class ChaseCam {
  readonly cam = new THREE.PerspectiveCamera(64, 1, 0.3, 6000);
  private pos = new THREE.Vector3();
  private look = new THREE.Vector3();
  private init = false;
  private fov = 64;
  shake = 0;
  danger = 0;
  /** 0..1: pull back and up during the Maker Trial so the incoming worm stays in shot. */
  trial = 0;
  private orbitT = Math.random() * 10;

  snap() { this.init = false; }

  /**
   * @param mode  'orbit' circles the car (lobby/results), 'swoop' sweeps in from the front (countdown, k=1→0),
   *              'chase' is the normal follow camera
   */
  update(dt: number, car: Car, world: World, mode: 'orbit' | 'swoop' | 'chase', swoopK = 0) {
    const f = car.forward.clone();
    const sp = car.speed;
    let desired: THREE.Vector3, look: THREE.Vector3, rate: number;
    if (mode === 'orbit') {
      this.orbitT += dt;
      const a = this.orbitT * 0.25;
      desired = new THREE.Vector3(car.pos.x + Math.cos(a) * 11, car.pos.y + 4, car.pos.z + Math.sin(a) * 11);
      look = new THREE.Vector3(car.pos.x, car.pos.y + 1.4, car.pos.z);
      rate = 2;
    } else {
      const riding = car.ride > 0; // on a sandworm: pull back and up to see the whole beast
      // (the leviathan flies with its body trailing behind the rider: higher and further back to clear it)
      const h = camHeight(car) + (riding ? (LEV ? 13 : 8.5) : 0) + this.trial * 3.5;
      const dist = 6.6 + Math.min(sp, 55) * 0.035 + (riding ? (LEV ? 7 : 2.5) : 0) + this.trial * 4;
      const height = h * 0.85 + (car.grounded ? 0 : 0.8);
      const sw = mode === 'swoop' ? swoopK : 0;
      const ang = sw * Math.PI * 1.1;
      const fx = f.x * Math.cos(ang) - f.z * Math.sin(ang), fz = f.z * Math.cos(ang) + f.x * Math.sin(ang);
      desired = new THREE.Vector3(car.pos.x - fx * (dist + sw * 5), car.pos.y + height + sw * 2.5, car.pos.z - fz * (dist + sw * 5));
      look = new THREE.Vector3(car.pos.x + f.x * (riding ? 14 : 6), car.pos.y + 1.5 + (h - 3) * 0.4, car.pos.z + f.z * (riding ? 14 : 6));
      rate = riding ? 11 : 7; // keeps up with a worm doing 330 km/h
    }
    const riding = car.ride > 0 && mode === 'chase';
    const fovTarget = mode === 'orbit' ? 55 : 64 + Math.min(sp, 60) * 0.22 + (car.boosting ? 10 : 0) + this.trial * 6 + (riding ? 12 : 0);
    this.aim(dt, desired, look, rate, world, fovTarget, (car.boosting || riding) && mode === 'chase' ? (riding ? 0.09 : 0.05) : 0);
  }

  /** Move toward any shot (showroom, cinematic cuts), keeping clear of the dunes. */
  aim(dt: number, desired: THREE.Vector3, look: THREE.Vector3, rate: number, world: World, fovTarget: number, extraShake = 0) {
    const g = world.height(desired.x, desired.z) + 1.5;
    if (desired.y < g) desired.y = g;
    if (!this.init) { this.pos.copy(desired); this.look.copy(look); this.init = true; }
    this.pos.lerp(desired, 1 - Math.exp(-rate * dt));
    this.look.lerp(look, 1 - Math.exp(-10 * dt));
    const cg = world.height(this.pos.x, this.pos.z) + 1.4;
    if (this.pos.y < cg) this.pos.y = cg;

    this.shake = Math.max(0, this.shake - dt * 1.4);
    const s = this.shake * 0.9 + this.danger * 0.35 + extraShake;
    this.cam.position.copy(this.pos).add(new THREE.Vector3((Math.random() - 0.5) * s, (Math.random() - 0.5) * s, (Math.random() - 0.5) * s));
    const cg2 = world.height(this.cam.position.x, this.cam.position.z) + 1.2;
    if (this.cam.position.y < cg2) this.cam.position.y = cg2;
    this.cam.lookAt(this.look);

    this.fov += (fovTarget - this.fov) * Math.min(1, 4 * dt);
    if (Math.abs(this.cam.fov - this.fov) > 0.01) {
      this.cam.fov = this.fov;
      this.cam.updateProjectionMatrix();
    }
  }

  setAspect(a: number) {
    if (Math.abs(this.cam.aspect - a) > 1e-4) {
      this.cam.aspect = a;
      this.cam.updateProjectionMatrix();
    }
  }
}
