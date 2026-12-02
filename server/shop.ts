import type { DB } from './db.ts';

/** Power-ups. Free to claim (up to MAX_STOCK of each); each charge is used up in a race. */
export const MAX_STOCK = 9;
export const POWERUPS = [
  { id: 'shield', name: 'Shield Generator', blurb: 'Shrug off one knockout or worm strike.' },
  { id: 'melange', name: 'Melange Tank', blurb: 'Fill your spice tank on the spot.' },
  { id: 'plating', name: 'Plasteel Plating', blurb: '+50 armour for the rest of the race.' },
  { id: 'thumper', name: 'Thumper Decoy', blurb: 'The worm leaves you alone for 40 seconds.' },
  { id: 'stillsuit', name: 'Stillsuit', blurb: 'No water loss for the rest of the race.' },
] as const;
export type PowerupId = (typeof POWERUPS)[number]['id'];
export const isPowerup = (x: unknown): x is PowerupId => typeof x === 'string' && POWERUPS.some((p) => p.id === x);

export function inventory(db: DB, userId: number): Record<string, number> {
  const rows = db.prepare('SELECT item, qty FROM inventory WHERE user_id = ? AND qty > 0').all(userId) as { item: string; qty: number }[];
  return Object.fromEntries(rows.map((r) => [r.item, r.qty]));
}

/** Add one free charge, up to MAX_STOCK. Returns false when already full. */
export function claimPowerup(db: DB, userId: number, item: PowerupId) {
  const r = db.prepare(`INSERT INTO inventory (user_id, item, qty) VALUES (?, ?, 1)
    ON CONFLICT(user_id, item) DO UPDATE SET qty = qty + 1 WHERE qty < ?`).run(userId, item, MAX_STOCK);
  return Number(r.changes) === 1;
}

/** Spend one charge (when it's used in a race). */
export function usePowerup(db: DB, userId: number, item: PowerupId) {
  const r = db.prepare('UPDATE inventory SET qty = qty - 1 WHERE user_id = ? AND item = ? AND qty > 0').run(userId, item);
  return Number(r.changes) === 1;
}
