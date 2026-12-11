import { randomBytes } from 'node:crypto';
import { now, tx, type DB } from './db.ts';
import type { Bachs, CheckoutSession, WebhookEvent } from './bachs.ts';
import { CURRENCY, isFree, isHeroId, priceOf } from '../src/shared/catalog.ts';

/**
 * Driver unlocks (one-time payments through Bachs) and match history.
 *
 * Paying is two-sided and can arrive in either order: the player's page asks us to confirm after the
 * checkout closes, and Bachs sends a signed webhook. Both end in fulfil(), which is one SQLite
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

export function unlocksOf(db: DB, userId: number): string[] {
  return (db.prepare('SELECT hero FROM unlocks WHERE user_id = ? ORDER BY created_at').all(userId) as { hero: string }[]).map((r) => r.hero);
}

export class StoreError extends Error { readonly status: number; constructor(status: number, message: string) { super(message); this.status = status; } }

/** Start buying a driver: our order row first (pending), then the Bachs checkout for it. */
export async function startHeroCheckout(db: DB, bachs: Bachs, user: { id: number; username: string }, hero: string, appUrl?: string) {
  if (isFree(hero)) throw new StoreError(400, 'That driver is free');
  if (db.prepare('SELECT 1 FROM unlocks WHERE user_id = ? AND hero = ?').get(user.id, hero)) throw new StoreError(409, 'You already own that driver');
  // a second tap while a checkout for the same driver is still open reuses it (no double charge window)
  const open = db.prepare("SELECT id, checkout_id FROM hero_orders WHERE user_id = ? AND hero = ? AND status = 'pending' AND checkout_id IS NOT NULL AND created_at > ? ORDER BY created_at DESC LIMIT 1")
    .get(user.id, hero, now() - 25 * 60) as { id: string; checkout_id: string } | undefined;
  if (open) {
    const s = await bachs.getCheckout(open.checkout_id).catch(() => null);
    if (s?.status === 'open' && s.checkout_url) return { orderId: open.id, checkoutUrl: s.checkout_url };
  }
  const amount = priceOf(hero);
  const id = `ord_${randomBytes(10).toString('hex')}`;
  db.prepare('INSERT INTO hero_orders (id, user_id, hero, amount_minor, currency, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, user.id, hero, amount, CURRENCY, 'pending', now());
  try {
    const s = await bachs.createCheckout({
      amount: major(amount), currency: CURRENCY, reference: id, idempotencyKey: id,
      metadata: { order_id: id, user_id: String(user.id), username: user.username, hero },
      successUrl: appUrl ? `${appUrl}/` : undefined, cancelUrl: appUrl ? `${appUrl}/` : undefined,
    });
    db.prepare('UPDATE hero_orders SET checkout_id = ? WHERE id = ?').run(s.checkout_id, id);
    return { orderId: id, checkoutUrl: s.checkout_url };
  } catch (e) {
    db.prepare("UPDATE hero_orders SET status = 'failed' WHERE id = ?").run(id);
    throw e;
  }
}

/** Mark an order paid and unlock its driver, exactly once. True if this call did it. */
export function fulfil(db: DB, orderId: string, via: 'confirm' | 'webhook', paymentId: string | null): boolean {
  return tx(db, () => {
    const r = db.prepare("UPDATE hero_orders SET status = 'paid', paid_at = ?, paid_via = ?, payment_id = COALESCE(?, payment_id) WHERE id = ? AND status != 'paid'")
      .run(now(), via, paymentId, orderId);
    if (Number(r.changes) !== 1) return false;
    const o = db.prepare('SELECT user_id, hero FROM hero_orders WHERE id = ?').get(orderId) as { user_id: number; hero: string };
    db.prepare('INSERT OR IGNORE INTO unlocks (user_id, hero, order_id, created_at) VALUES (?, ?, ?, ?)').run(o.user_id, o.hero, orderId, now());
    return true;
  });
}

/** Does what Bachs reports cover what we asked for? */
const coversOrder = (o: HeroOrder, amount: unknown, currency: unknown) =>
  String(currency ?? '').toUpperCase() === o.currency && toMinor(amount) >= o.amount_minor;

/** Ask Bachs about an order's checkout and settle it. Used after the checkout window closes. */
export async function confirmOrder(db: DB, bachs: Bachs, userId: number, orderId: string) {
  const o = db.prepare('SELECT * FROM hero_orders WHERE id = ? AND user_id = ?').get(orderId, userId) as HeroOrder | undefined;
  if (!o) return { status: 'unknown' as const, hero: null };
  if (o.status !== 'pending' || !o.checkout_id) return { status: o.status, hero: o.hero };
  const s: CheckoutSession = await bachs.getCheckout(o.checkout_id);
  if (s.reference && s.reference !== o.id) return { status: 'pending', hero: o.hero }; // not ours: never fulfil on a mismatch
  if (s.status === 'completed' && (s.payment_status ?? 'succeeded') === 'succeeded') {
    if (!coversOrder(o, s.amount, s.currency)) return { status: 'review' as const, hero: o.hero };
    fulfil(db, o.id, 'confirm', s.charge?.payment_id ?? s.charge?.id ?? null);
    return { status: 'paid' as const, hero: o.hero };
  }
  if (s.status === 'expired' || s.status === 'cancelled') {
    db.prepare("UPDATE hero_orders SET status = ? WHERE id = ? AND status = 'pending'").run(s.status, o.id);
    return { status: s.status, hero: o.hero };
  }
  return { status: 'pending' as const, hero: o.hero };
}

/** After Bachs' hosted page redirects back with ?checkout_id=…: settle the order it belongs to. */
export async function confirmByCheckout(db: DB, bachs: Bachs, userId: number, checkoutId: string) {
  const o = db.prepare('SELECT id FROM hero_orders WHERE checkout_id = ? AND user_id = ?').get(checkoutId, userId) as { id: string } | undefined;
  if (!o) return { status: 'unknown' as const, hero: null };
  return confirmOrder(db, bachs, userId, o.id);
}

/** A verified webhook. Idempotent: each event id is handled once. */
export function handleWebhook(db: DB, ev: WebhookEvent) {
  return tx(db, () => {
    const fresh = db.prepare('INSERT OR IGNORE INTO pay_events (id, type, received_at) VALUES (?, ?, ?)').run(ev.id, ev.type, now());
    if (Number(fresh.changes) === 0) return 'duplicate';
    const d = ev.data ?? {};
    const checkoutId = typeof d.checkout_id === 'string' ? d.checkout_id : null;
    const reference = typeof d.reference === 'string' ? d.reference : null;
    const o = ((checkoutId && db.prepare('SELECT * FROM hero_orders WHERE checkout_id = ?').get(checkoutId))
      || (reference && db.prepare('SELECT * FROM hero_orders WHERE id = ?').get(reference))) as HeroOrder | undefined;
    if (!o) return 'no-order';
    if (ev.type === 'checkout.completed' || ev.type === 'collection.succeeded') {
      const paid = ev.type === 'checkout.completed'
        ? d.payment_status === 'paid' || d.payment_status === 'succeeded'
        : ['SUCCEEDED', 'ACCEPTED', 'OVERPAID'].includes(String(d.status ?? '').toUpperCase());
      if (!paid) return 'not-paid';
      if (!coversOrder(o, d.amount, d.currency)) return 'amount-mismatch';
      const charge = d.charge as { id?: string; payment_id?: string } | null | undefined;
      const paymentId = (typeof d.charge_id === 'string' && d.charge_id) || charge?.payment_id || charge?.id || null;
      return fulfil(db, o.id, 'webhook', paymentId) ? 'fulfilled' : 'already-paid'; // nested tx: see db.tx
    }
    if (ev.type === 'checkout.expired') {
      db.prepare("UPDATE hero_orders SET status = 'expired' WHERE id = ? AND status = 'pending'").run(o.id);
      return 'expired';
    }
    return 'ignored';
  });
}

export function recentOrders(db: DB, userId: number) {
  return db.prepare('SELECT id, hero, amount_minor, currency, status, created_at, paid_at FROM hero_orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 20').all(userId);
}

// ---- Match history --------------------------------------------------------------------------

export interface MatchIn { raceKey: string; map: string; hero: string; place: number; field: number; humans: number; timeMs: number | null; laps: number; score: number }

const int = (v: unknown, lo: number, hi: number) => (typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : null);
const str = (v: unknown, re: RegExp) => (typeof v === 'string' && re.test(v) ? v : null);

/** Check a result sent by a game screen. Null if anything is off. */
/** No real lap is quicker than this (an autopilot lap is ~43 s; a flat-out human one well above 20 s). */
export const MIN_LAP_MS = 18_000;

/** May this account race this driver in ranked? Free drivers, or ones it paid for. */
export function mayRace(db: DB, userId: number, hero: string) {
  return isFree(hero) || unlocksOf(db, userId).includes(hero);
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
export function recordMatch(db: DB, userId: number, m: MatchIn, oppId: number | null = null) {
  return tx(db, () => {
    const r = db.prepare(`INSERT OR IGNORE INTO matches (user_id, race_key, map, hero, place, field, humans, time_ms, laps, score, opp_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(userId, m.raceKey, m.map, m.hero, m.place, m.field, m.humans, m.timeMs, m.laps, m.score, oppId, now());
    if (Number(r.changes) !== 1) return { logged: false, ranked: false };
    if (oppId === null || m.field !== 2 || m.humans !== 2) return { logged: true, ranked: false };
    const other = db.prepare('SELECT place FROM matches WHERE user_id = ? AND race_key = ? AND opp_id = ? AND ranked = 0').get(oppId, m.raceKey, userId) as { place: number } | undefined;
    if (!other) return { logged: true, ranked: false }; // waiting for the other screen
    if (other.place + m.place !== 3) return { logged: true, ranked: false }; // the two screens disagree: counts for neither
    db.prepare('UPDATE matches SET ranked = 1 WHERE race_key = ? AND user_id IN (?, ?)').run(m.raceKey, userId, oppId);
    const winner = m.place === 1 ? userId : oppId, loser = m.place === 1 ? oppId : userId;
    applyElo(db, winner, loser);
    return { logged: true, ranked: true };
  });
}

const K = 32;
export function rating(db: DB, userId: number) {
  return (db.prepare('SELECT rating FROM ratings WHERE user_id = ?').get(userId) as { rating: number } | undefined)?.rating ?? 1000;
}
function applyElo(db: DB, winner: number, loser: number) {
  const rw = rating(db, winner), rl = rating(db, loser);
  const expected = 1 / (1 + 10 ** ((rl - rw) / 400));
  const delta = Math.max(1, Math.round(K * (1 - expected)));
  const up = db.prepare(`INSERT INTO ratings (user_id, rating, played, wins, updated_at) VALUES (?, ?, 1, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET rating = excluded.rating, played = played + 1, wins = wins + excluded.wins, updated_at = excluded.updated_at`);
  up.run(winner, rw + delta, 1, now());
  up.run(loser, Math.max(100, rl - delta), 0, now());
}

export function leaderboard(db: DB) {
  const rows = db.prepare(`SELECT u.username, r.rating, r.played, r.wins FROM ratings r JOIN users u ON u.id = r.user_id
    WHERE r.played > 0 ORDER BY r.rating DESC, r.wins DESC, r.updated_at ASC LIMIT 50`).all();
  const times = db.prepare(`SELECT m.map, u.username, m.time_ms, m.hero FROM matches m JOIN users u ON u.id = m.user_id
    WHERE m.ranked = 1 AND m.time_ms IS NOT NULL AND m.time_ms = (SELECT MIN(time_ms) FROM matches x WHERE x.ranked = 1 AND x.map = m.map AND x.time_ms IS NOT NULL)
    GROUP BY m.map`).all();
  return { rows, times };
}

export function profileOf(db: DB, userId: number) {
  const user = db.prepare('SELECT id, username, created_at FROM users WHERE id = ?').get(userId) as { id: number; username: string; created_at: number };
  const totals = db.prepare(`SELECT COUNT(*) races, SUM(place = 1) wins, SUM(place <= 3) podiums, SUM(time_ms IS NOT NULL) finishes,
    COALESCE(SUM(score), 0) score, MIN(created_at) first FROM matches WHERE user_id = ?`).get(userId) as Record<string, number | null>;
  const best = db.prepare('SELECT map, MIN(time_ms) time_ms FROM matches WHERE user_id = ? AND time_ms IS NOT NULL GROUP BY map').all(userId);
  const fav = db.prepare('SELECT hero, COUNT(*) n, SUM(place = 1) wins FROM matches WHERE user_id = ? GROUP BY hero ORDER BY n DESC LIMIT 3').all(userId);
  const recent = db.prepare(`SELECT map, hero, place, field, humans, time_ms, laps, score, ranked, created_at FROM matches
    WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 15`).all(userId);
  const r = db.prepare('SELECT rating, played, wins FROM ratings WHERE user_id = ?').get(userId) as { rating: number; played: number; wins: number } | undefined;
  const rank = r ? (db.prepare('SELECT COUNT(*) + 1 n FROM ratings WHERE played > 0 AND rating > ?').get(r.rating) as { n: number }).n : null;
  return {
    user: { id: user.id, username: user.username, joined: user.created_at },
    stats: { races: totals.races ?? 0, wins: totals.wins ?? 0, podiums: totals.podiums ?? 0, finishes: totals.finishes ?? 0, score: totals.score ?? 0 },
    ranked: { played: r?.played ?? 0, wins: r?.wins ?? 0, rating: r?.rating ?? 1000, rank },
    best, favourites: fav, recent, unlocks: unlocksOf(db, userId),
  };
}
