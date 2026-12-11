import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin, Connect } from 'vite';
import { openDb, type DB } from './db.ts';
import { createRelay } from './relay.ts';
import { validateCredentials, register, login, createSession, userForSession, endSession, pruneSessions, Limiter, SESSION_DAYS, type User } from './auth.ts';
import { Bachs, BachsError } from './bachs.ts';
import { unlocksOf, startHeroCheckout, confirmOrder, confirmByCheckout, handleWebhook, recentOrders, parseMatch, recordMatch, mayRace, profileOf, leaderboard, rating, StoreError } from './store.ts';
import { HERO_TIER, TIER_PRICE, CURRENCY, isHeroId } from '../src/shared/catalog.ts';

/**
 * Accounts, driver unlocks and match history under /api:
 *   POST /api/auth/register | /api/auth/login | /api/auth/logout
 *   GET  /api/me                  → signed-in user + the drivers they've unlocked
 *   GET  /api/catalog             → driver tiers and prices; whether payments are on
 *   POST /api/heroes/checkout     → { orderId, checkoutUrl } for a locked driver (signed in)
 *   POST /api/heroes/confirm      → asks Bachs whether that order is paid; unlocks once
 *   GET  /api/heroes/orders       → recent orders
 *   POST /api/pay/webhook         → Bachs webhooks (signed)
 *   POST /api/matches             → log a finished race for the signed-in player
 *   GET  /api/profile             → stats, best times, recent races, ranked rating
 *   GET  /api/leaderboard         → ranked 1v1 ratings + fastest ranked times (no bots, ever)
 */
export interface ApiEnv { APP_URL?: string; DUNESDAY_DB?: string; BACHS_SECRET_KEY?: string; BACHS_WEBHOOK_SECRET?: string; BACHS_API_BASE?: string }

const COOKIE = 'dd_sid';
const JSON_LIMIT = 16 * 1024;
const WEBHOOK_LIMIT = 512 * 1024;

class HttpError extends Error { readonly status: number; constructor(status: number, message: string) { super(message); this.status = status; } }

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
  const bachs = env.BACHS_SECRET_KEY
    ? new Bachs({ secretKey: env.BACHS_SECRET_KEY, webhookSecret: env.BACHS_WEBHOOK_SECRET, baseUrl: env.BACHS_API_BASE })
    : null;
  const appUrl = env.APP_URL && /^https:\/\//.test(env.APP_URL) ? env.APP_URL.replace(/\/$/, '') : undefined;
  const ipLimit = new Limiter(30, 600); // sign-in/up attempts per address per 10 min
  const nameLimit = new Limiter(8, 900); // failed sign-ins per username per 15 min
  const buyLimit = new Limiter(20, 600); // checkouts per account per 10 min
  const matchLimit = new Limiter(60, 3600); // logged races per account per hour

  const me = (u: User) => ({ user: { id: u.id, username: u.username }, unlocks: unlocksOf(db, u.id) });
  /** Set by the relay: who this account was matched against in a ranked session (null = not in one). */
  let rankedOpponent: (room: string, userId: number) => number | null = () => null;
  let rankedVerdict: (room: string, raceKey: string, userId: number, place: number) => { ok: boolean; why?: string } = () => ({ ok: true });

  async function route(req: IncomingMessage, res: ServerResponse, path: string) {
    const method = req.method ?? 'GET';
    const user = userForSession(db, cookies(req)[COOKIE]);
    const needUser = () => { if (!user) throw new HttpError(401, 'Sign in first'); return user; };
    const needPay = () => { if (!bachs) throw new HttpError(503, 'Payments are not set up on this server yet'); return bachs; };
    if (method === 'POST' && path !== '/pay/webhook' && !sameOrigin(req)) throw new HttpError(403, 'Cross-site request');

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
    if (method === 'GET' && path === '/me') return send(res, 200, user ? me(user) : { user: null, unlocks: [] });

    if (method === 'GET' && path === '/catalog') {
      return send(res, 200, { tiers: HERO_TIER, prices: TIER_PRICE, currency: CURRENCY, payments: !!bachs, sandbox: bachs?.sandbox ?? null });
    }
    if (method === 'POST' && path === '/heroes/checkout') {
      const u = needUser();
      const b = needPay();
      if (!buyLimit.take(String(u.id))) throw new HttpError(429, 'Too many checkouts — wait a few minutes');
      const { hero } = await readJson(req);
      if (!isHeroId(hero)) throw new HttpError(400, 'Unknown driver');
      return send(res, 200, await startHeroCheckout(db, b, u, hero, appUrl));
    }
    if (method === 'POST' && path === '/heroes/confirm') {
      const u = needUser();
      const b = needPay();
      const { orderId, checkoutId } = await readJson(req);
      let r;
      if (typeof checkoutId === 'string' && checkoutId.length < 100) r = await confirmByCheckout(db, b, u.id, checkoutId);
      else if (typeof orderId === 'string' && orderId.length < 100) r = await confirmOrder(db, b, u.id, orderId);
      else throw new HttpError(400, 'orderId required');
      return send(res, 200, { ...r, unlocks: unlocksOf(db, u.id) });
    }
    if (method === 'GET' && path === '/heroes/orders') return send(res, 200, { orders: recentOrders(db, needUser().id) });
    if (method === 'POST' && path === '/pay/webhook') {
      const b = needPay();
      const raw = await readRaw(req, WEBHOOK_LIMIT);
      let ev;
      try { ev = b.verifyWebhook(raw, req.headers); } catch (e) {
        console.warn('[pay] rejected webhook:', (e as Error).message);
        throw new HttpError(400, 'Bad signature'); // 4xx: Bachs won't retry a bad signature
      }
      const outcome = handleWebhook(db, ev); // throws → 500 → Bachs retries
      console.log(`[pay] webhook ${ev.type} ${ev.id}: ${outcome}`);
      return send(res, 200, { received: true });
    }

    if (method === 'POST' && path === '/matches') {
      const u = needUser();
      if (!matchLimit.take(String(u.id))) throw new HttpError(429, 'Too many races logged — slow down');
      const body = await readJson(req);
      const m = parseMatch(body);
      if (!m) throw new HttpError(400, 'Bad race result');
      // ranked: the relay vouches for who was in the session; the race key must belong to it
      const room = (body.ranked as { room?: unknown } | undefined)?.room;
      // ranked counts only with a driver this account owns (trials and edited clients race for fun, not rating)
      const claimed = typeof room === 'string' && m.raceKey.startsWith(`${room}:`);
      // and the relay watched the race: a void one (speed/teleport/lap hacks, or places that contradict the finish) counts for nobody
      const v = claimed ? rankedVerdict(room, m.raceKey, u.id, m.place) : { ok: true };
      if (!v.ok) console.warn(`[ranked] ${u.username} ${m.raceKey} void: ${v.why}`);
      const opp = claimed && v.ok && mayRace(db, u.id, m.hero) ? rankedOpponent(room, u.id) : null;
      return send(res, 200, { ...recordMatch(db, u.id, m, opp), ...(v.ok ? {} : { void: true }) });
    }
    if (method === 'GET' && path === '/leaderboard') return send(res, 200, leaderboard(db));
    if (method === 'GET' && path === '/profile') return send(res, 200, profileOf(db, needUser().id));

    throw new HttpError(404, 'Not found');
  }

  const handler: Connect.NextHandleFunction = (req, res, next) => {
    const path = (req.url ?? '/').split('?')[0];
    // the relay owns /api/lan and /api/rooms
    if (path.startsWith('/lan') || path.startsWith('/rooms')) return next();
    route(req, res, path).catch((e) => {
      if (e instanceof HttpError || e instanceof StoreError) return send(res, e.status, { error: e.message });
      if (e instanceof BachsError) {
        console.error(`[pay] Bachs ${e.status} ${e.code}: ${e.message} (request ${e.requestId ?? '-'})`);
        return send(res, 502, { error: 'The payment service had a problem — please try again' });
      }
      console.error('[api]', e);
      return send(res, 500, { error: 'Server error' });
    });
  };
  /** The signed-in account of a request (the relay reads it from the WebSocket upgrade). */
  const whoIs = (req: IncomingMessage) => userForSession(db, cookies(req)[COOKIE]);
  const setRankedLookup = (f: typeof rankedOpponent, g?: typeof rankedVerdict) => { rankedOpponent = f; if (g) rankedVerdict = g; };
  return { handler, db, payments: bachs, whoIs, setRankedLookup };
}

/** The API and the relay share one process: the relay asks the API who's signed in, the API asks the relay who played whom. */
export function serverPlugin(env: ApiEnv): Plugin {
  let app: { api: ReturnType<typeof createApi>; relay: ReturnType<typeof createRelay> } | null = null;
  const get = () => app ??= wire(env);
  return {
    name: 'dunesday-server',
    configureServer(server) {
      const { api, relay } = get();
      server.middlewares.use('/api/lan', relay.lanHandler);
      server.middlewares.use('/api/rooms', relay.roomsHandler);
      server.middlewares.use('/api', api.handler);
      relay.attach(server.httpServer as never);
      console.log(api.payments ? `[pay] Bachs ${api.payments.sandbox ? 'sandbox' : 'LIVE'} · ${api.payments.baseUrl}` : '[pay] BACHS_SECRET_KEY not set — driver unlocks are off');
    },
    configurePreviewServer(server) {
      const { api, relay } = get();
      server.middlewares.use('/api/lan', relay.lanHandler);
      server.middlewares.use('/api', api.handler);
      relay.attach(server.httpServer as never);
    },
  };
}

export function wire(env: ApiEnv) {
  const api = createApi(env);
  const relay = createRelay({ whoIs: api.whoIs, ratingOf: (userId) => rating(api.db, userId) });
  api.setRankedLookup(relay.rankedOpponent, relay.rankedVerdict);
  return { api, relay };
}
