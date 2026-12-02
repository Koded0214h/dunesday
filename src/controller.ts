/**
 * Phone controller: a cockpit with a steering wheel, pedals, NOS button and handbrake,
 * plus a dashboard (speedo, position, gauges, minimap) streamed from the game screen.
 *
 * Steering modes: tilt the phone · ◀ ▶ buttons · drag the wheel with your thumb.
 */
import { Session } from './net';
import { buzz } from './haptics';
import { TiltSteer } from './tilt';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);

type Mode = 'tilt' | 'buttons' | 'stick';
const MODES: Mode[] = ['tilt', 'buttons', 'stick'];
const saved = localStorage.getItem('dunesday-mode') as Mode;
let mode: Mode = MODES.includes(saved) ? saved : 'tilt';
let autoGas = localStorage.getItem('dunesday-autogas') !== '0';

const codeInput = $<HTMLInputElement>('code');
const nameInput = $<HTMLInputElement>('name');
codeInput.value = (params.get('room') || localStorage.getItem('dunesday-code') || '').toUpperCase();
nameInput.value = localStorage.getItem('dunesday-name') || '';
const displayId = Number(params.get('d') || 0) || undefined;

// Fullscreen helpers first, so CONNECT can always use them
const standalone = matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches || (navigator as any).standalone === true;
const canFullscreen = !!document.documentElement.requestFullscreen;
const isIOS = /iP(hone|od|ad)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
if (isIOS && !standalone) $('iosTip').classList.remove('hidden');

async function goFullscreen() {
  if (standalone) return;
  try { if (canFullscreen && !document.fullscreenElement) await document.documentElement.requestFullscreen({ navigationUI: 'hide' }); } catch { /* refused */ }
  try { await (screen.orientation as any).lock('landscape'); } catch { /* unsupported */ }
}

const tilt = new TiltSteer();
const held = { left: 0, right: 0, brake: 0, drift: 0, boost: 0, gas: 0 };
let dragSteer = 0;
let session: Session | null = null;
let sendTimer = 0;
let wheelAngle = 0; // degrees, for display
let wakeLock: { release: () => Promise<void> } | null = null;
let spice = 100;

// ---------------------------------------------------------------------------
// Join
// ---------------------------------------------------------------------------

$('connect').addEventListener('click', async () => {
  const code = codeInput.value.trim().toUpperCase();
  if (!/^[A-Z]{4}$/.test(code)) { $('err').textContent = 'Enter the 4-letter code shown on the game screen'; return; }
  const name = nameInput.value.trim().slice(0, 16) || 'Racer';
  localStorage.setItem('dunesday-code', code);
  localStorage.setItem('dunesday-name', name);
  if (mode === 'tilt' && !(await tilt.enable())) {
    setMode('buttons');
    flash('No motion sensor — switched to buttons');
  }
  await goFullscreen();
  try { wakeLock = await (navigator as any).wakeLock.request('screen'); } catch { /* optional */ }
  connect(code, name);
});

function connect(code: string, name: string) {
  $('err').textContent = '';
  session?.switchRoom(code);
  if (session) return;
  session = new Session('pad', { room: code, display: displayId, name, storageKey: 'dunesday-pad' });
  session
    .on('welcome', () => { showPad(); session!.send({ t: 'hello' }); })
    .on('status', (s, detail) => {
      if (s === 'error') { $('err').textContent = detail ?? 'Could not join'; if (!playing()) return; flash(detail ?? 'Reconnecting…'); }
      if (s === 'closed' && playing()) flash('Reconnecting…');
    })
    .on('members', () => {
      const me = session!.members.find((m) => m.id === session!.id);
      const host = session!.members.find((m) => m.id === me?.parent);
      if (me && host && !host.online) flash('Game screen reloading…');
    })
    .on('msg', (_from, m) => onMessage(m));
  session.connect();
}

const playing = () => !$('pad').classList.contains('hidden');

function showPad() {
  $('join').classList.add('hidden');
  $('pad').classList.remove('hidden');
  document.body.classList.add('playing');
  tilt.center();
  applyMode();
  clearInterval(sendTimer);
  sendTimer = window.setInterval(send, 33);
  flash('Connected');
}

function steerValue() {
  if (mode === 'tilt') return tilt.steer;
  if (mode === 'stick') return dragSteer;
  return held.right - held.left;
}

function send() {
  if (!session?.open) return;
  session.send({ t: 'in', s: +steerValue().toFixed(3), g: held.gas, b: held.brake, d: held.drift, x: held.boost, a: autoGas ? 1 : 0 });
}

function act(a: 'start' | 'reset' | 'pause' | 'attack' | 'defend' | 'thumper' | 'heroNext' | 'heroPrev') {
  session?.send({ t: 'act', a });
  navigator.vibrate?.(15);
}

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------

function hold(el: HTMLElement, key: keyof typeof held) {
  const on = (e: PointerEvent) => {
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    held[key] = 1;
    el.classList.add('on');
    navigator.vibrate?.(key === 'boost' ? 25 : 8);
    send();
  };
  const off = () => { held[key] = 0; el.classList.remove('on'); send(); };
  el.addEventListener('pointerdown', on);
  el.addEventListener('pointerup', off);
  el.addEventListener('pointercancel', off);
  el.addEventListener('lostpointercapture', off);
}
document.querySelectorAll<HTMLElement>('[data-k]').forEach((el) => hold(el, el.dataset.k as keyof typeof held));

$('start').addEventListener('click', () => act('start'));

// hero powers, the thumper, the hook and the driver picker fire on touch-down (no click delay)
function tap(el: HTMLElement, fn: () => void) {
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    el.classList.add('on');
    fn();
  });
  const off = () => el.classList.remove('on');
  el.addEventListener('pointerup', off);
  el.addEventListener('pointercancel', off);
  el.addEventListener('pointerleave', off);
}
tap($('atk'), () => act('attack'));
tap($('def'), () => act('defend'));
tap($('thump'), () => act('thumper'));
tap($('trial'), () => { act('attack'); navigator.vibrate?.(30); }); // during the trial any tap on the dash is the hook
tap($('hprev'), () => act('heroPrev'));
tap($('hnext'), () => act('heroNext'));
$('reset').addEventListener('click', () => act('reset'));
$('cal').addEventListener('click', () => { tilt.center(); flash('Centered'); });
$('inv').addEventListener('click', () => { tilt.setInvert(!tilt.invert); $('inv').classList.toggle('on', tilt.invert); });
$('inv').classList.toggle('on', tilt.invert);
$('auto').addEventListener('click', () => {
  autoGas = !autoGas;
  localStorage.setItem('dunesday-autogas', autoGas ? '1' : '0');
  applyMode();
  flash(autoGas ? 'Auto gas ON' : 'Hold GAS to drive');
});
$('mode').addEventListener('click', async () => {
  const next = MODES[(MODES.indexOf(mode) + 1) % MODES.length];
  if (next === 'tilt' && !tilt.active && !(await tilt.enable())) { setMode('stick'); flash('No motion sensor'); return; }
  setMode(next);
  if (next === 'tilt') tilt.center();
  flash(next === 'stick' ? 'DRAG THE WHEEL' : next.toUpperCase());
});
document.querySelectorAll<HTMLElement>('#modes .opt').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode as Mode)));

function setMode(m: Mode) {
  mode = m;
  localStorage.setItem('dunesday-mode', m);
  applyMode();
}
function applyMode() {
  $('mode').textContent = mode === 'tilt' ? 'TILT' : mode === 'buttons' ? 'BUTTONS' : 'DRAG';
  $('left').classList.toggle('buttons', mode === 'buttons');
  $('cal').classList.toggle('hidden', mode !== 'tilt');
  $('inv').classList.toggle('hidden', mode !== 'tilt');
  $('auto').classList.toggle('on', autoGas);
  document.querySelector('.right')!.classList.toggle('auto', autoGas);
  document.querySelectorAll<HTMLElement>('#modes .opt').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
}

// Drag-the-wheel: rotate it around its centre with your thumb (springs back when released)
const wheel = $('wheel') as unknown as SVGElement & HTMLElement;
let grab: { a0: number; base: number } | null = null;
const angleAt = (e: PointerEvent) => {
  const r = wheel.getBoundingClientRect();
  return Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2)) * 180 / Math.PI;
};
$('left').addEventListener('pointerdown', (e) => {
  if (mode !== 'stick') return;
  e.preventDefault();
  $('left').setPointerCapture(e.pointerId);
  grab = { a0: angleAt(e), base: dragSteer * 90 };
});
$('left').addEventListener('pointermove', (e) => {
  if (!grab) return;
  let d = angleAt(e) - grab.a0;
  d = ((d + 540) % 360) - 180;
  dragSteer = Math.max(-1, Math.min(1, (grab.base + d) / 90));
});
const release = () => { grab = null; };
$('left').addEventListener('pointerup', release);
$('left').addEventListener('pointercancel', release);

// Animate the wheel + spring back
function animate() {
  if (mode === 'stick' && !grab) dragSteer *= 0.8;
  const target = steerValue() * (mode === 'stick' ? 90 : 120);
  wheelAngle += (target - wheelAngle) * 0.35;
  wheel.style.transform = `rotate(${wheelAngle.toFixed(1)}deg)`;
  requestAnimationFrame(animate);
}
requestAnimationFrame(animate);

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

let track: { pts: number[][]; rocks: number[][] } | null = null;
let bounds = { minX: 0, minZ: 0, s: 1 };
let mapBg: HTMLCanvasElement | null = null;

function onMessage(m: any) {
  switch (m.t) {
    case 'track': setTrack(m); break;
    case 'st': renderState(m); break;
    case 'hap': buzz(m.ms, 0.6); break;
    case 'toast': flash(String(m.text ?? '')); break;
    case 'wait': flash('Race in progress — you\'ll join the next one'); break;
    case 'phase':
      if (m.phase === 'countdown') { tilt.center(); flash('Get ready…'); }
      if (m.phase === 'race') flash('GO!');
      if (m.phase === 'results') flash('Finished!');
      break;
  }
}

function setTrack(t: { pts: number[][]; rocks: number[][] }) {
  track = t;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of t.pts) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
  const S = 220, pad = 30;
  const s = (S - 30) / Math.max(maxX - minX + pad * 2, maxZ - minZ + pad * 2);
  bounds = { minX: minX - pad, minZ: minZ - pad, s };
  const cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const g = cv.getContext('2d')!;
  g.fillStyle = '#1a110b';
  g.beginPath(); g.arc(S / 2, S / 2, S / 2 - 2, 0, Math.PI * 2); g.fill();
  for (const [x, z, r] of t.rocks) {
    const [px, py] = toMap(x, z);
    g.fillStyle = 'rgba(140,95,65,.55)';
    g.beginPath(); g.arc(px, py, r * s, 0, Math.PI * 2); g.fill();
  }
  g.strokeStyle = 'rgba(255,236,210,.85)';
  g.lineWidth = 5;
  g.lineJoin = 'round';
  g.beginPath();
  t.pts.forEach(([x, z], i) => { const [px, py] = toMap(x, z); i ? g.lineTo(px, py) : g.moveTo(px, py); });
  g.closePath();
  g.stroke();
  const [sx, sy] = toMap(t.pts[0][0], t.pts[0][1]);
  g.fillStyle = '#fff';
  g.fillRect(sx - 4, sy - 4, 8, 8);
  mapBg = cv;
}
const toMap = (x: number, z: number): [number, number] => [15 + (x - bounds.minX) * bounds.s, 15 + (z - bounds.minZ) * bounds.s];

const speedo = ($('speedo') as HTMLCanvasElement).getContext('2d')!;
const map = ($('map') as HTMLCanvasElement).getContext('2d')!;

function drawSpeedo(kmh: number, boosting: boolean) {
  const g = speedo, S = 220, c = S / 2, R = 96;
  g.clearRect(0, 0, S, S);
  g.fillStyle = '#1a110b';
  g.beginPath(); g.arc(c, c, R + 8, 0, Math.PI * 2); g.fill();
  const a0 = Math.PI * 0.75, a1 = Math.PI * 2.25, max = 220;
  // ticks
  for (let v = 0; v <= max; v += 10) {
    const a = a0 + (a1 - a0) * (v / max);
    const major = v % 40 === 0;
    g.strokeStyle = v >= 160 ? '#ff5a40' : 'rgba(255,235,210,.7)';
    g.lineWidth = major ? 3 : 1.5;
    g.beginPath();
    g.moveTo(c + Math.cos(a) * (R - (major ? 14 : 8)), c + Math.sin(a) * (R - (major ? 14 : 8)));
    g.lineTo(c + Math.cos(a) * R, c + Math.sin(a) * R);
    g.stroke();
    if (major) {
      g.fillStyle = 'rgba(255,235,210,.75)';
      g.font = '600 13px Rajdhani';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(String(v), c + Math.cos(a) * (R - 26), c + Math.sin(a) * (R - 26));
    }
  }
  // value arc
  const av = a0 + (a1 - a0) * Math.min(1, kmh / max);
  g.strokeStyle = boosting ? '#ff8a1e' : 'rgba(255,170,90,.5)';
  g.lineWidth = 5;
  g.beginPath(); g.arc(c, c, R + 3, a0, av); g.stroke();
  // needle
  g.strokeStyle = '#ff5a2a';
  g.lineWidth = 4;
  g.lineCap = 'round';
  g.beginPath(); g.moveTo(c, c); g.lineTo(c + Math.cos(av) * (R - 16), c + Math.sin(av) * (R - 16)); g.stroke();
  g.fillStyle = '#2a1d14';
  g.beginPath(); g.arc(c, c, 12, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#fff3dc';
  g.font = '700 30px Michroma';
  g.textAlign = 'center';
  g.fillText(String(kmh), c, c + 46);
  g.font = '600 12px Rajdhani';
  g.fillStyle = 'rgba(255,235,210,.6)';
  g.fillText('KM/H', c, c + 68);
}

function drawMap(cars: [number, number, string, number][], worm: [number, number] | 0) {
  const g = map, S = 220;
  g.clearRect(0, 0, S, S);
  if (mapBg) g.drawImage(mapBg, 0, 0);
  if (!track) return;
  if (worm) {
    const [x, y] = toMap(worm[0], worm[1]);
    const t = performance.now() / 200;
    g.strokeStyle = `rgba(255,60,40,${0.5 + 0.5 * Math.sin(t)})`;
    g.lineWidth = 2;
    g.beginPath(); g.arc(x, y, 8 + 4 * Math.sin(t), 0, Math.PI * 2); g.stroke();
    g.fillStyle = '#ff3b28';
    g.beginPath(); g.arc(x, y, 4, 0, Math.PI * 2); g.fill();
  }
  // others first, me on top
  for (const pass of [0, 1]) {
    for (const [x, z, color, me] of cars) {
      if (me !== pass) continue;
      const [px, py] = toMap(x, z);
      g.fillStyle = color;
      g.strokeStyle = me ? '#fff' : 'rgba(0,0,0,.6)';
      g.lineWidth = me ? 3 : 1;
      g.beginPath(); g.arc(px, py, me ? 7 : 5, 0, Math.PI * 2); g.fill(); g.stroke();
    }
  }
}

function renderState(m: any) {
  $('pos').textContent = m.phase === 'lobby' ? '–' : String(m.pos);
  $('posT').textContent = `/${m.tot}`;
  $('lap').textContent = String(m.lap);
  $('laps').textContent = String(m.laps);
  $('spice').style.transform = `scaleX(${m.sp / 100})`;
  $('water').style.transform = `scaleX(${m.wa / 100})`;
  $('heat').style.transform = `scaleX(${m.he / 100})`;
  const lamp = $('lamp');
  lamp.classList.toggle('hot', m.dg > 0.05 || m.he >= 95);
  lamp.classList.toggle('warm', m.he > 65 && !(m.dg > 0.05 || m.he >= 95));
  $('danger').style.opacity = String(Math.min(1, m.dg * 1.2));
  $('start').classList.toggle('hidden', m.phase === 'race' || m.phase === 'countdown');
  $('who').textContent = m.name ?? '';
  $('who').style.color = m.color ?? '';
  spice = m.sp;
  document.querySelector('.nos')!.classList.toggle('empty', spice <= 0);
  renderPowers(m);
  drawSpeedo(m.kmh ?? 0, !!m.bo);
  drawMap(m.cars ?? [], m.w ?? 0);
}

// Hero powers, honour + the Maker Trial, worm riding, knockouts and the driver picker
let wasReady = false, wasKo = false, wasRing = false;
let ring = { v: -1, at: 0 };
const RING_MS = 1500; // the closing ring's length on the game screen (trial.ts RING_TIME)

function renderPowers(m: any) {
  const racing = m.phase === 'race' || m.phase === 'countdown';
  const abil = $('abil');
  abil.style.setProperty('--hc', m.hc ?? '#ff8a1e');
  $('atkN').textContent = m.atk ?? 'ATTACK';
  $('defN').textContent = m.def ?? 'DEFEND';
  const ready = racing && !!m.rd;
  abil.classList.toggle('ready', ready);
  abil.classList.toggle('active', !!m.on);
  $('charge').style.setProperty('--k', String(Math.min(1, (m.ch ?? 0) / 100)));
  $('chargeV').textContent = ready ? 'GO' : `${m.ch ?? 0}%`;
  if (ready && !wasReady) buzz([40, 60, 40], 0.5);
  wasReady = ready;

  $('armor').style.transform = `scaleX(${(m.ar ?? 100) / 100})`;
  $('honour').style.transform = `scaleX(${(m.hn ?? 0) / 100})`;

  const thump = racing && !!m.th;
  $('thump').classList.toggle('hidden', !thump);

  const riding = (m.ride ?? 0) > 0;
  $('ridebar').classList.toggle('hidden', !riding);
  abil.classList.toggle('hidden', riding);
  $('ride').style.transform = `scaleX(${m.ride ?? 0})`;

  const ko = racing && !!m.ko;
  $('ko').classList.toggle('hidden', !ko);
  if (ko && !wasKo) buzz(300, 1);
  wasKo = ko;

  // the trial (the closing ring runs on this phone's clock between the 10 Hz updates)
  const tr = m.tr || null;
  const el = $('trial');
  el.classList.toggle('hidden', !tr);
  if (tr) {
    $('trT').textContent = tr.ti;
    $('trS').textContent = tr.su;
    $('trK').textContent = tr.st === 'ok' ? '✔' : tr.st === 'bad' ? '✖' : tr.rg >= 0 ? 'HOOK' : 'WAIT…';
    el.classList.toggle('ok', tr.st === 'ok');
    el.classList.toggle('bad', tr.st === 'bad');
    el.classList.toggle('wait', tr.rg < 0 && !tr.st);
    if (tr.rg >= 0 && !tr.st) {
      ring = { v: tr.rg, at: performance.now() };
      if (!wasRing) buzz([120, 60, 120], 1);
    } else ring.v = -1;
    if (tr.st === 'ok' && wasRing) buzz([80, 40, 80, 40, 200], 1);
  } else ring.v = -1;
  wasRing = !!tr && tr.rg >= 0 && !tr.st;

  // lobby: choose your driver
  const lobby = m.phase === 'lobby' || m.phase === 'results';
  $('picker').classList.toggle('hidden', !lobby);
  if (lobby) {
    $('hname').textContent = m.hero ?? '–';
    $('hname').style.color = m.hc ?? '';
    $('pAtk').textContent = m.atk ?? '';
    $('pAtkB').textContent = m.atkB ?? '';
    $('pDef').textContent = m.def ?? '';
    $('pDefB').textContent = m.defB ?? '';
  }
}

function animateRing() {
  if (ring.v >= 0) {
    const k = Math.max(0, ring.v - (performance.now() - ring.at) / RING_MS);
    $('trC').style.setProperty('--k', String(1 + 1.6 * k));
  }
  requestAnimationFrame(animateRing);
}
requestAnimationFrame(animateRing);

// ---------------------------------------------------------------------------
// Banner, fullscreen, iOS tip
// ---------------------------------------------------------------------------

let flashT = 0;
function flash(text: string) {
  $('banner').textContent = text;
  clearTimeout(flashT);
  flashT = window.setTimeout(() => { $('banner').textContent = ''; }, 1500);
}

addEventListener('pointerup', () => { if (playing() && canFullscreen && !document.fullscreenElement) void goFullscreen(); });
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'visible' && wakeLock) {
    try { wakeLock = await (navigator as any).wakeLock.request('screen'); } catch { /* ignore */ }
  }
});

applyMode();
drawSpeedo(0, false);
// Opened from a QR code with a remembered name: skip straight to connecting is tempting, but
// iOS needs a tap for motion permission — so we wait for CONNECT.

// ?preview — show the cockpit with sample data (no game needed), for layout checks
if (params.has('preview')) {
  showPad();
  const pts: number[][] = [];
  for (let i = 0; i < 60; i++) { const a = (i / 60) * Math.PI * 2; pts.push([Math.cos(a) * 220 + Math.sin(a * 3) * 40, Math.sin(a) * 180]); }
  setTrack({ pts, rocks: [[200, 40, 35], [-150, -100, 35]] });
  let k = 0;
  setInterval(() => {
    k += 0.1;
    const pv = params.get('preview') || 'race';
    renderState({ phase: pv === 'lobby' ? 'lobby' : 'race', pos: 3, tot: 6, lap: 2, laps: 3, kmh: Math.round(110 + Math.sin(k) * 40), sp: 62, wa: 48, he: 72, dg: 0, bo: 1,
      hero: 'CAPTAIN VALOR', hc: '#d9a440', atk: 'SHIELD THROW', def: 'SHIELD UP', atkB: 'The shield hits the car ahead, then ricochets to another', defB: 'Blocks every hit for 5 s; your rams hit twice as hard',
      ch: pv === 'race' ? 100 : 64, rd: pv === 'race' ? 1 : 0, on: 0, th: pv === 'race' ? 1 : 0, hn: pv === 'race' ? 100 : 40, ar: 70, ko: pv === 'ko' ? 1 : 0,
      ride: pv === 'ride' ? 0.6 : 0,
      tr: pv === 'trial' ? { ti: 'HOOK IT!', su: 'STRIKE AS IT REARS · WHEN THE RINGS MEET', rg: (k * 0.67) % 1, st: '' } : 0,
      name: 'Ada', color: '#2f7fa8', cars: [[Math.cos(k / 4) * 220, Math.sin(k / 4) * 180, '#2f7fa8', 1], [150, 120, '#b33a2a', 0], [-200, 60, '#3f9b4f', 0]], w: [100, -150] });
  }, 100);
}
