import * as THREE from 'three';

/**
 * Single pooled particle system (sand spray, spice sparkles, dust bursts).
 * One draw call; CPU-updated. Normal or additive look is chosen per particle via the `glow` flag.
 */
export class Particles {
  readonly points: THREE.Points;
  private max: number;
  private pos: Float32Array;
  private vel: Float32Array;
  private col: Float32Array; // r,g,b,a
  private size: Float32Array;
  private size0: Float32Array;
  private life: Float32Array;
  private maxLife: Float32Array;
  private grow: Float32Array;
  private drag: Float32Array;
  private grav: Float32Array;
  private glow: Float32Array;
  private seed: Float32Array;
  private cursor = 0;

  /** Fraction of emitted particles kept (graphics quality). */
  density = 1;
  /** Dust (not glows): opacity and size multipliers, and how much of a big burst is kept. Phones turn these down. */
  private dustAlpha = 1;
  private dustSize = 1;
  private burstKeep = 1;
  private forced = false;
  constructor(max = 4000) {
    this.max = max;
    this.pos = new Float32Array(max * 3);
    this.vel = new Float32Array(max * 3);
    this.col = new Float32Array(max * 4);
    this.size = new Float32Array(max);
    this.size0 = new Float32Array(max);
    this.life = new Float32Array(max);
    this.maxLife = new Float32Array(max);
    this.grow = new Float32Array(max);
    this.drag = new Float32Array(max);
    this.grav = new Float32Array(max);
    this.glow = new Float32Array(max);
    this.seed = new Float32Array(max).map(() => Math.random());
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('size', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('glow', new THREE.BufferAttribute(this.glow, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('seed', new THREE.BufferAttribute(this.seed, 1));
    // Premultiplied blending: dust uses alpha (covers), glows output alpha 0 (adds light).
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      uniforms: { scale: { value: 600 }, uFade: { value: new THREE.Vector3(1.5, 9, 0.35) } },
      vertexShader: /* glsl */ `
        attribute float size;
        attribute vec4 color;
        attribute float glow;
        attribute float seed;
        uniform float scale;
        uniform vec3 uFade; // near, far, and how much dust is left right at the lens
        varying vec4 vColor;
        varying float vGlow;
        varying float vSeed;
        varying float vFade;
        void main() {
          vColor = color;
          vGlow = glow;
          vSeed = seed;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = size * scale / max(-mv.z, 0.1);
          gl_Position = projectionMatrix * mv;
          vFade = smoothstep(uFade.x, uFade.y, -mv.z); // don't let particles smother the camera
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uFade;
        varying vec4 vColor;
        varying float vGlow;
        varying float vFade;
        varying float vSeed;
        float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float d = length(c);
          if (d > 0.5) discard;
          if (vGlow > 0.5) {
            float a = pow(smoothstep(0.5, 0.0, d), 1.6) * vColor.a * vFade;
            gl_FragColor = vec4(vColor.rgb * a, 0.0);
          } else {
            // billowy puff: noisy edge, lit from above
            vec2 q = gl_PointCoord * 3.0 + vSeed * 17.0;
            float puff = n(q) * 0.6 + n(q * 2.3) * 0.4;
            float a = smoothstep(0.5, 0.12, d + (puff - 0.5) * 0.35) * vColor.a * (uFade.z + (1.0 - uFade.z) * vFade);
            float lit = 0.78 + 0.38 * (1.0 - gl_PointCoord.y);
            gl_FragColor = vec4(vColor.rgb * lit * a, a);
          }
        }`,
    });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
  }

  /**
   * Phones: a small screen fills up with dust fast, and your own car's plume sits right between the
   * camera and the car. Dust there thins out much sooner, is a little lighter and smaller, and big
   * bursts are trimmed. Glows (sparks, spice, boosts) are untouched.
   */
  setPhoneDust(on: boolean) {
    this.dustAlpha = on ? 0.62 : 1;
    this.dustSize = on ? 0.8 : 1;
    this.burstKeep = on ? 0.55 : 1;
    ((this.points.material as THREE.ShaderMaterial).uniforms.uFade.value as THREE.Vector3).set(on ? 3.5 : 1.5, on ? 17 : 9, on ? 0.1 : 0.35);
  }

  setViewportHeight(h: number, fov: number) {
    (this.points.material as THREE.ShaderMaterial).uniforms.scale.value = h / (2 * Math.tan((fov * Math.PI) / 360));
  }

  emit(
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    color: THREE.Color, alpha: number, size: number, life: number,
    opts: { grow?: number; drag?: number; gravity?: number; glow?: boolean } = {},
  ) {
    if (this.density < 1 && !this.forced && Math.random() > this.density) return;
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % this.max;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz;
    const glow = opts.glow ?? Math.max(color.r, color.g, color.b) > 1.2;
    this.col[i * 4] = color.r; this.col[i * 4 + 1] = color.g; this.col[i * 4 + 2] = color.b; this.col[i * 4 + 3] = glow ? alpha : alpha * this.dustAlpha;
    const sz = glow ? size : size * this.dustSize;
    this.size[i] = sz;
    this.size0[i] = sz;
    this.life[i] = life;
    this.maxLife[i] = life;
    this.grow[i] = opts.grow ?? 1;
    this.drag[i] = opts.drag ?? 1.5;
    this.grav[i] = opts.gravity ?? 3;
    this.glow[i] = glow ? 1 : 0;
    (this.points.geometry.attributes.glow as THREE.BufferAttribute).needsUpdate = true;
  }

  /** Big plume of sand, e.g. a worm breach. */
  burst(p: THREE.Vector3, count: number, power: number, color: THREE.Color, size = 3) {
    this.forced = true; // big moments (worm breaches) stay full on every quality tier (trimmed on phones)
    const n = Math.round(count * this.burstKeep);
    for (let k = 0; k < n; k++) {
      const a = Math.random() * Math.PI * 2;
      const up = 0.4 + Math.random();
      const sp = power * (0.3 + Math.random() * 0.7);
      this.emit(
        p.x + (Math.random() - 0.5) * 4, p.y + Math.random() * 2, p.z + (Math.random() - 0.5) * 4,
        Math.cos(a) * sp, up * power * 0.9, Math.sin(a) * sp,
        color, 0.8, size * (0.6 + Math.random() * 0.8), 1.6 + Math.random() * 1.4,
        { grow: 2.4, drag: 1.2, gravity: 9 },
      );
    }
    this.forced = false;
  }

  update(dt: number) {
    for (let i = 0; i < this.max; i++) {
      if (this.life[i] <= 0) {
        if (this.size[i] !== 0) this.size[i] = 0;
        continue;
      }
      this.life[i] -= dt;
      const k = Math.exp(-this.drag[i] * dt);
      this.vel[i * 3] *= k; this.vel[i * 3 + 1] = this.vel[i * 3 + 1] * k - this.grav[i] * dt; this.vel[i * 3 + 2] *= k;
      this.pos[i * 3] += this.vel[i * 3] * dt;
      this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt;
      this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      const t = Math.max(0, this.life[i] / this.maxLife[i]);
      // grow linearly to `grow`× the starting size by end of life
      this.size[i] = this.size0[i] * (1 + (this.grow[i] - 1) * (1 - t));
      // fade out over the last 60% of life
      this.col[i * 4 + 3] = Math.min(this.col[i * 4 + 3], t / 0.6);
      if (this.life[i] <= 0) this.size[i] = 0;
    }
    const g = this.points.geometry;
    g.attributes.position.needsUpdate = true;
    g.attributes.color.needsUpdate = true;
    g.attributes.size.needsUpdate = true;
  }
}

/**
 * Tyre tracks pressed into the sand. A ring buffer of quads laid on the terrain;
 * each quad fades out based on its birth time (done in the shader, so no CPU fade work).
 */
export class TireTracks {
  readonly mesh: THREE.Mesh;
  private pos: Float32Array;
  private birth: Float32Array;
  private cursor = 0;
  private readonly max: number;
  private time = 0;
  private mat: THREE.ShaderMaterial;

  constructor(max = 6000, readonly lifetime = 30) {
    this.max = max;
    this.pos = new Float32Array(max * 4 * 3);
    this.birth = new Float32Array(max * 4).fill(-1e6);
    const idx = new Uint32Array(max * 6);
    for (let q = 0; q < max; q++) {
      const v = q * 4;
      idx.set([v, v + 1, v + 2, v + 2, v + 1, v + 3], q * 6);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('birth', new THREE.BufferAttribute(this.birth, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    this.mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
      fog: true,
      uniforms: THREE.UniformsUtils.merge([
        THREE.UniformsLib.fog,
        { time: { value: 0 }, life: { value: lifetime }, tint: { value: new THREE.Color('#7a4a26') } },
      ]),
      vertexShader: /* glsl */ `
        attribute float birth;
        uniform float time, life;
        varying float vA;
        #include <fog_pars_vertex>
        void main() {
          float age = time - birth;
          vA = clamp(1.0 - age / life, 0.0, 1.0);
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 tint;
        varying float vA;
        #include <fog_pars_fragment>
        void main() {
          gl_FragColor = vec4(tint, vA * 0.2);
          #include <fog_fragment>
        }`,
    });
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
  }

  /** Add a track segment from a to b (y already on the ground), `w` wide. */
  add(a: THREE.Vector3, b: THREE.Vector3, w: number) {
    const dx = b.x - a.x, dz = b.z - a.z;
    const len = Math.hypot(dx, dz) || 1;
    const rx = (-dz / len) * w * 0.5, rz = (dx / len) * w * 0.5;
    const q = this.cursor;
    this.cursor = (this.cursor + 1) % this.max;
    const p = this.pos, o = q * 12;
    p[o] = a.x - rx; p[o + 1] = a.y + 0.06; p[o + 2] = a.z - rz;
    p[o + 3] = a.x + rx; p[o + 4] = a.y + 0.06; p[o + 5] = a.z + rz;
    p[o + 6] = b.x - rx; p[o + 7] = b.y + 0.06; p[o + 8] = b.z - rz;
    p[o + 9] = b.x + rx; p[o + 10] = b.y + 0.06; p[o + 11] = b.z + rz;
    this.birth.fill(this.time, q * 4, q * 4 + 4);
    const g = this.mesh.geometry;
    const pa = g.attributes.position as THREE.BufferAttribute;
    const ba = g.attributes.birth as THREE.BufferAttribute;
    pa.addUpdateRange(o, 12);
    ba.addUpdateRange(q * 4, 4);
    pa.needsUpdate = true;
    ba.needsUpdate = true;
  }

  update(dt: number) {
    this.time += dt;
    this.mat.uniforms.time.value = this.time;
  }

  setTint(hex: string) { (this.mat.uniforms.tint.value as THREE.Color).set(hex); }

  clear() {
    this.birth.fill(-1e6);
    (this.mesh.geometry.attributes.birth as THREE.BufferAttribute).needsUpdate = true;
  }
}
