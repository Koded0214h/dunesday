import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** Spice pickup: a swirl of glowing melange motes. */
export function spiceGeometry() {
  const parts: THREE.BufferGeometry[] = [];
  for (let k = 0; k < 14; k++) {
    const t = k / 14;
    const a = t * Math.PI * 4.2;
    const r = 0.25 + t * 0.55;
    const g = new THREE.TetrahedronGeometry(0.08 + 0.1 * (1 - t), 0);
    g.rotateX(k * 1.3); g.rotateY(k * 0.7);
    g.translate(Math.cos(a) * r, -0.5 + t * 1.2 + Math.sin(k * 2.1) * 0.08, Math.sin(a) * r);
    parts.push(g);
  }
  parts.push(new THREE.OctahedronGeometry(0.2, 0));
  const g = mergeGeometries(parts.map((p) => (p.index ? p.toNonIndexed() : p)));
  g.computeVertexNormals();
  return g;
}

/** Water pickup: a glass canister with a glowing core. */
export function waterGroup(glass: THREE.Material, core: THREE.Material, metal: THREE.Material) {
  const g = new THREE.Group();
  g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 1.1, 20), glass));
  g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.9, 16), core));
  for (const y of [-0.6, 0.6]) {
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.48, 0.48, 0.14, 20), metal);
    cap.position.y = y;
    g.add(cap);
  }
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.95, 0.05, 8, 40), core);
  ring.rotation.x = Math.PI / 2;
  g.add(ring);
  return g;
}
