/**
 * Phone controller. Tilt the phone like a steering wheel; the car auto-accelerates.
 * Sends {t:'in', s, b, d, x} ~30x/s over the relay; receives state + haptics back.
 */
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);
const codeInput = $<HTMLInputElement>('code');
codeInput.value = (params.get('room') || localStorage.getItem('dunesday-code') || '').toUpperCase();

const state = { steer: 0, brake: 0, drift: 0, boost: 0, left: 0, right: 0 };
let ws: WebSocket | null = null;
type Mode = 'tilt' | 'buttons' | 'stick';
const MODES: Mode[] = ['tilt', 'buttons', 'stick'];
const savedMode = localStorage.getItem('dunesday-mode') as Mode;
let mode: Mode = MODES.includes(savedMode) ? savedMode : 'tilt';
let stickSteer = 0;
let invert = localStorage.getItem('dunesday-invert') === '1';
let zero: number | null = null;
let tiltAngle = 0;
let lastMotion = 0;
let sendTimer = 0;
let retries = 0;
let motionOn = false;
const playing = () => !$('pad').classList.contains('hidden');
let wakeLock: { release: () => Promise<void> } | null = null;

// ---------------------------------------------------------------------------
// Connect
// ---------------------------------------------------------------------------

$('connect').addEventListener('click', async () => {
  const code = codeInput.value.trim().toUpperCase();
  if (code.length !== 4) { $('err').textContent = 'Enter the 4-letter code shown on the game screen'; return; }
  localStorage.setItem('dunesday-code', code);
  // Never let a sensor problem stop the phone from connecting.
  if (mode === 'tilt') await enableMotion().catch(() => setMode('buttons'));
  await goFullscreen();
  try { wakeLock = await (navigator as unknown as { wakeLock: { request: (t: string) => Promise<typeof wakeLock> } }).wakeLock.request('screen'); } catch { /* optional */ }
  connect(code);
});

function connect(code: string) {
  $('err').textContent = '';
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/relay?role=ctrl&code=${code}`);
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.t === 'joined') { retries = 0; flash('Connected'); showPad(); }
    else if (m.t === 'error') {
      // While playing, keep retrying quietly — the game screen is probably just reloading.
      if (playing() && retries < 40) return;
      $('err').textContent = m.msg;
      showJoin();
    }
    else if (m.t === 'host-left') flash('Game screen reloading…');
    else if (m.t === 'hap') navigator.vibrate?.(m.ms);
    else if (m.t === 'st') renderState(m);
    else if (m.t === 'phase') onPhase(m.phase);
  };
  ws.onclose = () => {
    if (playing()) {
      retries++;
      $('banner').textContent = 'Reconnecting…';
      setTimeout(() => connect(code), 1500);
    }
  };
}

function showPad() {
  $('join').classList.add('hidden');
  $('pad').classList.remove('hidden');
  document.body.classList.add('playing');
  zero = null; // re-center on the next reading
  applyMode();
  clearInterval(sendTimer);
  sendTimer = window.setInterval(send, 33);
}
function showJoin() {
  $('pad').classList.add('hidden');
  $('join').classList.remove('hidden');
  document.body.classList.remove('playing');
  clearInterval(sendTimer);
}

function send() {
  if (ws?.readyState !== WebSocket.OPEN) return;
  const s = mode === 'tilt' ? state.steer : mode === 'stick' ? stickSteer : state.right - state.left;
  ws.send(JSON.stringify({ t: 'in', s: +s.toFixed(3), b: state.brake, d: state.drift, x: state.boost }));
}
function act(a: 'start' | 'reset' | 'pause') {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'act', a }));
  navigator.vibrate?.(15);
}

// ---------------------------------------------------------------------------
// Tilt steering: angle of gravity in the screen plane, relative to a calibrated centre
// ---------------------------------------------------------------------------

async function enableMotion() {
  // Phones only expose motion sensors on secure (HTTPS) pages.
  if (typeof DeviceMotionEvent === 'undefined') {
    setMode('buttons');
    flash(window.isSecureContext ? 'No gyro found — using buttons' : 'Tilt needs HTTPS (npm run dev) — using buttons');
    return;
  }
  const DME = DeviceMotionEvent as unknown as { requestPermission?: () => Promise<string> };
  if (typeof DME.requestPermission === 'function') {
    try {
      const r = await DME.requestPermission();
      if (r !== 'granted') { setMode('buttons'); flash('Motion access denied — using buttons'); }
    } catch { setMode('buttons'); }
  }
  if (!motionOn) addEventListener('devicemotion', onMotion);
  motionOn = true;
  lastMotion = performance.now() - 1000;
  setTimeout(() => {
    if (performance.now() - lastMotion > 1500 && mode === 'tilt') {
      setMode('buttons');
      flash('No gyro found — switched to buttons');
    }
  }, 2000);
}

function onMotion(e: DeviceMotionEvent) {
  const g = e.accelerationIncludingGravity;
  if (!g || g.x === null || g.y === null) return;
  lastMotion = performance.now();
  const ang = Math.atan2(g.x, g.y!);
  // smooth a little to kill jitter
  tiltAngle = zero === null ? ang : tiltAngle + wrap(ang - tiltAngle) * 0.5;
  if (zero === null) zero = tiltAngle;
  const MAX = (32 * Math.PI) / 180;
  let s = -wrap(tiltAngle - zero) / MAX; // rotating the phone clockwise steers right
  if (invert) s = -s;
  if (Math.abs(s) < 0.04) s = 0;
  state.steer = Math.max(-1, Math.min(1, s));
  if (mode === 'tilt') $('wheel').style.transform = `rotate(${state.steer * 32}deg)`;
}
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

// ---------------------------------------------------------------------------
// Buttons
// ---------------------------------------------------------------------------

function hold(el: HTMLElement, key: keyof typeof state) {
  const on = (e: PointerEvent) => {
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    state[key] = 1;
    el.classList.add('on');
    navigator.vibrate?.(8);
    send();
  };
  const off = () => { state[key] = 0; el.classList.remove('on'); send(); };
  el.addEventListener('pointerdown', on);
  el.addEventListener('pointerup', off);
  el.addEventListener('pointercancel', off);
  el.addEventListener('lostpointercapture', off);
}
document.querySelectorAll<HTMLElement>('[data-k]').forEach((el) => hold(el, el.dataset.k as keyof typeof state));
$('start').addEventListener('click', () => act('start'));
$('reset').addEventListener('click', () => act('reset'));
$('cal').addEventListener('click', () => { zero = tiltAngle; flash('Centered'); });
$('inv').addEventListener('click', () => {
  invert = !invert;
  localStorage.setItem('dunesday-invert', invert ? '1' : '0');
  $('inv').classList.toggle('on', invert);
});
// mode cycles from the pad header; picked up-front on the join screen
$('mode').addEventListener('click', async () => {
  const next = MODES[(MODES.indexOf(mode) + 1) % MODES.length];
  setMode(next);
  if (next === 'tilt' && !motionOn) await enableMotion();
  flash(next.toUpperCase());
});
document.querySelectorAll<HTMLElement>('#modes .opt').forEach((b) =>
  b.addEventListener('click', () => setMode(b.dataset.mode as Mode)));

function setMode(m: Mode) {
  mode = m;
  localStorage.setItem('dunesday-mode', m);
  applyMode();
}

// Joystick: steer by how far the thumb is dragged from where it landed
const stick = $('stick'), knob = $('knob');
let stickOrigin: number | null = null;
stick.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  stick.setPointerCapture(e.pointerId);
  stickOrigin = e.clientX;
  moveKnob(e.clientX, e.clientY, 0);
});
stick.addEventListener('pointermove', (e) => {
  if (stickOrigin === null) return;
  const range = Math.max(60, stick.clientWidth * 0.22);
  stickSteer = Math.max(-1, Math.min(1, (e.clientX - stickOrigin) / range));
  if (Math.abs(stickSteer) < 0.05) stickSteer = 0;
  moveKnob(stickOrigin + stickSteer * range, e.clientY, stickSteer);
});
const stickUp = () => {
  stickOrigin = null;
  stickSteer = 0;
  knob.style.left = '50%';
  knob.style.top = '50%';
  send();
};
stick.addEventListener('pointerup', stickUp);
stick.addEventListener('pointercancel', stickUp);
function moveKnob(x: number, y: number, _s: number) {
  const r = stick.getBoundingClientRect();
  knob.style.left = `${x - r.left}px`;
  knob.style.top = `${y - r.top}px`;
}
$('inv').classList.toggle('on', invert);

function applyMode() {
  $('mode').textContent = mode === 'tilt' ? 'TILT' : mode === 'buttons' ? 'BUTTONS' : 'STICK';
  const left = document.querySelector('.left')!;
  left.classList.toggle('buttons', mode === 'buttons');
  left.classList.toggle('stick-mode', mode === 'stick');
  document.querySelectorAll<HTMLElement>('#modes .opt').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
}

let flashT = 0;
function flash(text: string) {
  $('banner').textContent = text;
  clearTimeout(flashT);
  flashT = window.setTimeout(() => { $('banner').textContent = ''; }, 1500);
}

// ---------------------------------------------------------------------------
// State from the game screen
// ---------------------------------------------------------------------------

function renderState(m: { phase: string; pos: number; tot: number; lap: number; laps: number; sp: number; wa: number; he: number; dg: number }) {
  $('pos').textContent = m.phase === 'menu' ? '–' : String(m.pos);
  $('posT').textContent = `/${m.tot}`;
  $('lap').textContent = String(m.lap);
  $('laps').textContent = String(m.laps);
  $('spice').style.transform = `scaleX(${m.sp / 100})`;
  $('water').style.transform = `scaleX(${m.wa / 100})`;
  $('heat').style.transform = `scaleX(${m.he / 100})`;
  $('danger').style.opacity = String(Math.min(1, m.dg * 1.2));
  $('start').classList.toggle('hidden', m.phase === 'race' || m.phase === 'countdown');
}

function onPhase(phase: string) {
  if (phase === 'select') flash('Tilt or ◀ ▶ to pick a driver · START to race');
  if (phase === 'countdown') { zero = tiltAngle; flash('Hold steady…'); }
  if (phase === 'race') flash('GO!');
  if (phase === 'results') flash('Finished! Press START to race again');
}

document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'visible' && wakeLock) {
    try { wakeLock = await (navigator as unknown as { wakeLock: { request: (t: string) => Promise<typeof wakeLock> } }).wakeLock.request('screen'); } catch { /* ignore */ }
  }
});

applyMode();

// ---------------------------------------------------------------------------
// Fullscreen. Browsers only allow it from a tap: we ask on Connect, and again on any
// tap if the player has left fullscreen. iPhone Safari has no fullscreen API for pages,
// so there we suggest Add to Home Screen (the manifest launches it fullscreen).
// ---------------------------------------------------------------------------

const standalone = matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches
  || (navigator as unknown as { standalone?: boolean }).standalone === true;
const canFullscreen = !!document.documentElement.requestFullscreen;
const isIOS = /iP(hone|od|ad)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
if (isIOS && !standalone) $('iosTip').classList.remove('hidden');

async function goFullscreen() {
  if (standalone) return;
  try {
    if (canFullscreen && !document.fullscreenElement) await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
  } catch { /* user/browser refused */ }
  try { await (screen.orientation as unknown as { lock: (o: string) => Promise<void> }).lock('landscape'); } catch { /* not supported */ }
}
addEventListener('pointerup', () => { if (playing() && canFullscreen && !document.fullscreenElement) void goFullscreen(); });
