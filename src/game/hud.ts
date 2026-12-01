import type { Track, RockZone } from './world';

const ord = (n: number) => (n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th');
export const fmtTime = (s: number) => {
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${m}:${r.toFixed(2).padStart(5, '0')}`;
};

export interface HudState {
  pos: number; total: number; lap: number; laps: number; time: number;
  speed: number; spice: number; water: number; heat: number;
  boosting: boolean; danger: number; armor: number; ko: boolean;
}

export interface Standing { name: string; color: string; time: number | null; estimate: boolean; mine: boolean; score: number | null; racing: boolean }
export interface LobbyPlayer { name: string; color: string; device: string; mine: boolean; host: boolean }
export interface Viewport { x: number; y: number; w: number; h: number }

/** Small per-player overlay used in split-screen. */
class Panel {
  readonly el: HTMLElement;
  private t = 0;
  constructor(parent: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'vp';
    this.el.innerHTML = `
      <div class="vp-top"><b class="vp-name"></b><span class="vp-pos"></span><span class="vp-lap"></span></div>
      <div class="vp-bars"><i class="w"></i><i class="s"></i><i class="a"></i><i class="h"></i></div>
      <div class="vp-warn">WORM SIGN</div>
      <div class="vp-toast"></div>`;
    parent.appendChild(this.el);
  }
  place(v: Viewport, name: string, color: string) {
    Object.assign(this.el.style, { left: `${v.x}px`, top: `${v.y}px`, width: `${v.w}px`, height: `${v.h}px` });
    const n = this.el.querySelector('.vp-name') as HTMLElement;
    n.textContent = name;
    n.style.color = color;
  }
  update(s: HudState) {
    (this.el.querySelector('.vp-pos') as HTMLElement).textContent = `${s.pos}${ord(s.pos)}/${s.total}`;
    (this.el.querySelector('.vp-lap') as HTMLElement).textContent = `LAP ${Math.min(s.lap, s.laps)}/${s.laps}`;
    const bars = this.el.querySelectorAll<HTMLElement>('.vp-bars i');
    bars[0].style.transform = `scaleX(${s.water / 100})`;
    bars[1].style.transform = `scaleX(${s.spice / 100})`;
    bars[2].style.transform = `scaleX(${Math.max(0, s.armor) / 100})`;
    bars[3].style.transform = `scaleX(${s.heat / 100})`;
    this.el.classList.toggle('danger', s.danger > 0.05);
  }
  toast(text: string, kind: string) {
    const t = this.el.querySelector('.vp-toast') as HTMLElement;
    t.textContent = text;
    t.className = `vp-toast show ${kind}`;
    clearTimeout(this.t);
    this.t = window.setTimeout(() => t.classList.remove('show'), 1300);
  }
  remove() { this.el.remove(); }
}

export class Hud {
  readonly root: HTMLElement;
  private el: Record<string, HTMLElement> = {};
  private mini: CanvasRenderingContext2D;
  private lines: CanvasRenderingContext2D;
  private linesCv: HTMLCanvasElement;
  private toastTimer = 0;
  private trackBounds = { minX: 0, minZ: 0, scale: 1 };
  private miniBg: HTMLCanvasElement | null = null;
  private panels: Panel[] = [];
  split = false;

  constructor(parent: HTMLElement) {
    this.root = parent;
    parent.innerHTML = `
      <canvas class="speedlines"></canvas>
      <div class="vignette"></div>
      <div class="panels"></div>
      <div class="hud hidden">
        <div class="tl">
          <div class="pos"><span class="pn">1</span><span class="ps">st</span><span class="pt">/6</span></div>
          <div class="lap">LAP <b class="ln">1</b>/<span class="lt">3</span></div>
          <div class="time">0:00.00</div>
        </div>
        <div class="tc">
          <div class="heat"><div class="heat-label">TREMOR</div><div class="heat-bar"><i></i></div></div>
          <div class="warn">WORM SIGN</div>
        </div>
        <canvas class="minimap" width="180" height="180"></canvas>
        <div class="bl">
          <div class="meter water"><span>WATER</span><div><i></i></div></div>
          <div class="meter spice"><span>SPICE</span><div><i></i></div></div>
          <div class="meter armor"><span>ARMOR</span><div><i></i></div></div>
          <div class="speed"><b>0</b> km/h</div>
        </div>
        <div class="toast"></div>
        <div class="count"></div>
      </div>
      <div class="touch hidden">
        <div class="tbtn steer" data-t="left">◀</div>
        <div class="tbtn steer" data-t="right">▶</div>
        <div class="tbtn tilt-toggle">TILT</div>
        <div class="tright">
          <div class="tbtn small" data-t="brake">BRAKE</div>
          <div class="tbtn" data-t="drift">DRIFT</div>
          <div class="tbtn boost" data-t="boost">BOOST</div>
        </div>
      </div>
      <div class="menu">
        <div class="brand">
          <h1>DUNESDAY</h1>
          <p class="tag">Race the deep desert. Burn spice. Don't wake the worm.</p>
        </div>
        <div class="lobby">
          <div class="pair">
            <div class="qr"><img alt="" /></div>
            <div class="pair-info">
              <div class="step">Scan to race on your phone</div>
              <div class="step">Session code</div>
              <div class="code">····</div>
              <div class="url"></div>
              <button class="ipnext hidden">wrong address? try next</button>
            </div>
          </div>
          <div class="players">
            <div class="ph">RACERS <span class="pcount"></span></div>
            <ul class="plist"></ul>
            <div class="join">
              <input class="joincode" maxlength="4" placeholder="CODE" autocomplete="off" autocapitalize="characters" spellcheck="false" />
              <button class="joinbtn">JOIN SESSION</button>
            </div>
          </div>
        </div>
        <button class="go">START RACE</button>
        <div class="waithost hidden">Waiting for the host to start…</div>
        <div class="help">
          <span><b>Phone</b> scan the code · tilt or tap to steer</span>
          <span><b>Keys</b> WASD · Space drift · Shift boost · R reset</span>
          <span><b>Pad</b> stick · RT gas · RB drift · X boost</span>
        </div>
      </div>
      <div class="results hidden">
        <h2>RESULTS</h2>
        <ol></ol>
        <button class="again">RACE AGAIN</button>
        <div class="waithost2 hidden">Waiting for the host…</div>
      </div>
      <div class="soundhint hidden">🔇 Click anywhere to turn on sound</div>
      <button class="mute" title="Sound">♪</button>
    `;
    const q = <T extends HTMLElement>(s: string) => parent.querySelector(s) as T;
    for (const [k, s] of Object.entries({
      hud: '.hud', pn: '.pn', ps: '.ps', pt: '.pt', ln: '.ln', lt: '.lt', time: '.time', heat: '.heat-bar i', heatBox: '.heat',
      warn: '.warn', water: '.water i', spice: '.spice i', armor: '.armor i', speed: '.speed b', toast: '.toast', count: '.count',
      vignette: '.vignette', menu: '.menu', code: '.code', url: '.url', qr: '.qr img', results: '.results',
      list: '.results ol', touch: '.touch', go: '.go', again: '.again', mute: '.mute', plist: '.plist', pcount: '.pcount',
      waithost: '.waithost', waithost2: '.waithost2', joincode: '.joincode', joinbtn: '.joinbtn', ipnext: '.ipnext',
      panels: '.panels', soundhint: '.soundhint', tiltToggle: '.tilt-toggle', minimap: '.minimap',
    })) this.el[k] = q(s);
    this.mini = q<HTMLCanvasElement>('.minimap').getContext('2d')!;
    this.linesCv = q<HTMLCanvasElement>('.speedlines');
    this.lines = this.linesCv.getContext('2d')!;
  }

  get goButton() { return this.el.go; }
  get againButton() { return this.el.again; }
  get muteButton() { return this.el.mute; }
  get touchRoot() { return this.el.touch; }
  get joinButton() { return this.el.joinbtn; }
  get joinInput() { return this.el.joincode as HTMLInputElement; }
  get ipNextButton() { return this.el.ipnext; }
  get tiltToggle() { return this.el.tiltToggle; }

  showMenu(v: boolean) { this.el.menu.classList.toggle('hidden', !v); }
  showHud(v: boolean) { this.el.hud.classList.toggle('hidden', !v); }
  showTouch(v: boolean) { this.el.touch.classList.toggle('hidden', !v); }
  soundHint(v: boolean) { this.el.soundhint.classList.toggle('hidden', !v); }

  setPairing(code: string, url: string, qrDataUrl: string, moreIps: boolean) {
    this.el.code.textContent = code;
    this.el.url.textContent = url.replace(/^https?:\/\//, '');
    (this.el.qr as HTMLImageElement).src = qrDataUrl;
    this.el.ipnext.classList.toggle('hidden', !moreIps);
  }

  setLobby(players: LobbyPlayer[], isHost: boolean, online: boolean) {
    this.el.pcount.textContent = players.length ? `(${players.length})` : '';
    this.el.plist.innerHTML = players.map((p) => `
      <li class="${p.mine ? 'mine' : ''}"><span class="sw" style="background:${p.color}"></span>
      <span class="nm">${escapeHtml(p.name)}</span><span class="dv">${p.device}${p.host ? ' · host' : ''}</span></li>`).join('')
      || '<li class="empty">Connecting…</li>';
    this.el.go.classList.toggle('hidden', !isHost);
    this.el.waithost.classList.toggle('hidden', isHost);
    this.el.again.classList.toggle('hidden', !isHost);
    this.el.waithost2.classList.toggle('hidden', isHost);
    this.el.go.textContent = online && players.length > 1 ? 'START SESSION RACE' : 'START RACE';
  }

  countdown(text: string) {
    const c = this.el.count;
    c.textContent = text;
    c.classList.remove('pop');
    void c.offsetWidth;
    if (text) c.classList.add('pop');
    this.showHud(true);
  }

  toast(text: string, kind: 'good' | 'bad' | 'info' = 'info', panel = -1) {
    if (this.split && panel >= 0 && this.panels[panel]) { this.panels[panel].toast(text, kind); return; }
    const t = this.el.toast;
    t.textContent = text;
    t.className = `toast show ${kind}`;
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => t.classList.remove('show'), 1400);
  }

  /** Split-screen: one mini panel per viewport; the big HUD hides its per-player parts. */
  setViewports(vps: Viewport[], names: { name: string; color: string }[]) {
    this.split = vps.length > 1;
    this.el.hud.classList.toggle('split', this.split);
    while (this.panels.length > (this.split ? vps.length : 0)) this.panels.pop()!.remove();
    if (!this.split) return;
    while (this.panels.length < vps.length) this.panels.push(new Panel(this.el.panels));
    vps.forEach((v, i) => this.panels[i].place(v, names[i]?.name ?? `P${i + 1}`, names[i]?.color ?? '#fff'));
  }

  update(s: HudState, panel = -1) {
    if (this.split) {
      if (panel >= 0) this.panels[panel]?.update(s);
      this.el.time.textContent = fmtTime(s.time);
      return;
    }
    this.el.pn.textContent = String(s.pos);
    this.el.ps.textContent = ord(s.pos);
    this.el.pt.textContent = `/${s.total}`;
    this.el.ln.textContent = String(Math.min(s.lap, s.laps));
    this.el.lt.textContent = String(s.laps);
    this.el.time.textContent = fmtTime(s.time);
    this.el.speed.textContent = String(Math.round(s.speed * 3.6));
    this.el.water.style.transform = `scaleX(${s.water / 100})`;
    this.el.spice.style.transform = `scaleX(${s.spice / 100})`;
    this.el.armor.style.transform = `scaleX(${Math.max(0, s.armor) / 100})`;
    this.el.armor.parentElement!.parentElement!.classList.toggle('low', s.armor < 35);
    this.el.heat.style.transform = `scaleX(${s.heat / 100})`;
    this.el.heatBox.classList.toggle('hot', s.heat > 70);
    this.el.water.parentElement!.parentElement!.classList.toggle('low', s.water < 30);
    this.el.warn.classList.toggle('show', s.danger > 0.05);
    this.el.vignette.style.opacity = String(Math.min(1, s.danger * 1.2));
    this.drawSpeedLines(s.speed, s.boosting);
  }

  clearEffects() {
    this.el.vignette.style.opacity = '0';
    this.lines.clearRect(0, 0, this.linesCv.width, this.linesCv.height);
  }

  private drawSpeedLines(speed: number, boosting: boolean) {
    const cv = this.linesCv;
    const w = innerWidth, h = innerHeight;
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    const g = this.lines;
    g.clearRect(0, 0, w, h);
    const k = Math.max(0, (speed - 30) / 25) + (boosting ? 0.6 : 0);
    if (k <= 0) return;
    const cx = w / 2, cy = h * 0.45;
    const n = Math.floor(18 + k * 30);
    g.lineCap = 'round';
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const r0 = Math.max(w, h) * (0.32 + Math.random() * 0.25);
      const len = 40 + Math.random() * 120 * k;
      g.strokeStyle = boosting ? `rgba(255,190,110,${0.12 + Math.random() * 0.2 * k})` : `rgba(255,240,220,${0.06 + Math.random() * 0.12 * k})`;
      g.lineWidth = 1 + Math.random() * 2.5;
      g.beginPath();
      g.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      g.lineTo(cx + Math.cos(a) * (r0 + len), cy + Math.sin(a) * (r0 + len));
      g.stroke();
    }
  }

  /** Pre-render the track outline once. */
  setTrack(track: Track, rocks: RockZone[]) {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of track.pts) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z); }
    const pad = 30;
    const scale = 160 / Math.max(maxX - minX + pad * 2, maxZ - minZ + pad * 2);
    this.trackBounds = { minX: minX - pad, minZ: minZ - pad, scale };
    const cv = document.createElement('canvas');
    cv.width = cv.height = 180;
    const g = cv.getContext('2d')!;
    for (const r of rocks) {
      const [x, y] = this.toMini(r.x, r.z);
      g.fillStyle = 'rgba(120,85,60,0.75)';
      g.beginPath(); g.arc(x, y, r.r * scale, 0, Math.PI * 2); g.fill();
    }
    g.strokeStyle = 'rgba(255,236,210,0.9)';
    g.lineWidth = 4;
    g.lineJoin = 'round';
    g.beginPath();
    track.pts.forEach((p, i) => { const [x, y] = this.toMini(p.x, p.z); i ? g.lineTo(x, y) : g.moveTo(x, y); });
    g.closePath();
    g.stroke();
    const [sx, sy] = this.toMini(track.pts[0].x, track.pts[0].z);
    g.fillStyle = '#fff';
    g.fillRect(sx - 4, sy - 4, 8, 8);
    this.miniBg = cv;
  }

  private toMini(x: number, z: number): [number, number] {
    const b = this.trackBounds;
    // top-down view from above: screen right = +x, screen down = +z
    return [10 + (x - b.minX) * b.scale, 10 + (z - b.minZ) * b.scale];
  }

  drawMinimap(cars: { x: number; z: number; color: string; mine: boolean }[], worm: { x: number; z: number } | null) {
    const g = this.mini;
    g.clearRect(0, 0, 180, 180);
    if (this.miniBg) g.drawImage(this.miniBg, 0, 0);
    if (worm) {
      const [x, y] = this.toMini(worm.x, worm.z);
      const t = performance.now() / 200;
      g.strokeStyle = `rgba(255,60,40,${0.5 + 0.5 * Math.sin(t)})`;
      g.lineWidth = 2;
      g.beginPath(); g.arc(x, y, 6 + 4 * Math.sin(t), 0, Math.PI * 2); g.stroke();
      g.fillStyle = '#ff3b28';
      g.beginPath(); g.arc(x, y, 3, 0, Math.PI * 2); g.fill();
    }
    for (const c of cars) {
      const [x, y] = this.toMini(c.x, c.z);
      g.fillStyle = c.color;
      g.strokeStyle = c.mine ? '#fff' : 'rgba(0,0,0,0.6)';
      g.lineWidth = c.mine ? 2.5 : 1;
      g.beginPath(); g.arc(x, y, c.mine ? 5.5 : 4, 0, Math.PI * 2); g.fill(); g.stroke();
    }
  }

  showResults(list: Standing[], final: boolean) {
    this.el.results.classList.remove('hidden');
    (this.el.results.querySelector('h2') as HTMLElement).textContent = final ? 'RESULTS' : 'FINISHED — RACE IN PROGRESS';
    this.el.again.classList.toggle('disabled', !final);
    this.el.list.innerHTML = list.map((s, i) => `
      <li class="${s.mine ? 'me' : ''}">
        <span class="rk">${i + 1}</span>
        <span class="sw" style="background:${s.color}"></span>
        <span class="nm">${escapeHtml(s.name)}</span>
        <span class="sc">${s.score !== null ? `${s.score.toLocaleString()} pts` : ''}</span>
        <span class="tm">${s.racing ? '<em>racing…</em>' : s.time === null ? 'DNF' : (s.estimate ? '~' : '') + fmtTime(s.time)}</span>
      </li>`).join('');
  }
  hideResults() { this.el.results.classList.add('hidden'); }
}

export function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}
