import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import pg from 'pg';

/**
 * One small async interface over two databases:
 *   - Postgres when DATABASE_URL is set (production: one database shared by every API server, any region)
 *   - SQLite otherwise (local development, tests, a single box)
 *
 * Queries are written once, with `?` placeholders, in the SQL both understand:
 * ON CONFLICT … DO NOTHING / DO UPDATE, RETURNING, CASE WHEN, window functions. No SQLite-only
 * (INSERT OR IGNORE, SUM(a = b)) and no Postgres-only (::casts, DISTINCT ON) syntax.
 */
export interface Sql {
  readonly kind: 'sqlite' | 'postgres';
  get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T | undefined>;
  all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]>;
  /** Rows changed. */
  run(sql: string, ...params: unknown[]): Promise<number>;
  /**
   * Run `fn` in a transaction on one connection; rolls back if it throws. Inside, use the `q` it's
   * given (not the outer handle). Nested calls on `q` join the outer transaction.
   */
  tx<T>(fn: (q: Sql) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

// ---- Schema ------------------------------------------------------------------------------------

/** Accounts, sessions, driver unlocks (paid once per account), match history and ratings. Money in minor units (kobo). */
const tables = (serial: string, big: string) => `
CREATE TABLE IF NOT EXISTS users (
  id ${serial},
  username TEXT NOT NULL,
  username_key TEXT NOT NULL UNIQUE,
  pass TEXT NOT NULL,
  created_at ${big} NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at ${big} NOT NULL,
  expires_at ${big} NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS hero_orders (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  hero TEXT NOT NULL,
  amount_minor INTEGER NOT NULL,
  currency TEXT NOT NULL,
  status TEXT NOT NULL,
  checkout_id TEXT UNIQUE,
  payment_id TEXT,
  paid_via TEXT,
  created_at ${big} NOT NULL,
  paid_at ${big}
);
CREATE INDEX IF NOT EXISTS hero_orders_user ON hero_orders(user_id, created_at);
CREATE TABLE IF NOT EXISTS unlocks (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  hero TEXT NOT NULL,
  order_id TEXT,
  created_at ${big} NOT NULL,
  PRIMARY KEY (user_id, hero)
);
CREATE TABLE IF NOT EXISTS pay_events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  received_at ${big} NOT NULL
);
CREATE TABLE IF NOT EXISTS matches (
  id ${serial},
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  race_key TEXT NOT NULL,
  map TEXT NOT NULL,
  hero TEXT NOT NULL,
  place INTEGER NOT NULL,
  field INTEGER NOT NULL,
  humans INTEGER NOT NULL,
  time_ms INTEGER,
  laps INTEGER NOT NULL,
  score INTEGER NOT NULL,
  ranked INTEGER NOT NULL DEFAULT 0,
  opp_id INTEGER,
  created_at ${big} NOT NULL,
  UNIQUE (user_id, race_key)
);
CREATE INDEX IF NOT EXISTS matches_user ON matches(user_id, created_at);
CREATE INDEX IF NOT EXISTS matches_ranked ON matches(ranked, map, time_ms);
CREATE TABLE IF NOT EXISTS ratings (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  rating INTEGER NOT NULL DEFAULT 1000,
  played INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0,
  updated_at ${big} NOT NULL
);
CREATE INDEX IF NOT EXISTS ratings_rank ON ratings(rating DESC);
`;

/** Columns added after a table first shipped: added in place to SQLite databases that predate them. */
const ADDED: [table: string, column: string, def: string][] = [
  ['matches', 'ranked', 'INTEGER NOT NULL DEFAULT 0'],
  ['matches', 'opp_id', 'INTEGER'],
];

// ---- SQLite ------------------------------------------------------------------------------------

class SqliteSql implements Sql {
  readonly kind = 'sqlite' as const;
  private db: DatabaseSync;
  /** Transactions take turns, and plain queries wait for the open one: one connection, no interleaving. */
  private lock: Promise<unknown> = Promise.resolve();
  private inTx: boolean;
  constructor(db: DatabaseSync, inTx = false, state = { held: false }) { this.db = db; this.inTx = inTx; this.state = state; }

  /** Shared by the outer handle and its transaction handles: is a transaction open on the connection? */
  private state: { held: boolean };
  // The check and the (synchronous) statement run in the same tick, so nothing can open a transaction in between.
  async get<T>(sql: string, ...p: unknown[]) { while (!this.inTx && this.state.held) await this.lock; return this.db.prepare(sql).get(...(p as never[])) as T | undefined; }
  async all<T>(sql: string, ...p: unknown[]) { while (!this.inTx && this.state.held) await this.lock; return this.db.prepare(sql).all(...(p as never[])) as T[]; }
  async run(sql: string, ...p: unknown[]) { while (!this.inTx && this.state.held) await this.lock; return Number(this.db.prepare(sql).run(...(p as never[])).changes); }
  async tx<T>(fn: (q: Sql) => Promise<T>): Promise<T> {
    if (this.inTx) return fn(this);
    const prev = this.lock;
    let release!: () => void;
    this.lock = new Promise<void>((r) => (release = r));
    await prev;
    this.state.held = true;
    const q = new SqliteSql(this.db, true, this.state);
    try {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const out = await fn(q);
        this.db.exec('COMMIT');
        return out;
      } catch (e) {
        this.db.exec('ROLLBACK');
        throw e;
      }
    } finally { this.state.held = false; release(); }
  }
  async close() { this.db.close(); }
}

function openSqlite(file: string): Sql {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  for (const [table, column, def] of ADDED) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (cols.length && !cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
  }
  db.exec(tables('INTEGER PRIMARY KEY', 'INTEGER'));
  return new SqliteSql(db);
}

// ---- Postgres ----------------------------------------------------------------------------------

// COUNT/SUM come back as bigint/numeric strings by default; every number here fits a JS number
pg.types.setTypeParser(20, (v) => Number(v)); // int8
pg.types.setTypeParser(1700, (v) => Number(v)); // numeric

/** `?` → `$1, $2…` (no query here has a literal ? in a string). */
const dollars = (sql: string) => { let i = 0; return sql.replace(/\?/g, () => `$${++i}`); };

type Runner = { query: (text: string, values?: unknown[]) => Promise<pg.QueryResult> };

class PgSql implements Sql {
  readonly kind = 'postgres' as const;
  private pool: pg.Pool | null;
  private conn: Runner;
  constructor(pool: pg.Pool | null, conn: Runner) { this.pool = pool; this.conn = conn; }

  async get<T>(sql: string, ...p: unknown[]) { return (await this.conn.query(dollars(sql), p)).rows[0] as T | undefined; }
  async all<T>(sql: string, ...p: unknown[]) { return (await this.conn.query(dollars(sql), p)).rows as T[]; }
  async run(sql: string, ...p: unknown[]) { return (await this.conn.query(dollars(sql), p)).rowCount ?? 0; }
  async tx<T>(fn: (q: Sql) => Promise<T>): Promise<T> {
    if (!this.pool) return fn(this); // already inside one
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      try {
        const out = await fn(new PgSql(null, client));
        await client.query('COMMIT');
        return out;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      }
    } finally { client.release(); }
  }
  async close() { await this.pool?.end(); }
}

async function openPostgres(url: string): Promise<Sql> {
  // managed databases (Neon, Supabase, …) need TLS; a local one usually doesn't
  const local = /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url) || url.includes('host=/');
  const ssl = /sslmode=disable/.test(url) || local ? undefined : { rejectUnauthorized: !/sslmode=no-verify/.test(url) };
  // sslmode is decided above; left in the URL it would override that
  let conn = url;
  try { const u = new URL(url); u.searchParams.delete('sslmode'); conn = u.toString(); } catch { /* key=value form: leave it */ }
  const pool = new pg.Pool({ connectionString: conn, ssl, max: Number(process.env.DATABASE_POOL || 10), idleTimeoutMillis: 30_000, connectionTimeoutMillis: 10_000 });
  pool.on('error', (e) => console.error('[db] idle connection error:', e.message)); // a dropped idle connection must not crash the server
  // first boot creates the tables; several servers starting at once take turns (advisory lock)
  // (a transaction-scoped lock: poolers like Neon's or PgBouncer don't keep session locks)
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock(872401)');
    await c.query(tables('SERIAL PRIMARY KEY', 'BIGINT'));
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { c.release(); }
  return new PgSql(pool, pool);
}

/** Postgres if DATABASE_URL is set, else SQLite at `file`. */
export async function openSql(opts: { url?: string; file: string }): Promise<Sql> {
  return opts.url ? openPostgres(opts.url) : openSqlite(opts.file);
}
