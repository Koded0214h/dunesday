// Copy everything from a SQLite database (accounts, sessions, orders, unlocks, matches, ratings) into Postgres.
//   node scripts/sqlite-to-postgres.mjs [data/dunesday.db] postgres://…
// One transaction: it all goes in, or nothing does. Refuses a Postgres that already has accounts.
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import pg from 'pg';
import { openSql } from '../server/sql.ts';

const [file = 'data/dunesday.db', url = process.env.DATABASE_URL] = process.argv.slice(2);
if (!url || !/^postgres(ql)?:\/\//.test(url)) { console.error('usage: node scripts/sqlite-to-postgres.mjs [file.db] postgres://…'); process.exit(2); }
if (!existsSync(file)) { console.error(`${file} not found`); process.exit(2); }

const src = new DatabaseSync(file, { readOnly: true });
const target = await openSql({ url, file: '' }); // creates the tables (same SSL rules as the server)
await target.close();

const local = /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url);
const u = new URL(url); u.searchParams.delete('sslmode');
const c = new pg.Client({ connectionString: u.toString(), ssl: local ? undefined : { rejectUnauthorized: true } });
await c.connect();
const { rows: [{ n }] } = await c.query('SELECT COUNT(*)::int AS n FROM users');
if (n > 0) { console.error(`That database already has ${n} accounts — not copying over them.`); process.exit(1); }

// parents before children (foreign keys)
const TABLES = ['users', 'sessions', 'hero_orders', 'unlocks', 'pay_events', 'matches', 'ratings'];
const has = (t) => !!src.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
try {
  await c.query('BEGIN');
  for (const t of TABLES) {
    if (!has(t)) { console.log(`  ${t}: not in the SQLite file, skipped`); continue; }
    const cols = (await c.query('SELECT column_name FROM information_schema.columns WHERE table_name = $1 ORDER BY ordinal_position', [t])).rows.map((r) => r.column_name);
    const srcCols = new Set(src.prepare(`PRAGMA table_info(${t})`).all().map((r) => r.name));
    const use = cols.filter((x) => srcCols.has(x));
    const rows = src.prepare(`SELECT ${use.join(', ')} FROM ${t}`).all();
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500), vals = [];
      const tuples = chunk.map((r, j) => `(${use.map((col, k) => { vals.push(r[col] ?? null); return `$${j * use.length + k + 1}`; }).join(', ')})`);
      await c.query(`INSERT INTO ${t} (${use.join(', ')}) VALUES ${tuples.join(', ')}`, vals);
    }
    console.log(`  ${t}: ${rows.length}`);
  }
  // new rows continue after the copied ids
  for (const t of ['users', 'matches']) await c.query(`SELECT setval(pg_get_serial_sequence('${t}', 'id'), COALESCE((SELECT MAX(id) FROM ${t}), 0) + 1, false)`);
  await c.query('COMMIT');
  console.log('done');
} catch (e) {
  await c.query('ROLLBACK');
  console.error('copy failed, nothing was written:', e.message);
  process.exitCode = 1;
} finally { await c.end(); }
