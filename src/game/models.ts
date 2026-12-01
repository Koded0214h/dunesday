import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** Spice pickup: a cluster of glowing crystals. */
export function spiceGeometry() {
  const parts: THREE.BufferGeometry[] = [];
  const spec = [[0, 0, 0, 1.0, 0], [0.32, -0.15, 0.1, 0.62, 0.5], [-0.28, -0.2, -0.12, 0.55, -0.6], [0.05, -0.22, -0.32, 0.45, 2.2]];
  for (const [x, y, z, s, r] of spec) {
    const g = new THREE.OctahedronGeometry(0.42, 0);
    g.scale(0.7 * s, 1.5 * s, 0.7 * s);
    g.rotateZ(r * 0.45);
    g.rotateY(r);
    g.translate(x, y, z);
    parts.push(g);
  }
  const g = mergeGeometries(parts);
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
