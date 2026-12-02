import { randomBytes } from 'node:crypto';
import { now, tx, type DB } from './db.ts';
import type { Bachs, CheckoutSession, WebhookEvent } from './bachs.ts';

/** Power-ups for sale. Every purchase is one charge, used up in a race. */
export const PRICE = { minor: 50000, currency: 'NGN' } as const; // ₦500.00
export const POWERUPS = [
  { id: 'shield', name: 'Shield Generator', blurb: 'Shrug off one knockout or worm strike.' },
  { id: 'melange', name: 'Melange Tank', blurb: 'Start the race with a full tank of spice.' },
  { id: 'plating', name: 'Plasteel Plating', blurb: 'Half again as much armour for a race.' },
  { id: 'thumper', name: 'Thumper Decoy', blurb: 'Draws the worm off you for one lap.' },
  { id: 'stillsuit', name: 'Stillsuit', blurb: 'No water loss for a whole race.' },
] as const;
export type PowerupId = (typeof POWERUPS)[number]['id'];
export const isPowerup = (x: unknown): x is PowerupId => typeof x === 'string' && POWERUPS.some((p) => p.id === x);

const major = (minor: number) => (minor / 100).toFixed(2);
/** "500.00" / "500" / 500 → 50000; NaN if not a number. */
const toMinor = (v: unknown) => Math.round(Number(v) * 100);

export interface Order { id: string; user_id: number; item: string; amount_minor: number; currency: string; status: string; checkout_id: string | null; created_at: number; paid_at: number | null }

export function inventory(db: DB, userId: number): Record<string, number> {
  const rows = db.prepare('SELECT item, qty FROM inventory WHERE user_id = ? AND qty > 0').all(userId) as { item: string; qty: number }[];
  return Object.fromEntries(rows.map((r) => [r.item, r.qty]));
}

export function recentOrders(db: DB, userId: number) {
  return db.prepare('SELECT id, item, amount_minor, currency, status, created_at, paid_at FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 20').all(userId);
}

/** Start a purchase: our order row first (pending), then the Bachs checkout for it. */
export async function startCheckout(db: DB, bachs: Bachs, user: { id: number; username: string }, item: PowerupId, appUrl?: string) {
  const id = `ord_${randomBytes(10).toString('hex')}`;
  db.prepare('INSERT INTO orders (id, user_id, item, amount_minor, currency, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, user.id, item, PRICE.minor, PRICE.currency, 'pending', now());
  try {
    const s = await bachs.createCheckout({
      amount: major(PRICE.minor), currency: PRICE.currency, reference: id, idempotencyKey: id,
      metadata: { order_id: id, user_id: String(user.id), username: user.username, item },
      successUrl: appUrl ? `${appUrl}/` : undefined, cancelUrl: appUrl ? `${appUrl}/` : undefined,
    });
    db.prepare('UPDATE orders SET checkout_id = ? WHERE id = ?').run(s.checkout_id, id);
    return { orderId: id, checkoutUrl: s.checkout_url };
  } catch (e) {
    db.prepare("UPDATE orders SET status = 'failed' WHERE id = ?").run(id);
    throw e;
  }
}

/**
 * Mark an order paid and hand over the power-up, exactly once, whichever path gets here first
 * (the player's confirm call or a webhook). Returns true if this call did the fulfilment.
 */
export function fulfil(db: DB, orderId: string, via: 'confirm' | 'webhook', paymentId: string | null): boolean {
  return tx(db, () => {
    const r = db.prepare("UPDATE orders SET status = 'paid', paid_at = ?, paid_via = ?, payment_id = COALESCE(?, payment_id) WHERE id = ? AND status != 'paid'")
      .run(now(), via, paymentId, orderId);
    if (Number(r.changes) !== 1) return false;
    const o = db.prepare('SELECT user_id, item FROM orders WHERE id = ?').get(orderId) as { user_id: number; item: string };
    db.prepare('INSERT INTO inventory (user_id, item, qty) VALUES (?, ?, 1) ON CONFLICT(user_id, item) DO UPDATE SET qty = qty + 1').run(o.user_id, o.item);
    return true;
  });
}

/** Does what Bachs reports cover what we asked for? */
const coversOrder = (o: Order, amount: unknown, currency: unknown) =>
  String(currency ?? '').toUpperCase() === o.currency && toMinor(amount) >= o.amount_minor;

/** Ask Bachs about an order's checkout and settle it (paid / expired). Used after the overlay closes. */
export async function confirmOrder(db: DB, bachs: Bachs, userId: number, orderId: string) {
  const o = db.prepare('SELECT * FROM orders WHERE id = ? AND user_id = ?').get(orderId, userId) as Order | undefined;
  if (!o) return { status: 'unknown' as const };
  if (o.status !== 'pending' || !o.checkout_id) return { status: o.status };
  const s: CheckoutSession = await bachs.getCheckout(o.checkout_id);
  if (s.reference && s.reference !== o.id) return { status: 'pending' }; // not ours: never fulfil on a mismatch
  if (s.status === 'completed' && (s.payment_status ?? 'succeeded') === 'succeeded') {
    if (!coversOrder(o, s.amount, s.currency)) return { status: 'review' as const };
    fulfil(db, o.id, 'confirm', s.charge?.payment_id ?? s.charge?.id ?? null);
    return { status: 'paid' as const };
  }
  if (s.status === 'expired' || s.status === 'cancelled') {
    db.prepare("UPDATE orders SET status = ? WHERE id = ? AND status = 'pending'").run(s.status, o.id);
    return { status: s.status };
  }
  return { status: 'pending' as const };
}

/** After Bachs' hosted page redirects back with ?checkout_id=…: settle the order that checkout belongs to. */
export async function confirmByCheckout(db: DB, bachs: Bachs, userId: number, checkoutId: string) {
  const o = db.prepare('SELECT id FROM orders WHERE checkout_id = ? AND user_id = ?').get(checkoutId, userId) as { id: string } | undefined;
  if (!o) return { status: 'unknown' as const, item: null };
  const item = (db.prepare('SELECT item FROM orders WHERE id = ?').get(o.id) as { item: string }).item;
  return { ...(await confirmOrder(db, bachs, userId, o.id)), item };
}

/** Handle a verified webhook. Idempotent: each event id is processed once. */
export function handleWebhook(db: DB, ev: WebhookEvent) {
  const fresh = db.prepare('INSERT OR IGNORE INTO webhook_events (id, type, received_at) VALUES (?, ?, ?)').run(ev.id, ev.type, now());
  if (Number(fresh.changes) === 0) return 'duplicate';
  const d = ev.data ?? {};
  const checkoutId = typeof d.checkout_id === 'string' ? d.checkout_id : null;
  const reference = typeof d.reference === 'string' ? d.reference : null;
  const o = (checkoutId && db.prepare('SELECT * FROM orders WHERE checkout_id = ?').get(checkoutId))
    || (reference && db.prepare('SELECT * FROM orders WHERE id = ?').get(reference)) as Order | undefined;
  if (!o) return 'no-order';
  const order = o as Order;
  if (ev.type === 'checkout.completed' || ev.type === 'collection.succeeded') {
    const paid = ev.type === 'checkout.completed'
      ? d.payment_status === 'paid'
      : ['SUCCEEDED', 'ACCEPTED', 'OVERPAID'].includes(String(d.status ?? '').toUpperCase());
    if (!paid) return 'not-paid';
    if (!coversOrder(order, d.amount, d.currency)) return 'amount-mismatch';
    const charge = d.charge as { id?: string; payment_id?: string } | null | undefined;
    const paymentId = (typeof d.charge_id === 'string' && d.charge_id) || charge?.payment_id || charge?.id || null;
    return fulfil(db, order.id, 'webhook', paymentId) ? 'fulfilled' : 'already-paid';
  }
  if (ev.type === 'checkout.expired') {
    db.prepare("UPDATE orders SET status = 'expired' WHERE id = ? AND status = 'pending'").run(order.id);
    return 'expired';
  }
  if (ev.type === 'collection.failed') return 'failed-attempt'; // the buyer can retry within the same checkout
  return 'ignored';
}

/** Spend one charge of a power-up (when a race starts with it). */
export function usePowerup(db: DB, userId: number, item: PowerupId) {
  const r = db.prepare('UPDATE inventory SET qty = qty - 1 WHERE user_id = ? AND item = ? AND qty > 0').run(userId, item);
  return Number(r.changes) === 1;
}
