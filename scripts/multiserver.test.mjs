// npm run test:multi — needs TEST_DATABASE_URL and TEST_REDIS_URL (see README)
// Two API servers ("lagos" and "eu") on one Postgres + Redis: an account made on one works on the other,
// a logout on one is seen by the other, a shared rate limit, and a payment settled by both at once unlocks once.
import { spawn } from 'node:child_process';
import http from 'node:http';
const ROOT = new URL('..', import.meta.url).pathname;
const PG = process.env.TEST_DATABASE_URL, RD = process.env.TEST_REDIS_URL;
if (!PG || !RD || !/test/i.test(new URL(PG).pathname)) { console.error('Set TEST_DATABASE_URL (a …_test database) and TEST_REDIS_URL'); process.exit(2); }
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : fail++; console.log(c ? '  ✓' : '  ✗', m); };
// fake Bachs: every checkout is already paid
const bachs = http.createServer((req, res) => { let b = ''; req.on('data', (c) => b += c); req.on('end', () => {
  res.setHeader('Content-Type', 'application/json');
  if (req.method === 'POST') { const j = JSON.parse(b); return res.end(JSON.stringify({ checkout_id: 'chk_' + j.reference, checkout_url: 'https://x/c', status: 'open', reference: j.reference })); }
  const id = req.url.split('/').pop(); res.end(JSON.stringify({ checkout_id: id, status: 'completed', payment_status: 'succeeded', reference: id.slice(4), amount: '100000.00', currency: 'NGN' }));
}); }).listen(0);
await new Promise((r) => bachs.on('listening', r));
const start = (port) => { const p = spawn('node', ['server/prod.ts'], { cwd: ROOT, env: { ...process.env, PORT: String(port), DATABASE_URL: PG, REDIS_URL: RD, BACHS_SECRET_KEY: 'sk_sandbox_t', BACHS_WEBHOOK_SECRET: 'whsec_t', BACHS_API_BASE: `http://127.0.0.1:${bachs.address().port}` }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; p.stdout.on('data', (d) => log += d); p.stderr.on('data', (d) => log += d); p.log = () => log; return p; };
const A = start(19101), B = start(19102);
await new Promise((r) => setTimeout(r, 2500));
const call = async (port, path, body, cookie) => { const r = await fetch(`http://127.0.0.1:${port}/api${path}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { s: r.status, j: await r.json().catch(() => ({})), c: (r.headers.get('set-cookie') || '').split(';')[0] }; };
const name = 'two_' + Math.random().toString(36).slice(2, 8);
const reg = await call(19101, '/auth/register', { username: name, password: 'password123' });
ok(reg.s === 200, 'register on Lagos');
const meB = await call(19102, '/me', null, reg.c);
ok(meB.j.user?.username === name, 'same session works on EU');
// both servers settle the same order at the same moment
const co = await call(19101, '/heroes/checkout', { hero: 'sentinel' }, reg.c);
ok(co.s === 200, 'checkout started on Lagos');
const [x, y] = await Promise.all([call(19101, '/heroes/confirm', { orderId: co.j.orderId }, reg.c), call(19102, '/heroes/confirm', { orderId: co.j.orderId }, reg.c)]);
ok(x.j.status === 'paid' && y.j.status === 'paid', 'both servers see it paid');
const owned = (await call(19102, '/me', null, reg.c)).j.unlocks.filter((h) => h === 'sentinel').length;
ok(owned === 1, 'driver unlocked exactly once');
// logout on EU, Lagos must stop accepting it (Redis clears the shared entry; Lagos memory holds it at most 20 s)
await call(19102, '/auth/logout', {}, reg.c);
const after = await call(19101, '/me', null, reg.c);
ok(after.j.user === null || after.j.user === undefined, 'logout on EU ends the session on Lagos at once');
// wrong passwords spread across both servers share one allowance (8 per name)
let blocked = 0; for (let i = 0; i < 10; i++) { const r = await call(i % 2 ? 19101 : 19102, '/auth/login', { username: name, password: 'wrongpass' + i }); if (r.s === 429) blocked++; }
ok(blocked >= 2, `failed sign-ins limited across both servers (${blocked} of 10 blocked)`);
A.kill(); B.kill(); bachs.close();
console.log(`${pass} passed, ${fail} failed`); if (fail) console.log(A.log().slice(-800), B.log().slice(-800));
if (fail) process.exit(1);
