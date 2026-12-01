import type { RemoteInput, Action } from './game/input';

type HostEvents = {
  room: (code: string) => void;
  join: (id: number) => void;
  leave: (id: number) => void;
  input: (id: number, inp: RemoteInput) => void;
  action: (id: number, a: Action) => void;
  status: (s: 'connecting' | 'open' | 'closed') => void;
};

/** Game-screen side of the phone-controller relay. Reconnects automatically. */
export class HostLink {
  code = '';
  controllers = new Set<number>();
  private ws: WebSocket | null = null;
  private h: Partial<HostEvents> = {};

  on<K extends keyof HostEvents>(k: K, fn: HostEvents[K]) { this.h[k] = fn; return this; }

  connect() {
    this.h.status?.('connecting');
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const want = this.code || sessionStorage.getItem('dunesday-room') || '';
    const ws = new WebSocket(`${proto}://${location.host}/relay?role=host&want=${want}`);
    this.ws = ws;
    ws.onopen = () => this.h.status?.('open');
    ws.onclose = () => {
      this.h.status?.('closed');
      this.controllers.clear();
      setTimeout(() => this.connect(), 2000);
    };
    ws.onmessage = (ev) => {
      let msg: any;
      try { msg = JSON.parse(ev.data); } catch { return; }
      switch (msg.t) {
        case 'room':
          this.code = msg.code;
          sessionStorage.setItem('dunesday-room', msg.code);
          this.h.room?.(msg.code);
          break;
        case 'ctrl-joined': this.controllers.add(msg.id); this.h.join?.(msg.id); break;
        case 'ctrl-left': this.controllers.delete(msg.id); this.h.leave?.(msg.id); break;
        case 'c': {
          const m = msg.m;
          if (m?.t === 'in') this.h.input?.(msg.id, m);
          else if (m?.t === 'act') this.h.action?.(msg.id, m.a);
          break;
        }
      }
    };
  }

  send(msg: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN && this.controllers.size) this.ws.send(JSON.stringify(msg));
  }
}

export async function controllerUrl(code: string) {
  let host = location.host;
  if (/^(localhost|127\.|\[::1\])/.test(location.hostname)) {
    try {
      const r = await fetch('/api/lan');
      const { ips } = (await r.json()) as { ips: string[] };
      if (ips[0]) host = `${ips[0]}:${location.port}`;
    } catch { /* fall back to current host */ }
  }
  return `${location.protocol}//${host}/controller.html?room=${code}`;
}
