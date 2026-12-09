/** Client side of the session relay (see server/relay.ts). Works for both displays and pads. */

const DEBUG = new URLSearchParams(location.search).has('debug');

export type Kind = 'display' | 'pad';
export interface Member { id: number; kind: Kind; parent: number | null; name: string; online: boolean }
export type To = number | 'displays' | 'room' | 'parent';

type Events = {
  welcome: (id: number, room: string) => void;
  members: (list: Member[], leader: number | null) => void;
  msg: (from: number, m: any) => void;
  status: (s: 'connecting' | 'open' | 'closed' | 'error', detail?: string) => void;
};

export class Session {
  id = 0;
  room = '';
  leader: number | null = null;
  members: Member[] = [];
  open = false;
  private ws: WebSocket | null = null;
  private h: { [K in keyof Events]?: Events[K][] } = {};
  private closedByUs = false;
  private retry = 0;
  /** Clock sync samples against the relay server: [round trip, offset] (offset = server ms - performance.now()). */
  private clock: [number, number][] = [];
  private pingTimer = 0;

  constructor(readonly kind: Kind, private opts: { room?: string; display?: number; name?: string; storageKey?: string } = {}) {
    const saved = this.storageKey ? sessionStorage.getItem(this.storageKey) : null;
    if (saved && !opts.room) {
      try {
        const s = JSON.parse(saved);
        this.opts.room = s.room;
        this.id = s.id;
      } catch { /* ignore */ }
    }
  }

  private get storageKey() { return this.opts.storageKey; }

  on<K extends keyof Events>(k: K, fn: Events[K]) { (this.h[k] ??= []).push(fn as never); return this; }
  private emit<K extends keyof Events>(k: K, ...a: Parameters<Events[K]>) { for (const f of this.h[k] ?? []) (f as (...x: unknown[]) => void)(...a); }

  /**
   * The server's clock in ms, shared by every screen in the room (null until measured).
   * Races start and are timed on it, so every screen shows the same race time and finish order.
   */
  now(): number | null {
    if (!this.clock.length) return null;
    let best = this.clock[0];
    for (const c of this.clock) if (c[0] < best[0]) best = c; // the quickest round trip is the most exact
    return performance.now() + best[1];
  }

  private startPings(ws: WebSocket) {
    clearTimeout(this.pingTimer);
    let n = 0;
    const ping = () => {
      if (this.ws !== ws || ws.readyState !== WebSocket.OPEN) return;
      ws.send(JSON.stringify({ ping: performance.now() }));
      // a quick burst to sync, then a slow refresh
      this.pingTimer = window.setTimeout(ping, ++n < 8 ? 200 : 5000);
    };
    ping();
  }

  /** Trying to join a specific session but not in it yet. */
  get joining() { return !this.open && !!this.opts.room; }

  /** The leader runs AI/worm/race flow. When offline, everyone is their own leader. */
  get isLeader() { return !this.open || this.leader === null || this.leader === this.id; }
  get displays() { return this.members.filter((m) => m.kind === 'display'); }
  padsOf(displayId: number) { return this.members.filter((m) => m.kind === 'pad' && m.parent === displayId && m.online); }

  connect() {
    this.closedByUs = false;
    this.emit('status', 'connecting');
    const p = new URLSearchParams({ role: this.kind });
    if (this.opts.room) p.set('room', this.opts.room);
    if (this.id) p.set('rid', String(this.id));
    if (this.opts.display) p.set('d', String(this.opts.display));
    if (this.opts.name) p.set('name', this.opts.name);
    p.set('tok', deviceToken(this.kind));
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/relay?${p}`);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      if (DEBUG) console.log('[session] open', ws.url);
      // watchdog: an open socket that never gets a welcome is reconnected
      setTimeout(() => { if (this.ws === ws && !this.open && ws.readyState === WebSocket.OPEN) ws.close(); }, 3000);
    };
    ws.onerror = () => { if (DEBUG) console.log('[session] socket error'); };
    ws.onclose = () => {
      const was = this.open;
      this.open = false;
      if (this.ws !== ws || this.closedByUs) return;
      this.emit('status', 'closed');
      if (was || this.retry < 30) setTimeout(() => this.connect(), Math.min(4000, 800 + this.retry++ * 400));
    };
    ws.onmessage = (ev) => {
      let msg: any;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (DEBUG && msg.t !== 'm') console.log('[session]', this.kind, msg.t, JSON.stringify(msg).slice(0, 160));
      switch (msg.t) {
        case 'welcome':
          this.id = msg.id;
          this.room = msg.room;
          this.leader = msg.leader;
          this.opts.room = msg.room;
          this.open = true;
          if (this.storageKey) sessionStorage.setItem(this.storageKey, JSON.stringify({ room: msg.room, id: msg.id }));
          this.emit('status', 'open');
          this.emit('welcome', msg.id, msg.room);
          if (this.kind === 'display') this.startPings(ws); // pads only relay input
          break;
        case 'pong': {
          const t = performance.now(), rtt = t - msg.c;
          if (!(rtt >= 0 && rtt < 2000) || typeof msg.s !== 'number') break;
          this.clock.push([rtt, msg.s - (msg.c + rtt / 2)]);
          if (this.clock.length > 10) this.clock.shift();
          break;
        }
        case 'members':
          this.members = msg.list;
          this.leader = msg.leader;
          this.emit('members', msg.list, msg.leader);
          break;
        case 'm':
          this.emit('msg', msg.from, msg.m);
          break;
        case 'error':
          this.emit('status', 'error', msg.msg);
          this.closedByUs = this.retry > 20; // keep retrying for a while (host may be reloading)
          break;
      }
    };
  }

  /** Leave this session and join (or create, if `room` is empty) another one. */
  switchRoom(room: string) {
    this.closedByUs = true;
    this.ws?.close();
    this.opts.room = room.toUpperCase();
    this.id = 0;
    this.open = false;
    this.members = [];
    if (this.storageKey) sessionStorage.removeItem(this.storageKey);
    this.connect();
  }

  send(m: unknown, to: To = this.kind === 'pad' ? 'parent' : 'displays') {
    if (this.ws?.readyState === WebSocket.OPEN && this.open) this.ws.send(JSON.stringify({ to, m }));
  }
}

/** Best LAN host for links/QR codes (when the page itself was opened on localhost). */
export async function lanHosts(): Promise<string[]> {
  if (!/^(localhost|127\.|\[::1\])/.test(location.hostname)) return [location.host];
  try {
    const r = await fetch('/api/lan');
    const { ips } = (await r.json()) as { ips: string[] };
    if (ips.length) return ips.map((ip) => `${ip}:${location.port}`);
  } catch { /* fall back */ }
  return [location.host];
}

/** Random id that stays with this device (per role), so reconnects keep the same player. */
function deviceToken(kind: Kind) {
  const key = `dunesday-tok-${kind}`;
  let t = '';
  try { t = (kind === 'pad' ? localStorage : sessionStorage).getItem(key) || ''; } catch { /* private mode */ }
  if (!t) {
    t = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
    try { (kind === 'pad' ? localStorage : sessionStorage).setItem(key, t); } catch { /* ignore */ }
  }
  return t;
}
