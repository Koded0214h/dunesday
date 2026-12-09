import { randomBytes, scrypt as scryptCb, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { now, type DB } from './db.ts';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: { N: number; r: number; p: number; maxmem: number }) => Promise<Buffer>;

export const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;
export const SESSION_DAYS = 30;

const N = 16384, R = 8, P = 1, KEYLEN = 64;

export async function hashPassword(pw: string) {
  const salt = randomBytes(16);
  const key = await scrypt(pw, salt, KEYLEN, { N, r: R, p: P, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(pw: string, stored: string) {
  const [alg, n, r, p, salt, hash] = stored.split('$');
  if (alg !== 'scrypt') return false;
  const want = Buffer.from(hash, 'base64');
  const got = await scrypt(pw, Buffer.from(salt, 'base64'), want.length, { N: +n, r: +r, p: +p, maxmem: 64 * 1024 * 1024 });
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Checked against when the username doesn't exist, so a wrong name takes as long as a wrong password. */
let dummyHash: Promise<string> | null = null;

export interface User { id: number; username: string }

export function validateCredentials(username: unknown, password: unknown): string | null {
  if (typeof username !== 'string' || !USERNAME_RE.test(username)) return 'Username: 3–20 letters, numbers or _';
  if (typeof password !== 'string' || password.length < PASSWORD_MIN) return `Password: at least ${PASSWORD_MIN} characters`;
  if (password.length > PASSWORD_MAX) return `Password: at most ${PASSWORD_MAX} characters`;
  return null;
}

export async function register(db: DB, username: string, password: string): Promise<User | 'taken'> {
  const key = username.toLowerCase();
  if (db.prepare('SELECT 1 FROM users WHERE username_key = ?').get(key)) return 'taken';
  const pass = await hashPassword(password);
  try {
    const r = db.prepare('INSERT INTO users (username, username_key, pass, created_at) VALUES (?, ?, ?, ?)').run(username, key, pass, now());
    return { id: Number(r.lastInsertRowid), username };
  } catch {
    return 'taken'; // lost a race with someone registering the same name
  }
}

export async function login(db: DB, username: string, password: string): Promise<User | null> {
  const row = db.prepare('SELECT id, username, pass FROM users WHERE username_key = ?').get(username.toLowerCase()) as
    | { id: number; username: string; pass: string } | undefined;
  if (!row) {
    await verifyPassword(password, await (dummyHash ??= hashPassword('not-a-real-password')));
    return null;
  }
  return (await verifyPassword(password, row.pass)) ? { id: row.id, username: row.username } : null;
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export function createSession(db: DB, userId: number) {
  const token = randomBytes(32).toString('base64url');
  const t = now();
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha(token), userId, t, t + SESSION_DAYS * 86400);
  return token;
}

export function userForSession(db: DB, token: string | undefined): User | null {
  if (!token) return null;
  const row = db.prepare(`SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?`).get(sha(token), now()) as User | undefined;
  return row ? { id: row.id, username: row.username } : null;
}

export function endSession(db: DB, token: string | undefined) {
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(token));
}

export function pruneSessions(db: DB) {
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now());
}

/** Very small in-memory limiter for sign-in / sign-up attempts. */
export class Limiter {
  private hits = new Map<string, number[]>();
  private max: number;
  private windowSec: number;
  constructor(max: number, windowSec: number) { this.max = max; this.windowSec = windowSec; }
  /** Record an attempt; false = over the limit. */
  take(key: string) {
    const t = Date.now(), from = t - this.windowSec * 1000;
    const list = (this.hits.get(key) ?? []).filter((x) => x > from);
    if (list.length >= this.max) { this.hits.set(key, list); return false; }
    list.push(t);
    this.hits.set(key, list);
    if (this.hits.size > 10000) for (const [k, v] of this.hits) if (!v.some((x) => x > from)) this.hits.delete(k);
    return true;
  }
  clear(key: string) { this.hits.delete(key); }
}
