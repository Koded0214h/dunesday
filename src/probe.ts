import * as THREE from 'three';
import type { Game } from './game/game';

/**
 * Debug: ?demo&probe — simulate a race and measure how far any car's wheels/nose/tail
 * end up below the terrain surface. Writes a JSON report into <pre id="probe">.
 */
export function runProbe(game: Game, SECONDS = 70) {
  const pts = [
    ['FL wheel', -1.25, 0.0, 1.45], ['FR wheel', 1.25, 0.0, 1.45],
    ['RL wheel', -1.3, 0.0, -1.35], ['RR wheel', 1.3, 0.0, -1.35],
    ['nose', 0, 0.55, 2.6], ['tail', 0, 0.75, -2.0], ['belly', 0, 0.5, 0],
  ] as const;
  const worst: Record<string, number> = {};
  let samples = 0, bad = 0;
  const v = new THREE.Vector3();
  const STEP = 1 / 60;
  const offroad = new URLSearchParams(location.search).get('probe') === 'offroad';
  if (offroad) {
    // ignore the track: full throttle, wander through the dunes, random boosts and drifts
    game.autopilot = false;
    let steer = 0, timer = 0;
    (game.input as any).read = () => {
      timer -= STEP;
      if (timer <= 0) { steer = Math.random() * 2 - 1; timer = 0.5 + Math.random() * 2; }
      return { steer, throttle: 1, brake: 0, drift: Math.random() < 0.2, boost: Math.random() < 0.3, auto: false };
    };
  }
  let offTrack = 0;
  if (game.phase !== 'race' && game.phase !== 'countdown') { game.action('start'); game.action('start'); }
  for (let t = 0; t < SECONDS; t += STEP) {
    if (game.world.surfaceAt(game.player.pos.x, game.player.pos.z) === 'sand') offTrack++;
    (game as any).update(STEP);
    for (const car of game.cars) {
      car.model.root.updateMatrixWorld(true);
      let any = false;
      for (const [name, x, y, z] of pts) {
        v.set(x, y, z).applyMatrix4(car.model.root.matrixWorld);
        const depth = game.world.height(v.x, v.z) - v.y; // >0 means below the sand
        worst[name] = Math.max(worst[name] ?? 0, depth);
        if (depth > 0.25) any = true;
      }
      samples++;
      if (any) bad++;
    }
  }
  const out = {
    simulatedSeconds: SECONDS,
    carFrames: samples,
    framesWithPartOver25cmUnderSand: bad,
    pct: +(100 * bad / samples).toFixed(2),
    worstDepthMetres: Object.fromEntries(Object.entries(worst).map(([k, d]) => [k, +d.toFixed(2)])),
    laps: game.cars.map((c) => c.lap),
    playerSecondsOnOpenSand: +(offTrack * STEP).toFixed(1),
  };
  const pre = document.createElement('pre');
  pre.id = 'probe';
  pre.textContent = JSON.stringify(out);
  document.body.appendChild(pre);
}
