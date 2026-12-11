/**
 * Production server: the built game (dist/), the API and the session relay on one port.
 *
 *   npm run build && npm start            → http://0.0.0.0:8080 (PORT to change)
 *
 * Plain HTTP by default: put it behind something that gives it HTTPS (Cloudflare Tunnel, a load
 * balancer, Caddy, nginx). Phones need HTTPS for tilt steering and installing the app.
 * Set TLS_CERT and TLS_KEY (file paths) to serve HTTPS directly instead.
 */
import http from 'node:http';
import https from 'node:https';
import { createReadStream, readFileSync, statSync, existsSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { wire } from './api.ts';

// .env (server-only settings: database path, payment keys). Real environment variables win.
if (existsSync('.env')) {
  for (const line of readFileSync('.env', 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

const ROOT = resolve(process.env.DIST_DIR || 'dist');
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';

if (!existsSync(join(ROOT, 'index.html'))) {
  console.error(`[dunesday] ${ROOT}/index.html not found — run "npm run build" first`);
  process.exit(1);
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.m4a': 'audio/mp4',
  '.woff2': 'font/woff2', '.glb': 'model/gltf-binary', '.txt': 'text/plain; charset=utf-8',
};

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'SAMEORIGIN',
  // tilt steering needs the motion sensors; nothing else is used
  'Permissions-Policy': 'accelerometer=(self), gyroscope=(self), camera=(), microphone=(), geolocation=()',
};

const { api, relay } = await wire(process.env);

function serveFile(req: IncomingMessage, res: ServerResponse, path: string) {
  // resolve inside dist/ only: "/../server/.env" must not escape
  let decoded: string;
  try { decoded = decodeURIComponent(path); } catch { res.statusCode = 400; res.end(); return; }
  let file = normalize(join(ROOT, decoded));
  if (file !== ROOT && !file.startsWith(ROOT + sep)) { res.statusCode = 403; res.end(); return; }
  try { if (statSync(file).isDirectory()) file = join(file, 'index.html'); } catch { /* fall through */ }
  let st;
  try { st = statSync(file); } catch {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('Not found');
    return;
  }
  const type = TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Length', st.size);
  // hashed build assets never change; pages, the service worker and the manifest must always be fresh
  res.setHeader('Cache-Control', path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
  const etag = `"${st.size.toString(16)}-${st.mtimeMs.toString(16)}"`;
  res.setHeader('ETag', etag);
  if (req.headers['if-none-match'] === etag) { res.statusCode = 304; res.end(); return; }
  if (req.method === 'HEAD') { res.end(); return; }
  createReadStream(file).pipe(res);
}

function handler(req: IncomingMessage, res: ServerResponse) {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  const url = req.url ?? '/';
  const path = url.split('?')[0];
  if (path === '/healthz') {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ ok: true, ...relay.stats() }));
    return;
  }
  if (path === '/api/lan') return relay.lanHandler(req, res);
  if (path === '/api' || path.startsWith('/api/')) {
    req.url = url.slice(4) || '/'; // the API routes are written relative to /api
    return api.handler(req as never, res, () => { res.statusCode = 404; res.end(); });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.statusCode = 405; res.end(); return; }
  serveFile(req, res, path);
}

const tls = process.env.TLS_CERT && process.env.TLS_KEY
  ? { cert: readFileSync(process.env.TLS_CERT), key: readFileSync(process.env.TLS_KEY) }
  : null;
const server = tls ? https.createServer(tls, handler) : http.createServer(handler);
relay.attach(server);
server.listen(PORT, HOST, () => {
  console.log(`[dunesday] ${tls ? 'https' : 'http'}://${HOST}:${PORT}  (serving ${ROOT})`);
  console.log(`[db] ${api.db.kind === 'postgres' ? 'Postgres (DATABASE_URL)' : `SQLite (${process.env.DUNESDAY_DB || 'data/dunesday.db'})`}${api.cache.shared ? ' · Redis cache (REDIS_URL)' : ' · memory cache'}`);
  if (api.payments) console.log(`[pay] Bachs ${api.payments.sandbox ? 'sandbox' : 'LIVE'}`);
  else console.log('[pay] BACHS_SECRET_KEY not set — hero unlocks are disabled');
});

// a clean stop on deploys: finish open requests, close sockets (phones reconnect to the new server)
const stop = () => {
  console.log('[dunesday] shutting down');
  server.close(() => { api.close().finally(() => process.exit(0)); });
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
