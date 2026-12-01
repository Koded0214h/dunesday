import QRCode from 'qrcode';
import * as THREE from 'three';
import { Game } from './game/game';
import { HostLink, controllerUrl } from './net';

const canvas = document.getElementById('game') as HTMLCanvasElement;
const ui = document.getElementById('ui') as HTMLElement;
const game = new Game(canvas, ui);

// ---- Phone controller pairing ----------------------------------------------
const link = new HostLink();
let primary: number | null = null; // the phone that drives the player car
let primaryAt = 0;

/**
 * Lets a phone drive the player car. The current primary keeps control while it is
 * connected and sending; otherwise the phone that is actually sending takes over. This
 * stops a dropped connection (whose leave event we missed) from locking out the real phone.
 */
function claim(id: number) {
  const now = performance.now();
  if (primary === null || primary === id || !link.controllers.has(primary) || now - primaryAt > 1000) {
    primary = id;
    primaryAt = now;
    return true;
  }
  return false;
}

link
  .on('room', async (code) => {
    const url = await controllerUrl(code);
    const qr = await QRCode.toDataURL(url, { margin: 1, width: 300, color: { dark: '#1d130c', light: '#ffffff' } });
    game.hud.setPairing(code, url, qr);
  })
  .on('join', (id) => {
    if (primary === null) primary = id;
    game.hud.setPairStatus('📱 Phone connected — press START on it', true);
    link.send({ t: 'hello', phase: game.phase });
  })
  .on('leave', (id) => {
    if (id === primary) {
      primary = link.controllers.size ? [...link.controllers][0] : null;
      if (primary === null) {
        game.hud.setPairStatus('Phone disconnected — scan again to reconnect', false);
        game.input.remote = null;
      }
    }
  })
  .on('input', (id, inp) => { if (claim(id)) game.input.setRemote(inp); })
  .on('action', (id, a) => { if (claim(id)) { game.sfx.unlock(); game.input.fire(a); } })
  .on('status', (s) => { if (s === 'closed') game.hud.setPairStatus('Reconnecting to relay…', false); });
link.connect();

game.onHaptic = (ms) => link.send({ t: 'hap', ms });
game.onPhase = (phase) => link.send({ t: 'phase', phase });

// Stream a little state to the phone so it can show meters (10 Hz)
setInterval(() => {
  if (!link.controllers.size) return;
  const p = game.player;
  const h = game.lastHudState;
  link.send({
    t: 'st', phase: game.phase, pos: h.pos, tot: h.total, lap: h.lap, laps: h.laps,
    sp: Math.round(p.spice), wa: Math.round(Math.max(0, p.water)), he: Math.round(p.heat), dg: +game.dangerLevel.toFixed(2),
  });
}, 100);

// ---- Main loop -------------------------------------------------------------
let last = performance.now();
game.renderer.setAnimationLoop((now) => {
  const dt = (now - last) / 1000;
  last = now;
  game.frame(dt);
});

if (new URLSearchParams(location.search).has('probe')) {
  game.autopilot = true;
  setTimeout(async () => {
    game.action('start');
    (await import('./probe')).runProbe(game);
  }, 300);
} else if (new URLSearchParams(location.search).has('demo')) {
  game.autopilot = true;
  setTimeout(() => {
    game.action('start'); // title → driver select
    game.action('start'); // select → race
    const ff = Number(new URLSearchParams(location.search).get('ff') || 0);
    if (ff) game.fastForward(ff);
    const worm = Number(new URLSearchParams(location.search).get('worm') || 0);
    if (worm) { game.player.heat = 100; game.worm.cooldown = 0; game.fastForward(worm); }
  }, 500);
}

// Expose for debugging in the console
Object.assign(window as object, { game, THREE });
