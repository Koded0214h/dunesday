import * as THREE from 'three';

/**
 * All meshes are generated in code — stylised low-poly, flat shaded.
 * Swap any factory for a GLTF loader later without touching game logic.
 */

const matCache = new Map<string, THREE.MeshStandardMaterial>();
export function mat(color: string, opts: Partial<THREE.MeshStandardMaterialParameters> = {}) {
  const key = color + JSON.stringify(opts);
  let m = matCache.get(key);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color, flatShading: true, roughness: 0.75, metalness: 0.1, ...opts });
    matCache.set(key, m);
  }
  return m;
}

function mesh(geo: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0) {
  const o = new THREE.Mesh(geo, m);
  o.position.set(x, y, z);
  o.castShadow = true;
  return o;
}

/** Cylinder spanning two points (for roll-cage tubes). */
function tube(a: THREE.Vector3, b: THREE.Vector3, r: number, m: THREE.Material) {
  const len = a.distanceTo(b);
  const g = new THREE.CylinderGeometry(r, r, len, 6);
  const o = new THREE.Mesh(g, m);
  o.position.copy(a).add(b).multiplyScalar(0.5);
  o.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  o.castShadow = true;
  return o;
}

export interface BuggyModel {
  root: THREE.Group; // positioned/oriented by physics
  body: THREE.Group; // tilts for roll/pitch juice
  wheels: THREE.Object3D[]; // spin around local X
  steer: THREE.Object3D[]; // front pivots, rotate around Y
  flame: THREE.Mesh; // boost exhaust
  tank: THREE.Mesh; // glowing spice tank
}

export function buildBuggy(primary: string, secondary: string, helmet: string): BuggyModel {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const P = mat(primary, { roughness: 0.5, metalness: 0.3 });
  const S = mat(secondary, { roughness: 0.6 });
  const dark = mat('#2a2420', { roughness: 0.9 });
  const metal = mat('#8d8a86', { metalness: 0.7, roughness: 0.35 });
  const cage = mat('#3b3633', { metalness: 0.5, roughness: 0.4 });

  // Tub
  body.add(mesh(new THREE.BoxGeometry(1.9, 0.45, 3.2), dark, 0, 0.75, 0));
  // Side pods
  for (const s of [-1, 1]) {
    const pod = mesh(new THREE.BoxGeometry(0.45, 0.55, 2.2), P, s * 1.05, 0.85, -0.1);
    body.add(pod);
  }
  // Nose wedge
  const nose = new THREE.CylinderGeometry(0.01, 1.0, 1.3, 4, 1);
  nose.rotateX(Math.PI / 2);
  nose.rotateZ(Math.PI / 4);
  nose.scale(1, 0.45, 1);
  body.add(mesh(nose, P, 0, 0.85, 2.15));
  // Front bumper / skid plate
  body.add(mesh(new THREE.BoxGeometry(1.7, 0.18, 0.35), metal, 0, 0.55, 2.55));
  // Engine block + spice tank
  body.add(mesh(new THREE.BoxGeometry(1.2, 0.6, 0.9), metal, 0, 1.05, -1.35));
  const tank = mesh(
    new THREE.CylinderGeometry(0.28, 0.28, 1.4, 10),
    new THREE.MeshStandardMaterial({ color: '#ff8a1e', emissive: '#ff6a00', emissiveIntensity: 1.4, roughness: 0.3 }),
    0, 1.55, -1.45,
  );
  tank.rotation.z = Math.PI / 2;
  body.add(tank);
  // Exhausts
  for (const s of [-1, 1]) {
    const ex = mesh(new THREE.CylinderGeometry(0.09, 0.12, 0.7, 8), metal, s * 0.4, 1.0, -1.95);
    ex.rotation.x = Math.PI / 2 + 0.35;
    body.add(ex);
  }
  // Boost flame
  const flameGeo = new THREE.ConeGeometry(0.35, 1.8, 10, 1, true);
  flameGeo.rotateX(-Math.PI / 2);
  flameGeo.translate(0, 0, -0.9);
  const flame = new THREE.Mesh(flameGeo, new THREE.MeshBasicMaterial({
    color: '#ffb347', transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false,
  }));
  flame.position.set(0, 1.05, -2.15);
  flame.visible = false;
  body.add(flame);
  // Seat + driver
  body.add(mesh(new THREE.BoxGeometry(0.7, 0.7, 0.2), S, 0, 1.25, -0.6));
  const torso = mesh(new THREE.CapsuleGeometry(0.3, 0.45, 3, 8), S, 0, 1.4, -0.35);
  body.add(torso);
  const head = mesh(new THREE.SphereGeometry(0.3, 10, 8), mat(helmet, { roughness: 0.35, metalness: 0.2 }), 0, 1.98, -0.3);
  body.add(head);
  const visor = mesh(new THREE.SphereGeometry(0.31, 10, 6, -Math.PI / 2.2, Math.PI / 1.1, Math.PI / 3, Math.PI / 3.2),
    mat('#1b2a36', { roughness: 0.1, metalness: 0.9 }), 0, 1.98, -0.3);
  body.add(visor);
  // Scarf tail (stillsuit-ish wrap)
  const scarf = mesh(new THREE.BoxGeometry(0.15, 0.05, 0.7), S, 0.15, 1.75, -0.75);
  scarf.rotation.x = -0.4;
  body.add(scarf);
  // Roll cage
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const cagePts: [THREE.Vector3, THREE.Vector3][] = [
    [v(-0.85, 0.95, 0.9), v(-0.6, 2.35, -0.1)], [v(0.85, 0.95, 0.9), v(0.6, 2.35, -0.1)],
    [v(-0.6, 2.35, -0.1), v(0.6, 2.35, -0.1)],
    [v(-0.6, 2.35, -0.1), v(-0.75, 1.0, -1.6)], [v(0.6, 2.35, -0.1), v(0.75, 1.0, -1.6)],
    [v(-0.85, 0.95, 0.9), v(0.85, 0.95, 0.9)],
  ];
  for (const [a, b] of cagePts) body.add(tube(a, b, 0.07, cage));
  // Roof panel
  body.add(mesh(new THREE.BoxGeometry(1.25, 0.06, 0.8), P, 0, 2.38, -0.2));
  // Headlights
  const lightMat = new THREE.MeshStandardMaterial({ color: '#fff3d0', emissive: '#ffe6a0', emissiveIntensity: 2 });
  for (const s of [-1, 1]) body.add(mesh(new THREE.BoxGeometry(0.25, 0.15, 0.08), lightMat, s * 0.55, 1.05, 2.4));
  // Antenna + pennant
  body.add(tube(v(0.75, 1.3, -1.7), v(0.85, 3.4, -1.95), 0.025, cage));
  const flagGeo = new THREE.PlaneGeometry(0.7, 0.4);
  flagGeo.translate(0, 0, -0.35);
  const flag = new THREE.Mesh(flagGeo, mat(secondary, { side: THREE.DoubleSide }));
  flag.position.set(0.85, 3.2, -1.95);
  flag.rotation.y = Math.PI / 2;
  flag.name = 'flag';
  body.add(flag);

  // Wheels (balloon dune tyres)
  const wheels: THREE.Object3D[] = [];
  const steer: THREE.Object3D[] = [];
  const tyreGeo = new THREE.CylinderGeometry(0.62, 0.62, 0.55, 14);
  tyreGeo.rotateZ(Math.PI / 2);
  const hubGeo = new THREE.CylinderGeometry(0.3, 0.3, 0.58, 6);
  hubGeo.rotateZ(Math.PI / 2);
  const treadGeo = new THREE.BoxGeometry(0.56, 0.08, 0.18);
  const tyreMat = mat('#1f1b19', { roughness: 0.95 });
  const hubMat = mat(secondary, { metalness: 0.6, roughness: 0.3 });
  for (const [x, z, front] of [[-1.25, 1.45, true], [1.25, 1.45, true], [-1.3, -1.35, false], [1.3, -1.35, false]] as const) {
    const pivot = new THREE.Group();
    pivot.position.set(x, 0.62, z);
    const wheel = new THREE.Group();
    wheel.add(mesh(tyreGeo, tyreMat));
    wheel.add(mesh(hubGeo, hubMat));
    for (let k = 0; k < 8; k++) {
      const t = mesh(treadGeo, tyreMat);
      const a = (k / 8) * Math.PI * 2;
      t.position.set(0, Math.cos(a) * 0.63, Math.sin(a) * 0.63);
      t.rotation.x = -a;
      wheel.add(t);
    }
    if (!front) wheel.scale.setScalar(1.12);
    pivot.add(wheel);
    root.add(pivot);
    wheels.push(wheel);
    if (front) steer.push(pivot);
    // suspension arm
    root.add(tube(v(x * 0.55, 0.8, z), v(x, 0.62, z), 0.06, metal));
  }

  root.traverse((o) => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).castShadow = true; });
  return { root, body, wheels, steer, flame, tank };
}

// ---------------------------------------------------------------------------
// Sandworm
// ---------------------------------------------------------------------------

export interface WormModel {
  root: THREE.Group;
  head: THREE.Group;
  petals: THREE.Object3D[];
  segments: THREE.Mesh[];
}

export function buildWorm(segmentCount: number, headRadius: number): WormModel {
  const root = new THREE.Group();
  const skinA = mat('#7d5a3f', { roughness: 0.95 });
  const skinB = mat('#5e432f', { roughness: 0.95 });
  const segments: THREE.Mesh[] = [];
  for (let i = 0; i < segmentCount; i++) {
    const t = i / (segmentCount - 1);
    const r = headRadius * (1 - t * 0.55);
    // Ringed segment: short wide cylinder, axis along local Z.
    const g = new THREE.CylinderGeometry(r, r * 0.97, headRadius * 0.85, 12, 1);
    g.rotateX(Math.PI / 2);
    const m = new THREE.Mesh(g, i % 2 ? skinA : skinB);
    m.castShadow = true;
    segments.push(m);
    root.add(m);
  }

  // Head: rim + three petals around a toothed maw
  const head = new THREE.Group();
  const rim = new THREE.Mesh(new THREE.CylinderGeometry(headRadius * 1.05, headRadius, headRadius * 0.6, 12, 1, true), skinB);
  rim.geometry.rotateX(Math.PI / 2);
  rim.castShadow = true;
  head.add(rim);
  const throat = new THREE.Mesh(
    new THREE.CircleGeometry(headRadius * 0.95, 16),
    new THREE.MeshStandardMaterial({ color: '#1a0d08', emissive: '#ff7a2a', emissiveIntensity: 0.35, side: THREE.DoubleSide }),
  );
  throat.position.z = -0.4;
  head.add(throat);
  const toothMat = mat('#e9dcc0', { roughness: 0.4 });
  for (let ring = 0; ring < 3; ring++) {
    const rr = headRadius * (0.9 - ring * 0.2);
    const count = 18 - ring * 4;
    for (let k = 0; k < count; k++) {
      const a = (k / count) * Math.PI * 2;
      const tooth = new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.9 - ring * 0.15, 4), toothMat);
      tooth.position.set(Math.cos(a) * rr, Math.sin(a) * rr, -ring * 0.6);
      tooth.lookAt(0, 0, -3); // point inward/down the throat
      tooth.rotateX(Math.PI / 2);
      head.add(tooth);
    }
  }
  const petals: THREE.Object3D[] = [];
  const petalGeo = new THREE.CylinderGeometry(headRadius * 0.95, headRadius * 1.1, headRadius * 2.4, 6, 1, true, 0, (Math.PI * 2) / 3);
  petalGeo.translate(0, headRadius * 1.2, 0);
  petalGeo.rotateX(Math.PI / 2);
  petalGeo.rotateZ((Math.PI * 2) / 3); // centre the petal on +Y so rotation.x opens it outward
  for (let k = 0; k < 3; k++) {
    const hinge = new THREE.Group();
    hinge.rotation.z = (k / 3) * Math.PI * 2;
    const inner = new THREE.Group(); // this one opens
    const p = new THREE.Mesh(petalGeo, k % 2 ? skinA : skinB);
    p.material = mat('#6b4c35', { roughness: 0.9, side: THREE.DoubleSide });
    p.castShadow = true;
    inner.add(p);
    hinge.add(inner);
    head.add(hinge);
    petals.push(inner);
  }
  root.add(head);
  return { root, head, petals, segments };
}

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export function rockGeometry(seed: number) {
  // Displace by a hash of the vertex *position* so faces sharing a corner stay stitched together.
  const g = new THREE.DodecahedronGeometry(1, 1);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const hash = (x: number, y: number, z: number) => {
    const h = Math.sin(x * 127.1 + y * 311.7 + z * 74.7 + seed * 13.3) * 43758.5453;
    return h - Math.floor(h);
  };
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const f = 0.78 + hash(Math.round(x * 1e3), Math.round(y * 1e3), Math.round(z * 1e3)) * 0.4;
    pos.setXYZ(i, x * f, y * f * (y < 0 ? 0.6 : 1), z * f); // flatter underside
  }
  g.computeVertexNormals();
  return g;
}

export function buildMesa(rng: () => number) {
  const grp = new THREE.Group();
  const m = mat('#a8714a', { roughness: 1 });
  const m2 = mat('#8e5d3d', { roughness: 1 });
  const tiers = 2 + Math.floor(rng() * 2);
  let y = 0;
  let r = 30 + rng() * 40;
  for (let t = 0; t < tiers; t++) {
    const h = 20 + rng() * 30;
    const g = new THREE.CylinderGeometry(r * 0.85, r, h, 7 + Math.floor(rng() * 3), 1);
    const o = new THREE.Mesh(g, t % 2 ? m2 : m);
    o.position.y = y + h / 2;
    o.rotation.y = rng() * 6;
    grp.add(o);
    y += h;
    r *= 0.6 + rng() * 0.2;
  }
  return grp;
}

/** Abandoned spice harvester — big set dressing. */
export function buildHarvester() {
  const g = new THREE.Group();
  const rust = mat('#7a4b2f', { metalness: 0.5, roughness: 0.8 });
  const steel = mat('#5b5550', { metalness: 0.6, roughness: 0.6 });
  const tread = mat('#2a2522', { roughness: 1 });
  g.add(mesh(new THREE.BoxGeometry(14, 7, 24), rust, 0, 6.5, 0));
  g.add(mesh(new THREE.BoxGeometry(10, 4, 8), steel, 0, 12, -4));
  g.add(mesh(new THREE.BoxGeometry(6, 3, 5), mat('#3c3833'), 0, 11.5, 10));
  for (const s of [-1, 1]) g.add(mesh(new THREE.BoxGeometry(4, 4, 26), tread, s * 8, 2, 0));
  for (let k = 0; k < 3; k++) {
    const c = mesh(new THREE.CylinderGeometry(0.9, 1.2, 8, 8), steel, -3 + k * 3, 17, -6);
    g.add(c);
  }
  const scoop = mesh(new THREE.CylinderGeometry(5, 5, 12, 10, 1, true, 0, Math.PI), steel, 0, 3, 14);
  scoop.rotation.z = Math.PI / 2;
  scoop.rotation.y = Math.PI / 2;
  g.add(scoop);
  g.traverse((o) => { if ((o as THREE.Mesh).isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return g;
}

/** Start/finish arch. */
export function buildArch(width: number) {
  const g = new THREE.Group();
  const stone = mat('#9c7452', { roughness: 1 });
  const banner = mat('#d9531e', { roughness: 0.7, side: THREE.DoubleSide });
  for (const s of [-1, 1]) {
    const p = mesh(new THREE.BoxGeometry(2.4, 12, 2.4), stone, s * (width / 2 + 2), 6, 0);
    g.add(p);
    g.add(mesh(new THREE.ConeGeometry(1.8, 3, 4), stone, s * (width / 2 + 2), 13.5, 0));
  }
  g.add(mesh(new THREE.BoxGeometry(width + 7, 1.6, 2), stone, 0, 11, 0));
  // checker strip
  const cv = document.createElement('canvas');
  cv.width = 256; cv.height = 32;
  const c = cv.getContext('2d')!;
  for (let x = 0; x < 16; x++) for (let y = 0; y < 2; y++) {
    c.fillStyle = (x + y) % 2 ? '#1c1714' : '#f3e6cf';
    c.fillRect(x * 16, y * 16, 16, 16);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const strip = new THREE.Mesh(new THREE.PlaneGeometry(width + 6, 1.2), new THREE.MeshStandardMaterial({ map: tex, side: THREE.DoubleSide }));
  strip.position.set(0, 9.6, 1.02);
  g.add(strip);
  const b2 = strip.clone();
  b2.position.z = -1.02;
  g.add(b2);
  for (const s of [-1, 1]) {
    const flag = mesh(new THREE.PlaneGeometry(2.2, 6), banner, s * (width / 2 + 2), 6, 1.3);
    g.add(flag);
  }
  return g;
}

/** Spice pickup: glowing faceted crystal. */
export function spiceGeometry() {
  return new THREE.OctahedronGeometry(0.8, 0);
}

export function waterGeometry() {
  const g = new THREE.CylinderGeometry(0.6, 0.6, 1.4, 8);
  return g;
}

// ---------------------------------------------------------------------------
// Sky
// ---------------------------------------------------------------------------

export function buildSky(sunDir: THREE.Vector3) {
  const geo = new THREE.SphereGeometry(2000, 32, 16);
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      sunDir: { value: sunDir.clone().normalize() },
      top: { value: new THREE.Color('#6f9ccf') },
      horizon: { value: new THREE.Color('#f2d2a4') },
      ground: { value: new THREE.Color('#d9a877') },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_Position = p.xyww;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 sunDir, top, horizon, ground;
      varying vec3 vDir;
      void main() {
        float h = vDir.y;
        vec3 col = mix(horizon, top, pow(smoothstep(0.0, 0.6, h), 0.7));
        col = mix(col, ground, smoothstep(0.0, -0.15, h));
        float s = max(dot(vDir, sunDir), 0.0);
        col += vec3(1.0, 0.85, 0.55) * pow(s, 600.0) * 4.0;   // sun disc
        col += vec3(1.0, 0.7, 0.4) * pow(s, 8.0) * 0.35;      // glow
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }`,
  });
  const sky = new THREE.Mesh(geo, material);
  sky.frustumCulled = false;
  sky.renderOrder = -1;
  return sky;
}
