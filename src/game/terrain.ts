import * as THREE from 'three';
import { MAP } from './maps';

const G = MAP.ground, R = MAP.rock, SH = MAP.shard;

/** Shared GLSL: hashes, value noise and fbm. */
export const GLSL_NOISE = /* glsl */ `
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float hash13(vec3 p3) { p3 = fract(p3 * 0.1031); p3 += dot(p3, p3.zyx + 31.32); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash12(i), b = hash12(i + vec2(1.0, 0.0)), c = hash12(i + vec2(0.0, 1.0)), d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 2.0 - 1.0;
}
float vnoise3(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float n000 = hash13(i), n100 = hash13(i + vec3(1,0,0)), n010 = hash13(i + vec3(0,1,0)), n110 = hash13(i + vec3(1,1,0));
  float n001 = hash13(i + vec3(0,0,1)), n101 = hash13(i + vec3(1,0,1)), n011 = hash13(i + vec3(0,1,1)), n111 = hash13(i + vec3(1,1,1));
  return mix(mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y), mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y), u.z) * 2.0 - 1.0;
}
float fbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
float fbm3(vec3 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * vnoise3(p); p = p * 2.01 + 7.3; a *= 0.5; } return s; }
`;

const lin = (hex: string) => {
  const c = new THREE.Color(hex);
  return `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`;
};

/** Banded sandstone colour for a world position (shared by terrain and rock props). */
export const GLSL_ROCK = /* glsl */ `
vec3 strataColor(vec3 p, float style) {
  float warp = vnoise(p.xz * 0.018) * 2.6 + vnoise(p.xz * 0.11) * 0.6;
  // Wadi Rum sandstone: dark red-brown at the foot, paler as it climbs, faint bedding
  float hgt = smoothstep(18.0, 110.0, p.y + warp * 8.0);
  vec3 c = mix(${lin(R.foot)}, ${lin(R.mid)}, smoothstep(-0.4, 0.6, vnoise(p.xz * 0.04 + p.y * 0.02)));
  c = mix(c, ${lin(R.top)}, hgt * 0.65);
  float b = fract((p.y + warp) * 0.09);
  c *= 1.0 + 0.07 * (smoothstep(0.4, 0.46, b) - smoothstep(0.52, 0.6, b));
  // desert varnish: dark streaks running down the cliffs
  float streak = vnoise(vec2((p.x + p.z) * 0.22, p.y * 0.012)) * 0.6 + vnoise(vec2((p.x - p.z) * 0.6, p.y * 0.035)) * 0.4;
  c *= 1.0 - smoothstep(0.05, 0.75, streak) * 0.38;
  if (style > 1.5 && style < 2.5) c = mix(c, ${lin(R.bed)}, 0.55); // bedrock: duller, browner
  if (style < 1.5) c = mix(c, ${lin(R.pale)} * (0.88 + 0.2 * vnoise(p.xz * 0.3 + p.y * 0.2)), 0.85); // weathered concrete / pale stone
  if (style > 3.5) c = mix(c, vec3(0.42, 0.44, 0.5) * (0.85 + 0.3 * vnoise(p.xz * 0.5 + p.y * 0.3)), 0.8); // moon rock: cold grey
  float grime = vnoise(p.xz * 0.6 + p.y * 0.3) * 0.5 + 0.5;
  c *= 0.84 + 0.26 * grime;
  return c;
}
`;

export interface TerrainUniforms { uTime: { value: number }; uTrackLen: { value: number } }

/**
 * Procedural desert floor. Everything is computed from world position, so there are no image
 * downloads and no visible tiling: wind ripples, dune slip faces, spice stains, the compacted
 * road with worn racing lines, grid boxes, paved ruins, bedrock and banded canyon sandstone.
 */
export function terrainMaterial(sunDir = new THREE.Vector3(-0.55, 0.32, 0.4).normalize()) {
  const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.92, metalness: 0 });
  if (G.cracks) mat.defines = { CRACKS: '' };
  if (SH) mat.defines = { ...(mat.defines ?? {}), SHATTERED: '' };
  const uniforms: TerrainUniforms & Record<string, { value: unknown }> = {
    uTime: { value: 0 },
    uTrackLen: { value: 2000 },
    uSunDir: { value: sunDir },
  };
  mat.userData.uniforms = uniforms;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec4 aTrack; attribute vec2 aRock;
        varying vec4 vTrack; varying vec2 vRock; varying vec3 vWPos;`)
      .replace('#include <project_vertex>', `#include <project_vertex>
        vTrack = aTrack; vRock = aRock;
        vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float uTime, uTrackLen; uniform vec3 uSunDir;
        varying vec4 vTrack; varying vec2 vRock; varying vec3 vWPos;
        ${GLSL_NOISE}
        ${GLSL_ROCK}
        const vec2 WIND = vec2(0.8253, 0.5646);
        float gSand; float gRoad; float gRock; float gRough;
        vec3 gEmit = vec3(0.0);
        // asymmetric wind ripples: gentle stoss side, sharper lee
        // distances to the nearest and second-nearest cell centre (cracked crust)
        void crackCells(vec2 p, out float f1, out float f2) {
          vec2 i = floor(p), f = fract(p);
          f1 = 8.0; f2 = 8.0;
          for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
            vec2 g = vec2(float(x), float(y));
            vec2 o = vec2(hash12(i + g), hash12(i + g + 19.7)) * 0.85 + 0.075;
            float d = length(g + o - f);
            if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) f2 = d;
          }
        }
        float ripple(vec2 xz) {
          float ph = dot(xz, WIND) * 9.5 + vnoise(xz * 0.35) * 3.0 + vnoise(xz * 1.3) * 0.6;
          return sin(ph) + 0.35 * sin(2.0 * ph + 1.2);
        }
      `)
      .replace('#include <color_fragment>', /* glsl */ `
        vec3 P = vWPos;
        vec3 gN = normalize((vec4(vNormal, 0.0) * viewMatrix).xyz);
        float slope = 1.0 - gN.y;
        float dist = length(P - cameraPosition);
        float roadM = vTrack.x;
        float lat = vTrack.y, along = vTrack.z, hw = max(vTrack.w, 1.0);
        float rockM = vRock.x;
        float style = floor(vRock.y + 0.5);

        #ifdef SHATTERED
        // --- broken bedrock: plates of slate and grey stone, ochre dust drifted over the flats and into
        // the hollows, black cracks between the plates, and here and there the molten core showing through
        float big = fbm(P.xz * 0.008);
        vec3 sand;
        {
          float pf1, pf2; crackCells(P.xz / 58.0 + vec2(0.07, 0.03), pf1, pf2);
          vec2 pid = floor(P.xz / 58.0); // close enough to the plate it belongs to for a per-plate tint
          vec3 plate = mix(${SH ? lin(SH.plateA) : 'vec3(0.0)'}, ${SH ? lin(SH.plateB) : 'vec3(0.0)'}, smoothstep(-0.45, 0.55, big + 0.35 * (hash12(pid) - 0.5)));
          plate *= 0.86 + 0.28 * vnoise(P.xz * 0.21) * 0.5 + 0.14 * vnoise(P.xz * 1.7);
          // strata lines across the tilted faces
          plate *= 1.0 - 0.12 * smoothstep(0.6, 0.95, abs(sin(P.y * 2.6 + vnoise(P.xz * 0.05) * 3.0))) * smoothstep(0.04, 0.25, slope);
          float flat_ = 1.0 - smoothstep(0.05, 0.28, slope);
          float drift = smoothstep(-0.25, 0.45, vnoise(P.xz * 0.018 + 3.0) + 0.45 * vnoise(P.xz * 0.09)) * flat_;
          vec3 dust = mix(${SH ? lin(SH.dustDeep) : 'vec3(0.0)'}, ${SH ? lin(SH.dust) : 'vec3(0.0)'}, smoothstep(-0.3, 0.6, vnoise(P.xz * 0.04 + 9.0)));
          dust *= 0.92 + 0.16 * vnoise(P.xz * 2.3);
          sand = mix(plate, dust, drift * 0.82);
          // small fractures everywhere, the big plate cracks darker and wider
          float f1, f2; crackCells(P.xz * 0.21 + vnoise(P.xz * 0.04) * 1.2, f1, f2);
          float seam = 1.0 - smoothstep(0.0, 0.06, f2 - f1);
          float big1 = 1.0 - smoothstep(0.0, 0.035, pf2 - pf1);
          float fade = smoothstep(260.0, 50.0, dist);
          sand = mix(sand, ${SH ? lin(SH.seam) : 'vec3(0.0)'}, max(seam * (1.0 - drift * 0.7) * fade * 0.7, big1 * 0.85));
          // where the crust is thinnest the core glows up through the big cracks
          float hot = smoothstep(0.55, 0.85, vnoise(P.xz * 0.006 + 21.0)) * big1 * (1.0 - drift);
          gEmit += ${SH ? lin(SH.molten) : 'vec3(0.0)'} * hot * (0.55 + 0.45 * sin(uTime * 1.3 + P.x * 0.05 + P.z * 0.03)) * 1.6;
        }
        #else
        // --- sand
        float big = fbm(P.xz * 0.009);
        vec3 sand = mix(${lin(G.sandLo)}, ${lin(G.sandHi)}, smoothstep(-0.35, 0.55, big));
        // slip faces face downwind
        float lee = smoothstep(0.1, 0.8, dot(normalize(gN.xz + 1e-5), WIND)) * smoothstep(0.04, 0.3, slope);
        sand = mix(sand, ${lin(G.lee)}, lee * 0.34);
        sand = mix(sand, ${lin(G.crest)}, smoothstep(12.0, 36.0, P.y) * 0.22 * (1.0 - lee));
        float sp = vnoise(P.xz * 0.011 + 40.0) * 0.6 + vnoise(P.xz * 0.05) * 0.4;
        sand = mix(sand, ${lin(G.stain)}, smoothstep(0.45, 0.82, sp) * 0.4);
        // blowing sand streaming across the dunes
        float flow = vnoise(vec2(dot(P.xz, WIND) * 0.09 - uTime * 0.9, dot(P.xz, vec2(-WIND.y, WIND.x)) * 0.55));
        sand = mix(sand, ${lin(G.flow)}, smoothstep(0.35, 0.9, flow) * 0.12 * smoothstep(250.0, 30.0, dist));
        sand *= 0.92 + 0.16 * vnoise(P.xz * 1.9);
        #ifdef CRACKS
        // dried crust broken into plates: dark seams between them, the plates' edges lifted and paler
        {
          float f1, f2; crackCells(P.xz * 0.34 + vnoise(P.xz * 0.05) * 1.5, f1, f2);
          float seam = 1.0 - smoothstep(0.0, 0.07, f2 - f1);
          float rim = smoothstep(0.07, 0.16, f2 - f1) * (1.0 - smoothstep(0.16, 0.3, f2 - f1));
          float crust = smoothstep(-0.2, 0.3, vnoise(P.xz * 0.02 + 5.0)) * smoothstep(0.25, 0.05, slope);
          #ifdef LOWQ
          crust *= smoothstep(140.0, 40.0, dist);
          #else
          crust *= smoothstep(320.0, 60.0, dist);
          #endif
          sand = mix(sand, sand * 0.42, seam * crust * 0.85);
          sand = mix(sand, sand * 1.12, rim * crust * 0.5);
        }
        #endif

        #endif
        // --- road: compacted sand with worn racing lines
        float ln = lat / hw;
        // a caravan trail, not a road: drifts creep across and the edges are ragged
        float drift0 = smoothstep(0.15, 0.7, vnoise(P.xz * 0.045 + 7.0) + 0.35 * vnoise(P.xz * 0.2)) * smoothstep(0.35, 1.0, abs(ln) + 0.25 * vnoise(P.xz * 0.1));
        roadM *= 1.0 - drift0 * 0.85;
        roadM *= 1.0 - smoothstep(0.75, 1.05, abs(ln) + vnoise(P.xz * 0.3) * 0.18) * 0.6;
        vec3 road = mix(sand, ${lin(G.road)}, 0.7) * (0.92 + 0.14 * vnoise(P.xz * 0.45));
        float lanes = exp(-pow((abs(ln) - 0.36) / 0.14, 2.0));
        float streak = vnoise(vec2(lat * 2.6, along * 0.06)) * 0.5 + 0.5;
        road = mix(road, ${lin(G.lane)}, lanes * (0.22 + 0.25 * streak));
        float rut = smoothstep(0.82, 0.97, abs(ln));
        road = mix(road, sand, rut * 0.5);
        road = mix(road, ${lin(G.pebble)}, step(0.8, vnoise(P.xz * 2.7)) * 0.35);
        road = mix(road, sand, smoothstep(0.25, 0.75, vnoise(P.xz * 0.08 + 9.0)) * 0.25 * (1.0 - lanes));

        #ifdef SHATTERED
        {
          // the old causeway: dark basalt slabs, the joints full of dust, a line of light still burning
          // along each edge where the inlay survives
          vec2 q = vec2(along / 3.4, lat / 2.2);
          q.x += step(1.0, mod(floor(q.y), 2.0)) * 0.5;
          vec2 f = fract(q), id = floor(q);
          float edge = min(min(f.x, 1.0 - f.x) * 3.4, min(f.y, 1.0 - f.y) * 2.2);
          vec3 slab = ${SH ? lin(SH.road) : 'vec3(0.0)'} * (0.8 + 0.4 * hash12(id)) * (0.9 + 0.2 * vnoise(P.xz * 2.4));
          slab = mix(sand * 0.8, slab, smoothstep(0.03, 0.09, edge));
          float broken = smoothstep(0.2, 0.7, vnoise(P.xz * 0.06 + 4.0) + 0.3 * vnoise(P.xz * 0.4));
          road = mix(slab, sand, broken * 0.65);
          road = mix(road, ${lin(G.lane)}, lanes * (0.2 + 0.2 * streak) * (1.0 - broken));
          float inlay = exp(-pow((abs(ln) - 0.9) / 0.018, 2.0)) * step(0.35, fract(along / 9.0)) * (1.0 - broken) * step(0.0, 1.0 - abs(ln));
          road = mix(road, vec3(0.05, 0.12, 0.16), inlay);
          gEmit += ${SH ? lin(SH.rune) : 'vec3(0.0)'} * inlay * roadM * (0.75 + 0.25 * sin(uTime * 2.0 - along * 0.08)) * 1.4;
        }
        #endif

        // --- rock
        vec3 rock = strataColor(P, style);
        if (style > 0.5 && style < 1.5) {
          // paved ancient road: staggered slabs with sand in the joints
          vec2 q = vec2(along / 2.6, lat / 1.7);
          q.x += step(1.0, mod(floor(q.y), 2.0)) * 0.5;
          vec2 f = fract(q), id = floor(q);
          float edge = min(min(f.x, 1.0 - f.x) * 2.6, min(f.y, 1.0 - f.y) * 1.7);
          vec3 slab = mix(${lin(G.slabA)}, ${lin(G.slabB)}, hash12(id)) * (0.9 + 0.2 * vnoise(P.xz * 3.0));
          slab = mix(slab * 0.78, slab, smoothstep(0.02, 0.07, edge));
          float drift = smoothstep(0.1, 0.6, vnoise(P.xz * 0.12) + 0.25 * vnoise(P.xz * 0.9));
          vec3 paved = mix(slab, sand, drift * 0.7);
          // off the paving: sand strewn with flat stones
          float st = smoothstep(0.5, 0.62, vnoise(P.xz * 0.8 + 3.0));
          vec3 strewn = mix(sand * 0.96, mix(${lin(G.strewnA)}, ${lin(G.strewnB)}, hash12(floor(P.xz * 0.8))), st * 0.85);
          rock = mix(strewn, paved, smoothstep(0.05, 0.6, roadM));
          road = mix(road, paved, rockM); // only where the paving actually is
        } else if (style > 2.5) {
          // canyon floor: smooth slickrock with sand pockets; walls show the strata
          float pocket = smoothstep(0.0, 0.5, vnoise(P.xz * 0.07) + 0.3 * vnoise(P.xz * 0.5));
          vec3 floorC = mix(rock, ${lin(G.canyonFloor)}, 0.35);
          rock = mix(floorC, rock, smoothstep(0.15, 0.45, slope));
          rock = mix(rock, sand, pocket * (1.0 - smoothstep(0.2, 0.4, slope)) * 0.75);
          road = mix(road, rock, 0.55 * rockM);
        } else if (style > 1.5) {
          float cover = smoothstep(-0.1, 0.45, vnoise(P.xz * 0.06) + 0.35 * vnoise(P.xz * 0.4));
          rock = mix(rock, sand, cover * 0.6);
          road = mix(road, rock, 0.35 * rockM);
        }

        vec3 ground = mix(sand, rock, rockM);
        ground = mix(ground, road, roadM);
        diffuseColor.rgb *= ground;
        gSand = (1.0 - roadM) * (1.0 - rockM);
        gRoad = roadM; gRock = rockM;
        gRough = mix(mix(0.93, 0.8, rockM), 0.86, roadM);
      `)
      .replace('#include <roughnessmap_fragment>', `float roughnessFactor = gRough;`)
      .replace('#include <normal_fragment_maps>', /* glsl */ `
        {
          vec3 wN = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
          #ifdef LOWQ
          float fade = smoothstep(45.0, 6.0, dist); // phones: ripples close up only
          #else
          float fade = smoothstep(90.0, 8.0, dist);
          #endif
          float e = 0.06;
          vec2 g = vec2(0.0);
          // ripples (not on slip faces, road or rock)
          #ifdef SHATTERED
          float rAmt = 0.0;
          #else
          float rAmt = gSand * fade * (1.0 - smoothstep(0.12, 0.35, slope)) * 0.16;
          #endif
          if (rAmt > 0.001) {
            float r0 = ripple(P.xz);
            g += vec2(ripple(P.xz + vec2(e, 0.0)) - r0, ripple(P.xz + vec2(0.0, e)) - r0) / e * rAmt * 0.12;
          }
          // coarse lumps everywhere, sharper cracks on rock
          #ifdef LOWQ
          float dAmt = smoothstep(55.0, 8.0, dist) * (0.4 + 0.6 * gRock); // phones: lumps near the car, mostly on rock
          if (dAmt > 0.002) {
          #else
          float dAmt = smoothstep(160.0, 10.0, dist);
          {
          #endif
          float e2 = 0.25;
          float d0 = fbm(P.xz * 0.7);
          g += vec2(fbm((P.xz + vec2(e2, 0.0)) * 0.7) - d0, fbm((P.xz + vec2(0.0, e2)) * 0.7) - d0) / e2 * dAmt * (0.05 + 0.25 * gRock);
          }
          wN = normalize(wN - vec3(g.x, 0.0, g.y));
          normal = normalize((viewMatrix * vec4(wN, 0.0)).xyz);
        }
      `)
      .replace('#include <opaque_fragment>', /* glsl */ `
        {
          // glints: a few sand grains catch the sun
          vec2 cell = floor(P.xz * 22.0);
          float hc = hash12(cell);
          #ifdef LOWQ
          if (hc > 0.975 && dist < 22.0) {
          #else
          if (hc > 0.975 && dist < 45.0) {
          #endif
            vec3 gn = normalize(vec3(hash12(cell + 3.1) - 0.5, 0.9, hash12(cell + 7.7) - 0.5));
            vec3 V = normalize(cameraPosition - P);
            vec3 H = normalize(uSunDir + V);
            float s = pow(max(dot(gn, H), 0.0), 300.0);
            outgoingLight += vec3(1.0, 0.86, 0.6) * s * 9.0 * gSand * smoothstep(45.0, 6.0, dist);
          }
        }
        #ifdef SHATTERED
        outgoingLight += gEmit;
        #endif
        #include <opaque_fragment>
      `);
  };
  return mat;
}
