import * as THREE from 'three';
import type { Car } from './car';
import type { World } from './world';

/** Chase camera for one local player (split-screen gives each player their own). */
export class ChaseCam {
  readonly cam = new THREE.PerspectiveCamera(62, 1, 0.3, 4000);
  private pos = new THREE.Vector3();
  private look = new THREE.Vector3();
  private init = false;
  private fov = 62;
  shake = 0;
  danger = 0;
  private orbitT = Math.random() * 10;

  snap() { this.init = false; }

  /**
   * @param mode  'orbit' circles the car (lobby), 'swoop' sweeps in from the front (countdown, k=1→0),
   *              'chase' is the normal follow camera
   */
  update(dt: number, car: Car, world: World, mode: 'orbit' | 'swoop' | 'chase', swoopK = 0) {
    const f = car.forward.clone();
    const sp = car.speed;
    let desired: THREE.Vector3, look: THREE.Vector3;
    if (mode === 'orbit') {
      this.orbitT += dt;
      const a = this.orbitT * 0.12;
      desired = new THREE.Vector3(car.pos.x + Math.cos(a) * 26, 0, car.pos.z + Math.sin(a) * 26);
      desired.y = Math.max(world.height(desired.x, desired.z) + 3, car.pos.y + 7);
      look = new THREE.Vector3(car.pos.x, car.pos.y + 2, car.pos.z);
    } else {
      const dist = 9.5 + Math.min(sp, 55) * 0.05;
      const height = 3.8 + (car.grounded ? 0 : 1.2);
      const sw = mode === 'swoop' ? swoopK : 0;
      const ang = sw * Math.PI;
      const fx = f.x * Math.cos(ang) - f.z * Math.sin(ang), fz = f.z * Math.cos(ang) + f.x * Math.sin(ang);
      desired = new THREE.Vector3(car.pos.x - fx * (dist + sw * 6), car.pos.y + height + sw * 4, car.pos.z - fz * (dist + sw * 6));
      const g = world.height(desired.x, desired.z) + 1.5;
      if (desired.y < g) desired.y = g;
      look = new THREE.Vector3(car.pos.x + f.x * 7, car.pos.y + 1.6, car.pos.z + f.z * 7);
    }
    if (!this.init) { this.pos.copy(desired); this.look.copy(look); this.init = true; }
    this.pos.lerp(desired, 1 - Math.exp(-(mode === 'orbit' ? 2 : 6) * dt));
    this.look.lerp(look, 1 - Math.exp(-10 * dt));
    const cg = world.height(this.pos.x, this.pos.z) + 1.4;
    if (this.pos.y < cg) this.pos.y = cg;

    this.shake = Math.max(0, this.shake - dt * 1.4);
    const s = this.shake * 0.9 + this.danger * 0.35 + (car.boosting ? 0.06 : 0);
    this.cam.position.copy(this.pos).add(new THREE.Vector3((Math.random() - 0.5) * s, (Math.random() - 0.5) * s, (Math.random() - 0.5) * s));
    const cg2 = world.height(this.cam.position.x, this.cam.position.z) + 1.2;
    if (this.cam.position.y < cg2) this.cam.position.y = cg2;
    this.cam.lookAt(this.look);

    const fovTarget = mode === 'orbit' ? 55 : 62 + Math.min(sp, 60) * 0.22 + (car.boosting ? 9 : 0);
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
