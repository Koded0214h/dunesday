import * as THREE from 'three';
import { GLSL_NOISE } from './terrain';
import { MAP } from './maps';

/** The map's sun: golden hour on Arrakis, a swollen dusk sun on the Shattered World. */
const SKY = MAP.sky;
export const SUN_DIR = new THREE.Vector3(...SKY.sunDir).normalize();
const SUN_COLOR = new THREE.Color(SKY.sun);
const FOG_COLOR = new THREE.Color(SKY.fog);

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

const ARRAKIS_MAIN = /* glsl */ `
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
`;

const DUSK_MAIN = /* glsl */ `
      // the broken moon: a cracked disc with a bite torn out of it, and its pieces trailing away
      vec3 brokenMoon(vec3 d, vec3 col, float sky) {
        vec3 c = normalize(vec3(0.62, 0.34, -0.42));
        float r = 0.15;
        vec3 xa = normalize(cross(vec3(0.0, 1.0, 0.0), c));
        vec3 ya = cross(c, xa);
        vec2 q = vec2(dot(d, xa), dot(d, ya)) / sin(r);
        if (dot(d, c) < 0.0) return col;
        float rr = length(q);
        // the torn side: lower left, a ragged bite
        vec2 cut = normalize(vec2(-0.75, -0.55));
        float edge = dot(q, cut) - 0.42 - 0.16 * vnoise(q * 5.0) - 0.06 * vnoise(q * 17.0);
        float disc = (1.0 - smoothstep(0.97, 1.0, rr)) * (1.0 - smoothstep(-0.02, 0.02, edge));
        if (disc > 0.0) {
          vec3 n = normalize(xa * q.x + ya * q.y - c * sqrt(max(0.0, 1.0 - rr * rr)));
          vec3 L = normalize(-c + xa * -0.9 + ya * 0.25); // lit from the sunward side: a fat gibbous
          float lit = smoothstep(-0.25, 0.55, dot(n, L));
          float mare = smoothstep(0.0, 0.4, vnoise(q * 2.4 + 3.0) + 0.5 * vnoise(q * 6.0));
          vec3 albedo = mix(vec3(0.82, 0.76, 0.72), vec3(0.5, 0.46, 0.46), mare);
          // fractures glowing where it's breaking apart, brightest near the bite
          float f = abs(vnoise(q * 3.2 + 11.0)) + abs(vnoise(q * 7.5)) * 0.5;
          float crack = (1.0 - smoothstep(0.02, 0.09, f)) * smoothstep(0.55, -0.15, edge);
          vec3 m = albedo * (0.06 + 0.95 * lit) + vec3(2.2, 0.75, 0.2) * crack * 1.6;
          m += vec3(2.4, 0.9, 0.25) * smoothstep(-0.12, 0.0, edge) * 0.9; // the molten rim of the bite
          col = mix(col, m, disc);
        }
        // the debris stream: chunks peeling off the bite and falling toward the horizon, hotter as they drop
        vec2 o = cut * 0.9;
        vec2 dir = normalize(vec2(-0.55, -1.0));
        vec2 rel = q - o;
        float s = dot(rel, dir);
        if (s > 0.0 && s < 9.0) {
          vec2 perp = vec2(-dir.y, dir.x);
          float bend = 0.04 * s * s; // falling: the stream curves down
          float w = dot(rel, perp) + bend;
          float spread = 0.25 + s * 0.12;
          // a faint dusty ribbon
          col += vec3(0.5, 0.26, 0.18) * exp(-pow(w / spread, 2.0)) * 0.18 * (1.0 - s / 9.0) * sky;
          // the chunks
          float cs = 0.32;
          for (int k = -1; k <= 1; k++) {
            float ci = floor(s / cs) + float(k);
            float hs = hash12(vec2(ci, 3.7));
            float sc = (ci + 0.5) * cs;
            float wc = (hash12(vec2(ci, 9.1)) - 0.5) * spread * 1.7;
            float size = (0.05 + 0.07 * hs) * (1.0 - sc / 11.0);
            vec2 dp = vec2(s - sc, w - wc);
            float dd = length(dp) / size;
            if (dd < 1.0 && hs > 0.18) {
              float heat = smoothstep(3.5, 8.5, sc);
              vec3 rock = vec3(0.32, 0.28, 0.27) * (0.5 + 0.7 * smoothstep(0.6, -0.4, dp.x / size));
              vec3 fire = vec3(3.0, 1.2, 0.35) * (1.0 - dd);
              col = mix(col, mix(rock, fire, heat), smoothstep(1.0, 0.75, dd));
            }
            // hot ones leave a short glowing tail back up the stream
            if (sc > 4.5 && hs > 0.5) {
              float tail = smoothstep(size * 4.0, 0.0, abs(w - wc)) * smoothstep(-0.9, 0.0, s - sc) * smoothstep(0.05, -0.05, s - sc);
              col += vec3(1.6, 0.6, 0.18) * tail * smoothstep(4.5, 8.0, sc) * 0.35;
            }
          }
        }
        return col;
      }
      // the planet's rings, seen from its surface: a band arcing across the sky, banded and gapped,
      // lit by the low sun, with the planet's shadow cutting across it
      vec4 rings(vec3 d) {
        vec3 O = vec3(0.0, 1.0, 0.0); // on the surface of a unit planet
        vec3 n = normalize(vec3(0.42, 0.62, 0.66));
        float dn = dot(d, n);
        if (dn > -1e-4) return vec4(0.0);
        float s = -dot(O, n) / dn;
        vec3 X = O + s * d;
        float r = length(X);
        if (r < 1.35 || r > 2.9) return vec4(0.0);
        float u = (r - 1.35) / 1.55;
        float dens = 0.55 + 0.45 * sin(r * 37.0 + vnoise(vec2(r * 9.0, 1.7)) * 2.0);
        dens *= 0.6 + 0.4 * smoothstep(-0.3, 0.6, vnoise(vec2(r * 60.0, 3.1)));
        dens *= smoothstep(0.0, 0.05, u) * smoothstep(1.0, 0.85, u); // soft inner and outer edges
        dens *= 1.0 - 0.85 * smoothstep(0.012, 0.0, abs(u - 0.46)); // the great gap
        dens *= 1.0 - 0.6 * smoothstep(0.02, 0.0, abs(u - 0.71));
        dens *= 0.35 + 0.65 * smoothstep(1.35, 1.75, r);
        // the planet's shadow across the rings
        float along = dot(X, uSun);
        float shadow = along < 0.0 ? smoothstep(0.92, 1.05, length(X - along * uSun)) : 1.0;
        vec3 c = mix(vec3(0.95, 0.82, 0.62), vec3(0.75, 0.62, 0.52), u) * (0.12 + 0.95 * shadow);
        return vec4(c * 0.8, clamp(dens, 0.0, 1.0) * 0.42);
      }
      void main() {
        vec3 d = normalize(vDir);
        float h = d.y;
        float mu = dot(d, uSun);
        vec2 sh = normalize(uSun.xz);
        float az = dot(normalize(d.xz + 1e-5), sh); // 1 toward the sun, -1 away
        float t = pow(clamp(h, 0.0, 1.0), 0.5);
        // a heavy golden haze down low, burnt rose above it, and a deep teal sky overhead
        vec3 hor = mix(vec3(0.66, 0.46, 0.3), vec3(1.4, 0.82, 0.34), smoothstep(-0.4, 1.0, az));
        vec3 col = mix(hor, vec3(0.7, 0.42, 0.27), smoothstep(0.0, 0.3, t));
        col = mix(col, vec3(0.2, 0.3, 0.34), smoothstep(0.26, 0.68, t));
        col = mix(col, vec3(0.03, 0.08, 0.11), smoothstep(0.6, 1.0, t));
        // the sun's glow through the dust
        col += vec3(1.5, 0.75, 0.25) * pow(max(mu, 0.0), 6.0) * 0.95 * (1.0 - t * 0.5);
        col += vec3(1.8, 1.0, 0.45) * pow(max(mu, 0.0), 70.0) * 1.7;
        // a dust band hugging the horizon all the way round
        float band = exp(-abs(h - 0.015) * 13.0);
        col = mix(col, mix(vec3(0.62, 0.45, 0.3), vec3(1.25, 0.75, 0.32), smoothstep(-0.25, 1.0, az)), band * 0.6);
        // drifting high dust, underlit by the low sun: gold toward it, dark teal away
        if (h > -0.02) {
          vec2 uv = d.xz / (h + 0.12);
          vec2 q = vec2(uv.x * 0.85 + uv.y * 0.53, -uv.x * 0.53 + uv.y * 0.85);
          float c = fbm(q * vec2(0.55, 2.3) + vec2(uTime * 0.003, 0.0)) + 0.5 * fbm(q * vec2(1.6, 6.0) - vec2(uTime * 0.005, 0.0));
          float layer = smoothstep(0.12, 0.8, c) * smoothstep(0.01, 0.09, h) * (1.0 - smoothstep(0.3, 0.6, h));
          vec3 lit = mix(vec3(0.16, 0.2, 0.22), vec3(1.6, 0.9, 0.36), pow(az * 0.5 + 0.5, 3.0));
          col = mix(col, lit * (0.55 + 0.6 * smoothstep(0.3, 0.95, c)), layer * 0.6);
        }
        // the first stars, overhead and away from the sun
        {
          vec3 sd = d * 300.0;
          vec3 cell = floor(sd);
          float hs = hash13(cell);
          if (hs > 0.984) {
            vec3 sp = cell + 0.5 + (vec3(hash13(cell + 1.3), hash13(cell + 2.7), hash13(cell + 5.1)) - 0.5) * 0.7;
            float star = smoothstep(0.55, 0.0, length(sd - sp)) * (hs - 0.984) / 0.016;
            float tw = 0.7 + 0.3 * sin(uTime * 2.7 + hs * 60.0);
            col += vec3(0.9, 0.95, 1.0) * star * tw * smoothstep(0.25, 0.7, h) * (1.0 - smoothstep(0.2, 0.9, mu)) * 1.5;
          }
        }
        // the rings, fading into the haze toward the horizon
        {
          vec4 rg = rings(d);
          col = mix(col, rg.rgb + col * 0.25, rg.a * smoothstep(0.0, 0.2, h));
        }
        // a second, smaller moon, whole, high in the teal
        {
          vec3 c2 = normalize(vec3(-0.25, 0.66, 0.71));
          float r2 = 0.034;
          float dd = acos(clamp(dot(d, c2), -1.0, 1.0)) / r2;
          if (dd < 1.0) {
            vec3 xa = normalize(cross(vec3(0.0, 1.0, 0.0), c2)), ya = cross(c2, xa);
            vec2 q = vec2(dot(d, xa), dot(d, ya)) / r2;
            vec3 nn = normalize(xa * q.x + ya * q.y - c2 * sqrt(max(0.0, 1.0 - dot(q, q))));
            float lit = smoothstep(-0.15, 0.45, dot(nn, uSun));
            vec3 m = vec3(0.7, 0.74, 0.78) * (0.08 + 0.9 * lit) * (0.85 + 0.15 * vnoise(q * 4.0));
            col = mix(col, m, smoothstep(1.0, 0.94, dd));
          }
        }
        // debris adrift high above: dark shards of the broken world, a belt of them
        {
          float el = asin(clamp(h, -1.0, 1.0));
          if (el > 0.12 && el < 0.62) {
            vec2 sph = vec2(atan(d.z, d.x) * 34.0, el * 34.0);
            vec2 cell = floor(sph), f = fract(sph) - 0.5;
            float hs = hash12(cell + 7.0);
            float belt = exp(-pow((el - 0.3 - 0.08 * sin(atan(d.z, d.x) * 2.0)) / 0.09, 2.0));
            if (hs > 1.0 - 0.09 * belt) {
              vec2 o = (vec2(hash12(cell + 1.1), hash12(cell + 2.3)) - 0.5) * 0.5;
              float size = 0.08 + 0.18 * hash12(cell + 4.4);
              vec2 rp = (f - o) / size;
              float ang = hash12(cell + 9.9) * 6.28;
              rp = vec2(rp.x * cos(ang) - rp.y * sin(ang), rp.x * sin(ang) + rp.y * cos(ang));
              float shape = max(abs(rp.x) * 0.8 + abs(rp.y) * 0.5, abs(rp.y) * 1.2) + 0.15 * vnoise(rp * 3.0 + cell);
              float rim = smoothstep(0.2, -0.6, dot(normalize(rp + 1e-4), normalize(-uSun.xz)));
              col = mix(col, mix(vec3(0.07, 0.07, 0.08), vec3(0.9, 0.55, 0.25), rim * 0.35), smoothstep(1.0, 0.85, shape) * smoothstep(0.12, 0.25, el));
            }
          }
        }
        col = brokenMoon(d, col, smoothstep(-0.05, 0.3, h));
        // below the horizon: haze over the dust (only seen in reflections)
        col = mix(col, vec3(0.46, 0.34, 0.22), smoothstep(0.0, -0.12, h));
        // the sun: swollen and gold-orange this low
        col += vec3(16.0, 8.5, 3.0) * uSunScale * smoothstep(0.9992, 0.99962, mu);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
`;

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
${SKY.kind === 'dusk' ? DUSK_MAIN : ARRAKIS_MAIN}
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
    scene.fog = new THREE.FogExp2(FOG_COLOR, SKY.fogDensity);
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
    scene.environmentIntensity = SKY.envIntensity;
    pmrem.dispose();

    this.hemi = new THREE.HemisphereLight(SKY.hemiSky, SKY.hemiGround, SKY.hemiIntensity);
    scene.add(this.hemi);

    const sun = new THREE.DirectionalLight(SUN_COLOR, SKY.sunIntensity);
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
