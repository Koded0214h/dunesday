import * as THREE from 'three';
import { GLSL_NOISE } from './terrain';
import type { Particles } from './fx';

/**
 * Two kinds of hole in the air, both procedural shaders on a disc (radius 1, facing +z):
 *  - SparkRing: a sorcerer's portal, a spinning ring of molten sparks spitting embers, a dim window
 *    onto somewhere else inside it.
 *  - VoidRift: where the leviathan comes through: a black, swirling tear with a jagged rim of cold
 *    blue light that crackles as it opens and closes.
 * `open` (0..1) grows them out of a point and shrinks them away again.
 */

const DISC = new THREE.CircleGeometry(1, 64);

const SPARK_FRAG = /* glsl */ `
  uniform float uTime, uOpen, uSeed;
  varying vec2 vUv;
  ${GLSL_NOISE}
  float streaks(float a, float r, float n, float seed) {
    float u = a / 6.2832 * n;
    float cell = floor(u), f = fract(u);
    float h = hash12(vec2(cell, seed));
    float rr = 0.93 + (hash12(vec2(cell, seed + 7.0)) - 0.5) * 0.09;
    float w = 0.012 + 0.02 * h;
    float on = step(0.35, h) * (0.6 + 0.4 * sin(uTime * 30.0 * h + cell));
    return on * smoothstep(w, 0.0, abs(r - rr)) * smoothstep(0.5, 0.0, abs(f - 0.5) - 0.2);
  }
  void main() {
    vec2 p = (vUv - 0.5) * 2.0 / max(uOpen, 0.02);
    float r = length(p);
    if (r > 1.12) discard;
    float a = atan(p.y, p.x);
    float s = streaks(a + uTime * 3.1, r, 110.0, uSeed) + streaks(-a + uTime * 4.4, r, 80.0, uSeed + 3.0) + 0.7 * streaks(a + uTime * 6.0, r, 60.0, uSeed + 9.0);
    float band = exp(-pow((r - 0.94) / 0.03, 2.0));
    vec3 hot = vec3(3.2, 1.35, 0.3);
    vec3 col = hot * (s * 1.4 + band * 0.9);
    col += vec3(1.4, 0.45, 0.08) * exp(-pow((r - 0.94) / 0.09, 2.0)) * 0.35; // the glow round it
    float alpha = clamp(max(s, band) + 0.25 * exp(-pow((r - 0.94) / 0.1, 2.0)), 0.0, 1.0);
    gl_FragColor = vec4(col * alpha, alpha);
  }
`;

const WINDOW_FRAG = /* glsl */ `
  uniform float uTime, uOpen;
  varying vec2 vUv;
  ${GLSL_NOISE}
  void main() {
    vec2 p = (vUv - 0.5) * 2.0 / max(uOpen, 0.02);
    float r = length(p);
    if (r > 0.95) discard;
    // a glimpse of somewhere else: a darker sky over a far horizon, rippling like heat
    vec2 q = p + 0.03 * vec2(vnoise(p * 4.0 + uTime), vnoise(p * 4.0 - uTime));
    vec3 sky = mix(vec3(0.95, 0.55, 0.25), vec3(0.08, 0.14, 0.2), smoothstep(-0.25, 0.7, q.y));
    vec3 ground = mix(vec3(0.16, 0.13, 0.12), vec3(0.3, 0.22, 0.16), smoothstep(-1.0, -0.15, q.y));
    vec3 c = q.y > -0.15 + 0.05 * vnoise(vec2(q.x * 3.0, 1.0)) ? sky : ground;
    c *= 0.8 + 0.2 * vnoise(q * 9.0);
    float a = 0.92 * smoothstep(0.95, 0.85, r);
    gl_FragColor = vec4(c, a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const RIFT_FRAG = /* glsl */ `
  uniform float uTime, uOpen, uSeed;
  varying vec2 vUv;
  ${GLSL_NOISE}
  void main() {
    vec2 p = (vUv - 0.5) * 2.0 / max(uOpen, 0.02);
    float r = length(p);
    float a = atan(p.y, p.x);
    float jag = 0.86 + 0.08 * vnoise(vec2(a * 3.0, uSeed + uTime * 0.7)) + 0.05 * vnoise(vec2(a * 11.0, uSeed - uTime * 2.0));
    if (r > jag + 0.14) discard;
    // the swirl inside: black, with violet and deep-blue arms turning in toward the middle
    float sw = a + uTime * 1.6 + 4.0 / (r + 0.25);
    float arms = 0.5 + 0.5 * sin(sw * 3.0 + vnoise(p * 3.0) * 2.0);
    vec3 inside = mix(vec3(0.0, 0.0, 0.01), vec3(0.12, 0.08, 0.3), arms * smoothstep(0.1, 0.8, r) * 0.8);
    // stars in the void
    vec2 sc = floor(p * 26.0);
    inside += vec3(0.7, 0.85, 1.0) * step(0.985, hash12(sc + uSeed)) * smoothstep(0.85, 0.3, r) * 0.8;
    // the rim: jagged cold light, flickering arcs
    float rim = exp(-pow((r - jag) / 0.035, 2.0));
    float arc = smoothstep(0.75, 1.0, vnoise(vec2(a * 9.0, uTime * 6.0 + uSeed))) * exp(-pow((r - jag - 0.05) / 0.06, 2.0));
    vec3 col = r < jag ? inside : vec3(0.0);
    col += vec3(0.6, 1.6, 3.2) * (rim * 1.6 + arc * 1.2);
    float alpha = r < jag ? 0.97 : clamp(rim + arc, 0.0, 1.0);
    gl_FragColor = vec4(col, alpha);
  }
`;

const VERT = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;

const EMBER = new THREE.Color(3, 1.2, 0.25);
const ARC = new THREE.Color(0.8, 1.8, 3.4);

/** A sorcerer's portal. Place `root` and face it (+z is the way in). */
export class SparkRing {
  readonly root = new THREE.Group();
  private ring: THREE.ShaderMaterial;
  private window: THREE.ShaderMaterial;
  open = 1;
  readonly radius: number;

  constructor(radius: number, private fx: Particles | null, seed = Math.random() * 100) {
    this.radius = radius;
    this.ring = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: SPARK_FRAG,
      uniforms: { uTime: { value: 0 }, uOpen: { value: 1 }, uSeed: { value: seed } },
      transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, side: THREE.DoubleSide, toneMapped: false,
    });
    this.window = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: WINDOW_FRAG,
      uniforms: { uTime: { value: 0 }, uOpen: { value: 1 } },
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
    });
    const win = new THREE.Mesh(DISC, this.window);
    const ring = new THREE.Mesh(DISC, this.ring);
    ring.scale.setScalar(1.12);
    ring.renderOrder = 2;
    win.renderOrder = 1;
    this.root.add(win, ring);
    this.root.scale.setScalar(radius);
  }

  /** Animate; `near` throws embers only when someone's close enough to see them. */
  update(dt: number, time: number, near: boolean) {
    this.ring.uniforms.uTime.value = time;
    this.window.uniforms.uTime.value = time;
    this.ring.uniforms.uOpen.value = this.open;
    this.window.uniforms.uOpen.value = this.open;
    this.root.visible = this.open > 0.01;
    if (!near || !this.fx || this.open < 0.3) return;
    // embers spun off the ring, dropping and dying
    const n = Math.random() < dt * 40 ? 2 : 0;
    const m = this.root.matrixWorld;
    for (let k = 0; k < n; k++) {
      const a = Math.random() * Math.PI * 2;
      const lp = _v.set(Math.cos(a) * 1.0, Math.sin(a) * 1.0, 0).applyMatrix4(m);
      const tang = _w.set(-Math.sin(a), Math.cos(a), 0).transformDirection(m).multiplyScalar(4 + Math.random() * 5);
      this.fx.emit(lp.x, lp.y, lp.z, tang.x, tang.y + 1, tang.z, EMBER, 1, 0.16 + Math.random() * 0.14, 0.7 + Math.random() * 0.5, { gravity: 9, drag: 0.4, glow: true });
    }
  }
}

/** The leviathan's way in and out. */
export class VoidRift {
  readonly root: THREE.Mesh;
  private mat: THREE.ShaderMaterial;
  open = 0;

  constructor(private fx: Particles | null, seed = Math.random() * 100) {
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: RIFT_FRAG,
      uniforms: { uTime: { value: 0 }, uOpen: { value: 0 }, uSeed: { value: seed } },
      transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false, fog: false,
    });
    this.root = new THREE.Mesh(DISC, this.mat);
    this.root.frustumCulled = false;
    this.root.visible = false;
    this.root.renderOrder = 3;
  }

  /** Put it at `p`, facing along `dir` (the way the leviathan travels through it), `r` metres across. */
  place(p: THREE.Vector3, dir: THREE.Vector3, r: number) {
    this.root.position.copy(p);
    this.root.lookAt(_v.copy(p).add(dir));
    this.root.scale.setScalar(r);
  }

  update(time: number, near: boolean) {
    this.mat.uniforms.uTime.value = time;
    this.mat.uniforms.uOpen.value = this.open;
    this.root.visible = this.open > 0.01;
    if (!this.root.visible || !near || !this.fx || Math.random() > 0.5) return;
    const a = Math.random() * Math.PI * 2;
    const lp = _v.set(Math.cos(a) * 0.9 * this.open, Math.sin(a) * 0.9 * this.open, 0).applyMatrix4(this.root.matrixWorld);
    const out = _w.set(Math.cos(a), Math.sin(a), 0).transformDirection(this.root.matrixWorld).multiplyScalar(6 + Math.random() * 8);
    this.fx.emit(lp.x, lp.y, lp.z, out.x, out.y, out.z, ARC, 1, 0.3 + Math.random() * 0.4, 0.5, { gravity: 0, drag: 2, glow: true });
  }
}

const _v = new THREE.Vector3(), _w = new THREE.Vector3();
