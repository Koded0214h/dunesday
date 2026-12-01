import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

const GradeShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uTime: { value: 0 },
    uAspect: { value: 1 },
    uSun: { value: new THREE.Vector3(0.5, 0.5, 0) }, // x, y, visibility
    uBoost: { value: 0 },
    uDanger: { value: 0 },
    uFlash: { value: 0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime, uAspect, uBoost, uDanger, uFlash;
    uniform vec3 uSun;
    varying vec2 vUv;
    float h12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
    void main() {
      vec2 uv = vUv;
      vec2 dir = uv - 0.5;
      float r = length(dir * vec2(uAspect, 1.0)) / uAspect * 1.4;
      // heat shimmer over the lower half of the frame
      float hz = smoothstep(0.62, 0.15, uv.y);
      uv.x += sin(uv.y * 210.0 + uTime * 7.0 + sin(uv.x * 30.0 + uTime) * 2.0) * 0.00055 * hz;
      uv.y += cos(uv.x * 170.0 + uTime * 5.0) * 0.00035 * hz;

      // chromatic aberration toward the edges, more when boosting
      float ca = (0.0012 + uBoost * 0.0045) * r * r;
      vec3 col;
      if (uBoost > 0.02) {
        // radial speed blur
        vec3 acc = vec3(0.0);
        float strength = uBoost * 0.035 * smoothstep(0.15, 0.8, r);
        for (int i = 0; i < 8; i++) {
          float k = float(i) / 7.0;
          vec2 o = uv - dir * strength * k;
          acc += vec3(texture2D(tDiffuse, o + dir * ca).r, texture2D(tDiffuse, o).g, texture2D(tDiffuse, o - dir * ca).b);
        }
        col = acc / 8.0;
      } else {
        col = vec3(texture2D(tDiffuse, uv + dir * ca).r, texture2D(tDiffuse, uv).g, texture2D(tDiffuse, uv - dir * ca).b);
      }

      // sun glare: soft glow, anamorphic streak and lens ghosts mirrored through the centre
      if (uSun.z > 0.001) {
        vec2 sp = uSun.xy;
        vec2 ts = (vUv - sp) * vec2(uAspect, 1.0);
        float ds = length(ts);
        vec3 glare = vec3(1.0, 0.72, 0.42) * (exp(-ds * 6.0) * 0.32 + exp(-ds * 1.8) * 0.07);
        glare += vec3(1.0, 0.65, 0.35) * exp(-abs(ts.y) * 90.0) * exp(-abs(ts.x) * 2.2) * 0.22;
        vec2 axis = vec2(0.5) - sp;
        for (int i = 0; i < 5; i++) {
          float k = float(i);
          float pos = 0.45 + k * 0.38;
          float rad = 0.025 + 0.022 * mod(k * 1.7, 3.0);
          vec2 g = sp + axis * pos * 2.0;
          float dg = length((vUv - g) * vec2(uAspect, 1.0));
          vec3 tint = mix(vec3(1.0, 0.55, 0.25), vec3(0.4, 0.75, 1.0), fract(k * 0.37));
          glare += tint * smoothstep(rad, rad * 0.55, dg) * 0.045;
          glare += tint * smoothstep(rad * 1.25, rad * 1.1, dg) * smoothstep(rad * 1.0, rad * 1.1, dg) * 0.03;
        }
        col += glare * uSun.z;
      }

      // grade (linear HDR, before tone mapping): teal shadows, warm highlights, a bit more punch
      float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(col * vec3(0.9, 0.98, 1.1), col * vec3(1.07, 1.0, 0.9), smoothstep(0.03, 0.55, l));
      col = max(mix(vec3(l), col, 1.05), 0.0);
      col = pow(col, vec3(1.04));
      // vignette + danger pulse
      col *= mix(1.0, 0.62, smoothstep(0.5, 1.15, r));
      float pulse = 0.75 + 0.25 * sin(uTime * 9.0);
      col = mix(col, col * vec3(1.5, 0.45, 0.35), uDanger * smoothstep(0.35, 1.0, r) * 0.7 * pulse);
      col += vec3(1.0, 0.8, 0.6) * uFlash;
      // film grain
      col *= 1.0 + (h12(vUv * 1280.0 + fract(uTime) * 91.0) - 0.5) * 0.045;
      gl_FragColor = vec4(col, 1.0);
    }`,
};

export class Post {
  readonly composer: EffectComposer;
  private grade: ShaderPass;
  private bloom: UnrealBloomPass;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, readonly opts = { samples: 4, bloomScale: 0.5 }) {
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: opts.samples });
    this.composer = new EffectComposer(renderer, rt);
    this.composer.addPass(new RenderPass(scene, camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(size.x * opts.bloomScale, size.y * opts.bloomScale), 0.42, 0.55, 1.7);
    this.composer.addPass(this.bloom);
    this.grade = new ShaderPass(GradeShader);
    this.composer.addPass(this.grade);
    this.composer.addPass(new OutputPass());
  }

  /** Render from a different camera (each local player has their own). */
  setCamera(camera: THREE.Camera) { (this.composer.passes[0] as RenderPass).camera = camera; }

  dispose() { this.composer.renderTarget1.dispose(); this.composer.renderTarget2.dispose(); this.bloom.dispose(); }

  setSize(w: number, h: number) {
    this.composer.setSize(w, h);
    this.grade.uniforms.uAspect.value = w / h;
  }

  render(dt: number, p: { time: number; sun: { x: number; y: number; vis: number }; boost: number; danger: number; flash: number }) {
    const u = this.grade.uniforms;
    u.uTime.value = p.time;
    (u.uSun.value as THREE.Vector3).set(p.sun.x, p.sun.y, p.sun.vis);
    u.uBoost.value = p.boost;
    u.uDanger.value = p.danger;
    u.uFlash.value = p.flash;
    this.composer.render(dt);
  }
}
