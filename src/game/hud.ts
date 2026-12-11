import type { AudioMix } from './audio';
import { TIER_NAME, formatPrice, type Tier as HeroTier } from '../shared/catalog';
import type { Track, RockZone } from './world';
import type { Hero } from './heroes';
import { ABILITIES } from './abilities';
import { MAP } from './maps';
import { rankOf } from '../shared/ranks';

const W = MAP.words;
import { loadBtnSize, sizePanelHtml, bindSizePanel, type BtnSize } from '../btnsize';

const ord = (n: number) => (n === 1 ? 'ST' : n === 2 ? 'ND' : n === 3 ? 'RD' : 'TH');
export const fmtTime = (s: number) => {
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${m}:${r.toFixed(2).padStart(5, '0')}`;
};

export interface HudState {
  pos: number; total: number; lap: number; laps: number; time: number;
  speed: number; spice: number; heat: number;
  boosting: boolean; danger: number; order: number[]; armor: number; ko: boolean;
  honour: number; // 0..100 (Fremen honour toward the Maker Trial)
}

export interface Standing { name: string; color: string; time: number | null; estimate: boolean; mine: boolean; score: number | null; racing: boolean; lap?: string }
export interface LobbyPlayer { name: string; color: string; device: string; mine: boolean; host: boolean; hero?: string; ping?: number | null }
export interface VsPlayer { name: string; rating: number; hero?: string; status: string }
export interface Viewport { x: number; y: number; w: number; h: number }

const CAR_CLASS: Record<string, string> = { apex: 'APEX RALLY RAIDER', raptor: 'RAPTOR TROPHY TRUCK', viper: 'SANDVIPER BUGGY', mammoth: 'MAMMOTH MONSTER RIG' };
const STAT_NAMES: [keyof Hero['stats'], string][] = [['speed', 'SPEED'], ['accel', 'ACCEL'], ['handling', 'HANDLING'], ['boost', 'BOOST']];

/** Small per-player overlay used in split-screen. */
class Panel {
  readonly el: HTMLElement;
  private t = 0;
  constructor(parent: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'vp';
    this.el.innerHTML = `
      <div class="vp-top"><b class="vp-name"></b><span class="vp-pos"></span><span class="vp-lap"></span></div>
      <div class="vp-bars"><i class="a"></i><i class="s"></i><i class="h"></i></div>
      <div class="vp-warn">${MAP.words.sign}</div>
      <div class="vp-toast"></div>`;
    parent.appendChild(this.el);
  }
  place(v: Viewport, name: string, color: string) {
    Object.assign(this.el.style, { left: `${v.x}px`, top: `${v.y}px`, width: `${v.w}px`, height: `${v.h}px` });
    this.el.classList.toggle('small', v.w < 440 || v.h < 260); // 6-8 players: tighter text
    const n = this.el.querySelector('.vp-name') as HTMLElement;
    n.textContent = name;
    n.style.color = color;
  }
  update(s: HudState) {
    (this.el.querySelector('.vp-pos') as HTMLElement).textContent = `${s.pos}${ord(s.pos)}/${s.total}`;
    (this.el.querySelector('.vp-lap') as HTMLElement).textContent = `LAP ${Math.min(s.lap, s.laps)}/${s.laps}`;
    const bars = this.el.querySelectorAll<HTMLElement>('.vp-bars i');
    bars[0].style.transform = `scaleX(${Math.max(0, s.armor) / 100})`;
    bars[1].style.transform = `scaleX(${s.spice / 100})`;
    bars[2].style.transform = `scaleX(${s.heat / 100})`;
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
  private bannerTimer = 0;
  private trackBounds = { minX: 0, minZ: 0, scale: 1 };
  private miniBg: HTMLCanvasElement | null = null;
  private portraits: string[] = [];
  private racers: { name: string; color: string; player: boolean }[] = [];
  private lastOrder = '';
  onPick: (i: number) => void = () => {};
  onConfirm: () => void = () => {};
  /** TRY FREE on a locked driver (one race per driver per device). */
  onTry: () => void = () => {};
  onBack: () => void = () => {};
  readonly selectColumns: number;
  private panels: Panel[] = [];
  split = false;

  constructor(parent: HTMLElement, private heroes: Hero[]) {
    this.root = parent;
    this.selectColumns = heroes.length;
    parent.innerHTML = `
      <canvas class="speedlines"></canvas>
      <div class="vignette"></div>
      <div class="goedge"></div>
      <div class="panels"></div>
      <div class="hud hidden">
        <div class="tl">
          <div class="pos"><span class="pn">1</span><span class="ps">ST</span><span class="pt">/8</span></div>
          <div class="lapbox"><span class="lbl">LAP</span><b class="ln">1</b><span class="lt">/3</span></div>
          <div class="time">0:00.00</div>
          <ol class="board"></ol>
        </div>
        <div class="tc">
          <div class="heat"><div class="heat-label"><i class="worm-ico${MAP.creature === 'leviathan' ? ' lev-ico' : ''}"></i>${W.sign}</div><div class="heat-bar"><i></i><div class="ticks"></div></div></div>
          <div class="warn">⚠ ${W.creature} ⚠</div>
          <div class="banner"><b></b><span></span></div>
        </div>
        <canvas class="minimap" width="200" height="200"></canvas>
        <div class="bl">
          <div class="meter armor"><span>HEALTH</span><div class="bar"><i></i></div></div>
          <div class="meter spice"><span>BOOST</span><div class="bar"><i></i></div></div>
          <div class="meter honour"><span>${W.honour}</span><div class="bar"><i></i></div></div>
        </div>
        <div class="br">
          <svg class="gauge" viewBox="0 0 200 200">
            <circle class="g-bg" cx="100" cy="100" r="84"/>
            <circle class="g-fg" cx="100" cy="100" r="84"/>
          </svg>
          <div class="spd"><b>0</b><span>KM/H</span></div>
          <div class="boostflag">BOOST</div>
        </div>
        <div class="ability hidden">
          <div class="ab-dial">
            <svg class="ab-ring" viewBox="0 0 120 120"><circle class="ab-bg" cx="60" cy="60" r="52"/><circle class="ab-fg" cx="60" cy="60" r="52"/></svg>
            <img class="ab-icon" alt="" />
            <div class="ab-state"></div>
          </div>
          <div class="ab-btns">
            <button class="ab-btn ab-atk" data-m="atk"><kbd>Q</kbd><i>⚔</i><span></span></button>
            <button class="ab-btn ab-def" data-m="def"><kbd>E</kbd><i>🛡</i><span></span></button>
            <button class="ab-btn ab-thump" data-m="thump"><kbd>T</kbd><i>⬇</i><span>${W.thumper}</span></button>
          </div>
        </div>
        <div class="trial hidden">
          <b class="tr-title"></b>
          <span class="tr-sub"></span>
          <div class="tr-ring"><i class="tr-target"></i><i class="tr-close"></i><em class="tr-key"></em></div>
        </div>
        <div class="toast"></div>
        <div class="count"></div>
      </div>
      <div class="touch hidden">
        <div class="tbtn steer" data-t="left">◀</div>
        <div class="tbtn steer" data-t="right">▶</div>
        <div class="tbtn tilt-toggle">TILT</div>
        <div class="twheel">
          <div class="tbtn tw-big" data-t="boost"><b>BOOST</b></div>
          <div class="tbtn tw-slot" data-t="brake"><i>■</i><b>BRAKE</b></div>
          <div class="tbtn tw-slot" data-t="drift"><i>↯</i><b>DRIFT</b></div>
          <div class="tbtn tw-slot tw-power" data-m="atk"><i>⚔</i><b class="tw-atk">ATTACK</b></div>
          <div class="tbtn tw-slot tw-power" data-m="def"><i>🛡</i><b class="tw-def">DEFEND</b></div>
          <div class="tbtn tw-slot tw-thump" data-m="thump"><i>⬇</i><b>${W.thumper}</b></div>
        </div>
      </div>
      <div class="menu">
        <div class="brand">
          <div class="kicker">ARRAKIS · DESERT POWER</div>
          <h1 data-text="DUNESDAY">DUNESDAY</h1>
          <p class="tag">Ride the deep desert · Harvest the spice · Walk without rhythm</p>
        </div>
        <div class="m-top"><div class="acct-mount"></div></div>
        <section class="m-play">
          <button class="go">START RACE</button>
          <div class="waithost hidden">Waiting for the host to start…</div>
          <div class="menu-btns">
            <button class="mapbtn pick"><span>MAP</span><b class="map-name"></b></button>
            <button class="driver pick"><span>DRIVER</span><b class="driver-name"></b></button>
          </div>
          <button class="rankedbtn"><b>⚔ RANKED 1V1</b><span>Real players only · climbs the leaderboard</span></button>
        </section>
        <section class="m-friends lobby">
          <div class="mf-head"><b>PLAY WITH FRIENDS</b><span class="pcount"></span></div>
          <div class="pmode" role="radiogroup" aria-label="How friends play">
            <button class="pm" data-pm="screen" role="radio" title="Every friend races on their own phone or laptop"><b>OWN SCREENS</b><span>each on their phone / laptop</span></button>
            <button class="pm" data-pm="pad" role="radio" title="Phones become controllers; up to 8 players share this screen"><b>THIS SCREEN</b><span>phones = controllers · split</span></button>
          </div>
          <div class="pair">
            <div class="qr"><img alt="QR code to join" /></div>
            <div class="pair-info">
              <div class="step scan">Scan to race on your own phone</div>
              <div class="code" title="Session code">····</div>
              <div class="url"></div>
              <button class="ipnext hidden">wrong address? try next</button>
            </div>
          </div>
          <div class="players">
            <ul class="plist"></ul>
            <div class="m-opts">
              <button class="botsbtn ghost small" title="Fill the grid with AI drivers">BOTS: <b>NORMAL</b></button>
              <div class="join">
                <input class="joincode" maxlength="4" placeholder="CODE" autocomplete="off" autocapitalize="characters" spellcheck="false" aria-label="Session code to join" />
                <button class="joinbtn">JOIN</button>
              </div>
            </div>
          </div>
        </section>
        <section class="m-ranked hidden">
          <div class="rk-badge">RANKED 1V1</div>
          <div class="rk-lobby">
            <div class="rk-emblem"><i class="rk-ico">◇</i></div>
            <b class="rk-rank">ROOKIE</b>
            <div class="rk-rating"><b>1000</b><span>RATING</span><em class="rk-rec"></em></div>
            <div class="rk-bar" aria-hidden="true"><i></i></div>
            <span class="rk-next"></span>
          </div>
          <div class="rk-search hidden">
            <b class="rk-title">SEARCHING</b>
            <span class="rk-timer">0:00</span>
            <span class="rk-sub">Looking for a racer near your rating</span>
            <div class="rk-dots"><i></i><i></i><i></i></div>
            <button class="rk-bot ghost small hidden">RACE A BOT WHILE IT'S QUIET · UNRATED</button>
          </div>
          <button class="rk-start">START</button>
          <button class="rk-padbtn ghost small">📱 STEER WITH YOUR PHONE</button>
          <div class="rk-pad hidden"><img alt="QR code: use your phone as this screen's controller" /><span>Scan with your phone — it becomes the controller, this screen stays the view. One phone per screen.</span></div>
          <button class="rk-leave ghost small">BACK</button>
        </section>
        <footer class="m-foot">
          <div class="app-btns">
            <button class="howto ghost small">? HOW TO PLAY</button>
            <button class="gfx ghost small">GRAPHICS: <b class="gfx-name"></b></button>
            <button class="fs ghost small" title="Full screen (F)">⛶ FULL SCREEN</button>
            <button class="install ghost small hidden">⤓ INSTALL APP</button>
            <button class="btnsz ghost small">BUTTON SIZE</button>
          </div>
          <div class="help">
            <span><b>KEYS</b> WASD · SPACE drift · SHIFT boost · Q/E powers · T ${MAP.words.thumper.toLowerCase()} · R reset</span>
            <span><b>PAD</b> stick · RT gas · RB drift · X boost</span>
          </div>
        </footer>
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
          <div class="sel-powers" aria-label="Powers"></div>
          <div class="sel-tier"></div>
          <div class="sel-actions"><button class="confirm">LOCK IN</button><button class="trybtn hidden">TRY FREE · 1 RACE</button></div>
          <div class="sel-hint">◀ ▶ tilt or arrows to choose · ENTER to lock in</div>
        </div>
        <div class="roster"></div>
      </div>
      <div class="results hidden">
        <div class="res-head"><img class="res-face" alt="" /><h2>RESULTS</h2></div>
        <ol></ol>
        <div class="res-join hidden"><img alt="QR code to join this session" /><div><span>FRIENDS JOIN THE NEXT RACE</span><b></b><em></em></div></div>
        <div class="res-btns"><button class="again">RACE AGAIN</button><button class="change ghost">CHANGE DRIVER</button><button class="leaverk ghost hidden">BACK TO LOBBY</button></div>
        <div class="res-rank hidden"></div>
        <div class="res-wait hidden"><span></span><button class="endnow ghost small hidden">END RACE NOW</button></div>
        <div class="waithost2 hidden">Waiting for the host…</div>
      </div>
      <div class="versus hidden" role="dialog" aria-label="Ranked match">
        <div class="vs-head"><span class="vs-kicker">RANKED 1V1</span><b class="vs-title">MATCH FOUND</b></div>
        <div class="vs-row">
          <div class="vs-p vs-me"></div>
          <div class="vs-mid"><b>VS</b><div class="vs-ring"><svg viewBox="0 0 44 44" aria-hidden="true"><circle cx="22" cy="22" r="19"/><circle class="vs-arc" cx="22" cy="22" r="19"/></svg><span class="vs-secs">10</span></div></div>
          <div class="vs-p vs-opp"></div>
        </div>
        <div class="vs-actions"><button class="vs-accept">ACCEPT</button><button class="vs-driver ghost hidden">CHANGE DRIVER</button><button class="vs-decline ghost small">DECLINE</button></div>
        <span class="vs-note"></span>
      </div>
      <div class="soundhint hidden">🔇 Click anywhere to turn on sound</div>
      <button class="mute" title="Sound">♪</button>
      <button class="fsbtn" title="Full screen (F)">⛶</button>
      <div class="sizer hidden"></div>
    `;
    const q = <T extends HTMLElement>(s: string) => parent.querySelector(s) as T;
    for (const [k, s] of Object.entries({
      hud: '.hud', pn: '.pn', ps: '.ps', pt: '.pt', ln: '.ln', lt: '.lt', time: '.time', heat: '.heat-bar i', heatBox: '.heat',
      warn: '.warn', spice: '.spice i', spd: '.spd b', gauge: '.g-fg', boostflag: '.boostflag', toast: '.toast', count: '.count',
      vignette: '.vignette', menu: '.menu', code: '.code', url: '.url', qr: '.qr img', results: '.results', armor: '.armor i', honour: '.honour i',
      plist: '.plist', pcount: '.pcount', waithost: '.waithost', waithost2: '.waithost2', joincode: '.joincode', joinbtn: '.joinbtn',
      ipnext: '.ipnext', panels: '.panels', soundhint: '.soundhint', tiltToggle: '.tilt-toggle', minimap: '.minimap',
      driver: '.driver', driverName: '.driver-name', gfx: '.gfx', gfxName: '.gfx-name', fs: '.fs', fsbtn: '.fsbtn', install: '.install',
      list: '.results ol', touch: '.touch', go: '.go', again: '.again', change: '.change', mute: '.mute', board: '.board',
      banner: '.banner', select: '.select', roster: '.roster', selName: '.sel-name', selTag: '.sel-tag', selClass: '.sel-class',
      selNum: '.sel-num', stats: '.stats', confirm: '.confirm', back: '.back', resFace: '.res-face', ticks: '.ticks',
    })) this.el[k] = q(s);
    this.mini = q<HTMLCanvasElement>('.minimap').getContext('2d')!;
    this.linesCv = q<HTMLCanvasElement>('.speedlines');
    this.lines = this.linesCv.getContext('2d')!;
    this.el.ticks.innerHTML = Array.from({ length: 9 }, () => '<i></i>').join('');
    q('.howto').addEventListener('click', () => this.howToPlay());

    // roster cards
    this.el.roster.innerHTML = heroes.map((h, i) => `
      <button class="card" data-i="${i}" style="--a:${h.ui.a};--b:${h.ui.b}">
        <span class="card-bg"></span>
        <img alt="" />
        <span class="card-num">${h.livery.number}</span>
        <span class="card-name">${h.name}</span>
        <span class="card-lock"></span>
      </button>`).join('');
    this.el.roster.querySelectorAll<HTMLElement>('.card').forEach((c) => {
      c.addEventListener('click', () => this.onPick(Number(c.dataset.i)));
      c.addEventListener('dblclick', () => this.onConfirm());
    });
    this.el.confirm.addEventListener('click', () => this.onConfirm());
    this.el.select.querySelector('.trybtn')!.addEventListener('click', () => this.onTry());
    this.el.back.addEventListener('click', () => this.onBack());
    const C = 2 * Math.PI * 84;
    this.el.gauge.style.strokeDasharray = `${C * 0.75} ${C}`;
    // the thumb wheel's power buttons (phones playing on their own screen)
    this.el.touch.querySelectorAll<HTMLElement>('[data-m]').forEach((b) => b.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation();
      b.classList.add('on');
      navigator.vibrate?.(18);
      this.onAbility(b.dataset.m as 'atk' | 'def' | 'thump');
    }));
    this.el.touch.querySelectorAll<HTMLElement>('[data-m]').forEach((b) => {
      const off = () => b.classList.remove('on');
      b.addEventListener('pointerup', off); b.addEventListener('pointercancel', off); b.addEventListener('pointerleave', off);
    });
    addEventListener('resize', () => requestAnimationFrame(() => this.layoutWheel()));
    // button sizes: the panel opens over the lobby with the touch controls showing, so you see them change
    const sizer = q<HTMLElement>('.sizer');
    sizer.innerHTML = sizePanelHtml();
    const close = () => {
      sizer.classList.add('hidden');
      this.root.classList.remove('sizing');
      if (this.touchWasHidden) this.el.touch.classList.add('hidden');
    };
    const showSize = bindSizePanel(sizer, () => this.btn, (b) => { this.btn = b; this.layoutWheel(); }, close);
    q<HTMLElement>('.btnsz').addEventListener('click', () => {
      this.touchWasHidden = this.el.touch.classList.contains('hidden');
      this.el.touch.classList.remove('hidden');
      this.root.classList.add('sizing');
      sizer.classList.remove('hidden');
      showSize();
      this.layoutWheel();
    });
  }
  private btn: BtnSize = loadBtnSize();
  private touchWasHidden = true;

  /**
   * Phones: BOOST under the right thumb in the corner, everything else (brake, drift, both powers, the
   * thumper) on an arc around it, each one roll of the thumb away, so you never have to look down.
   */
  private safeProbe: HTMLDivElement | null = null;
  layoutWheel() {
    const wheel = this.el.touch.querySelector<HTMLElement>('.twheel');
    if (!wheel || this.el.touch.classList.contains('hidden')) return;
    const H = innerHeight, W = innerWidth;
    const u = Math.min(H, W * 0.6) / 100;
    const { all, big: bigK } = this.btn;
    this.el.touch.style.setProperty('--ts', String(all)); // the steering pads follow the same size
    const bigD = 31 * u * all * bigK, small = 15 * u * all;
    const R = Math.max(bigD / 2 + 8.5 * u * all + small / 2, small * 1.95);
    // safe-area insets (notch, home bar): CSS knows them, JS has to measure them
    if (!this.safeProbe) {
      this.safeProbe = document.createElement('div');
      this.safeProbe.style.cssText = 'position:fixed;right:0;bottom:0;width:var(--safe-r);height:var(--safe-b);visibility:hidden;pointer-events:none';
      this.root.appendChild(this.safeProbe);
    }
    const sr = this.safeProbe.offsetWidth, sb = this.safeProbe.offsetHeight;
    const cx = W - sr - bigD / 2 - 3.5 * u, cy = H - sb - bigD / 2 - 2.5 * u;
    const big = wheel.querySelector<HTMLElement>('.tw-big')!;
    Object.assign(big.style, { left: `${cx - bigD / 2}px`, top: `${cy - bigD / 2}px`, width: `${bigD}px`, height: `${bigD}px` });
    big.style.setProperty('--s', `${bigD}px`);
    const slots = [...wheel.querySelectorAll<HTMLElement>('.tw-slot')];
    const a0 = 192, a1 = 76;
    slots.forEach((b, k) => {
      const a = ((a0 + ((a1 - a0) * k) / (slots.length - 1)) * Math.PI) / 180;
      const x = cx + Math.cos(a) * R, y = cy - Math.sin(a) * R;
      Object.assign(b.style, { left: `${x - small / 2}px`, top: `${y - small / 2}px`, width: `${small}px`, height: `${small}px` });
      b.style.setProperty('--s', `${small}px`);
    });
  }

  get goButton() { return this.el.go; }
  get againButton() { return this.el.again; }
  get changeButton() { return this.el.change; }
  get muteButton() { return this.el.mute; }
  get touchRoot() { return this.el.touch; }
  get joinButton() { return this.el.joinbtn; }
  get joinInput() { return this.el.joincode as HTMLInputElement; }
  get ipNextButton() { return this.el.ipnext; }
  get tiltToggle() { return this.el.tiltToggle; }
  get driverButton() { return this.el.driver; }
  get gfxButton() { return this.el.gfx; }
  get fullscreenButtons() { return [this.el.fs, this.el.fsbtn]; }
  get installButton() { return this.el.install; }
  /** A short explanation in a dismissable card (install steps and the like). */
  /** The lobby heading's small lines, in the map's words. */
  setBrand(kicker: string, tag: string) {
    this.root.querySelector('.brand .kicker')!.textContent = kicker;
    this.root.querySelector('.brand .tag')!.textContent = tag;
  }

  /** The lobby's MAP button: the current map, and whether this screen may change it (the host picks for everyone). */
  setMap(name: string, canPick: boolean) {
    const b = this.root.querySelector<HTMLButtonElement>('.mapbtn')!;
    b.querySelector('.map-name')!.textContent = name;
    b.classList.toggle('locked', !canPick);
    b.title = canPick ? 'Choose the map' : 'The host picks the map';
  }
  onMapButton(f: () => void) { this.root.querySelector('.mapbtn')!.addEventListener('click', f); }

  /** The map picker: one big card per map — art, what's out there, and who decides. */
  pickMap(maps: { id: string; name: string; tag: string; facts: string[] }[], current: string, canPick: boolean, choose: (id: string) => void) {
    const m = document.createElement('div');
    m.className = 'modal mapmodal';
    m.innerHTML = `<div class="sheet maps"><div class="maps-head"><h3>CHOOSE THE MAP</h3><p class="note"></p></div><div class="mapcards"></div><button class="x ghost small" aria-label="Close">✕</button></div>`;
    m.querySelector('.note')!.textContent = canPick ? 'Everyone in your session races where you pick.' : 'The host picks the map for everyone in the session.';
    const cards = m.querySelector('.mapcards')!;
    for (const mp of maps) {
      const here = mp.id === current;
      const c = document.createElement('button');
      c.className = `mapcard map-${mp.id}${here ? ' on' : ''}`;
      c.disabled = !canPick && !here;
      c.innerHTML = `<i class="swatch"><em class="mc-flag"></em></i><div class="mc-body"><b></b><span class="mc-tag"></span><ul></ul><strong class="mc-go"></strong></div>`;
      c.querySelector('b')!.textContent = mp.name;
      c.querySelector('.mc-tag')!.textContent = mp.tag;
      c.querySelector('.mc-flag')!.textContent = here ? 'RACING HERE' : '';
      c.querySelector('.mc-go')!.textContent = here ? 'KEEP THIS MAP' : canPick ? 'TRAVEL HERE ▸' : 'HOST DECIDES';
      const ul = c.querySelector('ul')!;
      for (const f of mp.facts) { const li = document.createElement('li'); li.textContent = f; ul.appendChild(li); }
      c.addEventListener('click', () => { close(); if (!here) choose(mp.id); });
      cards.appendChild(c);
    }
    const close = () => m.remove();
    m.addEventListener('pointerdown', (e) => { if (e.target === m) close(); });
    m.querySelector('.x')!.addEventListener('click', close);
    document.body.appendChild(m);
    (cards.querySelector('.mapcard:not(.on):not(:disabled)') as HTMLElement | null)?.focus({ preventScroll: true });
  }

  /** The rules in plain words: one card, a line per thing on the screen. */
  howToPlay() {
    const W = MAP.words, lev = MAP.creature === 'leviathan';
    const it = lev ? 'the leviathan' : 'the worm';
    const rules: [string, string][] = [
      ['RACE', '3 laps. First over the line wins. Arrows on the road show the way.'],
      ['BOOST', `Hold SHIFT (or NOS). The bar refills on its own; ${lev ? 'aether' : 'spice'} on the road tops it up.`],
      ['POWERS', 'When the dial is full: Q to attack, E to defend.'],
      ['HEALTH', `Rams and powers hurt. At zero you're out for a moment, then straight back. Glowing blue caches by the road heal you.`],
      [W.sign, `Driving fast in the open fills it. When it's full, ${it} comes for you: swerve, or get ${lev ? 'under cover' : 'onto rock'}.`],
      ['RIDE', `Big jumps, clean runs and near misses fill it. When it's full, press T (${W.thumper}), tap when it turns green, and steer ${it} into rivals. BRAKE jumps off.`],
    ];
    if (lev) {
      rules.push(['MOONFALL', 'A gold ring on the road means a rock is about to land there. Steer out of it.']);
      rules.push(['PORTALS', 'Rings of sparks hide off the racing line. Drive through one to jump ahead with a boost.']);
    }
    const m = document.createElement('div');
    m.className = 'modal howmodal';
    m.innerHTML = `<div class="sheet how"><h3>HOW TO PLAY</h3><dl></dl><p class="note">Phone controller: the same buttons are on the right, steering on the left.</p><button class="x ghost small" aria-label="Close">✕</button></div>`;
    const dl = m.querySelector('dl')!;
    for (const [k, v] of rules) {
      const dt = document.createElement('dt'); dt.textContent = k;
      const dd = document.createElement('dd'); dd.textContent = v;
      dl.append(dt, dd);
    }
    const close = () => m.remove();
    m.addEventListener('pointerdown', (e) => { if (e.target === m) close(); });
    m.querySelector('.x')!.addEventListener('click', close);
    document.body.appendChild(m);
  }

  /** Full-screen card while the page reloads into another map. */
  travel(name: string) {
    const d = document.createElement('div');
    d.className = 'travel';
    d.innerHTML = '<span>TRAVELLING TO</span><b></b>';
    d.querySelector('b')!.textContent = name;
    document.body.appendChild(d);
  }

  info(title: string, text: string) {
    const m = document.createElement('div');
    m.className = 'modal';
    m.innerHTML = `<div class="sheet"><h3></h3><p class="note"></p><button class="x ghost small" aria-label="Close">✕</button></div>`;
    m.querySelector('h3')!.textContent = title;
    m.querySelector('.note')!.textContent = text;
    const close = () => m.remove();
    m.addEventListener('pointerdown', (e) => { if (e.target === m) close(); });
    m.querySelector('.x')!.addEventListener('click', close);
    document.body.appendChild(m);
  }
  /** Tapped ATTACK or DEFEND on the ability dial. */
  onAbility: (mode: 'atk' | 'def' | 'thump') => void = () => {};
  private abKey = '';
  private abBound = false;
  /**
   * The hero ability dial (left side): the ring fills as the charge builds; when it's full the
   * dial glows and both moves light up. While riding a worm it counts the ride down instead.
   */
  setAbility(s: { icon: string; atk: string; def: string; charge: number; ready: boolean; active: boolean; ride: number; color: string; thumper?: boolean; honour?: number } | null) {
    const el = this.root.querySelector<HTMLElement>('.ability');
    if (!el) return;
    el.classList.toggle('hidden', !s);
    if (!s) return;
    if (!this.abBound) {
      this.abBound = true;
      el.querySelectorAll<HTMLElement>('.ab-btn').forEach((b) => b.addEventListener('pointerdown', (e) => {
        e.preventDefault(); e.stopPropagation();
        this.onAbility(b.dataset.m as 'atk' | 'def' | 'thump');
      }));
    }
    const key = `${s.icon}|${s.atk}|${s.def}|${s.color}`;
    if (key !== this.abKey) {
      this.abKey = key;
      (el.querySelector('.ab-icon') as HTMLImageElement).src = s.icon;
      el.querySelector('.ab-atk span')!.textContent = s.atk;
      el.querySelector('.ab-def span')!.textContent = s.def;
      el.style.setProperty('--ab', s.color);
    }
    const riding = s.ride > 0;
    const k = riding ? s.ride : s.charge;
    const C = 2 * Math.PI * 52;
    const fg = el.querySelector<SVGCircleElement>('.ab-fg')!;
    fg.style.strokeDasharray = `${C}`;
    fg.style.strokeDashoffset = String(C * (1 - Math.max(0, Math.min(1, k))));
    el.classList.toggle('ready', s.ready && !riding);
    el.classList.toggle('active', s.active && !riding);
    el.classList.toggle('riding', riding);
    el.classList.toggle('thumper', !!s.thumper);
    el.querySelector('.ab-state')!.textContent = riding ? 'RIDING' : s.ready ? 'READY' : `${Math.floor(s.charge * 100)}%`;
    // the phone thumb wheel
    const tw = this.el.touch;
    tw.style.setProperty('--ab', s.color);
    tw.style.setProperty('--k', String(Math.max(0, Math.min(1, s.charge))));
    tw.style.setProperty('--hk', String(Math.max(0, Math.min(1, (s.honour ?? 0) / 100))));
    tw.classList.toggle('ab-ready', s.ready && !riding);
    tw.classList.toggle('ab-active', s.active && !riding);
    tw.classList.toggle('ab-riding', riding);
    tw.classList.toggle('ab-thumper', !!s.thumper);
    if (key !== this.twKey) {
      this.twKey = key;
      tw.querySelector('.tw-atk')!.textContent = s.atk;
      tw.querySelector('.tw-def')!.textContent = s.def;
    }
  }
  private twKey = '';
  /**
   * The Maker Trial overlay: a title, a hint, and (in the last moment) a ring closing on the target.
   * `ring` = how far the closing ring still is from the target (1 = just appeared, 0 = strike now).
   */
  private trialOn = false;
  setTrial(s: { title: string; sub: string; ring: number | null; key: string; state?: 'ok' | 'bad' | 'go' } | null) {
    const el = this.root.querySelector<HTMLElement>('.trial');
    if (!el) return;
    this.trialOn = !!s;
    this.root.classList.toggle('trial-on', !!s); // the section banner steps aside for the trial's own text
    el.classList.toggle('hidden', !s);
    if (!s) { this.el.touch.classList.remove('hook'); this.root.classList.remove('trial-go'); return; }
    this.root.classList.toggle('trial-go', s.state === 'go');
    el.querySelector('.tr-title')!.textContent = s.title;
    el.querySelector('.tr-sub')!.textContent = s.sub;
    el.querySelector('.tr-key')!.textContent = s.ring !== null || s.state ? s.key : '';
    el.classList.toggle('go', s.state === 'go');
    const ring = el.querySelector<HTMLElement>('.tr-ring')!;
    ring.style.visibility = s.ring !== null || s.state ? 'visible' : 'hidden';
    ring.style.setProperty('--k', String(1 + 1.6 * Math.max(0, s.ring ?? 0)));
    el.classList.toggle('ok', s.state === 'ok');
    el.classList.toggle('bad', s.state === 'bad');
    this.el.touch.classList.toggle('hook', s.state === 'go');
  }
  setGfx(label: string) { this.el.gfxName.textContent = label; }
  soundHint(v: boolean) { this.el.soundhint.classList.toggle('hidden', !v); }
  setDriver(name: string, color: string) { this.el.driverName.textContent = name; this.el.driverName.style.color = color; }

  showMenu(v: boolean) { this.el.menu.classList.toggle('hidden', !v); }
  showHud(v: boolean) { this.el.hud.classList.toggle('hidden', !v); if (!v) this.clearLines(); }
  showTouch(v: boolean) {
    const was = !this.el.touch.classList.contains('hidden');
    this.el.touch.classList.toggle('hidden', !v);
    if (v && !was) this.layoutWheel();
  }
  showSelect(v: boolean) { this.el.select.classList.toggle('hidden', !v); }

  /** How phones that scan the code play: as controllers for split screen here, or as their own screens. */
  setPhoneMode(m: 'pad' | 'screen', pads: number) {
    this.root.querySelectorAll<HTMLElement>('.pm').forEach((b) => {
      const on = b.dataset.pm === m;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    });
    this.root.querySelector('.step.scan')!.textContent = m === 'pad'
      ? `Scan with each phone · ${pads}/8 controllers`
      : 'Friends scan this, or type the code';
  }
  onPhoneMode(f: (m: 'pad' | 'screen') => void) {
    this.root.querySelectorAll<HTMLElement>('.pm').forEach((b) => b.addEventListener('click', () => f(b.dataset.pm as 'pad' | 'screen')));
  }

  setPairing(code: string, url: string, qrDataUrl: string, moreIps: boolean) {
    this.el.code.textContent = code;
    this.el.url.textContent = url.replace(/^https?:\/\//, '');
    (this.el.qr as HTMLImageElement).src = qrDataUrl;
    this.el.ipnext.classList.toggle('hidden', !moreIps);
  }

  /** The session's join code + QR under the results (not in ranked: nobody else can join those). */
  setResultsJoin(code: string, url: string, qrDataUrl: string) {
    const j = this.el.results.querySelector('.res-join') as HTMLElement;
    (j.querySelector('img') as HTMLImageElement).src = qrDataUrl;
    (j.querySelector('b') as HTMLElement).textContent = code;
    (j.querySelector('em') as HTMLElement).textContent = url.replace(/^https?:\/\//, '');
    j.dataset.ready = '1';
    this.syncResultsJoin();
  }
  private resRanked = false;
  private syncResultsJoin() {
    const j = this.el.results.querySelector('.res-join') as HTMLElement;
    j.classList.toggle('hidden', this.resRanked || j.dataset.ready !== '1');
  }

  /** Party lobby vs ranked: the friends card swaps for the ranked card (your rank, START / searching). */
  setRanked(state: { on: boolean; stage?: 'idle' | 'search'; rating?: number; played?: number; wins?: number; searchS?: number }) {
    const m = this.el.menu;
    m.classList.toggle('is-ranked', state.on);
    const card = m.querySelector('.m-ranked') as HTMLElement;
    card.classList.toggle('hidden', !state.on);
    if (!state.on) return;
    const q = <T extends HTMLElement>(sel: string) => card.querySelector(sel) as T;
    const searching = state.stage === 'search';
    q('.rk-lobby').classList.toggle('hidden', searching);
    q('.rk-search').classList.toggle('hidden', !searching);
    q('.rk-start').classList.toggle('hidden', searching);
    q('.rk-leave').textContent = searching ? 'CANCEL' : 'BACK';
    card.classList.toggle('searching', searching);
    if (searching) {
      const t = Math.max(0, Math.floor(state.searchS ?? 0));
      q('.rk-timer').textContent = `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
      q('.rk-sub').textContent = t >= 45 ? 'Nobody\'s searching right now' : t >= 30 ? 'Widening the search — anyone online' : 'Looking for a racer near your rating';
      q('.rk-bot').classList.toggle('hidden', t < 45);
      return;
    }
    const rating = state.rating ?? 1000;
    const { rank, next, progress, toNext } = rankOf(rating);
    card.style.setProperty('--rk', rank.color);
    q('.rk-ico').textContent = rank.icon;
    q('.rk-rank').textContent = rank.name;
    (q('.rk-rating').querySelector('b') as HTMLElement).textContent = String(rating);
    q('.rk-rec').textContent = state.played ? `${state.wins ?? 0} W · ${state.played} played` : 'No ranked races yet';
    (q('.rk-bar').querySelector('i') as HTMLElement).style.width = `${Math.round(progress * 100)}%`;
    q('.rk-next').textContent = next ? `${toNext} to ${next.name}` : 'Top rank';
  }
  /**
   * The versus screen: match found (accept / decline, with a countdown), then the driver pick before the race.
   * null hides it.
   */
  setVersus(v: null | {
    title: string; note: string; secs: number; total: number;
    me: VsPlayer; opp: VsPlayer | null;
    accept: boolean; decline: boolean; driver: boolean;
  }) {
    const el = this.root.querySelector('.versus') as HTMLElement;
    el.classList.toggle('hidden', !v);
    if (!v) return;
    const q = <T extends HTMLElement>(sel: string) => el.querySelector(sel) as T;
    q('.vs-title').textContent = v.title;
    q('.vs-note').textContent = v.note;
    const card = (p: VsPlayer | null) => {
      if (!p) return '<div class="vs-empty">…</div>';
      const { rank } = rankOf(p.rating);
      return `<div class="vs-emb" style="--rk:${rank.color}"><i>${rank.icon}</i></div>
        <b class="vs-name">${escapeHtml(p.name)}</b>
        <span class="vs-rank" style="color:${rank.color}">${rank.name} · ${p.rating}</span>
        <span class="vs-hero">${p.hero ? escapeHtml(p.hero) : '—'}</span>
        <span class="vs-stat ${p.status === 'READY' || p.status === 'ACCEPTED' ? 'ok' : ''}">${escapeHtml(p.status)}</span>`;
    };
    const key = JSON.stringify([v.me, v.opp]);
    if (el.dataset.key !== key) { el.dataset.key = key; q('.vs-me').innerHTML = card(v.me); q('.vs-opp').innerHTML = card(v.opp); }
    q('.vs-secs').textContent = String(Math.max(0, Math.ceil(v.secs)));
    q<SVGCircleElement & HTMLElement>('.vs-arc').style.strokeDashoffset = String(119.4 * (1 - Math.max(0, Math.min(1, v.secs / v.total))));
    q('.vs-accept').classList.toggle('hidden', !v.accept);
    q('.vs-decline').classList.toggle('hidden', !v.decline);
    q('.vs-driver').classList.toggle('hidden', !v.driver);
  }
  onRankedUi(h: { start: () => void; back: () => void; accept: () => void; decline: () => void; driver: () => void; bot: () => void }) {
    const m = this.el.menu, vs = this.root.querySelector('.versus') as HTMLElement;
    m.querySelector('.rk-bot')!.addEventListener('click', h.bot);
    m.querySelector('.rk-start')!.addEventListener('click', h.start);
    m.querySelector('.rk-leave')!.addEventListener('click', h.back);
    vs.querySelector('.vs-accept')!.addEventListener('click', h.accept);
    vs.querySelector('.vs-decline')!.addEventListener('click', h.decline);
    vs.querySelector('.vs-driver')!.addEventListener('click', h.driver);
  }
  /** After a ranked race: the rating change, and the rank it leaves you at. */
  setRankedOutcome(text: string | null, rankUp = false) {
    const el = this.el.results.querySelector('.res-rank') as HTMLElement;
    el.classList.toggle('hidden', !text);
    el.classList.toggle('up', rankUp);
    el.textContent = text ?? '';
  }
  /** Ranked: the QR that turns a phone into this screen's controller (and whether one is connected). */
  setRankedPad(qrDataUrl: string | null, connected: boolean) {
    const card = this.el.menu.querySelector('.m-ranked') as HTMLElement;
    const btn = card.querySelector('.rk-padbtn') as HTMLButtonElement, box = card.querySelector('.rk-pad') as HTMLElement;
    btn.classList.toggle('hidden', !qrDataUrl);
    btn.textContent = connected ? '📱 PHONE CONNECTED ✓' : box.classList.contains('hidden') ? '📱 STEER WITH YOUR PHONE' : 'HIDE CODE';
    btn.classList.toggle('on', connected);
    if (qrDataUrl) (box.querySelector('img') as HTMLImageElement).src = qrDataUrl;
    if (connected || !qrDataUrl) box.classList.add('hidden');
  }

  onRankedButtons(join: () => void) {
    this.el.menu.querySelector('.rankedbtn')!.addEventListener('click', join);
    const card = this.el.menu.querySelector('.m-ranked') as HTMLElement;
    card.querySelector('.rk-padbtn')!.addEventListener('click', () => {
      const box = card.querySelector('.rk-pad') as HTMLElement, btn = card.querySelector('.rk-padbtn') as HTMLElement;
      if (btn.classList.contains('on')) return;
      box.classList.toggle('hidden');
      btn.textContent = box.classList.contains('hidden') ? '📱 STEER WITH YOUR PHONE' : 'HIDE CODE';
    });
  }
  setBots(level: 'off' | 'easy' | 'normal' | 'hard', canChange: boolean) {
    const b = this.el.menu.querySelector('.botsbtn') as HTMLButtonElement;
    b.querySelector('b')!.textContent = level.toUpperCase();
    b.classList.toggle('off', level === 'off');
    b.classList.toggle('hard', level === 'hard');
    b.disabled = !canChange;
    const next = { off: 'easy bots', easy: 'normal bots', normal: 'hard bots', hard: 'people only' }[level];
    b.title = canChange ? `${level === 'off' ? 'People only' : `AI drivers fill the grid (${level})`} — tap for ${next}` : 'The host decides';
  }
  onBotsButton(f: () => void) { this.el.menu.querySelector('.botsbtn')!.addEventListener('click', f); }
  get leaveRankedButton() { return this.root.querySelector('.leaverk') as HTMLElement; }
  /** Results in a ranked match: REMATCH, and a way out. */
  setRankedResults(on: boolean) {
    this.leaveRankedButton.classList.toggle('hidden', !on);
    this.el.again.textContent = on ? 'SEARCH AGAIN' : 'RACE AGAIN';
    if (!on) this.setRankedOutcome(null);
    this.resRanked = on;
    this.syncResultsJoin();
  }
  get accountMount() { return this.el.menu.querySelector('.acct-mount') as HTMLElement; }

  setLobby(players: LobbyPlayer[], isHost: boolean, online: boolean) {
    this.el.pcount.textContent = players.length ? `(${players.length})` : '';
    this.el.plist.innerHTML = players.map((p) => `
      <li class="${p.mine ? 'mine' : ''}"><span class="sw" style="background:${p.color}"></span>
      <span class="nm">${escapeHtml(p.name)}${p.hero ? ` <em>${escapeHtml(p.hero)}</em>` : ''}</span><span class="dv">${escapeHtml(String(p.device))}${p.host ? ' · host' : ''}${p.ping != null ? ` · <b class="pq ${pingClass(p.ping)}">${p.ping} ms</b>` : ''}</span></li>`).join('')
      || '<li class="empty">Connecting…</li>';
    this.el.go.classList.toggle('hidden', !isHost);
    this.el.waithost.classList.toggle('hidden', isHost);
    this.el.again.classList.toggle('hidden', !isHost && !this.resRanked); // ranked: each player searches for themselves
    this.el.waithost2.classList.toggle('hidden', isHost || this.resRanked);
    this.el.go.textContent = online && players.length > 1 ? 'START SESSION RACE' : 'START RACE';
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

  setPortraits(urls: string[]) {
    this.portraits = urls;
    this.el.roster.querySelectorAll<HTMLImageElement>('.card img').forEach((img, i) => { if (urls[i]) img.src = urls[i]; });
  }
  portrait(i: number) { return this.portraits[i] ?? ''; }

  /** Lock badges on the driver cards (null = owned). */
  setLocks(locks: ({ tier: HeroTier; price: number } | null)[]) {
    this.el.roster.querySelectorAll<HTMLElement>('.card').forEach((c, k) => {
      const l = locks[k];
      c.classList.toggle('locked', !!l);
      c.dataset.tier = l?.tier ?? '';
      (c.querySelector('.card-lock') as HTMLElement).innerHTML = l ? `🔒 ${TIER_NAME[l.tier]}` : '';
    });
  }

  setSelected(i: number, lock: { tier: HeroTier; price: number; signedIn: boolean; trial?: 'available' | 'used' | 'ranked' } | null = null, trialOn = false) {
    const h = this.heroes[i];
    const tierEl = this.el.select.querySelector('.sel-tier') as HTMLElement;
    tierEl.className = `sel-tier${lock ? ` on t-${lock.tier}` : ''}`;
    tierEl.textContent = lock
      ? `${TIER_NAME[lock.tier]} DRIVER · one-time unlock, yours for good${lock.trial === 'used' ? ' · free trial used' : lock.trial === 'ranked' ? ' · no trials in ranked' : ''}`
      : trialOn ? 'FREE TRIAL · this driver is yours for the next race' : '';
    if (!lock && trialOn) tierEl.className = 'sel-tier on t-trial';
    const tryBtn = this.el.select.querySelector('.trybtn') as HTMLElement;
    tryBtn.classList.toggle('hidden', lock?.trial !== 'available');
    this.el.confirm.classList.toggle('buy', !!lock);
    this.el.confirm.textContent = !lock ? 'LOCK IN' : lock.signedIn ? `UNLOCK · ${formatPrice(lock.price)}` : `SIGN IN TO UNLOCK · ${formatPrice(lock.price)}`;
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
    // the two powers: what you're getting (or paying for)
    const ab = ABILITIES[h.id];
    const pw = this.el.select.querySelector('.sel-powers') as HTMLElement;
    pw.innerHTML = ab ? ([['atk', '⚔', 'ATTACK', 'Q'], ['def', '🛡', 'DEFEND', 'E']] as const).map(([k, ico, kind, key]) => `
      <div class="pw pw-${k}"><span class="pw-ico" aria-hidden="true">${ico}</span><div><b>${escapeHtml(ab[k].name)}<em>${kind} · ${key}</em></b><span>${escapeHtml(ab[k].blurb)}</span></div></div>`).join('') : '';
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
    this.showHud(true);
  }

  toast(text: string, kind: 'good' | 'bad' | 'info' = 'info', panel = -1) {
    if (this.trialOn && kind === 'info') return; // the Maker Trial overlay has the stage
    if (this.split && panel >= 0 && this.panels[panel]) { this.panels[panel].toast(text, kind); return; }
    if (this.el.hud.classList.contains('hidden')) { this.notice(text, kind); return; } // the race HUD (and its toast) is hidden off the track
    const t = this.el.toast;
    t.textContent = text;
    t.className = `toast ${kind}`;
    void t.offsetWidth;
    t.classList.add('show');
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => t.classList.remove('show'), 1500);
  }

  /** Messages off the track (lobby, results, driver select): a readable pill at the top, long enough to read. */
  private noticeTimer = 0;
  private notice(text: string, kind: string) {
    let n = this.root.querySelector<HTMLElement>('.notice');
    if (!n) { n = document.createElement('div'); n.className = 'notice'; n.setAttribute('role', 'status'); this.root.appendChild(n); }
    n.textContent = text;
    n.className = `notice ${kind}`;
    void n.offsetWidth;
    n.classList.add('show');
    clearTimeout(this.noticeTimer);
    this.noticeTimer = window.setTimeout(() => n!.classList.remove('show'), 2200 + text.length * 45);
  }

  /** Sound panel by the ♪ button: one slider per channel, saved on this device. */
  toggleAudioPanel(mix: AudioMix, muted: boolean, on: { change: (k: keyof AudioMix, v: number) => void; mute: (m: boolean) => void }) {
    const old = this.root.querySelector('.audiopanel');
    if (old) { old.remove(); return; }
    const rows: [keyof AudioMix, string][] = [['master', 'MASTER'], ['music', 'MUSIC'], ['engine', 'CAR ENGINE'], ['effects', 'EFFECTS']];
    const p = document.createElement('div');
    p.className = 'audiopanel';
    p.setAttribute('role', 'dialog');
    p.setAttribute('aria-label', 'Sound');
    p.innerHTML = `<div class="ap-head"><b>SOUND</b><button class="ap-mute ${muted ? 'on' : ''}" aria-pressed="${muted}">${muted ? 'MUTED' : 'MUTE'}</button></div>` +
      rows.map(([k, label]) => `<label class="ap-row"><span>${label}</span><input type="range" min="0" max="100" step="1" value="${Math.round(mix[k] * 100)}" data-k="${k}" aria-label="${label} volume"><output>${Math.round(mix[k] * 100)}</output></label>`).join('');
    // keep keys and clicks inside the panel away from the game (WASD, Space…)
    for (const ev of ['keydown', 'keyup', 'pointerdown', 'click', 'touchstart']) p.addEventListener(ev, (e) => e.stopPropagation());
    p.querySelectorAll<HTMLInputElement>('input[type=range]').forEach((r) => r.addEventListener('input', () => {
      (r.nextElementSibling as HTMLOutputElement).value = r.value;
      on.change(r.dataset.k as keyof AudioMix, Number(r.value) / 100);
      if (r.dataset.k === 'master' && Number(r.value) > 0) { const b = p.querySelector('.ap-mute')!; b.classList.remove('on'); b.textContent = 'MUTE'; b.setAttribute('aria-pressed', 'false'); }
    }));
    const mb = p.querySelector<HTMLButtonElement>('.ap-mute')!;
    mb.addEventListener('click', () => {
      const m = !mb.classList.contains('on');
      mb.classList.toggle('on', m); mb.textContent = m ? 'MUTED' : 'MUTE'; mb.setAttribute('aria-pressed', String(m));
      on.mute(m);
    });
    this.root.appendChild(p);
    // next to the ♪ button, kept on screen
    const b = this.el.mute.getBoundingClientRect(), pr = p.getBoundingClientRect();
    const left = Math.max(8, Math.min(innerWidth - pr.width - 8, b.right - pr.width));
    const top = b.bottom + 8 + pr.height < innerHeight - 8 ? b.bottom + 8 : Math.max(8, b.top - pr.height - 8);
    p.style.left = `${left}px`; p.style.top = `${top}px`;
    const close = (e: Event) => { if (!p.contains(e.target as Node) && e.target !== this.el.mute) { p.remove(); removeEventListener('pointerdown', close, true); removeEventListener('keydown', esc, true); } };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { p.remove(); removeEventListener('pointerdown', close, true); removeEventListener('keydown', esc, true); } };
    addEventListener('pointerdown', close, true);
    addEventListener('keydown', esc, true);
  }

  /** This screen's ping to the server, top of the screen (hidden when playing alone). */
  setPing(ms: number | null) {
    let n = this.root.querySelector<HTMLElement>('.netping');
    if (ms === null) { n?.classList.add('hidden'); return; }
    if (!n) { n = document.createElement('div'); n.className = 'netping'; n.title = 'Your ping to the game server'; this.root.appendChild(n); }
    n.className = `netping ${pingClass(ms)}`;
    n.innerHTML = `<i></i><i></i><i></i>${ms} ms`;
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
    this.el.lt.textContent = `/${s.laps}`;
    this.el.time.textContent = fmtTime(s.time);
    const kmh = Math.round(s.speed * 3.6);
    this.el.spd.textContent = String(kmh);
    const C = 2 * Math.PI * 84;
    this.el.gauge.style.strokeDashoffset = String(C * 0.75 * (1 - Math.min(1, kmh / 220)));
    this.el.gauge.classList.toggle('boost', s.boosting);
    this.el.boostflag.classList.toggle('on', s.boosting);
    this.el.spice.style.transform = `scaleX(${s.spice / 100})`;
    this.el.armor.style.transform = `scaleX(${Math.max(0, s.armor) / 100})`;
    this.el.armor.closest('.meter')!.classList.toggle('low', s.armor < 35);
    this.el.honour.style.transform = `scaleX(${Math.max(0, Math.min(100, s.honour)) / 100})`;
    const hm = this.el.honour.closest('.meter')!;
    hm.classList.toggle('full', s.honour >= 100);
    // the ride meter fills quietly (no toast per stunt): it glows for a moment instead
    if (s.honour > this.lastHonour + 0.5 && s.honour < 100) { hm.classList.remove('gain'); void (hm as HTMLElement).offsetWidth; hm.classList.add('gain'); }
    this.lastHonour = s.honour;
    this.el.heat.style.transform = `scaleX(${s.heat / 100})`;
    this.el.heatBox.classList.toggle('hot', s.heat > 70);
    this.el.heatBox.classList.toggle('idle', s.heat < 3 && s.danger < 0.05); // nothing to worry about: it steps back
    this.el.warn.classList.toggle('show', s.danger > 0.05 && !this.trialOn); // the trial overlay says it instead
    this.el.vignette.style.opacity = String(Math.min(1, s.danger * 1.2));
    const key = s.order.join(',');
    if (key !== this.lastOrder && this.racers.length) {
      this.lastOrder = key;
      this.el.board.innerHTML = s.order.map((ci, k) => {
        const r = this.racers[ci];
        if (!r) return '';
        return `<li class="${r.player ? 'me' : ''}"><b>${k + 1}</b><i style="background:${r.color}"></i><span>${escapeHtml(r.name)}</span></li>`;
      }).join('');
    }
    const now = performance.now();
    if (now - this.fitAt > 500) { this.fitAt = now; this.fitLeft(); }
    this.drawSpeedLines(s.speed, s.boosting);
  }

  private fitAt = 0;
  private lastHonour = 0;
  /**
   * Keep the power dial off the race board. The board grows with the field and the dial sits
   * mid-left, so on shorter windows (most laptops) they'd overlap: the dial goes under the board,
   * or beside it when there's no room above the meters.
   */
  private fitLeft() {
    const ab = this.root.querySelector<HTMLElement>('.ability');
    if (!ab) return;
    ab.style.removeProperty('top'); ab.style.removeProperty('left'); ab.style.removeProperty('transform');
    const b = this.el.board.getBoundingClientRect();
    if (!b.height || ab.classList.contains('hidden')) return; // no board (small screens, split screen): the stylesheet's spot
    const a = ab.getBoundingClientRect();
    if (a.top >= b.bottom + 8) return;
    const par = (ab.offsetParent as HTMLElement | null)?.getBoundingClientRect() ?? new DOMRect();
    const meters = this.el.hud.querySelector<HTMLElement>('.bl')?.getBoundingClientRect();
    const below = b.bottom + 10;
    ab.style.transform = 'none';
    if (!meters?.height || below + a.height <= meters.top - 8) ab.style.top = `${below - par.top}px`;
    else { ab.style.top = `${b.top - par.top}px`; ab.style.left = `${b.right + 14 - par.left}px`; }
  }

  private clearLines() { this.lines.clearRect(0, 0, this.linesCv.width, this.linesCv.height); }
  clearEffects() { this.el.vignette.style.opacity = '0'; this.clearLines(); }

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

  drawMinimap(cars: { x: number; z: number; color: string; mine: boolean }[], worm: { x: number; z: number } | null) {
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
    for (const c of [...cars].sort((a, b) => Number(a.mine) - Number(b.mine))) {
      const [x, y] = this.toMini(c.x, c.z);
      g.fillStyle = c.color;
      g.strokeStyle = c.mine ? '#fff' : 'rgba(0,0,0,0.7)';
      g.lineWidth = c.mine ? 3 : 1.2;
      g.beginPath(); g.arc(x, y, c.mine ? 6.5 : 4.5, 0, Math.PI * 2); g.fill(); g.stroke();
    }
  }

  private resHtml = '';
  /** `refresh`: the list is already up, just bring it up to date (no entrance animation, untouched if nothing changed). */
  showResults(list: Standing[], final: boolean, face = '', refresh = false) {
    const html = list.map((s, i) => `
      <li class="${s.mine ? 'me' : ''} ${i < 3 ? 'p' + (i + 1) : ''}" style="animation-delay:${i * 70}ms">
        <span class="rk">${i + 1}</span>
        <span class="sw" style="background:${s.color}"></span>
        <span class="nm">${escapeHtml(s.name)}</span>
        <span class="sc">${s.score !== null ? `${s.score.toLocaleString()} PTS` : ''}</span>
        <span class="tm">${s.racing ? `<em>${s.lap ?? 'racing…'}</em>` : s.time === null ? 'DNF' : (s.estimate ? '~' : '') + fmtTime(s.time)}</span>
      </li>`).join('');
    if (refresh) {
      if (html === this.resHtml || this.el.results.classList.contains('hidden')) return;
      this.el.list.classList.add('still');
    } else {
      this.el.results.classList.remove('hidden');
      (this.el.results.querySelector('h2') as HTMLElement).textContent = final ? 'RESULTS' : 'FINISHED · RACE IN PROGRESS';
      this.el.again.classList.toggle('disabled', !final);
      (this.el.resFace as HTMLImageElement).src = face;
      this.el.resFace.style.display = face ? '' : 'none';
      this.el.list.classList.remove('still');
    }
    this.resHtml = html;
    this.el.list.innerHTML = html;
  }
  hideResults() { this.el.results.classList.add('hidden'); this.setResWait(null, false); }
  /** While others are still racing: how long until the flag, and (host only) a way to end it now. */
  setResWait(text: string | null, canEnd: boolean) {
    const w = this.el.results.querySelector('.res-wait') as HTMLElement;
    w.classList.toggle('hidden', !text);
    if (!text) return;
    const span = w.querySelector('span')!;
    if (span.textContent !== text) span.textContent = text;
    w.querySelector('.endnow')!.classList.toggle('hidden', !canEnd);
  }
  onEndNow(f: () => void) { this.el.results.querySelector('.endnow')!.addEventListener('click', f); }
}

export function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

/** good < 80 ms · ok < 160 ms · bad beyond */
export function pingClass(ms: number) { return ms < 80 ? 'good' : ms < 160 ? 'ok' : 'bad'; }
