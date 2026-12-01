import type { Track, RockZone } from './world';
import type { Hero } from './heroes';

const ord = (n: number) => (n === 1 ? 'ST' : n === 2 ? 'ND' : n === 3 ? 'RD' : 'TH');
export const fmtTime = (s: number) => {
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${m}:${r.toFixed(2).padStart(5, '0')}`;
};

export interface HudState {
  pos: number; total: number; lap: number; laps: number; time: number;
  speed: number; spice: number; water: number; heat: number;
  boosting: boolean; danger: number; order: number[];
}

export interface Standing { name: string; color: string; time: number | null; isPlayer: boolean; score: number }

const CAR_CLASS: Record<string, string> = { apex: 'APEX RALLY RAIDER', raptor: 'RAPTOR TROPHY TRUCK', viper: 'SANDVIPER BUGGY', mammoth: 'MAMMOTH MONSTER RIG' };
const STAT_NAMES: [keyof Hero['stats'], string][] = [['speed', 'SPEED'], ['accel', 'ACCEL'], ['handling', 'HANDLING'], ['boost', 'BOOST']];

export class Hud {
  readonly root: HTMLElement;
  private el: Record<string, HTMLElement> = {};
  private mini: CanvasRenderingContext2D;
  private lines: CanvasRenderingContext2D;
  private linesCv: HTMLCanvasElement;
  private toastTimer = 0;
  private bannerTimer = 0;
  private trackBounds = { minX: 0, minZ: 0, scale: 1 };
  private miniBg: HTMLCanvasElement | null = null;
  private portraits: string[] = [];
  private racers: { name: string; color: string; player: boolean }[] = [];
  private lastOrder = '';
  onPick: (i: number) => void = () => {};
  onConfirm: () => void = () => {};
  onBack: () => void = () => {};
  readonly selectColumns: number;

  constructor(parent: HTMLElement, private heroes: Hero[]) {
    this.root = parent;
    this.selectColumns = heroes.length;
    parent.innerHTML = `
      <canvas class="speedlines"></canvas>
      <div class="vignette"></div>
      <div class="hud hidden">
        <div class="tl">
          <div class="pos"><span class="pn">1</span><span class="ps">ST</span><span class="pt">/8</span></div>
          <div class="lapbox"><span class="lbl">LAP</span><b class="ln">1</b><span class="lt">/3</span></div>
          <div class="time">0:00.00</div>
          <ol class="board"></ol>
        </div>
        <div class="tc">
          <div class="heat"><div class="heat-label"><i class="worm-ico"></i>WORMSIGN</div><div class="heat-bar"><i></i><div class="ticks"></div></div></div>
          <div class="warn">⚠ SHAI-HULUD ⚠</div>
          <div class="banner"><b></b><span></span></div>
        </div>
        <canvas class="minimap" width="200" height="200"></canvas>
        <div class="bl">
          <div class="meter water"><span>WATER</span><div class="bar"><i></i></div></div>
          <div class="meter spice"><span>SPICE</span><div class="bar"><i></i></div></div>
        </div>
        <div class="br">
          <svg class="gauge" viewBox="0 0 200 200">
            <circle class="g-bg" cx="100" cy="100" r="84"/>
            <circle class="g-fg" cx="100" cy="100" r="84"/>
          </svg>
          <div class="spd"><b>0</b><span>KM/H</span></div>
          <div class="boostflag">BOOST</div>
        </div>
        <div class="toast"></div>
        <div class="count"></div>
      </div>
      <div class="touch hidden">
        <div class="tbtn steer" data-t="left">◀</div>
        <div class="tbtn steer" data-t="right">▶</div>
        <div class="tright">
          <div class="tbtn small" data-t="brake">BRAKE</div>
          <div class="tbtn" data-t="drift">DRIFT</div>
          <div class="tbtn boost" data-t="boost">BOOST</div>
        </div>
      </div>
      <div class="menu">
        <div class="brand">
          <div class="kicker">ARRAKIS · DESERT POWER</div>
          <h1 data-text="DUNESDAY">DUNESDAY</h1>
          <p class="tag">Ride the deep desert · Harvest the spice · Walk without rhythm</p>
        </div>
        <button class="go">PRESS START</button>
        <div class="pair">
          <div class="qr"><img alt="" /></div>
          <div class="pair-info">
            <div class="step">Phone controller</div>
            <div class="code">····</div>
            <div class="url"></div>
            <div class="status">Waiting for phone…</div>
          </div>
        </div>
        <div class="help">
          <span><b>PHONE</b> tilt to steer · auto-gas</span>
          <span><b>KEYS</b> WASD · SPACE drift · SHIFT boost · R reset</span>
          <span><b>PAD</b> stick · RT gas · RB drift · X boost</span>
        </div>
      </div>
      <div class="select hidden">
        <div class="sel-top">
          <button class="back">◀ BACK</button>
          <div class="sel-title">CHOOSE YOUR DRIVER</div>
        </div>
        <div class="sel-info">
          <div class="sel-num"></div>
          <div class="sel-name"></div>
          <div class="sel-tag"></div>
          <div class="sel-class"></div>
          <div class="stats"></div>
          <button class="confirm">RACE!</button>
          <div class="sel-hint">◀ ▶ tilt or arrows to choose · START to race</div>
        </div>
        <div class="roster"></div>
      </div>
      <div class="results hidden">
        <div class="res-head"><img class="res-face" alt="" /><h2>RESULTS</h2></div>
        <ol></ol>
        <div class="res-btns"><button class="again">RACE AGAIN</button><button class="change ghost">CHANGE DRIVER</button></div>
      </div>
      <button class="mute" title="Sound">♪</button>
    `;
    const q = <T extends HTMLElement>(s: string) => parent.querySelector(s) as T;
    for (const [k, s] of Object.entries({
      hud: '.hud', pn: '.pn', ps: '.ps', pt: '.pt', ln: '.ln', lt: '.lt', time: '.time', heat: '.heat-bar i', heatBox: '.heat',
      warn: '.warn', water: '.water i', spice: '.spice i', spd: '.spd b', gauge: '.g-fg', boostflag: '.boostflag', toast: '.toast', count: '.count',
      vignette: '.vignette', menu: '.menu', code: '.code', url: '.url', status: '.status', qr: '.qr img', results: '.results',
      list: '.results ol', touch: '.touch', go: '.go', again: '.again', change: '.change', mute: '.mute', board: '.board',
      banner: '.banner', select: '.select', roster: '.roster', selName: '.sel-name', selTag: '.sel-tag', selClass: '.sel-class',
      selNum: '.sel-num', stats: '.stats', confirm: '.confirm', back: '.back', resFace: '.res-face', ticks: '.ticks',
    })) this.el[k] = q(s);
    this.mini = q<HTMLCanvasElement>('.minimap').getContext('2d')!;
    this.linesCv = q<HTMLCanvasElement>('.speedlines');
    this.lines = this.linesCv.getContext('2d')!;
    this.el.ticks.innerHTML = Array.from({ length: 9 }, () => '<i></i>').join('');

    // roster cards
    this.el.roster.innerHTML = heroes.map((h, i) => `
      <button class="card" data-i="${i}" style="--a:${h.ui.a};--b:${h.ui.b}">
        <span class="card-bg"></span>
        <img alt="" />
        <span class="card-num">${h.livery.number}</span>
        <span class="card-name">${h.name}</span>
      </button>`).join('');
    this.el.roster.querySelectorAll<HTMLElement>('.card').forEach((c) => {
      c.addEventListener('click', () => this.onPick(Number(c.dataset.i)));
      c.addEventListener('dblclick', () => this.onConfirm());
    });
    this.el.confirm.addEventListener('click', () => this.onConfirm());
    this.el.back.addEventListener('click', () => this.onBack());
    const C = 2 * Math.PI * 84;
    this.el.gauge.style.strokeDasharray = `${C * 0.75} ${C}`;
  }

  get goButton() { return this.el.go; }
  get againButton() { return this.el.again; }
  get changeButton() { return this.el.change; }
  get muteButton() { return this.el.mute; }
  get touchRoot() { return this.el.touch; }

  showMenu(v: boolean) { this.el.menu.classList.toggle('hidden', !v); }
  showHud(v: boolean) { this.el.hud.classList.toggle('hidden', !v); if (!v) this.clearLines(); }
  showTouch(v: boolean) { this.el.touch.classList.toggle('hidden', !v); }
  showSelect(v: boolean) { this.el.select.classList.toggle('hidden', !v); }

  setPairing(code: string, url: string, qrDataUrl: string) {
    this.el.code.textContent = code;
    this.el.url.textContent = url.replace(/^https?:\/\//, '');
    (this.el.qr as HTMLImageElement).src = qrDataUrl;
  }
  setPairStatus(text: string, ok: boolean) {
    this.el.status.textContent = text;
    this.el.status.classList.toggle('ok', ok);
  }

  setPortraits(urls: string[]) {
    this.portraits = urls;
    this.el.roster.querySelectorAll<HTMLImageElement>('.card img').forEach((img, i) => { if (urls[i]) img.src = urls[i]; });
  }
  portrait(i: number) { return this.portraits[i] ?? ''; }

  setSelected(i: number) {
    const h = this.heroes[i];
    this.el.roster.querySelectorAll<HTMLElement>('.card').forEach((c, k) => c.classList.toggle('on', k === i));
    const card = this.el.roster.querySelector<HTMLElement>(`.card[data-i="${i}"]`);
    card?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
    const s = this.el.select;
    s.style.setProperty('--a', h.ui.a);
    s.style.setProperty('--b', h.ui.b);
    this.el.selName.textContent = h.name;
    this.el.selTag.textContent = h.tagline;
    this.el.selClass.textContent = CAR_CLASS[h.car];
    this.el.selNum.textContent = `#${h.livery.number}`;
    this.el.stats.innerHTML = STAT_NAMES.map(([k, n]) => `
      <div class="stat"><span>${n}</span><div class="pips">${Array.from({ length: 5 }, (_, j) => `<i class="${j < h.stats[k] ? 'f' : ''}"></i>`).join('')}</div></div>`).join('');
    const nm = this.el.selName;
    nm.classList.remove('in'); void nm.offsetWidth; nm.classList.add('in');
  }

  setRacers(r: { name: string; color: string; player: boolean }[]) { this.racers = r; this.lastOrder = ''; }

  countdown(text: string) {
    const c = this.el.count;
    c.textContent = text;
    c.setAttribute('data-text', text);
    c.classList.remove('pop');
    void c.offsetWidth;
    if (text) c.classList.add('pop');
  }

  toast(text: string, kind: 'good' | 'bad' | 'info' = 'info') {
    const t = this.el.toast;
    t.textContent = text;
    t.className = `toast ${kind}`;
    void t.offsetWidth;
    t.classList.add('show');
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => t.classList.remove('show'), 1500);
  }

  banner(title: string, sub: string, safe: boolean) {
    const b = this.el.banner;
    (b.querySelector('b') as HTMLElement).textContent = title;
    (b.querySelector('span') as HTMLElement).textContent = sub;
    b.className = `banner ${safe ? 'safe' : 'danger'}`;
    void b.offsetWidth;
    b.classList.add('show');
    clearTimeout(this.bannerTimer);
    this.bannerTimer = window.setTimeout(() => b.classList.remove('show'), 2600);
  }

  update(s: HudState) {
    this.el.pn.textContent = String(s.pos);
    this.el.ps.textContent = ord(s.pos);
    this.el.pt.textContent = `/${s.total}`;
    this.el.ln.textContent = String(Math.min(s.lap, s.laps));
    this.el.lt.textContent = `/${s.laps}`;
    this.el.time.textContent = fmtTime(s.time);
    const kmh = Math.round(s.speed * 3.6);
    this.el.spd.textContent = String(kmh);
    const C = 2 * Math.PI * 84;
    this.el.gauge.style.strokeDashoffset = String(C * 0.75 * (1 - Math.min(1, kmh / 220)));
    this.el.gauge.classList.toggle('boost', s.boosting);
    this.el.boostflag.classList.toggle('on', s.boosting);
    this.el.water.style.transform = `scaleX(${s.water / 100})`;
    this.el.spice.style.transform = `scaleX(${s.spice / 100})`;
    this.el.heat.style.transform = `scaleX(${s.heat / 100})`;
    this.el.heatBox.classList.toggle('hot', s.heat > 70);
    this.el.water.closest('.meter')!.classList.toggle('low', s.water < 30);
    this.el.warn.classList.toggle('show', s.danger > 0.05);
    this.el.vignette.style.opacity = String(Math.min(1, s.danger * 1.2));
    const key = s.order.join(',');
    if (key !== this.lastOrder && this.racers.length) {
      this.lastOrder = key;
      this.el.board.innerHTML = s.order.map((ci, k) => {
        const r = this.racers[ci];
        return `<li class="${r.player ? 'me' : ''}"><b>${k + 1}</b><i style="background:${r.color}"></i><span>${r.name}</span></li>`;
      }).join('');
    }
    this.drawSpeedLines(s.speed, s.boosting);
  }

  private clearLines() { this.lines.clearRect(0, 0, this.linesCv.width, this.linesCv.height); }

  private drawSpeedLines(speed: number, boosting: boolean) {
    const cv = this.linesCv;
    const w = innerWidth, h = innerHeight;
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    const g = this.lines;
    g.clearRect(0, 0, w, h);
    const k = Math.max(0, (speed - 32) / 22) + (boosting ? 0.7 : 0);
    if (k <= 0) return;
    const cx = w / 2, cy = h * 0.45;
    const n = Math.floor(16 + k * 30);
    g.lineCap = 'round';
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const r0 = Math.max(w, h) * (0.34 + Math.random() * 0.25);
      const len = 40 + Math.random() * 130 * k;
      g.strokeStyle = boosting ? `rgba(255,190,110,${0.1 + Math.random() * 0.2 * k})` : `rgba(255,240,220,${0.05 + Math.random() * 0.1 * k})`;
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
    const scale = 170 / Math.max(maxX - minX + pad * 2, maxZ - minZ + pad * 2);
    this.trackBounds = { minX: minX - pad, minZ: minZ - pad, scale };
    const cv = document.createElement('canvas');
    cv.width = cv.height = 200;
    const g = cv.getContext('2d')!;
    for (const r of rocks) {
      const [x, y] = this.toMini(r.x, r.z);
      g.fillStyle = 'rgba(150,95,60,0.35)';
      g.beginPath(); g.arc(x, y, r.r * scale, 0, Math.PI * 2); g.fill();
    }
    const path = () => { g.beginPath(); track.pts.forEach((p, i) => { const [x, y] = this.toMini(p.x, p.z); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.closePath(); };
    g.lineJoin = 'round';
    g.strokeStyle = 'rgba(20,10,4,0.7)'; g.lineWidth = 9; path(); g.stroke();
    g.strokeStyle = 'rgba(255,236,210,0.95)'; g.lineWidth = 4.5; path(); g.stroke();
    const [sx, sy] = this.toMini(track.pts[0].x, track.pts[0].z);
    g.fillStyle = '#fff'; g.fillRect(sx - 5, sy - 5, 10, 10);
    g.fillStyle = '#111'; g.fillRect(sx - 5, sy - 5, 5, 5); g.fillRect(sx, sy, 5, 5);
    this.miniBg = cv;
  }

  private toMini(x: number, z: number): [number, number] {
    const b = this.trackBounds;
    return [15 + (x - b.minX) * b.scale, 15 + (z - b.minZ) * b.scale];
  }

  drawMinimap(cars: { x: number; z: number; color: string; player: boolean }[], worm: { x: number; z: number; r: number } | null) {
    const g = this.mini;
    g.clearRect(0, 0, 200, 200);
    if (this.miniBg) g.drawImage(this.miniBg, 0, 0);
    if (worm) {
      const [x, y] = this.toMini(worm.x, worm.z);
      const t = performance.now() / 200;
      g.strokeStyle = `rgba(255,60,40,${0.5 + 0.5 * Math.sin(t)})`;
      g.lineWidth = 2.5;
      g.beginPath(); g.arc(x, y, 7 + 5 * Math.sin(t), 0, Math.PI * 2); g.stroke();
      g.fillStyle = '#ff3b28';
      g.beginPath(); g.arc(x, y, 3.5, 0, Math.PI * 2); g.fill();
    }
    for (const c of [...cars].sort((a, b) => Number(a.player) - Number(b.player))) {
      const [x, y] = this.toMini(c.x, c.z);
      g.fillStyle = c.color;
      g.strokeStyle = c.player ? '#fff' : 'rgba(0,0,0,0.7)';
      g.lineWidth = c.player ? 3 : 1.2;
      g.beginPath(); g.arc(x, y, c.player ? 6.5 : 4.5, 0, Math.PI * 2); g.fill(); g.stroke();
    }
  }

  showResults(list: Standing[], face: string) {
    this.el.results.classList.remove('hidden');
    (this.el.resFace as HTMLImageElement).src = face;
    this.el.resFace.style.display = face ? '' : 'none';
    this.el.list.innerHTML = list.map((s, i) => `
      <li class="${s.isPlayer ? 'me' : ''} ${i < 3 ? 'p' + (i + 1) : ''}" style="animation-delay:${i * 70}ms">
        <span class="rk">${i + 1}</span>
        <span class="sw" style="background:${s.color}"></span>
        <span class="nm">${s.name}</span>
        <span class="sc">${s.isPlayer ? `${s.score.toLocaleString()} PTS` : ''}</span>
        <span class="tm">${s.time === null ? 'DNF' : fmtTime(s.time)}</span>
      </li>`).join('');
  }
  hideResults() { this.el.results.classList.add('hidden'); }
}
