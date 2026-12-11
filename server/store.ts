import { randomBytes } from 'node:crypto';
import { now, type DB } from './db.ts';
import type { Cache } from './cache.ts';
import type { Bachs, CheckoutSession, WebhookEvent } from './bachs.ts';
import { CURRENCY, isFree, isHeroId, priceOf } from '../src/shared/catalog.ts';

/**
 * Driver unlocks (one-time payments through Bachs) and match history.
 *
 * Paying is two-sided and can arrive in either order: the player's page asks us to confirm after the
 * checkout closes, and Bachs sends a signed webhook. Both end in fulfil(), which is one database
 * transaction with a conditional UPDATE, so the order flips to paid — and the driver is unlocked —
 * exactly once no matter which arrives first or whether both arrive at the same moment.
 */

export interface HeroOrder {
  id: string; user_id: number; hero: string; amount_minor: number; currency: string; status: string;
  checkout_id: string | null; created_at: number; paid_at: number | null;
}

const major = (minor: number) => (minor / 100).toFixed(2);
/** "1500.00" / "1500" / 1500 → 150000; NaN if not a number. */
const toMinor = (v: unknown) => Math.round(Number(v) * 100);

/** Never cached: a purchase may be settled by a webhook on another server a moment ago. */
export async function unlocksOf(db: DB, userId: number): Promise<string[]> {
  return (await db.all<{ hero: string }>('SELECT hero FROM unlocks WHERE user_id = ? ORDER BY created_at, hero', userId)).map((r) => r.hero);
}

export class StoreError extends Error { readonly status: number; constructor(status: number, message: string) { super(message); this.status = status; } }

/** Start buying a driver: our order row first (pending), then the Bachs checkout for it. */
export async function startHeroCheckout(db: DB, bachs: Bachs, user: { id: number; username: string }, hero: string, appUrl?: string) {
  if (isFree(hero)) throw new StoreError(400, 'That driver is free');
  if (await db.get('SELECT 1 FROM unlocks WHERE user_id = ? AND hero = ?', user.id, hero)) throw new StoreError(409, 'You already own that driver');
  // a second tap while a checkout for the same driver is still open reuses it (no double charge window)
  const open = await db.get<{ id: string; checkout_id: string }>("SELECT id, checkout_id FROM hero_orders WHERE user_id = ? AND hero = ? AND status = 'pending' AND checkout_id IS NOT NULL AND created_at > ? ORDER BY created_at DESC LIMIT 1",
    user.id, hero, now() - 25 * 60);
  if (open) {
    const s = await bachs.getCheckout(open.checkout_id).catch(() => null);
    if (s?.status === 'open' && s.checkout_url) return { orderId: open.id, checkoutUrl: s.checkout_url };
  }
  const amount = priceOf(hero);
  const id = `ord_${randomBytes(10).toString('hex')}`;
  await db.run('INSERT INTO hero_orders (id, user_id, hero, amount_minor, currency, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    id, user.id, hero, amount, CURRENCY, 'pending', now());
  try {
    const s = await bachs.createCheckout({
      amount: major(amount), currency: CURRENCY, reference: id, idempotencyKey: id,
      metadata: { order_id: id, user_id: String(user.id), username: user.username, hero },
      successUrl: appUrl ? `${appUrl}/` : undefined, cancelUrl: appUrl ? `${appUrl}/` : undefined,
    });
    await db.run('UPDATE hero_orders SET checkout_id = ? WHERE id = ?', s.checkout_id, id);
    return { orderId: id, checkoutUrl: s.checkout_url };
  } catch (e) {
    await db.run("UPDATE hero_orders SET status = 'failed' WHERE id = ?", id);
    throw e;
  }
}

/** Mark an order paid and unlock its driver, exactly once. True if this call did it. */
export function fulfil(db: DB, orderId: string, via: 'confirm' | 'webhook', paymentId: string | null): Promise<boolean> {
  return db.tx(async (q) => {
    // the conditional UPDATE is the gate: two servers settling the same order at once, only one changes a row
    const changed = await q.run("UPDATE hero_orders SET status = 'paid', paid_at = ?, paid_via = ?, payment_id = COALESCE(?, payment_id) WHERE id = ? AND status != 'paid'",
      now(), via, paymentId, orderId);
    if (changed !== 1) return false;
    const o = (await q.get<{ user_id: number; hero: string }>('SELECT user_id, hero FROM hero_orders WHERE id = ?', orderId))!;
    await q.run('INSERT INTO unlocks (user_id, hero, order_id, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', o.user_id, o.hero, orderId, now());
    return true;
  });
}

/** Does what Bachs reports cover what we asked for? */
const coversOrder = (o: HeroOrder, amount: unknown, currency: unknown) =>
  String(currency ?? '').toUpperCase() === o.currency && toMinor(amount) >= o.amount_minor;

/** Ask Bachs about an order's checkout and settle it. Used after the checkout window closes. */
export async function confirmOrder(db: DB, bachs: Bachs, userId: number, orderId: string) {
  const o = await db.get<HeroOrder>('SELECT * FROM hero_orders WHERE id = ? AND user_id = ?', orderId, userId);
  if (!o) return { status: 'unknown' as const, hero: null };
  if (o.status !== 'pending' || !o.checkout_id) return { status: o.status, hero: o.hero };
  const s: CheckoutSession = await bachs.getCheckout(o.checkout_id);
  if (s.reference && s.reference !== o.id) return { status: 'pending', hero: o.hero }; // not ours: never fulfil on a mismatch
  if (s.status === 'completed' && (s.payment_status ?? 'succeeded') === 'succeeded') {
    if (!coversOrder(o, s.amount, s.currency)) return { status: 'review' as const, hero: o.hero };
    await fulfil(db, o.id, 'confirm', s.charge?.payment_id ?? s.charge?.id ?? null);
    return { status: 'paid' as const, hero: o.hero };
  }
  if (s.status === 'expired' || s.status === 'cancelled') {
    await db.run("UPDATE hero_orders SET status = ? WHERE id = ? AND status = 'pending'", s.status, o.id);
    return { status: s.status, hero: o.hero };
  }
  return { status: 'pending' as const, hero: o.hero };
}

/** After Bachs' hosted page redirects back with ?checkout_id=…: settle the order it belongs to. */
export async function confirmByCheckout(db: DB, bachs: Bachs, userId: number, checkoutId: string) {
  const o = await db.get<{ id: string }>('SELECT id FROM hero_orders WHERE checkout_id = ? AND user_id = ?', checkoutId, userId);
  if (!o) return { status: 'unknown' as const, hero: null };
  return confirmOrder(db, bachs, userId, o.id);
}

/** A verified webhook. Idempotent: each event id is handled once. */
export function handleWebhook(db: DB, ev: WebhookEvent) {
  return db.tx(async (q) => {
    const fresh = await q.run('INSERT INTO pay_events (id, type, received_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', ev.id, ev.type, now());
    if (fresh === 0) return 'duplicate';
    const d = ev.data ?? {};
    const checkoutId = typeof d.checkout_id === 'string' ? d.checkout_id : null;
    const reference = typeof d.reference === 'string' ? d.reference : null;
    const o = (checkoutId ? await q.get<HeroOrder>('SELECT * FROM hero_orders WHERE checkout_id = ?', checkoutId) : undefined)
      ?? (reference ? await q.get<HeroOrder>('SELECT * FROM hero_orders WHERE id = ?', reference) : undefined);
    if (!o) return 'no-order';
    if (ev.type === 'checkout.completed' || ev.type === 'collection.succeeded') {
      const paid = ev.type === 'checkout.completed'
        ? d.payment_status === 'paid' || d.payment_status === 'succeeded'
        : ['SUCCEEDED', 'ACCEPTED', 'OVERPAID'].includes(String(d.status ?? '').toUpperCase());
      if (!paid) return 'not-paid';
      if (!coversOrder(o, d.amount, d.currency)) return 'amount-mismatch';
      const charge = d.charge as { id?: string; payment_id?: string } | null | undefined;
      const paymentId = (typeof d.charge_id === 'string' && d.charge_id) || charge?.payment_id || charge?.id || null;
      return (await fulfil(q, o.id, 'webhook', paymentId)) ? 'fulfilled' : 'already-paid'; // joins this transaction
    }
    if (ev.type === 'checkout.expired') {
      await q.run("UPDATE hero_orders SET status = 'expired' WHERE id = ? AND status = 'pending'", o.id);
      return 'expired';
    }
    return 'ignored';
  });
}

export function recentOrders(db: DB, userId: number) {
  return db.all('SELECT id, hero, amount_minor, currency, status, created_at, paid_at FROM hero_orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 20', userId);
}

// ---- Match history --------------------------------------------------------------------------

export interface MatchIn { raceKey: string; map: string; hero: string; place: number; field: number; humans: number; timeMs: number | null; laps: number; score: number }

const int = (v: unknown, lo: number, hi: number) => (typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : null);
const str = (v: unknown, re: RegExp) => (typeof v === 'string' && re.test(v) ? v : null);

/** Check a result sent by a game screen. Null if anything is off. */
/** No real lap is quicker than this (an autopilot lap is ~43 s; a flat-out human one well above 20 s). */
export const MIN_LAP_MS = 18_000;

/** May this account race this driver in ranked? Free drivers, or ones it paid for. */
export async function mayRace(db: DB, userId: number, hero: string) {
  return isFree(hero) || (await unlocksOf(db, userId)).includes(hero);
}

export function parseMatch(b: Record<string, unknown>): MatchIn | null {
  const raceKey = str(b.raceKey, /^[A-Za-z0-9:_-]{4,64}$/), map = str(b.map, /^[a-z0-9_-]{1,24}$/), hero = str(b.hero, /^[a-z0-9_-]{1,24}$/);
  const field = int(b.field, 1, 64), place = int(b.place, 1, 64), humans = int(b.humans, 1, 64), laps = int(b.laps, 1, 20), score = int(b.score, 0, 1e7);
  const timeMs = b.timeMs === null ? null : int(b.timeMs, 10_000, 3_600_000);
  if (!raceKey || !map || !hero || field === null || place === null || place > field || humans === null || humans > field || laps === null || score === null || timeMs === undefined) return null;
  if (b.timeMs !== null && timeMs === null) return null;
  if (!isHeroId(hero)) return null;
  // faster than anyone can drive it: a modified client (autopilot, fast-forward), not a race
  if (timeMs !== null && timeMs < laps * MIN_LAP_MS) return null;
  return { raceKey, map, hero, place, field, humans, timeMs, laps, score };
}

/**
 * Log a race for a player. False if that race was already logged (a reload, a retry).
 * `oppId`: a ranked 1v1 against that account. It only counts (rating, leaderboard) once the opponent's
 * screen reports the same race with the other result — one screen alone can't award itself a win.
 */
export async function recordMatch(db: DB, userId: number, m: MatchIn, oppId: number | null = null, cache?: Cache) {
  const out = await db.tx(async (q) => {
    const fresh = await q.run(`INSERT INTO matches (user_id, race_key, map, hero, place, field, humans, time_ms, laps, score, opp_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`, userId, m.raceKey, m.map, m.hero, m.place, m.field, m.humans, m.timeMs, m.laps, m.score, oppId, now());
    if (fresh !== 1) return { logged: false, ranked: false };
    if (oppId === null || m.field !== 2 || m.humans !== 2) return { logged: true, ranked: false };
    // both screens report at about the same moment, maybe to different servers: settle the pair one at a time
    // (Postgres: a lock on the race key; SQLite: transactions already run one at a time)
    if (q.kind === 'postgres') await q.get('SELECT pg_advisory_xact_lock(hashtext(?))', m.raceKey);
    const other = await q.get<{ place: number }>('SELECT place FROM matches WHERE user_id = ? AND race_key = ? AND opp_id = ? AND ranked = 0', oppId, m.raceKey, userId);
    if (!other) return { logged: true, ranked: false }; // waiting for the other screen
    if (other.place + m.place !== 3) return { logged: true, ranked: false }; // the two screens disagree: counts for neither
    const marked = await q.run('UPDATE matches SET ranked = 1 WHERE race_key = ? AND user_id IN (?, ?) AND ranked = 0', m.raceKey, userId, oppId);
    if (marked !== 2) return { logged: true, ranked: false }; // the other report already settled it
    const winner = m.place === 1 ? userId : oppId, loser = m.place === 1 ? oppId : userId;
    await applyElo(q, winner, loser);
    return { logged: true, ranked: true };
  });
  if (out.ranked) await cache?.del(`rating:${userId}`, `rating:${oppId}`, 'leaderboard');
  return out;
}

const K = 32;
async function ratingRow(db: DB, userId: number) {
  return (await db.get<{ rating: number }>('SELECT rating FROM ratings WHERE user_id = ?', userId))?.rating ?? 1000;
}
/** Matchmaking asks this a lot: cached, and cleared when a ranked result changes it. */
export async function rating(db: DB, userId: number, cache?: Cache) {
  const hit = await cache?.get<number>(`rating:${userId}`);
  if (typeof hit === 'number') return hit;
  const r = await ratingRow(db, userId);
  await cache?.set(`rating:${userId}`, r, 600);
  return r;
}
async function applyElo(q: DB, winner: number, loser: number) {
  const rw = await ratingRow(q, winner), rl = await ratingRow(q, loser);
  const expected = 1 / (1 + 10 ** ((rl - rw) / 400));
  const delta = Math.max(1, Math.round(K * (1 - expected)));
  const up = `INSERT INTO ratings (user_id, rating, played, wins, updated_at) VALUES (?, ?, 1, ?, ?)
    ON CONFLICT (user_id) DO UPDATE SET rating = excluded.rating, played = ratings.played + 1, wins = ratings.wins + excluded.wins, updated_at = excluded.updated_at`;
  await q.run(up, winner, rw + delta, 1, now());
  await q.run(up, loser, Math.max(100, rl - delta), 0, now());
}

/** Everyone opens it; it changes only when a ranked race settles (which clears it). */
export async function leaderboard(db: DB, cache?: Cache) {
  const hit = await cache?.get<unknown>('leaderboard');
  if (hit) return hit;
  const rows = await db.all(`SELECT u.username, r.rating, r.played, r.wins FROM ratings r JOIN users u ON u.id = r.user_id
    WHERE r.played > 0 ORDER BY r.rating DESC, r.wins DESC, r.updated_at ASC LIMIT 50`);
  // fastest ranked time on each map (the earliest, if two are equal)
  const times = await db.all(`SELECT map, username, time_ms, hero FROM (
      SELECT m.map, u.username, m.time_ms, m.hero, ROW_NUMBER() OVER (PARTITION BY m.map ORDER BY m.time_ms ASC, m.created_at ASC, m.id ASC) AS n
      FROM matches m JOIN users u ON u.id = m.user_id WHERE m.ranked = 1 AND m.time_ms IS NOT NULL
    ) best WHERE n = 1 ORDER BY map`);
  const out = { rows, times };
  await cache?.set('leaderboard', out, 60);
  return out;
}

const n = (v: unknown) => Number(v ?? 0);
export async function profileOf(db: DB, userId: number) {
  const user = (await db.get<{ id: number; username: string; created_at: number }>('SELECT id, username, created_at FROM users WHERE id = ?', userId))!;
  const totals = (await db.get<Record<string, unknown>>(`SELECT COUNT(*) AS races,
    SUM(CASE WHEN place = 1 THEN 1 ELSE 0 END) AS wins, SUM(CASE WHEN place <= 3 THEN 1 ELSE 0 END) AS podiums,
    SUM(CASE WHEN time_ms IS NOT NULL THEN 1 ELSE 0 END) AS finishes, COALESCE(SUM(score), 0) AS score
    FROM matches WHERE user_id = ?`, userId))!;
  const best = await db.all('SELECT map, MIN(time_ms) AS time_ms FROM matches WHERE user_id = ? AND time_ms IS NOT NULL GROUP BY map ORDER BY map', userId);
  const fav = await db.all(`SELECT hero, COUNT(*) AS n, SUM(CASE WHEN place = 1 THEN 1 ELSE 0 END) AS wins FROM matches
    WHERE user_id = ? GROUP BY hero ORDER BY n DESC, hero LIMIT 3`, userId);
  const recent = await db.all(`SELECT map, hero, place, field, humans, time_ms, laps, score, ranked, created_at FROM matches
    WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 15`, userId);
  const r = await db.get<{ rating: number; played: number; wins: number }>('SELECT rating, played, wins FROM ratings WHERE user_id = ?', userId);
  const rank = r ? n((await db.get<{ n: number }>('SELECT COUNT(*) + 1 AS n FROM ratings WHERE played > 0 AND rating > ?', r.rating))?.n) : null;
  return {
    user: { id: Number(user.id), username: user.username, joined: n(user.created_at) },
    stats: { races: n(totals.races), wins: n(totals.wins), podiums: n(totals.podiums), finishes: n(totals.finishes), score: n(totals.score) },
    ranked: { played: r?.played ?? 0, wins: r?.wins ?? 0, rating: r?.rating ?? 1000, rank },
    best, favourites: fav, recent, unlocks: await unlocksOf(db, userId),
  };
}
