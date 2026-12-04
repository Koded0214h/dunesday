import * as THREE from 'three';

/**
 * Split one big static mesh (the terrain, the merged rock scenery) into square tiles.
 * A single mesh that spans the map is always drawn in full, by the camera and again by the shadow
 * pass, even though the shadow only covers ~100 m around the action and the camera sees maybe a
 * third of the world. As tiles, everything outside the view (or outside the shadow) is skipped.
 * Same triangles, same material, same look.
 */
const PLAY = 560; // metres from the centre: the race happens inside this
const MIN_TILE = 900; // triangles: fewer than this isn't worth its own draw call

export function chunkMesh(mesh: THREE.Mesh, cell: number): THREE.Group {
  const src = mesh.geometry;
  const index = src.index;
  const pos = src.attributes.position as THREE.BufferAttribute;
  const tris = index ? index.count / 3 : pos.count / 3;
  const vert = (t: number, k: number) => (index ? index.getX(t * 3 + k) : t * 3 + k);

  // bucket triangles by the tile their centre falls in: fine tiles over the play area, big ones out on
  // the horizon, and tiles too small to be worth a draw call folded into a bigger one
  const key = (x: number, z: number, size: number, lvl: number) => ((Math.floor(x / size) + 2048) * 4096 + (Math.floor(z / size) + 2048)) * 4 + lvl;
  const cxs = new Float32Array(tris), czs = new Float32Array(tris);
  let buckets = new Map<number, number[]>();
  const put = (m: Map<number, number[]>, k: number, t: number) => { let l = m.get(k); if (!l) m.set(k, (l = [])); l.push(t); };
  for (let t = 0; t < tris; t++) {
    const a = vert(t, 0), b = vert(t, 1), c = vert(t, 2);
    const cx = (cxs[t] = (pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3);
    const cz = (czs[t] = (pos.getZ(a) + pos.getZ(b) + pos.getZ(c)) / 3);
    put(buckets, Math.abs(cx) < PLAY && Math.abs(cz) < PLAY ? key(cx, cz, cell, 0) : key(cx, cz, 2400, 2), t);
  }
  const merged = new Map<number, number[]>();
  for (const [k, list] of buckets) {
    if (list.length >= MIN_TILE || k % 4 === 2) { merged.set(k, list); continue; }
    for (const t of list) put(merged, key(cxs[t], czs[t], cell * 4, 1), t);
  }
  buckets = merged;

  const group = new THREE.Group();
  group.name = mesh.name;
  group.position.copy(mesh.position);
  group.quaternion.copy(mesh.quaternion);
  group.scale.copy(mesh.scale);
  const stamp = new Int32Array(pos.count).fill(-1);
  const remap = new Int32Array(pos.count);
  const names = Object.keys(src.attributes);
  let tile = 0;
  for (const list of buckets.values()) {
    // gather this tile's vertices (each once) and rebuild the index
    const order: number[] = [];
    const idx = new Uint32Array(list.length * 3);
    let w = 0;
    for (const t of list) {
      for (let k = 0; k < 3; k++) {
        const v = vert(t, k);
        if (stamp[v] !== tile) { stamp[v] = tile; remap[v] = order.length; order.push(v); }
        idx[w++] = remap[v];
      }
    }
    const g = new THREE.BufferGeometry();
    for (const name of names) {
      const at = src.attributes[name] as THREE.BufferAttribute;
      const n = at.itemSize;
      const Arr = at.array.constructor as { new (len: number): THREE.TypedArray };
      const out = new Arr(order.length * n);
      const from = at.array;
      for (let i = 0; i < order.length; i++) {
        const o = order[i] * n;
        for (let j = 0; j < n; j++) out[i * n + j] = from[o + j];
      }
      g.setAttribute(name, new THREE.BufferAttribute(out, n, at.normalized));
    }
    g.setIndex(new THREE.BufferAttribute(order.length < 65536 ? new Uint16Array(idx) : idx, 1));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, mesh.material);
    m.castShadow = mesh.castShadow;
    m.receiveShadow = mesh.receiveShadow;
    m.renderOrder = mesh.renderOrder;
    m.frustumCulled = true;
    m.matrixAutoUpdate = false; // static: never moves
    m.updateMatrix();
    group.add(m);
    tile++;
  }
  group.updateMatrixWorld(true);
  src.dispose();
  return group;
}

/** Swap every big static mesh directly under `scene` for its tiled version. */
export function chunkStatic(scene: THREE.Scene, opts: { cell: number; minTris: number; minRadius: number }) {
  const swaps: [THREE.Mesh, THREE.Group][] = [];
  for (const o of scene.children) {
    const m = o as THREE.Mesh;
    if (!m.isMesh || (m as unknown as THREE.InstancedMesh).isInstancedMesh || (m as unknown as THREE.SkinnedMesh).isSkinnedMesh) continue;
    if (Array.isArray(m.material) || m.geometry.groups.length > 1 || m.geometry.morphAttributes.position) continue;
    const geo = m.geometry;
    // anything that moves or rewrites its geometry (tyre tracks, worms) stays as it is
    if (!m.frustumCulled || m.userData.noChunk || Object.values(geo.attributes).some((a) => (a as THREE.BufferAttribute).usage === THREE.DynamicDrawUsage)) continue;
    const tris = (geo.index ? geo.index.count : geo.attributes.position.count) / 3;
    if (tris < opts.minTris) continue;
    if (!geo.boundingSphere) geo.computeBoundingSphere();
    if (geo.boundingSphere!.radius < opts.minRadius) continue;
    swaps.push([m, chunkMesh(m, opts.cell)]);
  }
  for (const [m, g] of swaps) { scene.remove(m); scene.add(g); }
  return swaps.length;
}
