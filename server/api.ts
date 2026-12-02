import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin, Connect } from 'vite';
import { openDb, type DB } from './db.ts';
import { validateCredentials, register, login, createSession, userForSession, endSession, pruneSessions, Limiter, SESSION_DAYS, type User } from './auth.ts';
import { POWERUPS, MAX_STOCK, isPowerup, inventory, claimPowerup, usePowerup } from './shop.ts';

/**
 * Accounts, sessions and power-ups under /api:
 *   POST /api/auth/register | /api/auth/login | /api/auth/logout
 *   GET  /api/me                  → signed-in user + owned power-ups
 *   GET  /api/shop                → power-up catalogue
 *   POST /api/shop/claim          → add one free charge of a power-up (up to MAX_STOCK)
 *   POST /api/inventory/use       → spend one charge (used in a race)
 */
export interface ApiEnv { DUNESDAY_DB?: string }

const COOKIE = 'dd_sid';
const JSON_LIMIT = 16 * 1024;

class HttpError extends Error { constructor(readonly status: number, message: string) { super(message); } }

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string | string[]> = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(JSON.stringify(body));
}

function readRaw(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'Request too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!String(req.headers['content-type'] ?? '').includes('application/json')) throw new HttpError(415, 'Send JSON');
  const raw = await readRaw(req, JSON_LIMIT);
  try {
    const v = JSON.parse(raw.toString('utf8') || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch { throw new HttpError(400, 'Bad JSON'); }
}

function cookies(req: IncomingMessage) {
  const out: Record<string, string> = {};
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

const isHttps = (req: IncomingMessage) => !!(req.socket as { encrypted?: boolean }).encrypted || req.headers['x-forwarded-proto'] === 'https';
const sessionCookie = (req: IncomingMessage, token: string, maxAge: number) =>
  `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`;

/** Block cross-site form posts: state-changing calls must come from this site. */
function sameOrigin(req: IncomingMessage) {
  const origin = req.headers.origin;
  if (!origin) return true; // same-origin fetches from older browsers; JSON content-type still required
  // HTTP/2 (the HTTPS dev server) sends :authority instead of Host
  const host = req.headers.host ?? (req.headers as Record<string, string | undefined>)[':authority'];
  try { return !!host && new URL(origin).host === host; } catch { return false; }
}

const ip = (req: IncomingMessage) => req.socket.remoteAddress ?? '?';

export function createApi(env: ApiEnv) {
  const db: DB = openDb(env.DUNESDAY_DB || 'data/dunesday.db');
  pruneSessions(db);
  const ipLimit = new Limiter(30, 600); // sign-in/up attempts per address per 10 min
  const nameLimit = new Limiter(8, 900); // failed sign-ins per username per 15 min

  const me = (u: User) => ({ user: { id: u.id, username: u.username }, inventory: inventory(db, u.id) });

  async function route(req: IncomingMessage, res: ServerResponse, path: string) {
    const method = req.method ?? 'GET';
    const user = userForSession(db, cookies(req)[COOKIE]);
    const needUser = () => { if (!user) throw new HttpError(401, 'Sign in first'); return user; };
    if (method === 'POST' && !sameOrigin(req)) throw new HttpError(403, 'Cross-site request');

    if (method === 'POST' && (path === '/auth/register' || path === '/auth/login')) {
      if (!ipLimit.take(ip(req))) throw new HttpError(429, 'Too many attempts — try again in a few minutes');
      const { username, password } = await readJson(req);
      const bad = validateCredentials(username, password);
      if (bad) throw new HttpError(400, path === '/auth/login' ? 'Wrong username or password' : bad);
      const name = String(username), pw = String(password);
      let u: User | null;
      if (path === '/auth/register') {
        const r = await register(db, name, pw);
        if (r === 'taken') throw new HttpError(409, 'That username is taken');
        u = r;
      } else {
        const key = name.toLowerCase();
        if (!nameLimit.take(key)) throw new HttpError(429, 'Too many failed sign-ins for this account — wait 15 minutes');
        u = await login(db, name, pw);
        if (!u) throw new HttpError(401, 'Wrong username or password');
        nameLimit.clear(key);
      }
      const token = createSession(db, u.id);
      return send(res, 200, me(u), { 'Set-Cookie': sessionCookie(req, token, SESSION_DAYS * 86400) });
    }
    if (method === 'POST' && path === '/auth/logout') {
      endSession(db, cookies(req)[COOKIE]);
      return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, '', 0) });
    }
    if (method === 'GET' && path === '/me') return send(res, 200, user ? me(user) : { user: null, inventory: {} });

    if (method === 'GET' && path === '/shop') return send(res, 200, { items: POWERUPS, max: MAX_STOCK });
    if (method === 'POST' && path === '/shop/claim') {
      const u = needUser();
      const { item } = await readJson(req);
      if (!isPowerup(item)) throw new HttpError(400, 'Unknown power-up');
      if (!claimPowerup(db, u.id, item)) throw new HttpError(409, `You already have ${MAX_STOCK}`);
      return send(res, 200, { inventory: inventory(db, u.id) });
    }
    if (method === 'POST' && path === '/inventory/use') {
      const u = needUser();
      const { item } = await readJson(req);
      if (!isPowerup(item)) throw new HttpError(400, 'Unknown power-up');
      if (!usePowerup(db, u.id, item)) throw new HttpError(409, 'None left');
      return send(res, 200, { inventory: inventory(db, u.id) });
    }
    throw new HttpError(404, 'Not found');
  }

  const handler: Connect.NextHandleFunction = (req, res, next) => {
    const path = (req.url ?? '/').split('?')[0];
    // the relay owns /api/lan and /api/rooms
    if (path.startsWith('/lan') || path.startsWith('/rooms')) return next();
    route(req, res, path).catch((e) => {
      if (e instanceof HttpError) return send(res, e.status, { error: e.message });
      console.error('[api]', e);
      return send(res, 500, { error: 'Server error' });
    });
  };
  return { handler, db };
}

export function apiPlugin(env: ApiEnv): Plugin {
  let api: ReturnType<typeof createApi> | null = null;
  const get = () => (api ??= createApi(env));
  return {
    name: 'dunesday-api',
    configureServer(server) {
      server.middlewares.use('/api', get().handler);
    },
    configurePreviewServer(server) { server.middlewares.use('/api', get().handler); },
  };
}
