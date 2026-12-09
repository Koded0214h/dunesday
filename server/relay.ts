import type { Plugin } from 'vite';
import { WebSocketServer, WebSocket } from 'ws';
import os from 'node:os';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';

/**
 * Session relay for Dunesday.
 *
 * A session ("room") has a 4-letter code and any mix of members:
 *   display — a screen running the game (laptop, TV, or a phone playing on its own)
 *   pad     — a phone used purely as a controller, attached to one display
 *
 * The first display is the leader (runs AI, the worm and race flow). If it leaves,
 * the next display takes over.
 *
 * Connect:  /relay?role=display[&room=CODE][&rid=PREVIOUS_ID][&name=...]
 *           /relay?role=pad&room=CODE[&d=DISPLAY_ID][&name=...]
 * Server → client:
 *   {t:'welcome', id, room, leader}
 *   {t:'members', leader, list:[{id, kind, parent, name}]}
 *   {t:'m', from, m}                       relayed payload
 *   {t:'error', msg}
 *   {t:'pong', c, s}                       answer to a ping: c echoed, s = server clock (ms)
 * Client → server:  {to, m}   to = member id | 'displays' | 'room' | 'parent'
 *                   {ping: c}             clock sync (every screen in a room races on the server's clock)
 */

type Kind = 'display' | 'pad';
interface Member { id: number; ws: WebSocket | null; kind: Kind; parent: number | null; name: string; graceTimer?: NodeJS.Timeout }
interface Room { code: string; members: Map<number, Member>; leader: number | null; tokens: Map<string, number> }

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const GRACE_MS = 20000; // a screen reloading (into another map, say) keeps its seat and its phones

export function relayPlugin(): Plugin {
  const rooms = new Map<string, Room>();
  const wss = new WebSocketServer({ noServer: true });
  let nextId = 1;

  const genCode = () => {
    let code = '';
    do code = Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
    while (rooms.has(code));
    return code;
  };
  const send = (m: Member | undefined, msg: unknown) => {
    if (m?.ws && m.ws.readyState === WebSocket.OPEN) m.ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
  };
  const roster = (room: Room) => ({
    t: 'members',
    leader: room.leader,
    list: [...room.members.values()].map((m) => ({ id: m.id, kind: m.kind, parent: m.parent, name: m.name, online: !!m.ws })),
  });
  const broadcastRoster = (room: Room) => {
    const msg = JSON.stringify(roster(room));
    for (const m of room.members.values()) send(m, msg);
  };
  const electLeader = (room: Room) => {
    const cur = room.leader !== null ? room.members.get(room.leader) : undefined;
    if (cur && cur.kind === 'display') return;
    const displays = [...room.members.values()].filter((m) => m.kind === 'display').sort((a, b) => a.id - b.id);
    room.leader = displays[0]?.id ?? null;
  };
  const removeMember = (room: Room, m: Member) => {
    room.members.delete(m.id);
    // pads attached to a vanished display get re-parented to the leader
    electLeader(room);
    for (const p of room.members.values()) if (p.kind === 'pad' && p.parent === m.id) p.parent = room.leader;
    if (room.members.size === 0) rooms.delete(room.code);
    else broadcastRoster(room);
  };

  function onConnection(ws: WebSocket, url: URL) {
    const rawRole = url.searchParams.get('role');
    if (rawRole !== 'pad' && rawRole !== 'display') {
      // an old cached page from before sessions existed
      ws.send(JSON.stringify({ t: 'error', msg: 'This page is out of date — please reload it' }));
      ws.close();
      return;
    }
    const role: Kind = rawRole;
    const name = (url.searchParams.get('name') || '').slice(0, 20);
    let code = (url.searchParams.get('room') || '').toUpperCase();
    let room = code ? rooms.get(code) : undefined;

    if (!room) {
      if (role === 'pad') {
        send({ id: 0, ws, kind: 'pad', parent: null, name } as Member, { t: 'error', msg: `No game found with code ${code || '(none)'}` });
        ws.close();
        return;
      }
      // a display creating a new session (keeps its old code if it's free — survives server restarts)
      code = /^[A-Z]{4}$/.test(code) ? code : genCode();
      room = { code, members: new Map(), leader: null, tokens: new Map() };
      rooms.set(code, room);
    }
    const r = room;

    // A display reconnecting after a reload takes back its old member id, so its pads stay attached.
    // Identity: a device token (stable across reconnects, sleep, reloads) maps to the same member id.
    const tok = (url.searchParams.get('tok') || '').slice(0, 64);
    const rid = (tok && r.tokens.get(tok)) || Number(url.searchParams.get('rid') || 0);
    let me = rid ? r.members.get(rid) : undefined;
    if (!me && tok && r.tokens.has(tok)) {
      // it was dropped after a long absence: bring it back with its old id
      const id = r.tokens.get(tok)!;
      let parent: number | null = null;
      if (role === 'pad') {
        const d = Number(url.searchParams.get('d') || 0);
        parent = d && r.members.get(d)?.kind === 'display' ? d : r.leader;
      }
      me = { id, ws: null, kind: role, parent, name };
      r.members.set(id, me);
    }
    if (me && me.kind === role) {
      clearTimeout(me.graceTimer);
      if (role === 'pad') {
        // re-attach to the requested screen (or keep the old one)
        const d = Number(url.searchParams.get('d') || 0);
        if (d && r.members.get(d)?.kind === 'display') me.parent = d;
        if (me.parent === null || !r.members.has(me.parent)) me.parent = r.leader;
      }
      const old = me.ws;
      me.ws = ws;
      if (name) me.name = name;
      if (old && old !== ws) old.close();
    } else {
      let parent: number | null = null;
      if (role === 'pad') {
        const d = Number(url.searchParams.get('d') || 0);
        parent = d && r.members.get(d)?.kind === 'display' ? d : r.leader;
      }
      me = { id: nextId++, ws, kind: role, parent, name };
      r.members.set(me.id, me);
    }
    if (tok) r.tokens.set(tok, me.id);
    const self = me;
    electLeader(r);
    send(self, { t: 'welcome', id: self.id, room: r.code, leader: r.leader, parent: self.parent });
    if (process.env.RELAY_DEBUG) console.log(`[relay] ${role} ${self.id} joined ${r.code} (state ${ws.readyState})`);
    broadcastRoster(r);

    ws.on('message', (data) => {
      let env: { to?: number | string; m?: unknown; ping?: unknown };
      try { env = JSON.parse(data.toString()); } catch { return; }
      if (typeof env.ping === 'number') { send(self, { t: 'pong', c: env.ping, s: Date.now() }); return; }
      if (env.m === undefined) return;
      const out = JSON.stringify({ t: 'm', from: self.id, m: env.m });
      const to = env.to ?? (self.kind === 'pad' ? 'parent' : 'displays');
      if (to === 'parent') send(self.parent !== null ? r.members.get(self.parent) : undefined, out);
      else if (to === 'displays') { for (const m of r.members.values()) if (m.kind === 'display' && m !== self) send(m, out); }
      else if (to === 'room') { for (const m of r.members.values()) if (m !== self) send(m, out); }
      else if (typeof to === 'number') send(r.members.get(to), out);
    });

    ws.on('close', () => {
      if (self.ws !== ws) return; // replaced by a newer connection
      self.ws = null;
      broadcastRoster(r);
      // Give a reloading page a few seconds to come back before dropping it.
      self.graceTimer = setTimeout(() => { if (!self.ws) removeMember(r, self); }, self.kind === 'display' ? GRACE_MS : 20000);
    });
  }

  function attach(httpServer: { on: (ev: 'upgrade', cb: (req: IncomingMessage, socket: Duplex, head: Buffer) => void) => void } | null | undefined) {
    if (!httpServer) return;
    httpServer.on('upgrade', (req, socket, head) => {
      if (!req.url?.startsWith('/relay')) return; // Vite HMR handles its own upgrades
      const url = new URL(req.url, 'http://localhost');
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
        onConnection(ws, url);
      });
    });
  }

  /** LAN addresses, best guess first (home/office Wi-Fi ranges before VPN/Docker ones). */
  const lanHandler = (_req: IncomingMessage, res: ServerResponse) => {
    const ips: { ip: string; iface: string; score: number }[] = [];
    for (const [iface, list] of Object.entries(os.networkInterfaces())) {
      for (const ni of list ?? []) {
        if (ni.family !== 'IPv4' || ni.internal) continue;
        const ip = ni.address;
        let score = 0;
        if (ip.startsWith('192.168.')) score += 30;
        else if (ip.startsWith('10.')) score += 20;
        else if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) score += 10;
        if (/^(en|eth|wlan|wl)/.test(iface)) score += 15;
        if (/^(docker|br-|veth|utun|tun|tap|vbox|vmnet|bridge|awdl|llw)/.test(iface)) score -= 40;
        ips.push({ ip, iface, score });
      }
    }
    ips.sort((a, b) => b.score - a.score);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ ips: ips.map((i) => i.ip), detail: ips }));
  };

  // Keep-alive so dead phone connections get noticed.
  setInterval(() => {
    for (const ws of wss.clients) {
      const w = ws as WebSocket & { alive?: boolean };
      if (w.alive === false) { w.terminate(); continue; }
      w.alive = false;
      w.ping();
    }
  }, 10000).unref();
  wss.on('connection', (ws) => {
    const w = ws as WebSocket & { alive?: boolean };
    w.alive = true;
    ws.on('pong', () => { w.alive = true; });
  });

  return {
    name: 'dunesday-relay',
    configureServer(server) {
      server.middlewares.use('/api/lan', lanHandler);
      // debug: who is in which session
      server.middlewares.use('/api/rooms', (_req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify([...rooms.values()].map((r) => roster(r) && { code: r.code, ...roster(r) })));
      });
      attach(server.httpServer as never);
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/lan', lanHandler);
      attach(server.httpServer as never);
    },
  };
}
