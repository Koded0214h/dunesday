import { createReferee } from './referee.ts';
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
 * Ranked 1v1: /relay?role=display&queue=1v1 (signed in) puts the screen in a session of its own until a
 * second signed-in player queues; then the two share it, closed to everyone else, no phones, no bots.
 * The relay remembers which two accounts were matched, so a ranked result can be checked against it.
 *
 * Connect:  /relay?role=display[&room=CODE][&join=1][&tok=DEVICE][&name=...]   (or &queue=1v1)
 *           /relay?role=pad&room=CODE[&d=DISPLAY_ID][&name=...]
 * Server → client:
 *   {t:'welcome', id, room, leader, mode}  mode: 'party' | 'ranked'
 *   {t:'members', leader, list:[{id, kind, parent, name}]}
 *   {t:'m', from, m}                       relayed payload
 *   {t:'error', msg}
 *   {t:'pong', c, s}                       answer to a ping: c echoed, s = server clock (ms)
 *   {t:'error', msg, code?}                code: 'noroom' (join=1 and no such game), 'full', 'replaced'
 *                                          (the same device opened the game again elsewhere: don't reconnect)
 * Client → server:  {to, m}   to = member id | 'displays' | 'room' | 'parent'
 *                   {ping: c}             clock sync (every screen in a room races on the server's clock)
 *                   {hold: true}          "I'm reloading on purpose" (changing maps): keep me host for the full grace
 *
 * Node runs this on one thread, so there are no locks to take: every handler below runs to completion
 * before the next message is looked at. What can race is the network: a reload's new socket can arrive
 * before the old one has closed, and two tabs can share a device token. Seats are reclaimed only with
 * the token that created them, and a reclaimed seat tells the old socket to stop reconnecting.
 */

type Kind = 'display' | 'pad';
interface Member { id: number; ws: WebSocket | null; kind: Kind; parent: number | null; name: string; tok: string; graceTimer?: NodeJS.Timeout; holdUntil?: number }
interface Room {
  code: string; members: Map<number, Member>; leader: number | null; tokens: Map<string, number>; leaderTimer?: NodeJS.Timeout;
  mode: 'party' | 'ranked';
  /** ranked: member id → account id, and whether the two seats are filled (then nobody else gets in) */
  users: Map<number, number>; matched: boolean;
}
export interface RelayDeps { whoIs?: (req: IncomingMessage) => { id: number; username: string } | null }
const RANKED_MEMORY_MS = 3 * 3600 * 1000; // results can be logged this long after a ranked match

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const GRACE_MS = 20000; // a screen reloading (into another map, say) keeps its seat and its phones
const LEADER_GRACE_MS = 4000; // a host that drops mid-race hands the race to another screen this soon
const MAX_MEMBERS = 32; // per session: 8 phones on each of a few screens
const MAX_ROOMS = 5000;
const MAX_PAYLOAD = 64 * 1024;
const MSG_BUDGET = 240; // messages per second per socket (displays send ~25, phones ~35)

/** Names are shown to everyone: no control characters, at most 20 characters. */
const cleanName = (s: string | null) => (s || '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim().slice(0, 20);

export function createRelay(deps: RelayDeps = {}) {
  const rooms = new Map<string, Room>();
  /** ranked session code → the two accounts in it (kept a while after the session ends) */
  const rankedPairs = new Map<string, { users: [number, number]; at: number }>();
  /** Watches ranked races (speed, teleports, lap times, who finished first). */
  const referee = createReferee();
  const newRoom = (code: string, mode: Room['mode']): Room => {
    const r: Room = { code, members: new Map(), leader: null, tokens: new Map(), mode, users: new Map(), matched: false };
    rooms.set(code, r);
    return r;
  };
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD });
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
  /** The leader stays the leader while it's here (or briefly away); otherwise the oldest online screen. */
  const electLeader = (room: Room, force = false) => {
    const cur = room.leader !== null ? room.members.get(room.leader) : undefined;
    if (cur && cur.kind === 'display' && (cur.ws || !force)) return;
    const displays = [...room.members.values()].filter((m) => m.kind === 'display').sort((a, b) => a.id - b.id);
    room.leader = (displays.find((m) => m.ws) ?? displays[0])?.id ?? null;
  };
  const removeMember = (room: Room, m: Member) => {
    clearTimeout(m.graceTimer);
    room.members.delete(m.id); // its token stays: back later, it gets the same id (and car) again
    // pads attached to a vanished display get re-parented to the leader
    electLeader(room);
    for (const p of room.members.values()) if (p.kind === 'pad' && p.parent === m.id) p.parent = room.leader;
    if (room.members.size === 0) { clearTimeout(room.leaderTimer); rooms.delete(room.code); }
    else broadcastRoster(room);
  };

  const refuse = (ws: WebSocket, msg: string, code?: string) => {
    ws.send(JSON.stringify({ t: 'error', msg, code }));
    ws.close();
  };

  function onConnection(ws: WebSocket, url: URL, req: IncomingMessage) {
    const rawRole = url.searchParams.get('role');
    if (rawRole !== 'pad' && rawRole !== 'display') {
      // an old cached page from before sessions existed
      refuse(ws, 'This page is out of date — please reload it');
      return;
    }
    const role: Kind = rawRole;
    const name = cleanName(url.searchParams.get('name'));
    let code = (url.searchParams.get('room') || '').toUpperCase();
    let room = code ? rooms.get(code) : undefined;
    const tok = (url.searchParams.get('tok') || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);

    // ranked matchmaking: join the oldest screen that's waiting (someone else, still connected), or wait
    let account: { id: number; username: string } | null = null;
    if (url.searchParams.get('queue') === '1v1') {
      account = deps.whoIs?.(req) ?? null;
      if (role !== 'display' || !account) { refuse(ws, 'Sign in to play ranked 1v1', 'signin'); return; }
      const acc = account;
      const waiting = [...rooms.values()].find((x) => x.mode === 'ranked' && !x.matched && x.members.size === 1
        && [...x.members.values()].every((m) => m.ws && x.users.get(m.id) !== acc.id));
      room = waiting ?? newRoom(genCode(), 'ranked');
      code = room.code;
    } else if (room?.mode === 'ranked') {
      // a ranked session only takes back its own two screens (a reload), never a third screen.
      // A phone may steer a screen's one car (phone as controller, laptop as the view): one phone per screen,
      // attached to a screen that's in the match. It never adds a car.
      const back = tok ? room.tokens.get(tok) : undefined;
      if (role === 'pad') {
        const own = back !== undefined && room.members.get(back)?.kind === 'pad'; // the same phone reconnecting
        const d = Number(url.searchParams.get('d') || 0);
        const screen = room.members.get(d);
        const taken = [...room.members.values()].some((m) => m.kind === 'pad' && m.parent === d && m.ws && m.tok !== tok);
        if (!own && (!screen || screen.kind !== 'display' || taken)) {
          refuse(ws, taken ? 'This screen already has a controller' : 'Scan the code on your ranked screen to steer it', 'full');
          return;
        }
      } else if (!back || !room.members.has(back)) { refuse(ws, 'That game is a ranked match', 'full'); return; }
    }

    if (!room) {
      // phones, and screens typing a code in, join existing games only (a typo must not make an empty one)
      if (role === 'pad' || url.searchParams.get('join') === '1') {
        refuse(ws, `No game found with code ${code || '(none)'}`, 'noroom');
        return;
      }
      if (rooms.size >= MAX_ROOMS) { refuse(ws, 'The server is full — try again in a minute', 'full'); return; }
      // a display creating a new session (keeps its old code if it's free — survives server restarts)
      code = /^[A-Z]{4}$/.test(code) ? code : genCode();
      room = newRoom(code, 'party');
    }
    const r = room;

    // A device coming back (reload, sleep, flaky Wi-Fi) takes back its old member id, so its pads stay
    // attached. Only its own device token can do that: a bare id in the URL can't take someone's seat.
    const rid = tok ? r.tokens.get(tok) : undefined;
    let me = rid ? r.members.get(rid) : undefined;
    if (me && me.tok !== tok) me = undefined;
    if (!me && rid) {
      // it was dropped after a long absence: bring it back with its old id
      let parent: number | null = null;
      if (role === 'pad') {
        const d = Number(url.searchParams.get('d') || 0);
        parent = d && r.members.get(d)?.kind === 'display' ? d : r.leader;
      }
      me = { id: rid, ws: null, kind: role, parent, name, tok };
    }
    if (!(me && r.members.has(me.id)) && r.members.size >= MAX_MEMBERS) {
      refuse(ws, 'That game is full', 'full');
      return;
    }
    if (me && !r.members.has(me.id)) r.members.set(me.id, me);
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
      // the same device opened the game again (a duplicated tab, say): the older copy stops, rather than
      // the two taking the seat from each other forever
      if (old && old !== ws) refuse(old, 'Dunesday was opened again on this device — this copy has stopped', 'replaced');
    } else {
      let parent: number | null = null;
      if (role === 'pad') {
        const d = Number(url.searchParams.get('d') || 0);
        parent = d && r.members.get(d)?.kind === 'display' ? d : r.leader;
      }
      me = { id: nextId++, ws, kind: role, parent, name, tok };
      r.members.set(me.id, me);
    }
    if (tok) r.tokens.set(tok, me.id);
    const self = me;
    if (r.mode === 'ranked' && account) {
      r.users.set(self.id, account.id);
      const ids = [...new Set(r.users.values())];
      if (!r.matched && ids.length === 2) { r.matched = true; rankedPairs.set(r.code, { users: [ids[0], ids[1]], at: Date.now() }); }
    }
    if (r.leader === self.id) clearTimeout(r.leaderTimer);
    electLeader(r);
    send(self, { t: 'welcome', id: self.id, room: r.code, leader: r.leader, parent: self.parent, mode: r.mode });
    if (process.env.RELAY_DEBUG) console.log(`[relay] ${role} ${self.id} joined ${r.code} (state ${ws.readyState})`);
    broadcastRoster(r);

    let budget = MSG_BUDGET, budgetAt = Date.now();
    ws.on('message', (data) => {
      if (self.ws !== ws) return; // an old socket still talking after its seat was taken back
      // a runaway or hostile client can't flood the room
      const t = Date.now();
      budget = Math.min(MSG_BUDGET, budget + ((t - budgetAt) / 1000) * MSG_BUDGET);
      budgetAt = t;
      if (budget < 1) return;
      budget -= 1;
      let env: { to?: number | string; m?: unknown; ping?: unknown; hold?: unknown };
      try { env = JSON.parse(data.toString()); } catch { return; }
      if (typeof env.ping === 'number') { send(self, { t: 'pong', c: env.ping, s: Date.now() }); return; }
      if (env.hold === true) { self.holdUntil = Date.now() + 30000; return; }
      if (env.m === undefined) return;
      if (r.mode === 'ranked' && self.kind === 'display') referee.observe(r.code, self.id, r.users.get(self.id), env.m);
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
      // a host that drops mid-race: give it a moment (a reload), then hand the race to another screen
      if (r.leader === self.id) {
        clearTimeout(r.leaderTimer);
        r.leaderTimer = setTimeout(() => {
          if (self.ws || !rooms.has(r.code)) return;
          electLeader(r, true);
          for (const p of r.members.values()) if (p.kind === 'pad' && p.parent === self.id && r.leader !== null) p.parent = r.leader;
          broadcastRoster(r);
        }, (self.holdUntil ?? 0) > Date.now() ? GRACE_MS : LEADER_GRACE_MS);
      }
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
        onConnection(ws, url, req);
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
    // a bad frame (oversized, malformed) from one client must only drop that client — without this
    // handler Node treats it as an unhandled error and the whole server goes down
    ws.on('error', () => ws.terminate());
    w.alive = true;
    ws.on('pong', () => { w.alive = true; });
  });

  /** Debug (dev server only): who is in which session. */
  const roomsHandler = (_req: IncomingMessage, res: ServerResponse) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify([...rooms.values()].map((r) => ({ code: r.code, mode: r.mode, matched: r.matched, ...roster(r) }))));
  };
  const stats = () => ({ rooms: rooms.size, sockets: wss.clients.size });

  /** Who `userId` was matched against in ranked session `code` (null: not a ranked pair with them). */
  const rankedOpponent = (code: string, userId: number) => {
    const p = rankedPairs.get(code);
    if (!p || Date.now() - p.at > RANKED_MEMORY_MS) return null;
    return p.users[0] === userId ? p.users[1] : p.users[1] === userId ? p.users[0] : null;
  };
  setInterval(() => { for (const [k, p] of rankedPairs) if (Date.now() - p.at > RANKED_MEMORY_MS) { rankedPairs.delete(k); referee.forget(k); } }, 600000).unref();

  /** The referee's view of a ranked result (void if the race broke the rules or the places disagree with the finish). */
  const rankedVerdict = (code: string, raceKey: string, userId: number, place: number) => referee.verdict(code, raceKey, userId, place);

  return { attach, lanHandler, roomsHandler, stats, rankedOpponent, rankedVerdict };
}
