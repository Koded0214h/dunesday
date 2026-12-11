import { openSql, type Sql } from './sql.ts';

/**
 * The database handle every server module uses: Postgres when DATABASE_URL is set, SQLite otherwise
 * (see sql.ts). Money is stored in minor units (kobo for NGN) so it is always an exact integer.
 */
export type DB = Sql;

export function openDb(opts: { url?: string; file: string }): Promise<DB> {
  return openSql(opts);
}

export const now = () => Math.floor(Date.now() / 1000);
