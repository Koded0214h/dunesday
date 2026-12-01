import type { Plugin } from 'vite';
import { WebSocketServer, WebSocket } from 'ws';
import os from 'node:os';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

/**
 * Tiny room-based relay so a phone can act as a controller for the game screen.
 *
 *   host  (game screen)  -> wss://<host>/relay?role=host           gets {t:'room', code}
 *   ctrl  (phone)        -> wss://<host>/relay?role=ctrl&code=ABCD gets {t:'joined', id}
 *
 * Controller messages are forwarded to the host wrapped as {t:'c', id, m}.
 * Host messages are broadcast to every controller in the room.
 */
interface Room {
  host: WebSocket;
  ctrls: Map<number, WebSocket>;
}

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

export function relayPlugin(): Plugin {
  const rooms = new Map<string, Room>();
  const wss = new WebSocketServer({ noServer: true });
  let nextId = 1;

  const genCode = () => {
    let code = '';
    do {
      code = Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
    } while (rooms.has(code));
    return code;
  };

  const send = (ws: WebSocket, msg: unknown) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
  };

  function onConnection(ws: WebSocket, url: URL) {
    const role = url.searchParams.get('role');
    if (role === 'host') {
      // Reuse the host's previous code (survives page reloads/HMR) so the phone can rejoin.
      const want = (url.searchParams.get('want') || '').toUpperCase();
      const code = /^[A-Z]{4}$/.test(want) ? want : genCode();
      let room = rooms.get(code);
      if (room) {
        // Same game screen reconnecting (reload/HMR) — take over the room, keep phones attached.
        const old = room.host;
        room.host = ws;
        if (old !== ws) old.close();
        for (const id of room.ctrls.keys()) send(ws, { t: 'ctrl-joined', id });
      } else {
        room = { host: ws, ctrls: new Map() };
        rooms.set(code, room);
      }
      const r = room;
      send(ws, { t: 'room', code });
      ws.on('message', (data) => {
        const text = data.toString();
        for (const c of r.ctrls.values()) send(c, text);
      });
      ws.on('close', () => {
        if (r.host !== ws) return; // replaced by a newer connection
        // Give the page a few seconds to come back before dropping phones.
        setTimeout(() => {
          if (r.host !== ws) return;
          for (const c of r.ctrls.values()) {
            send(c, { t: 'host-left' });
            c.close();
          }
          if (rooms.get(code) === r) rooms.delete(code);
        }, 8000);
      });
      return;
    }

    const code = (url.searchParams.get('code') || '').toUpperCase();
    const room = rooms.get(code);
    if (!room) {
      send(ws, { t: 'error', msg: `No game found with code ${code || '(none)'}` });
      ws.close();
      return;
    }
    if (room.ctrls.size >= 4) {
      send(ws, { t: 'error', msg: 'Room is full' });
      ws.close();
      return;
    }
    const id = nextId++;
    room.ctrls.set(id, ws);
    send(ws, { t: 'joined', code, id });
    send(room.host, { t: 'ctrl-joined', id });
    ws.on('message', (data) => {
      // Wrap without re-parsing: controller payloads are small JSON objects.
      send(room.host, `{"t":"c","id":${id},"m":${data.toString()}}`);
    });
    ws.on('close', () => {
      room.ctrls.delete(id);
      send(room.host, { t: 'ctrl-left', id });
    });
  }

  function attach(httpServer: { on: (ev: 'upgrade', cb: (req: IncomingMessage, socket: Duplex, head: Buffer) => void) => void } | null | undefined) {
    if (!httpServer) return;
    httpServer.on('upgrade', (req, socket, head) => {
      if (!req.url?.startsWith('/relay')) return; // let Vite HMR handle its own upgrades
      const url = new URL(req.url, 'http://localhost');
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
        onConnection(ws, url);
      });
    });
  }

  const lanHandler = (_req: IncomingMessage, res: import('node:http').ServerResponse) => {
    const ips: string[] = [];
    for (const list of Object.values(os.networkInterfaces())) {
      for (const ni of list ?? []) {
        if (ni.family === 'IPv4' && !ni.internal) ips.push(ni.address);
      }
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ ips }));
  };

  // Keep-alive so dead phone connections get cleaned up.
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
      attach(server.httpServer as never);
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/lan', lanHandler);
      attach(server.httpServer as never);
    },
  };
}
