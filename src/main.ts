import QRCode from 'qrcode';
import { Game, type LocalPlayer } from './game/game';
import { Session, lanHosts } from './net';

// Collect runtime errors in the page (handy for headless debugging: ?debug)
if (new URLSearchParams(location.search).has('debug')) {
  const pre = document.createElement('pre');
  pre.id = 'errors';
  pre.style.display = 'none';
  document.body.appendChild(pre);
  const add = (s: string) => { pre.textContent += s + '\n'; };
  addEventListener('error', (e) => add(`ERR ${e.message} @ ${e.filename}:${e.lineno}`));
  addEventListener('unhandledrejection', (e) => add(`REJ ${e.reason?.stack ?? e.reason}`));
  const st = document.createElement('pre');
  st.id = 'state';
  st.style.display = 'none';
  document.body.appendChild(st);
  setInterval(() => {
    const g = (window as any).game as Game | undefined;
    if (!g) return;
    st.textContent = JSON.stringify({
      room: g.session?.room, me: g.myId, leader: g.isLeader, phase: g.phase, t: +g.raceTime.toFixed(1),
      locals: g.locals.map((l) => l.name),
      cars: g.cars.map((c) => [c.id, c.local ? 'L' : 'R', Math.round(c.pos.x), Math.round(c.pos.z), c.lap, c.net ? Math.round(performance.now() - c.net.at) : -1]),
    });
  }, 250);
}
const canvas = document.getElementById('game') as HTMLCanvasElement;
const ui = document.getElementById('ui') as HTMLElement;
const params = new URLSearchParams(location.search);
const game = new Game(canvas, ui);
const hud = game.hud;

// ---- Session -----------------------------------------------------------------
// Every screen (laptop, TV, or a phone playing on its own) is a "display" in a session.
// Phones can also join as pure controllers ("pads") attached to a display.
const joinCode = (params.get('join') || '').toUpperCase();
const session = new Session('display', {
  room: joinCode || undefined,
  storageKey: 'dunesday-display',
  name: game.localName(),
});
game.session = session;

let hosts: string[] = [];
let hostIdx = 0;
let qrMode: 'pad' | 'play' = 'pad';

async function refreshPairing() {
  if (!session.open) return;
  if (!hosts.length) hosts = await lanHosts();
  const host = hosts[hostIdx % hosts.length];
  const url = qrMode === 'pad'
    ? `${location.protocol}//${host}/controller.html?room=${session.room}&d=${session.id}`
    : `${location.protocol}//${host}/?join=${session.room}`;
  const qr = await QRCode.toDataURL(url, { margin: 1, width: 300, color: { dark: '#1d130c', light: '#ffffff' } });
  hud.setPairing(session.room, url, qr, hosts.length > 1);
}

function refreshLobby() {
  hud.setLobby(game.lobbyPlayers(), game.isLeader, session.open);
}
game.onLobbyChange = refreshLobby;

const knownPads = new Set<number>();
const waitNotice = new Map<number, number>();
game.onPadBound = (lp, padId) => {
  sendTrack(padId);
  session.send({ t: 'phase', phase: game.phase }, padId);
  hud.toast(`${lp.name}: controller reconnected`, 'info');
};
session
  .on('welcome', () => {
    if (joinCode) history.replaceState(null, '', location.pathname); // don't re-join on reload
    refreshPairing();
    game.onSessionMembers();
    refreshLobby();
  })
  .on('members', (list) => {
    // greet newly attached phone controllers with the track layout
    for (const m of list) {
      if (m.kind === 'pad' && m.parent === session.id && m.online && !knownPads.has(m.id)) {
        knownPads.add(m.id);
        sendTrack(m.id);
      }
      if (m.kind === 'pad' && !m.online) { knownPads.delete(m.id); game.input.dropPad(m.id); }
    }
    game.onSessionMembers();
    refreshLobby();
  })
  .on('msg', (from, m) => {
    const sender = session.members.find((x) => x.id === from);
    if (sender?.kind === 'pad') {
      if (m.t === 'in') {
        game.input.setPad(from, m);
        // input from a phone that has no car (e.g. it reconnected mid-race): try to hand it one
        if (!game.locals.some((l) => l.source.type === 'pad' && l.source.id === from)) {
          const waiting = game.rebindPads();
          if (waiting.includes(from) && Date.now() - (waitNotice.get(from) ?? 0) > 5000) {
            waitNotice.set(from, Date.now());
            session.send({ t: 'wait' }, from);
          }
        }
      }
      else if (m.t === 'act') { game.sfx.unlock(); game.input.fire(m.a, { type: 'pad', id: from }); }
      else if (m.t === 'hello') sendTrack(from);
      return;
    }
    game.onSessionMessage(from, m);
  })
  .on('status', (s, detail) => {
    if (s === 'error' && detail) hud.toast(detail, 'bad');
    refreshLobby();
  });
session.connect();

// lobby controls
hud.tabs.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button');
  if (!b) return;
  qrMode = b.dataset.q === 'play' ? 'play' : 'pad';
  hud.tabs.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
  refreshPairing();
});
hud.ipNextButton.addEventListener('click', () => { hostIdx++; refreshPairing(); });
hud.joinButton.addEventListener('click', () => {
  const code = hud.joinInput.value.trim().toUpperCase();
  if (!/^[A-Z]{4}$/.test(code)) { hud.toast('Enter the 4-letter session code', 'bad'); return; }
  if (code === session.room) return;
  session.switchRoom(code);
});
hud.joinInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') hud.joinButton.click(); });

// ---- Phone controllers ------------------------------------------------------
function sendTrack(padId: number) {
  const t = game.world.track;
  const pts: number[][] = [];
  for (let i = 0; i < t.N; i += 6) pts.push([Math.round(t.pts[i].x), Math.round(t.pts[i].z)]);
  session.send({ t: 'track', pts, rocks: game.world.rockZones.map((r) => [Math.round(r.x), Math.round(r.z), r.r]) }, padId);
}

game.onHaptic = (lp: LocalPlayer, ms) => {
  if (lp.source.type === 'pad') session.send({ t: 'hap', ms }, lp.source.id);
  else if (game.isTouch) navigator.vibrate?.(ms);
};
game.onPhase = (phase) => {
  for (const lp of game.locals) if (lp.source.type === 'pad') session.send({ t: 'phase', phase }, lp.source.id);
  refreshLobby();
};

// Stream each phone its own dashboard + minimap (10 Hz)
setInterval(() => {
  if (!session.open) return;
  const leader = game.isLeader;
  for (const lp of game.locals) {
    if (lp.source.type !== 'pad') continue;
    const s = game.playerState(lp);
    const mm = game.minimapData(lp);
    session.send({
      t: 'st', phase: game.phase, pos: s.pos, tot: s.total, lap: s.lap, laps: s.laps,
      kmh: Math.round(s.speed * 3.6), sp: Math.round(s.spice), wa: Math.round(s.water), he: Math.round(s.heat),
      dg: +s.danger.toFixed(2), bo: s.boosting ? 1 : 0, leader: leader ? 1 : 0,
      name: lp.name, color: lp.car?.style.primary ?? '#ff8a1e',
      cars: mm.cars.map((c) => [Math.round(c.x), Math.round(c.z), c.color, c.mine ? 1 : 0]),
      w: mm.worm ? [Math.round(mm.worm.x), Math.round(mm.worm.z)] : 0,
    }, lp.source.id);
  }
}, 100);

// ---- Main loop -------------------------------------------------------------
let last = performance.now();
game.renderer.setAnimationLoop((now) => {
  const dt = (now - last) / 1000;
  last = now;
  game.frame(dt);
});

// ---- Debug -----------------------------------------------------------------
if (params.has('probe')) {
  game.autopilot = true;
  setTimeout(async () => {
    game.startRace();
    (await import('./probe')).runProbe(game);
  }, 300);
} else if (params.has('demo')) {
  game.autopilot = true;
  setTimeout(() => {
    if (params.has('follow')) return; // just ride along in someone else's session
    game.startRace();
    const ff = Number(params.get('ff') || 0);
    if (ff) game.fastForward(ff);
    const worm = Number(params.get('worm') || 0);
    if (worm) { game.player.heat = 100; game.worm.cooldown = 0; game.fastForward(worm); }
  }, Number(params.get('delay') || 800));
}

(window as unknown as { game: Game }).game = game;
