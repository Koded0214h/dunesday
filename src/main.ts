import { MAP } from './game/maps';
import { rankOf } from './shared/ranks';
import QRCode from 'qrcode';
import { buzz } from './haptics';
import * as THREE from 'three';
import { Game, MAX_LOCAL, type LocalPlayer } from './game/game';
import { HEROES } from './game/heroes';
import { Session, lanHosts } from './net';
import { Account } from './account';
import { registerSW, install, installHelp, installOffered, onInstallChange, isStandalone, toggleFullscreen, enterFullscreen, canFullscreen } from './pwa';

// Collect runtime errors in the page (handy for headless debugging: ?debug)
if (import.meta.env.DEV && new URLSearchParams(location.search).has('debug')) {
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

// ---- Installable app (PWA) + full screen ----------------------------------------------
registerSW();
document.body.classList.toggle('standalone', isStandalone());
const syncFs = () => document.body.classList.toggle('fullscreen', !!document.fullscreenElement);
document.addEventListener('fullscreenchange', syncFs);
for (const b of hud.fullscreenButtons) {
  b.classList.toggle('hidden', !canFullscreen() && !isStandalone());
  b.addEventListener('click', () => void toggleFullscreen());
}
addEventListener('keydown', (e) => {
  if (e.code === 'KeyF' && !e.repeat && !(e.target as HTMLElement | null)?.closest('input, textarea')) void toggleFullscreen();
});
const installBtn = hud.installButton;
const syncInstall = () => installBtn.classList.toggle('hidden', !installOffered());
onInstallChange(syncInstall);
syncInstall();
installBtn.addEventListener('click', async () => {
  const r = await install();
  if (r === 'installed') { hud.toast('Installed: open Dunesday from your home screen', 'good'); return; }
  if (r === 'dismissed') return;
  hud.info('Install Dunesday', installHelp[r]);
});
// Every phone goes full screen (and landscape) on its first tap: joined phones never see START, so don't wait for it.
if (game.isTouch) {
  addEventListener('pointerup', (e) => {
    if ((e.target as HTMLElement | null)?.closest('input, textarea, .modal, .install')) return; // don't fight the keyboard
    if (!document.fullscreenElement) void enterFullscreen(true);
  });
}

// ---- Account -----------------------------------------------------------------
const account = new Account(hud.accountMount);
account.toast = (text, kind) => hud.toast(text, kind);
account.onChange = (me) => {
  if (me.user) game.setName(me.user.username);
  game.setUnlocks(me.unlocks, !!me.user);
};
account.onUnlocked = (heroId) => game.heroBought(heroId);
game.onBuyHero = (i) => account.unlockHero(HEROES[i].id);
game.onRaceEnd = (r) => {
  account.recordMatch({ ...r, ranked: r.ranked ? { room: r.room, opponent: '' } : undefined });
  if (r.ranked) void showRankedOutcome();
};

// ---- Ranked 1v1 ---------------------------------------------------------------
// Like a console shooter's ranked: a lobby of your own (rank, driver, phone controller) → START searches →
// the server pairs two players by rating → versus screen, both ACCEPT → 10 s to change driver → race.
// After the race: SEARCH AGAIN, or BACK TO LOBBY.
let queued = false; // asked for a ranked lobby, waiting for the server
let myRanked: { rating: number; played: number; wins: number } | null = null;
let rkGoAt = 0; // local ms: when the driver pick ends and the race starts
let rkAccepted = false;
let rkBefore: number | null = null; // rating before the race (to show the change after it)
const PICK_MS = 10000;
async function loadRankedStats() {
  const r = await account.rankedStats();
  if (r) myRanked = { rating: r.rating, played: r.played, wins: r.wins };
  refreshLobby();
  return r;
}
function joinRanked() {
  if (!account.signedIn) {
    account.openAuth('login', 'Ranked 1v1 needs an account: wins and ratings are saved to it and shown on the leaderboard.', joinRanked);
    return;
  }
  queued = true;
  session.queue();
  void loadRankedStats();
  refreshLobby();
}
function leaveRanked() {
  queued = false;
  rkGoAt = 0;
  if (game.phase === 'results') game.backToLobby();
  session.switchRoom('');
  hud.setVersus(null);
  refreshLobby();
}
hud.onRankedButtons(joinRanked);
hud.onRankedUi({
  start: () => { game.sfx.unlock(); session.rankedCmd('search'); },
  back: () => { if (session.rk?.stage === 'search') session.rankedCmd('cancel'); else leaveRanked(); },
  accept: () => { rkAccepted = true; game.sfx.boost(); session.rankedCmd('accept'); tickRanked(); },
  decline: () => session.rankedCmd('decline'),
  driver: () => game.openSelect(),
  bot: () => {
    // no one around: leave the queue and race one HARD bot, 1v1, for nothing but pride
    game.sfx.unlock();
    leaveRanked();
    game.practiceBot = true;
    game.startRace();
    hud.toast('PRACTICE VS A HARD BOT · UNRATED', 'info');
  },
});
// results in ranked: SEARCH AGAIN / BACK TO LOBBY (each player decides for themselves)
hud.againButton.addEventListener('click', (e) => {
  if (!game.ranked) return;
  e.stopImmediatePropagation();
  game.backToLobby();
  session.rankedCmd('search');
}, { capture: true });
hud.leaveRankedButton.addEventListener('click', () => { game.backToLobby(); session.rankedCmd('lobby'); void loadRankedStats(); });
session.on('rk', (st) => {
  if (st.stage === 'found') { rkAccepted = st.accepted.includes(session.id); if (!rkAccepted) game.sfx.boost(); }
  if (st.stage === 'ready' && !rkGoAt) rkGoAt = Date.now() + PICK_MS;
  if (st.stage !== 'ready') rkGoAt = 0;
  if (st.why === 'opponent-declined') hud.toast('Opponent didn\'t accept — back to searching', 'info');
  else if (st.why === 'declined') hud.toast('Match declined — you\'re back in the ranked lobby', 'info');
  else if (st.why === 'opponent-left' && game.phase !== 'race') hud.toast('Your opponent left', 'info');
  if (st.stage === 'idle') void loadRankedStats();
  tickRanked();
  refreshLobby();
});
/** Timers and the versus screen (called often while ranked; cheap). */
function tickRanked() {
  const st = game.ranked ? session.rk : null;
  const inMenu = game.phase === 'lobby';
  if (!st || !inMenu || (st.stage !== 'found' && st.stage !== 'ready') || game.selecting) { hud.setVersus(null); }
  else {
    const players = game.lobbyPlayers();
    const heroOf = (mine: boolean) => players.find((p) => p.mine === mine)?.hero;
    const meP = st.players.find((p) => p.id === session.id), oppP = st.players.find((p) => p.id !== session.id);
    const found = st.stage === 'found';
    const now = session.now() ?? Date.now();
    const secs = found ? (st.until - now) / 1000 : (rkGoAt - Date.now()) / 1000;
    const status = (id: number | undefined) => found ? (id !== undefined && st.accepted.includes(id) ? 'ACCEPTED' : 'DECIDING…') : 'READY';
    hud.setVersus({
      title: found ? 'MATCH FOUND' : 'GET READY',
      note: found ? (rkAccepted ? 'Waiting for your opponent to accept…' : 'Accept to race — decline and you go back to the lobby')
        : 'Change your driver now — the race starts when the timer runs out',
      secs, total: found ? 12 : PICK_MS / 1000,
      me: { name: meP?.name ?? game.localName(), rating: meP?.rating ?? myRanked?.rating ?? 1000, hero: heroOf(true), status: status(meP?.id) },
      opp: oppP ? { name: oppP.name, rating: oppP.rating, hero: found ? undefined : heroOf(false), status: status(oppP.id) } : null,
      accept: found && !rkAccepted, decline: found && !rkAccepted, driver: !found,
    });
  }
  // the pick is over: lock the driver, the host starts the race
  if (st?.stage === 'ready' && rkGoAt && Date.now() >= rkGoAt && game.phase === 'lobby') {
    rkGoAt = 0;
    if (game.selecting) game.closeSelect(true);
    rkBefore = myRanked?.rating ?? null;
    game.startRankedRace();
  }
  if (st?.stage === 'search') refreshLobby(); // the search timer
}
setInterval(tickRanked, 250);
/** After a ranked race: show the rating change once the server has both screens' results. */
async function showRankedOutcome() {
  hud.setRankedOutcome('Checking the result…');
  const before = rkBefore;
  for (const wait of [1500, 3000, 6000]) {
    await new Promise((r) => setTimeout(r, wait));
    const r = await account.rankedStats();
    if (!r || before === null) break;
    if (r.rating !== before) {
      const d = r.rating - before, was = rankOf(before).rank, now = rankOf(r.rating).rank;
      myRanked = { rating: r.rating, played: r.played, wins: r.wins };
      hud.setRankedOutcome(`${d > 0 ? '+' : ''}${d} RATING · ${r.rating} · ${now.name}${now !== was ? (d > 0 ? ' — RANK UP!' : ' — rank down') : ''}`, now !== was && d > 0);
      return;
    }
  }
  hud.setRankedOutcome('Result not counted (it didn\'t match on both screens)');
}
hud.onEndNow(() => game.endRaceNow());
hud.onBotsButton(() => { if (game.isLeader) { game.cycleBots(); refreshLobby(); } });

let hosts: string[] = [];
let hostIdx = 0;

// How phones that scan the code play:
//  pad    — controllers for this screen: split screen, up to 8 players here
//  screen — each phone is its own screen (camera, HUD, minimap): online multiplayer
type PhoneMode = 'pad' | 'screen';
let phoneMode: PhoneMode = localStorage.getItem('dunesday-phones') === 'pad' ? 'pad' : 'screen';
const padsHere = () => (session.open ? Math.min(MAX_LOCAL, session.padsOf(session.id).length) : 0);
const syncPhoneMode = () => hud.setPhoneMode(phoneMode, padsHere());
hud.onPhoneMode((m) => {
  phoneMode = m;
  try { localStorage.setItem('dunesday-phones', m); } catch { /* private mode */ }
  syncPhoneMode();
  refreshPairing();
});
syncPhoneMode();

async function refreshPairing() {
  if (!session.open) return;
  if (!hosts.length) hosts = await lanHosts();
  const host = hosts[hostIdx % hosts.length];
  const url = phoneMode === 'pad'
    ? `${location.protocol}//${host}/controller.html?room=${session.room}&d=${session.id}` // attaches to this screen
    : `${location.protocol}//${host}/?join=${session.room}`;
  const qr = await QRCode.toDataURL(url, { margin: 1, width: 300, color: { dark: '#1d130c', light: '#ffffff' } });
  hud.setPairing(session.room, url, qr, hosts.length > 1);
  // ranked: a phone may steer this screen's one car (not on a phone/tablet — that IS the controller)
  if (game.ranked && !game.isTouch) {
    const padUrl = `${location.protocol}//${host}/controller.html?room=${session.room}&d=${session.id}`;
    hud.setRankedPad(padUrl === url ? qr : await QRCode.toDataURL(padUrl, { margin: 1, width: 300, color: { dark: '#1d130c', light: '#ffffff' } }), session.padsOf(session.id).some((p) => p.online));
  } else hud.setRankedPad(null, false);
  // results screen: always the "join this session" link (the lobby's may be the phone-controller one)
  const joinUrl = `${location.protocol}//${host}/?join=${session.room}`;
  hud.setResultsJoin(session.room, joinUrl, joinUrl === url ? qr : await QRCode.toDataURL(joinUrl, { margin: 1, width: 300, color: { dark: '#1d130c', light: '#ffffff' } }));
}

function refreshLobby() {
  const players = game.lobbyPlayers();
  hud.setLobby(players, game.isLeader, session.open);
  hud.setBots(game.botsShown, game.isLeader);
  const ranked = game.ranked || queued;
  if (ranked) {
    const st = game.ranked ? session.rk : null;
    const searchS = st?.stage === 'search' ? ((session.now() ?? Date.now()) - st.since) / 1000 : 0;
    hud.setRanked({ on: true, stage: st?.stage === 'search' ? 'search' : 'idle', rating: myRanked?.rating, played: myRanked?.played, wins: myRanked?.wins, searchS });
  } else hud.setRanked({ on: false });
  hud.setRankedResults(game.ranked);
  syncPhoneMode();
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
    queued = false;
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
    if (game.ranked) void refreshPairing(); // ranked card: "phone connected" when one attaches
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
            session.send({ t: 'wait', full: game.phase === 'lobby' || game.phase === 'results' }, from); // full: all 8 seats taken
          }
        }
      }
      else if (m.t === 'act') { game.sfx.unlock(); game.input.fire(m.a, { type: 'pad', id: from }); }
      else if (m.t === 'hello') sendTrack(from);
      return;
    }
    game.onSessionMessage(from, m);
  })
  .on('status', (s, detail, code) => {
    if (s === 'error' && code === 'noroom') {
      // a mistyped or finished game: say so, and carry on in a game of our own
      if (joinCode) history.replaceState(null, '', location.pathname);
      hud.toast(`${detail ?? 'No game with that code'} — check the code with the host`, 'bad');
      // back to the game we were in (same device token → same seat, phones still attached), else a new one
      const back = session.prevRoom;
      session.prevRoom = '';
      if (back) session.rejoin(back);
      else session.switchRoom('');
      return;
    }
    if (s === 'error' && code === 'signin') {
      queued = false;
      account.openAuth('login', 'Sign in to play ranked 1v1.', joinRanked);
      session.switchRoom('');
      return;
    }
    if (s === 'error' && code === 'replaced') {
      hud.info('Open somewhere else', 'Dunesday was opened again on this device (another tab or window), so this copy stopped. Close it, or reload to play here instead.');
      return;
    }
    if (s === 'error' && detail) hud.toast(detail, 'bad');
    refreshLobby();
  });
session.connect();

// lobby controls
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
  const W = MAP.words;
  const words = { honour: W.honour, thumper: W.thumper, lamp: MAP.creature === 'leviathan' ? 'SKY' : 'WORM', riding: 'RIDING · BRAKE TO JUMP OFF' };
  session.send({ t: 'track', pts, rocks: game.world.rockZones.map((r) => [Math.round(r.x), Math.round(r.z), r.r]), words }, padId);
}

game.onHaptic = (lp: LocalPlayer, ms, power) => {
  if (lp.source.type === 'pad') { session.send({ t: 'hap', ms }, lp.source.id); return; }
  if (game.isTouch) buzz(ms, power); // this phone is the screen
  game.input.rumblePattern(ms, power); // a gamepad plugged into this screen
};
game.onToast = (lp, text, kind) => { if (lp.source.type === 'pad') session.send({ t: 'toast', text, kind }, lp.source.id); };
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
      kmh: Math.round(s.speed * 3.6), sp: Math.round(s.spice), he: Math.round(s.heat),
      dg: +s.danger.toFixed(2), bo: s.boosting ? 1 : 0, leader: leader ? 1 : 0,
      name: lp.name, color: lp.car?.style.primary ?? '#ff8a1e',
      cars: mm.cars.map((c) => [Math.round(c.x), Math.round(c.z), c.color, c.mine ? 1 : 0]),
      w: mm.worm ? [Math.round(mm.worm.x), Math.round(mm.worm.z)] : 0,
      ...game.padExtras(lp),
    }, lp.source.id);
  }
}, 100);

// ---- Main loop -------------------------------------------------------------
let last = -1;
game.renderer.setAnimationLoop((now) => {
  // the first frame's timestamp can predate `last` (slow start-up): never feed the game a negative step
  const dt = last < 0 ? 0 : Math.max(0, (now - last) / 1000);
  last = now;
  game.frame(dt);
});

// ---- Debug (development builds only: a production build has no autopilot, fast-forward or console handle) ----
if (!import.meta.env.DEV) { /* nothing */ } else if (params.has('probe')) {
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

// Expose for debugging in the console — dev server only. Production never puts the game on `window`.
if (import.meta.env.DEV) Object.assign(window as object, { game, THREE });
