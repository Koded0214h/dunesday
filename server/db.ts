import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type DB = DatabaseSync;

/**
 * Accounts, sessions, driver unlocks (paid once per account) and match history.
 * Money is stored in minor units (kobo for NGN) so it is always an exact integer.
 * (Older databases may also hold orders/inventory/webhook_events tables from the power-up shop; unused.)
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL,
  username_key TEXT NOT NULL UNIQUE,      -- lower-cased, so "Koded" and "koded" are the same account
  pass TEXT NOT NULL,                     -- scrypt$N$r$p$salt$hash
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,            -- sha256 of the cookie token; the token itself is never stored
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS hero_orders (
  id TEXT PRIMARY KEY,                    -- our reference, also sent to Bachs
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  hero TEXT NOT NULL,
  amount_minor INTEGER NOT NULL,
  currency TEXT NOT NULL,
  status TEXT NOT NULL,                   -- pending | paid | expired | cancelled | failed
  checkout_id TEXT UNIQUE,
  payment_id TEXT,
  paid_via TEXT,                          -- confirm (server asked Bachs) | webhook
  created_at INTEGER NOT NULL,
  paid_at INTEGER
);
CREATE INDEX IF NOT EXISTS hero_orders_user ON hero_orders(user_id, created_at);

CREATE TABLE IF NOT EXISTS unlocks (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  hero TEXT NOT NULL,
  order_id TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, hero)             -- one unlock per driver: paying twice can't happen silently
);

CREATE TABLE IF NOT EXISTS pay_events (
  id TEXT PRIMARY KEY,                    -- Bachs event id: deliveries are at-least-once
  type TEXT NOT NULL,
  received_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS matches (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  race_key TEXT NOT NULL,                 -- the race's id: a reload can't log the same race twice
  map TEXT NOT NULL,
  hero TEXT NOT NULL,
  place INTEGER NOT NULL,                 -- 1 = won
  field INTEGER NOT NULL,                 -- cars in the race
  humans INTEGER NOT NULL,
  time_ms INTEGER,                        -- null: didn't finish
  laps INTEGER NOT NULL,
  score INTEGER NOT NULL,
  ranked INTEGER NOT NULL DEFAULT 0,      -- 1 once both racers of a ranked 1v1 reported the same result
  opp_id INTEGER,                         -- ranked: the opponent's account
  created_at INTEGER NOT NULL,
  UNIQUE (user_id, race_key)
);
CREATE INDEX IF NOT EXISTS matches_user ON matches(user_id, created_at);
CREATE INDEX IF NOT EXISTS matches_ranked ON matches(ranked, map, time_ms);

CREATE TABLE IF NOT EXISTS ratings (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  rating INTEGER NOT NULL DEFAULT 1000,   -- Elo, K = 32
  played INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ratings_rank ON ratings(rating DESC);
`;

export function openDb(file: string): DB {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  migrate(db);
  db.exec(SCHEMA);
  return db;
}

/** Columns added after a table first shipped: added in place to databases that predate them. */
const ADDED: [table: string, column: string, def: string][] = [
  ['matches', 'ranked', 'INTEGER NOT NULL DEFAULT 0'],
  ['matches', 'opp_id', 'INTEGER'],
];
function migrate(db: DB) {
  for (const [table, column, def] of ADDED) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (cols.length && !cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
  }
}

const inTx = new WeakSet<DB>();
/**
 * Run `fn` in a write transaction; rolls back if it throws. Nested calls join the outer transaction.
 * `fn` must be synchronous: node:sqlite is, so nothing else can run between BEGIN and COMMIT (no
 * interleaving, no deadlock); BEGIN IMMEDIATE + busy_timeout covers a second process on the same file.
 */
export function tx<T>(db: DB, fn: () => T): T {
  if (inTx.has(db)) return fn();
  inTx.add(db);
  try { return txOuter(db, fn); } finally { inTx.delete(db); }
}
function txOuter<T>(db: DB, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export const now = () => Math.floor(Date.now() / 1000);
