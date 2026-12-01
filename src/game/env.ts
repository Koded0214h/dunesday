import * as THREE from 'three';
import { GLSL_NOISE } from './terrain';

/** Golden-hour sun: low, warm, from the south-west. */
export const SUN_DIR = new THREE.Vector3(-0.55, 0.3, 0.4).normalize();
const SUN_COLOR = new THREE.Color('#ffc890');
const FOG_COLOR = new THREE.Color('#dbb894');

const v3 = (v: THREE.Vector3 | THREE.Color) =>
  v instanceof THREE.Color ? `vec3(${v.r.toFixed(4)}, ${v.g.toFixed(4)}, ${v.b.toFixed(4)})` : `vec3(${v.x.toFixed(4)}, ${v.y.toFixed(4)}, ${v.z.toFixed(4)})`;

let fogInstalled = false;
/**
 * Replace three's distance fog with analytic height fog plus sun in-scattering, for every
 * built-in material. Dense, warm haze hugs the sand; looking toward the sun it glows.
 */
export function installHeightFog() {
  if (fogInstalled) return;
  fogInstalled = true;
  THREE.ShaderChunk.fog_pars_vertex = `#ifdef USE_FOG
    varying float vFogDepth; varying vec3 vFogWorld;
  #endif`;
  THREE.ShaderChunk.fog_vertex = `#ifdef USE_FOG
    vFogDepth = - mvPosition.z;
    vFogWorld = cameraPosition + (vec4(mvPosition.xyz, 0.0) * viewMatrix).xyz;
  #endif`;
  THREE.ShaderChunk.fog_pars_fragment = `#ifdef USE_FOG
    uniform vec3 fogColor; varying float vFogDepth; varying vec3 vFogWorld;
    #ifdef FOG_EXP2
      uniform float fogDensity;
    #else
      uniform float fogNear; uniform float fogFar;
    #endif
  #endif`;
  THREE.ShaderChunk.fog_fragment = `#ifdef USE_FOG
    {
      vec3 fogRay = vFogWorld - cameraPosition;
      float fogDist = length(fogRay);
      vec3 rd = fogRay / max(fogDist, 1e-3);
      #ifdef FOG_EXP2
        float fa = fogDensity;
      #else
        float fa = 2.0 / max(fogFar, 1.0);
      #endif
      const float fb = 0.018;
      float oy = max(cameraPosition.y, -20.0);
      float kk = fb * rd.y * fogDist;
      float integ = fa * exp(-fb * oy) * fogDist * (abs(kk) > 1e-4 ? (1.0 - exp(-kk)) / kk : 1.0);
      float fogFactor = 1.0 - exp(-integ);
      float sunAmt = pow(max(dot(rd, ${v3(SUN_DIR)}), 0.0), 6.0);
      vec3 fc = mix(fogColor, ${v3(SUN_COLOR)} * 1.25, sunAmt * 0.7);
      gl_FragColor.rgb = mix(gl_FragColor.rgb, fc, fogFactor);
    }
  #endif`;
}

function skyMaterial(sunScale: number) {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: { uSun: { value: SUN_DIR.clone() }, uTime: { value: 0 }, uSunScale: { value: sunScale } },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_Position = p.xyww;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uSun; uniform float uTime, uSunScale;
      varying vec3 vDir;
      ${GLSL_NOISE}
      vec3 moon(vec3 d, vec3 c, float r, float seed, vec3 col) {
        float cs = dot(d, c);
        if (cs < cos(r * 1.1)) return col;
        vec3 xa = normalize(cross(vec3(0.0, 1.0, 0.0), c));
        vec3 ya = cross(c, xa);
        vec2 q = vec2(dot(d, xa), dot(d, ya)) / sin(r);
        float rr = length(q);
        float disc = 1.0 - smoothstep(0.94, 1.0, rr);
        vec3 n = xa * q.x + ya * q.y - c * sqrt(max(0.0, 1.0 - rr * rr));
        float lit = smoothstep(-0.2, 0.4, dot(n, uSun));
        // dark markings: a clenched fist on the large moon, the desert mouse on the small one
        float mare = smoothstep(0.05, 0.35, vnoise(q * 2.2 + seed) + 0.5 * vnoise(q * 5.0 + seed * 3.0));
        vec3 albedo = mix(vec3(0.95, 0.92, 0.88), vec3(0.62, 0.6, 0.6), mare);
        float day = smoothstep(-0.05, 0.25, d.y) * 0.85;
        return mix(col, albedo * (0.55 + 0.75 * lit) * 1.25, disc * day);
      }
      void main() {
        vec3 d = normalize(vDir);
        float h = d.y;
        float mu = dot(d, uSun);
        float t = pow(clamp(h, 0.0, 1.0), 0.5);
        // Arrakis: a dusty, washed-out sky over a peach horizon
        vec3 zenith = vec3(0.15, 0.27, 0.46);
        vec3 mid = vec3(0.47, 0.56, 0.66);
        vec3 horizon = vec3(0.98, 0.79, 0.6);
        vec3 col = mix(horizon, mid, smoothstep(0.0, 0.4, t));
        col = mix(col, zenith, smoothstep(0.35, 1.0, t));
        // warm forward scattering around the sun
        col += vec3(1.0, 0.55, 0.25) * pow(max(mu, 0.0), 5.0) * 0.55 * (1.0 - t * 0.6);
        col += vec3(1.0, 0.72, 0.42) * pow(max(mu, 0.0), 48.0) * 1.4;
        // the opposite horizon goes rosy
        col += vec3(0.35, 0.18, 0.22) * pow(max(-mu, 0.0), 3.0) * (1.0 - t) * 0.5;
        // dust band hugging the horizon
        col = mix(col, vec3(0.93, 0.72, 0.52), exp(-abs(h) * 8.0) * 0.65);
        // high cirrus streaks, lit from the sun side
        if (h > 0.0) {
          vec2 uv = d.xz / (h + 0.18);
          vec2 q = vec2(uv.x * 0.8 + uv.y * 0.6, -uv.x * 0.6 + uv.y * 0.8);
          float c = fbm(q * vec2(0.9, 3.6) + vec2(uTime * 0.004, 0.0));
          c += 0.5 * fbm(q * vec2(2.5, 9.0) - vec2(uTime * 0.006, 0.0));
          float cir = smoothstep(0.08, 0.75, c) * smoothstep(0.02, 0.22, h) * (1.0 - smoothstep(0.6, 0.95, h));
          vec3 cc = mix(vec3(1.0, 0.88, 0.78), vec3(1.0, 0.58, 0.32), pow(max(mu, 0.0), 3.0)) * (0.95 + 0.8 * pow(max(mu, 0.0), 12.0));
          col = mix(col, cc, cir * 0.55);
        }
        // the two moons of Arrakis, pale in the daytime sky
        col = moon(d, normalize(vec3(0.52, 0.4, -0.52)), 0.055, 0.0, col);
        col = moon(d, normalize(vec3(0.78, 0.27, -0.18)), 0.03, 7.0, col);
        // below the horizon: haze over sand (only seen in reflections)
        col = mix(col, vec3(0.78, 0.52, 0.32), smoothstep(0.0, -0.12, h));
        // sun disc
        col += vec3(26.0, 18.0, 11.0) * uSunScale * smoothstep(0.99955, 0.99985, mu);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

export class Environment {
  readonly sky: THREE.Mesh;
  readonly sun: THREE.DirectionalLight;
  readonly hemi: THREE.HemisphereLight;
  readonly sunDir = SUN_DIR.clone();
  private readonly skyMat: THREE.ShaderMaterial;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, hq: boolean) {
    installHeightFog();
    scene.fog = new THREE.FogExp2(FOG_COLOR, 0.0024);
    scene.background = FOG_COLOR.clone();

    this.skyMat = skyMaterial(1);
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(3000, 48, 24), this.skyMat);
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -10;
    scene.add(this.sky);

    // Image-based lighting from the same sky (dimmer sun so reflections don't sparkle).
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envScene = new THREE.Scene();
    envScene.add(new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), skyMaterial(0.08)));
    const env = pmrem.fromScene(envScene, 0, 0.1, 500);
    scene.environment = env.texture;
    scene.environmentIntensity = 0.85;
    pmrem.dispose();

    this.hemi = new THREE.HemisphereLight('#bcd2ff', '#c9844c', 0.35);
    scene.add(this.hemi);

    const sun = new THREE.DirectionalLight(SUN_COLOR, 3.4);
    sun.castShadow = true;
    const S = hq ? 4096 : 1024;
    sun.shadow.mapSize.set(S, S);
    const sc = sun.shadow.camera;
    const ext = hq ? 95 : 60;
    sc.left = sc.bottom = -ext; sc.right = sc.top = ext; sc.near = 1; sc.far = 600;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.5;
    sun.shadow.radius = hq ? 2.5 : 1;
    this.sun = sun;
    scene.add(sun, sun.target);
  }

  /** Shadow detail for a quality tier (can change live). */
  setShadows(size: number, ext: number, radius: number) {
    const sh = this.sun.shadow;
    if (sh.mapSize.x !== size) { sh.mapSize.set(size, size); sh.map?.dispose(); sh.map = null; }
    const sc = sh.camera;
    sc.left = sc.bottom = -ext; sc.right = sc.top = ext;
    sc.updateProjectionMatrix();
    sh.radius = radius;
  }

  update(camera: THREE.Camera, focus: THREE.Vector3, time: number) {
    this.sky.position.copy(camera.position);
    this.skyMat.uniforms.uTime.value = time;
    // shadow camera follows the action; snap to texels so shadows don't shimmer
    const step = 0.25;
    const fx = Math.round(focus.x / step) * step, fz = Math.round(focus.z / step) * step;
    this.sun.target.position.set(fx, focus.y, fz);
    this.sun.position.set(fx, focus.y, fz).addScaledVector(this.sunDir, 300);
  }

  /** Sun position on screen (0..1) and how visible it is (terrain occlusion + frustum). */
  sunScreen(camera: THREE.PerspectiveCamera, heightAt: (x: number, z: number) => number) {
    const p = camera.position.clone().addScaledVector(this.sunDir, 1000).project(camera);
    let vis = p.z < 1 ? 1 : 0;
    vis *= 1 - THREE.MathUtils.smoothstep(Math.max(Math.abs(p.x), Math.abs(p.y)), 1.0, 1.6);
    if (vis > 0) {
      // march toward the sun over the dunes
      const c = camera.position;
      for (let d = 6; d < 700; d *= 1.18) {
        const x = c.x + this.sunDir.x * d, y = c.y + this.sunDir.y * d, z = c.z + this.sunDir.z * d;
        if (Math.abs(x) > 3000 || Math.abs(z) > 3000) break;
        if (heightAt(x, z) > y) { vis = 0; break; }
      }
    }
    return { x: p.x * 0.5 + 0.5, y: p.y * 0.5 + 0.5, vis };
  }
}
