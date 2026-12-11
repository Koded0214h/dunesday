import { createClient } from 'redis';

/**
 * Two levels:
 *   L1 — this process's memory: instant, a few seconds' life. This is what keeps a far-away database
 *        or Redis (Lagos → Frankfurt ≈ 100 ms) off the hot path.
 *   L2 — Redis when REDIS_URL is set: shared by every API server, so one box's logout, rating change
 *        or rate limit is seen by the others. A delete is also announced (pub/sub) so every server
 *        drops its L1 copy at once: a logout on one box ends the session on all of them immediately.
 * Without Redis it's L1 only, which is right for a single box.
 *
 * The cache is never the source of truth: a miss (or Redis being down) just goes to the database.
 */
export interface Cache {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown, ttlSec: number): Promise<void>;
  del(...keys: string[]): Promise<void>;
  /** Count one hit against `key` in a fixed window; returns the count so far (rate limits). */
  hit(key: string, windowSec: number): Promise<number>;
  /** Forget the hits on `key` (a successful sign-in clears its failures). */
  resetHits(key: string): Promise<void>;
  readonly shared: boolean;
  close(): Promise<void>;
}

const PREFIX = 'dd:';
/** Longest any L1 entry lives: the most another server's change can be out of date here. */
const L1_MAX = 20;
const INVALIDATE = PREFIX + 'invalidate';

class Mem {
  private m = new Map<string, { v: unknown; until: number }>();
  get<T>(k: string): T | undefined {
    const e = this.m.get(k);
    if (!e) return undefined;
    if (e.until < Date.now()) { this.m.delete(k); return undefined; }
    return e.v as T;
  }
  set(k: string, v: unknown, ttlSec: number) {
    this.m.set(k, { v, until: Date.now() + ttlSec * 1000 });
    if (this.m.size > 50_000) { const t = Date.now(); for (const [key, e] of this.m) if (e.until < t) this.m.delete(key); }
  }
  del(k: string) { this.m.delete(k); }
}

class LocalCache implements Cache {
  readonly shared: boolean = false;
  protected l1 = new Mem();
  private counts = new Map<string, { n: number; until: number }>();
  async get<T>(k: string) { return this.l1.get<T>(k); }
  async set(k: string, v: unknown, ttl: number) { this.l1.set(k, v, ttl); }
  async del(...keys: string[]) { for (const k of keys) this.l1.del(k); }
  async hit(k: string, windowSec: number) {
    const t = Date.now();
    let e = this.counts.get(k);
    if (!e || e.until < t) { e = { n: 0, until: t + windowSec * 1000 }; this.counts.set(k, e); }
    e.n++;
    if (this.counts.size > 20_000) for (const [key, c] of this.counts) if (c.until < t) this.counts.delete(key);
    return e.n;
  }
  async resetHits(k: string) { this.counts.delete(k); }
  async close() {}
}

const makeClient = (url: string) => createClient({ url, socket: { connectTimeout: 5000, reconnectStrategy: (n: number) => Math.min(n * 500, 5000) } });
type Redis = ReturnType<typeof makeClient>;

class RedisCache extends LocalCache {
  override readonly shared: boolean = true;
  private r: Redis;
  private sub: Redis | null = null;
  private down = false;
  constructor(r: Redis) {
    super();
    this.r = r;
    r.on('error', (e: Error) => { if (!this.down) console.error('[cache] Redis unavailable, using memory only:', e.message); this.down = true; });
    r.on('ready', () => { if (this.down) console.log('[cache] Redis back'); this.down = false; });
  }
  private ok() { return this.r.isReady && !this.down; }

  /** Hear other servers' deletes and drop the same keys from this one's memory. */
  async listen() {
    const sub = this.r.duplicate();
    sub.on('error', () => {}); // the main client already reports outages
    await sub.connect();
    await sub.subscribe(INVALIDATE, (msg: string) => { try { for (const k of JSON.parse(msg) as string[]) this.l1.del(k); } catch { /* not ours */ } });
    this.sub = sub;
  }

  override async get<T>(k: string) {
    const near = this.l1.get<T>(k);
    if (near !== undefined || !this.ok()) return near;
    try {
      const raw = await this.r.get(PREFIX + k);
      if (raw == null) return undefined;
      const v = JSON.parse(raw) as T;
      this.l1.set(k, v, L1_MAX);
      return v;
    } catch { return undefined; }
  }
  override async set(k: string, v: unknown, ttl: number) {
    this.l1.set(k, v, Math.min(ttl, L1_MAX));
    if (this.ok()) await this.r.set(PREFIX + k, JSON.stringify(v), { EX: ttl }).catch(() => {});
  }
  override async del(...keys: string[]) {
    for (const k of keys) this.l1.del(k);
    if (!this.ok() || !keys.length) return;
    await this.r.del(keys.map((k) => PREFIX + k)).catch(() => {});
    await this.r.publish(INVALIDATE, JSON.stringify(keys)).catch(() => {});
  }
  override async hit(k: string, windowSec: number) {
    if (!this.ok()) return super.hit(k, windowSec);
    try {
      const key = PREFIX + 'rl:' + k;
      const [n] = await this.r.multi().incr(key).expire(key, windowSec, 'NX').exec();
      return Number(n);
    } catch { return super.hit(k, windowSec); }
  }
  override async resetHits(k: string) {
    await super.resetHits(k);
    if (this.ok()) await this.r.del(PREFIX + 'rl:' + k).catch(() => {});
  }
  override async close() { await this.sub?.quit().catch(() => {}); await this.r.quit().catch(() => {}); }
}

/** Redis-backed if REDIS_URL is set (and reachable at start), memory-only otherwise. */
export async function openCache(url?: string): Promise<Cache> {
  if (!url) return new LocalCache();
  const r = makeClient(url);
  const c = new RedisCache(r);
  try {
    await r.connect();
    await c.listen();
  } catch (e) { console.error('[cache] could not reach Redis at start:', (e as Error).message); }
  return c;
}

/**
 * Rate limiter over the cache: fixed windows, shared across servers when Redis is on (so trying
 * passwords on two boxes doesn't double the allowance).
 */
export class Limiter {
  private cache: Cache;
  private name: string;
  private max: number;
  private windowSec: number;
  constructor(cache: Cache, name: string, max: number, windowSec: number) { this.cache = cache; this.name = name; this.max = max; this.windowSec = windowSec; }
  /** Record an attempt; false = over the limit. */
  async take(key: string) { return (await this.cache.hit(`${this.name}:${key}`, this.windowSec)) <= this.max; }
  async clear(key: string) { await this.cache.resetHits(`${this.name}:${key}`); }
}
