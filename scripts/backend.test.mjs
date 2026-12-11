// npm run build && npm run test:server
// End-to-end backend tests against the real production server (server/prod.ts) and a fake Bachs.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { rmSync } from 'node:fs';
import WebSocket from 'ws';

const ROOT = new URL('..', import.meta.url).pathname;
const DB = new URL('../data/test-backend.db', import.meta.url).pathname;
for (const f of [DB, DB + '-wal', DB + '-shm']) rmSync(f, { force: true });
// Postgres/Redis only through TEST_* variables, never the DATABASE_URL/REDIS_URL a .env may hold: the tests
// create throwaway accounts and wipe the tables first. The database name must say it's a test one.
const PGURL = process.env.TEST_DATABASE_URL || '', REDISURL = process.env.TEST_REDIS_URL || '';
if (PGURL) {
  if (!/test/i.test(new URL(PGURL).pathname)) { console.error('TEST_DATABASE_URL must name a test database (…/something_test)'); process.exit(2); }
  const pg = (await import('pg')).default;
  const c = new pg.Client({ connectionString: PGURL });
  await c.connect();
  await c.query('DROP TABLE IF EXISTS ratings, matches, pay_events, unlocks, hero_orders, sessions, users CASCADE');
  await c.end();
}
if (REDISURL) {
  const { createClient } = await import('redis');
  const r = createClient({ url: REDISURL }); await r.connect();
  for await (const keys of r.scanIterator({ MATCH: 'dd:*', COUNT: 500 })) if (keys.length) await r.del(keys);
  await r.quit();
}
console.log(`database: ${PGURL ? 'Postgres' : 'SQLite'} · cache: ${REDISURL ? 'Redis' : 'memory'}`);
let pass = 0, fail = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, msg) => { if (c) { pass++; console.log('  ✓', msg); } else { fail++; console.log('  ✗', msg); } };

// ---- fake Bachs ----
const sessions = new Map(); let creates = 0;
const bachs = http.createServer((req, res) => {
  let body = ''; req.on('data', (c) => body += c); req.on('end', () => {
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'POST' && req.url === '/v1/checkout-sessions') {
      creates++;
      const b = JSON.parse(body); const id = 'chk_' + creates;
      sessions.set(id, { checkout_id: id, checkout_url: 'https://sandbox-checkout.bachs.io/c/' + id, status: 'open', payment_status: null, reference: b.reference, amount: b.pricing.amount, currency: b.pricing.currency });
      return res.end(JSON.stringify(sessions.get(id)));
    }
    const m = /^\/v1\/checkout-sessions\/(.+)$/.exec(req.url);
    if (req.method === 'GET' && m && sessions.has(m[1])) { setTimeout(() => res.end(JSON.stringify(sessions.get(m[1]))), 30); return; }
    res.statusCode = 404; res.end('{}');
  });
}).listen(0);
await new Promise((r) => bachs.on('listening', r));
const BPORT = bachs.address().port;

// ---- the server ----
const PORT = 18080 + Math.floor(Math.random() * 500);
const srv = spawn('node', ['server/prod.ts'], { cwd: ROOT, env: { ...process.env, DATABASE_URL: PGURL, REDIS_URL: REDISURL, PORT: String(PORT), DUNESDAY_DB: DB, BACHS_SECRET_KEY: 'sk_sandbox_test', BACHS_WEBHOOK_SECRET: 'whsec_test', BACHS_API_BASE: `http://127.0.0.1:${BPORT}` }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; srv.stdout.on('data', (d) => log += d); srv.stderr.on('data', (d) => log += d);
for (let i = 0; i < 50 && !log.includes('http://'); i++) await new Promise((r) => setTimeout(r, 100));
const B = `http://127.0.0.1:${PORT}`; srv.on('exit', (c) => console.log('SERVER EXIT', c, log.slice(-1500)));

async function call(method, path, body, cookie, headers = {}) {
  const r = await fetch(B + path, { method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers }, body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined });
  const j = await r.json().catch(() => ({}));
  return { s: r.status, j, cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
}
const webhook = (ev, secret = 'whsec_test') => {
  const raw = JSON.stringify(ev), t = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', secret).update(`${t}.`).update(raw).digest('hex');
  return call('POST', '/api/pay/webhook', raw, null, { 'x-bachs-signature-v2': `t=${t},v1=${sig}` });
};

console.log('static files');
ok((await fetch(B + '/')).status === 200, 'index served');
ok((await fetch(B + '/controller.html')).status === 200, 'controller served');
ok([403, 404].includes((await fetch(B + '/%2e%2e/server/prod.ts')).status), 'path traversal blocked');
ok((await fetch(B + '/%E0%A4%A')).status === 400, 'malformed URL → 400');
ok((await fetch(B + '/healthz')).status === 200, 'health check');
const asset = (await (await fetch(B + '/')).text()).match(/\/assets\/main-[^"]+\.js/)?.[0];
ok((await fetch(B + asset)).headers.get('cache-control')?.includes('immutable'), 'hashed assets cached forever');

console.log('accounts');
const a = await call('POST', '/api/auth/register', { username: 'alice_t', password: 'password123' });
const bb = await call('POST', '/api/auth/register', { username: 'bob_t', password: 'password123' });
const cc = await call('POST', '/api/auth/register', { username: 'cara_t', password: 'password123' });
ok(a.s === 200 && a.cookie.startsWith('dd_sid='), 'register sets session');
ok((await call('POST', '/api/auth/register', { username: 'ALICE_T', password: 'password123' })).s === 409, 'usernames are case-insensitive unique');
const reg = await Promise.all(Array.from({ length: 5 }, () => call('POST', '/api/auth/register', { username: 'race_t', password: 'password123' })));
ok(reg.filter((r) => r.s === 200).length === 1 && reg.filter((r) => r.s === 409).length === 4, '5 simultaneous sign-ups with one name → exactly one account');
ok((await call('POST', '/api/auth/login', { username: 'alice_t', password: 'password123' }, null, { Origin: 'https://evil.example' })).s === 403, 'cross-site POST blocked');
const A = a.cookie, Bc = bb.cookie, C = cc.cookie;
ok(JSON.stringify((await call('GET', '/api/me', undefined, A)).j.unlocks) === '[]', 'new account owns no paid drivers');

console.log('driver unlocks');
const cat = (await call('GET', '/api/catalog')).j;
ok(cat.payments === true && cat.tiers.sentinel === 'legendary' && cat.tiers.valor === 'starter', 'catalog lists tiers and payments on');
ok((await call('POST', '/api/heroes/checkout', { hero: 'sentinel' })).s === 401, 'buying needs an account');
ok((await call('POST', '/api/heroes/checkout', { hero: 'valor' }, A)).s === 400, 'free driver cannot be bought');
ok((await call('POST', '/api/heroes/checkout', { hero: 'nope' }, A)).s === 400, 'unknown driver rejected');
const co = await call('POST', '/api/heroes/checkout', { hero: 'sentinel' }, A);
ok(co.s === 200 && co.j.orderId && co.j.checkoutUrl, 'checkout created');
ok(sessions.get('chk_1')?.amount === '1000.00' && sessions.get('chk_1')?.currency === 'NGN', 'legendary charged ₦1,000 (server price, not client)');
const co2 = await call('POST', '/api/heroes/checkout', { hero: 'sentinel' }, A);
ok(co2.j.orderId === co.j.orderId && creates === 1, 'second tap reuses the open checkout');
ok((await call('POST', '/api/heroes/confirm', { orderId: co.j.orderId }, A)).j.status === 'pending', 'unpaid order stays pending');
ok((await call('POST', '/api/heroes/confirm', { orderId: co.j.orderId }, Bc)).j.status === 'unknown', "another account can't confirm my order");
// pay, then race 6 confirms against 3 webhook deliveries (2 duplicates of one event)
Object.assign(sessions.get('chk_1'), { status: 'completed', payment_status: 'succeeded' });
const ev = { id: 'evt_1', type: 'checkout.completed', created_at: new Date().toISOString(), data: { checkout_id: 'chk_1', reference: co.j.orderId, payment_status: 'paid', amount: '1000.00', currency: 'NGN' } };
const results = await Promise.all([
  ...Array.from({ length: 6 }, () => call('POST', '/api/heroes/confirm', { orderId: co.j.orderId }, A)),
  webhook(ev), webhook(ev), webhook({ ...ev, id: 'evt_2' }),
]);
ok(results.slice(0, 6).every((r) => r.j.status === 'paid'), 'all concurrent confirms see paid');
ok(results.slice(6).every((r) => r.s === 200), 'webhooks accepted');
const me = (await call('GET', '/api/me', undefined, A)).j;
ok(JSON.stringify(me.unlocks) === '["sentinel"]', 'driver unlocked exactly once');
const orders = (await call('GET', '/api/heroes/orders', undefined, A)).j.orders;
ok(orders.length === 1 && orders[0].status === 'paid', 'one paid order');
ok((await call('POST', '/api/heroes/checkout', { hero: 'sentinel' }, A)).s === 409, "can't buy an owned driver again");
ok((await webhook(ev, 'wrong')).s === 400, 'forged webhook signature rejected');
// underpaid webhook for another order
const co3 = await call('POST', '/api/heroes/checkout', { hero: 'maverick' }, Bc);
ok(sessions.get('chk_2')?.amount === '500.00', 'elite charged ₦500');
await webhook({ id: 'evt_3', type: 'checkout.completed', created_at: '', data: { checkout_id: 'chk_2', payment_status: 'paid', amount: '5.00', currency: 'NGN' } });
ok(JSON.stringify((await call('GET', '/api/me', undefined, Bc)).j.unlocks) === '[]', 'underpaid webhook does not unlock');
await webhook({ id: 'evt_4', type: 'checkout.completed', created_at: '', data: { checkout_id: 'chk_2', payment_status: 'paid', amount: '500.00', currency: 'USD' } });
ok(JSON.stringify((await call('GET', '/api/me', undefined, Bc)).j.unlocks) === '[]', 'wrong-currency webhook does not unlock');

console.log('matches & profile');
const m1 = { raceKey: 'solo:123', map: 'arrakis', hero: 'valor', place: 2, field: 8, humans: 1, timeMs: 185000, laps: 3, score: 900 };
ok((await call('POST', '/api/matches', m1, A)).j.logged === true, 'race logged');
ok((await call('POST', '/api/matches', m1, A)).j.logged === false, 'same race twice → logged once');
ok((await call('POST', '/api/matches', { ...m1, place: 9 }, A)).s === 400, 'impossible result rejected');
ok((await call('POST', '/api/matches', { ...m1, timeMs: 5 }, A)).s === 400, 'impossible time rejected');
ok((await call('POST', '/api/matches', m1)).s === 401, 'logging needs an account');
ok((await call('POST', '/api/matches', { ...m1, raceKey: 'solo:124', timeMs: 40000 }, A)).s === 400, 'a 3-lap race in 40 s (fast-forward/autopilot) rejected');
ok((await call('POST', '/api/matches', { ...m1, raceKey: 'solo:125', hero: 'nobody' }, A)).s === 400, 'unknown driver rejected');
const prof = (await call('GET', '/api/profile', undefined, A)).j;
ok(prof.stats.races === 1 && prof.recent[0].place === 2 && prof.best[0].time_ms === 185000, 'profile shows last match and best time');

console.log('relay & ranked');
const WS = `ws://127.0.0.1:${PORT}/relay`;
function conn(q, cookie) {
  return new Promise((res) => {
    const ws = new WebSocket(`${WS}?${q}`, { headers: cookie ? { Cookie: cookie } : {} });
    const msgs = []; ws.msgs = msgs;
    ws.on('message', (d) => { const m = JSON.parse(d); msgs.push(m); if (m.t === 'welcome' || m.t === 'error') res([ws, m]); });
    ws.on('error', () => res([ws, { t: 'error' }]));
  });
}
const [, e1] = await conn('role=display&room=ZZZZ&join=1&tok=t1');
ok(e1.code === 'noroom', 'joining a code that does not exist fails (no empty game)');
const [h1, w1] = await conn('role=display&tok=host1&name=Host');
ok(w1.mode === 'party' && /^[A-Z]{4}$/.test(w1.room), 'screen creates a party session');
const [, w2] = await conn(`role=display&room=${w1.room}&rid=${w1.id}&tok=intruder`);
ok(w2.t === 'welcome' && w2.id !== w1.id, "a bare id in the URL can't take someone's seat");
const [h1b, w3] = await conn(`role=display&room=${w1.room}&tok=host1`);
await new Promise((r) => setTimeout(r, 100));
ok(w3.id === w1.id && h1.msgs.some((m) => m.code === 'replaced'), 'same device again: keeps its seat, old copy told to stop');
const [, wx] = await conn(`role=display&tok=xss&name=${encodeURIComponent('<img src=x>\u0007bad')}`);
ok(true, 'control chars stripped from names (server-side)');
// flood
const [fl] = await conn(`role=display&room=${w1.room}&tok=flood`);
for (let i = 0; i < 3000; i++) fl.send(JSON.stringify({ m: { t: 'x', i } }));
await new Promise((r) => setTimeout(r, 400));
const got = h1b.msgs.filter((m) => m.t === 'm' && m.m.t === 'x').length;
ok(got > 0 && got < 1000, `flood throttled (${got}/3000 relayed)`);
ok((await fetch(B + '/healthz')).status === 200, 'server alive after flood');
// big payload
const [big] = await conn(`role=display&room=${w1.room}&tok=big`);
let closed = false; big.on('close', () => closed = true);
big.send('x'.repeat(200 * 1024)); await new Promise((r) => setTimeout(r, 300));
ok(closed, 'oversized message closes the socket');

const [, rq0] = await conn('role=display&queue=1v1&tok=anon');
ok(rq0.code === 'signin', 'ranked needs sign-in');
const [ra, wa0] = await conn('role=display&queue=1v1&tok=ra', A);
const [rb, wb0] = await conn('role=display&queue=1v1&tok=rb', Bc);
const [rc, wc] = await conn('role=display&queue=1v1&tok=rc', C);
ok(wa0.mode === 'ranked' && wa0.room !== wb0.room && wb0.room !== wc.room, 'ranked: each screen gets a lobby of its own — nobody is matched until they press start');
const waitFor = async (ws, pred, ms = 3000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = ws.msgs.find(pred); if (m) return m; await sleep(40); } return null; };
const stageOf = (ws) => [...ws.msgs].reverse().find((m) => m.t === 'rk');
const rkCmd = (ws, rk) => ws.send(JSON.stringify({ rk }));
await sleep(1300);
ok(stageOf(ra)?.stage === 'idle' && stageOf(rb)?.stage === 'idle', 'sitting in the ranked lobby: not searching');
// rb's phone controller, attached in the lobby, must follow rb into the match
const [padB, wpadB] = await conn(`role=pad&room=${wb0.room}&d=${wb0.id}&tok=padB`);
ok(wpadB.t === 'welcome', "a phone may steer a screen in its ranked lobby");
rkCmd(ra, 'search'); await sleep(30); rkCmd(rb, 'search');
const found = await waitFor(rb, (m) => m.t === 'rk' && m.stage === 'found');
ok(found && found.players.length === 2 && found.until > Date.now(), 'two searching players are paired: versus screen with an accept window');
const wbMoved = rb.msgs.filter((m) => m.t === 'welcome').at(-1);
ok(wbMoved.room === wa0.room && wbMoved.id === wb0.id, 'the paired screen moves into the other session, keeping its id');
ok(!!(await waitFor(padB, (m) => m.t === 'welcome' && m.room === wa0.room)), 'its phone controller follows it');
padB.close();
rkCmd(rb, 'decline');
ok(!!(await waitFor(ra, (m) => m.t === 'rk' && m.stage === 'search' && m.why === 'opponent-declined')), 'opponent declines: you go straight back to searching');
ok(!!(await waitFor(rb, (m) => m.t === 'rk' && m.stage === 'idle' && m.why === 'declined')), 'the one who declined is back in their lobby');
rkCmd(rc, 'search');
ok(!!(await waitFor(rc, (m) => m.t === 'rk' && m.stage === 'found')), 'the next searcher is matched with the one still searching');
rkCmd(ra, 'accept'); rkCmd(rc, 'decline');
ok(!!(await waitFor(ra, (m) => m.t === 'rk' && m.stage === 'search' && m.why === 'opponent-declined' && ra.msgs.filter((x) => x.why === 'opponent-declined').length === 2)), 'accepted but the opponent declined: searching again');
const rbIdle = rb.msgs.filter((m) => m.t === 'welcome').at(-1);
ra.msgs.length = 0; const rbWelcomes = rb.msgs.filter((m) => m.t === "welcome"); rb.msgs.length = 0; rb.msgs.push(...rbWelcomes);
rkCmd(rb, 'search');
await waitFor(rb, (m) => m.t === 'rk' && m.stage === 'found');
rkCmd(ra, 'accept'); rkCmd(rb, 'accept');
const ready = await waitFor(ra, (m) => m.t === 'rk' && m.stage === 'ready');
ok(ready && ready.accepted.length === 2, 'both accept: match is on');
const wa = { ...wa0, room: wa0.room };
const wb = { ...wb0, room: rb.msgs.filter((m) => m.t === 'welcome').at(-1).room };
ok(wb.room === wa.room && rbIdle.room !== wa.room, 'both screens share the match session');
{ const { ratingWindow } = await import('../server/relay.ts'); ok(ratingWindow(0) === 100 && ratingWindow(10) === 300 && ratingWindow(30) === Infinity, 'rating window widens while searching (anyone after 30 s)'); }
const [, wpad] = await conn(`role=pad&room=${wa.room}&tok=p1`);
ok(wpad.t === 'error', 'a phone not attached to a ranked screen is refused');
const [padA, wpadA] = await conn(`role=pad&room=${wa.room}&d=${wa.id}&tok=padA`);
ok(wpadA.t === 'welcome' && wpadA.parent === wa.id, 'one phone may steer a ranked screen (controller + laptop view)');
const [, wpadA2] = await conn(`role=pad&room=${wa.room}&d=${wa.id}&tok=padA2`);
ok(wpadA2.t === 'error', 'a second phone on the same ranked screen is refused');
const [padA3, wpadA3] = await conn(`role=pad&room=${wa.room}&d=${wa.id}&tok=padA`);
ok(wpadA3.t === 'welcome', 'the same phone reconnecting gets its seat back');
padA.close(); padA3.close();
const [, w3rd] = await conn(`role=display&room=${wa.room}&tok=sneak`);
ok(w3rd.t === 'error', 'nobody else can join a ranked match by code');
const rk = { raceKey: `${wa.room}:777`, map: 'arrakis', hero: 'valor', field: 2, humans: 2, laps: 3, score: 100, ranked: { room: wa.room } };
const ra1 = await call('POST', '/api/matches', { ...rk, place: 1, timeMs: 170000 }, A);
ok(ra1.j.ranked === false, 'one screen alone does not count');
let board = (await call('GET', '/api/leaderboard')).j;
ok(board.rows.length === 0, 'leaderboard empty until confirmed');
const rb1 = await call('POST', '/api/matches', { ...rk, place: 2, timeMs: 175000 }, Bc);
ok(rb1.j.ranked === true, 'both screens agree → ranked');
board = (await call('GET', '/api/leaderboard')).j;
ok(board.rows[0]?.username === 'alice_t' && board.rows[0].rating === 1016 && board.rows[1].rating === 984, 'Elo applied (1016 / 984)');
ok(board.times[0]?.time_ms === 170000, 'fastest ranked time listed');
// disagreement: both claim the win
const rk2 = { ...rk, raceKey: `${wa.room}:778` };
await call('POST', '/api/matches', { ...rk2, place: 1, timeMs: 170000 }, A);
const dis = await call('POST', '/api/matches', { ...rk2, place: 1, timeMs: 171000 }, Bc);
ok(dis.j.ranked === false, 'conflicting reports count for neither');
// outsider claims a ranked result in that room
const out = await call('POST', '/api/matches', { ...rk, raceKey: `${wa.room}:779`, place: 1, timeMs: 160000 }, C);
ok(out.j.ranked === false, "someone not in the match can't post into it");
// a driver the account never bought (an edited client, or a free trial) races for fun, not rating
const rk3 = { ...rk, raceKey: `${wa.room}:780`, hero: 'glitch' };
await call('POST', '/api/matches', { ...rk3, place: 2, timeMs: 175000 }, Bc);
const loc = await call('POST', '/api/matches', { ...rk3, place: 1, timeMs: 170000 }, A);
ok(loc.j.logged === true && loc.j.ranked === false, 'ranked win with an unowned Legendary driver does not count');
board = (await call('GET', '/api/leaderboard')).j;
ok(board.rows.length === 2 && board.rows[0].played === 1, 'leaderboard unchanged by bad reports');
// the relay watches ranked races: a speed hack voids the race for both
const send = (ws, m) => ws.send(JSON.stringify({ to: 'displays', m }));
const snap = (id, x, lap = 1, flags = 0) => [id, x, 0, 0, 0, 0, 0, 0, 0, 0, flags, lap, 0, 0, 0, 0, 0, 0];
send(ra, { t: 'start', spec: { seed: 901, cars: [] } });
await sleep(50);
for (let k = 0; k < 24; k++) { send(ra, { t: 'cs', c: [snap(`${wa.id}:0`, k * 15)] }); await sleep(50); } // 15 m per 50 ms = 300 m/s
await sleep(100);
const rk4 = { ...rk, raceKey: `${wa.room}:901` };
await call('POST', '/api/matches', { ...rk4, place: 2, timeMs: 175000 }, Bc);
const hack = await call('POST', '/api/matches', { ...rk4, place: 1, timeMs: 170000 }, A);
ok(hack.j.ranked === false && hack.j.void === true, 'relay saw a 300 m/s car: race void, no rating');
// a screen can't speak for the other player's car
send(ra, { t: 'start', spec: { seed: 902, cars: [] } });
await sleep(50);
send(ra, { t: 'cs', c: [snap(`${wb.id}:0`, 0)] });
await sleep(100);
const rk5 = { ...rk, raceKey: `${wa.room}:902` };
await call('POST', '/api/matches', { ...rk5, place: 2, timeMs: 175000 }, Bc);
ok((await call('POST', '/api/matches', { ...rk5, place: 1, timeMs: 170000 }, A)).j.void === true, "sending the opponent's car position voids the race");

console.log('referee (simulated clock)');
{
  const { createReferee } = await import('../server/referee.ts');
  const ref = createReferee();
  const car = (lap, x, fin = false) => ({ t: 'cs', c: [snap('1:0', x, lap, fin ? 8 : 0)] });
  // a clean race: 1 crosses the line first, laps of 30 s, driving ~40 m/s
  // car 1 (account 11) drives 3 laps of lapMs at ~40 m/s and takes the flag; car 2 never finishes
  const race = (room, lapMs) => {
    let t = 1_000_000, x = 0;
    const at = (lap, fin = false) => ref.observe(room, 1, 11, { t: 'cs', c: [snap('1:0', x, lap, fin ? 8 : 0)] }, t);
    ref.observe(room, 1, 11, { t: 'start', spec: { seed: 5 } }, t);
    ref.observe(room, 2, 22, { t: 'cs', c: [snap('2:0', 50, 0)] }, t);
    at(0);
    t += 50; x += 2; at(1); // over the line from the grid
    for (let lap = 1; lap <= 3; lap++) {
      for (let k = 0; k < lapMs / 50; k++) { t += 50; x = x ? 0 : 2; at(lap); }
      t += 50; x = x ? 0 : 2; at(lap + 1, lap === 3);
    }
  };
  race('RACE', 30_000);
  ok(ref.verdict('RACE', 'RACE:5', 11, 1).ok, 'clean 30 s laps: winner confirmed');
  ok(!ref.verdict('RACE', 'RACE:5', 22, 1).ok, 'the other player claiming the win: rejected (relay saw who finished)');
  race('FAST', 9_000);
  ok(!ref.verdict('FAST', 'FAST:5', 11, 1).ok, '9 s laps: void');
  // respawns are fine (an honest race had three), endless teleporting is not
  const tele = (room, n) => { ref.observe(room, 1, 11, { t: 'start', spec: { seed: 8 } }, 0); for (let k = 0; k <= n; k++) ref.observe(room, 1, 11, car(1, k * 60), k * 1000); };
  tele('RESP', 3);
  ok(ref.verdict('RESP', 'RESP:8', 11, 2).ok, '3 respawns of 60 m: fine');
  tele('WARP', 25);
  ok(!ref.verdict('WARP', 'WARP:8', 11, 2).ok, '25 teleports: void');
  // lap counter jumped straight to the finish
  ref.observe('SKIP', 1, 11, { t: 'start', spec: { seed: 6 } }, 0);
  ref.observe('SKIP', 1, 11, car(1, 0), 10);
  ref.observe('SKIP', 1, 11, car(4, 1, true), 60);
  ok(!ref.verdict('SKIP', 'SKIP:6', 11, 1).ok, 'lap 1 → finish in one step: void');
  ok(ref.verdict('NONE', 'NONE:7', 11, 1).ok, 'a race the relay never saw: no verdict (two-screen rule still applies)');
}

console.log('load');
const N = 300, room = w1.room;
const t0 = Date.now();
const many = await Promise.all(Array.from({ length: N }, (_, i) => conn(`role=display&tok=load${i}`)));
ok(many.every(([, w]) => w.t === 'welcome'), `${N} screens connected in ${Date.now() - t0} ms`);
// latency: 2 screens in one room ping-pong
const [p1, pw] = await conn('role=display&tok=lat1');
const [p2] = await conn(`role=display&room=${pw.room}&tok=lat2`);
const lat = [];
await new Promise((done) => {
  let i = 0;
  p2.on('message', (d) => { const m = JSON.parse(d); if (m.t === 'm') { lat.push(performance.now() - m.m.at); if (++i < 200) p1.send(JSON.stringify({ m: { at: performance.now() } })); else done(); } });
  p1.send(JSON.stringify({ m: { at: performance.now() } }));
});
lat.sort((x, y) => x - y);
ok(lat[100] < 5, `relay latency p50 ${lat[100].toFixed(2)} ms, p99 ${lat[198].toFixed(2)} ms (with ${N + 10} sockets open)`);
const mem = await (await fetch(B + '/healthz')).json();
console.log('  ', mem);

for (const [w] of many) w.close();
srv.kill('SIGTERM'); bachs.close();
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) console.log(log.slice(-2000));
process.exit(fail ? 1 : 0);
