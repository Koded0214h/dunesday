/**
 * Ranked referee. The relay already forwards every car's position in a ranked 1v1, so it can watch
 * the race itself instead of only trusting the two screens' final reports:
 *
 *  - speed: nothing in the game goes faster than a worm ride (92 m/s); sustained speed above that is a hack
 *  - jumps: respawns and portals move a car instantly, but only a handful of times a race
 *  - laps:  one at a time, never quicker than MIN_LAP_MS, and the finish only after all of them
 *  - order: the relay sees who finished first, on its own clock
 *
 * A race that breaks a rule is void: it counts for nobody's rating. Everything is per race (room + seed),
 * so a rematch starts clean.
 */

export const RIDE_TOP = 92; // m/s, src/game/car.ts — the fastest anything legitimately moves
const MAX_SPEED = RIDE_TOP * 1.25; // headroom for launches off dunes and network jitter
const WINDOW_MS = 250; // speed is measured over this long, so a late packet then a burst isn't "speed"
const SPEED_STRIKES = 3; // this many over-speed windows in one race (≈0.75 s flat out above the cap) → void
// Normal driving moves ≤ 3 m between snapshots (20 Hz), a worm ride ≤ 5 m, and the game's physics step is capped
// at 0.1 s, so even a stalling phone can't move a car more than ~10 m in one. Anything bigger is a teleport
// (respawn, portal) — measured from a real autopilot race: 3 respawns of 46–128 m in three laps.
const JUMP_M = 20;
const MAX_JUMPS = 20;
export const MIN_LAP_MS = 18_000; // same floor as the match log (server/store.ts)
const LAPS = 3;

interface CarTrack {
  x: number; z: number; t: number;
  /** Start of the current speed window. */
  ax: number; az: number; at: number;
  lap: number; lapStart: number; laps: number;
  strikes: number; jumps: number;
  finishedAt: number | null;
}
interface Race {
  seed: number;
  startedAt: number;
  cars: Map<string, CarTrack>; // `${memberId}:${slot}`
  users: Map<number, number>; // memberId → account id
  voided: string | null; // why
}

const keep = 6; // recent races per room (a match posts its result just after the flag)

export function createReferee() {
  const rooms = new Map<string, Race[]>();

  const current = (room: string) => rooms.get(room)?.at(-1);

  function voidRace(r: Race, why: string) {
    if (r.voided) return;
    r.voided = why;
    if (process.env.RELAY_DEBUG) console.log(`[referee] race ${r.seed} void: ${why}`);
  }

  /** A message a display sent in a ranked room. */
  function observe(room: string, memberId: number, userId: number | undefined, m: unknown, now = Date.now()) {
    if (!m || typeof m !== 'object') return;
    const msg = m as { t?: unknown; spec?: { seed?: unknown }; c?: unknown };
    if (msg.t === 'start' && typeof msg.spec?.seed === 'number') {
      const list = rooms.get(room) ?? [];
      if (list.at(-1)?.seed === msg.spec.seed) return;
      list.push({ seed: msg.spec.seed, startedAt: now, cars: new Map(), users: new Map(), voided: null });
      while (list.length > keep) list.shift();
      rooms.set(room, list);
      return;
    }
    if (msg.t !== 'cs' || !Array.isArray(msg.c)) return;
    const r = current(room);
    if (!r) return;
    if (userId !== undefined) r.users.set(memberId, userId);
    for (const a of msg.c as unknown[]) {
      if (!Array.isArray(a) || typeof a[0] !== 'string') continue;
      const id = a[0];
      // a screen may only speak for its own cars
      if (!id.startsWith(`${memberId}:`)) { voidRace(r, `member ${memberId} sent car ${id}`); continue; }
      const x = a[1], z = a[3], flags = a[10], lap = a[11];
      if (typeof x !== 'number' || typeof z !== 'number' || typeof lap !== 'number' || typeof flags !== 'number') continue;
      const finished = (flags & 8) !== 0;
      let c = r.cars.get(id);
      if (!c) {
        // first sighting mid-race (a relay restart, a rejoin): that lap's start is unknown, so don't time it
        c = { x, z, t: now, ax: x, az: z, at: now, lap, lapStart: lap >= 1 ? NaN : now, laps: Math.max(0, lap - 1), strikes: 0, jumps: 0, finishedAt: null };
        r.cars.set(id, c);
      } else {
        if (Math.hypot(x - c.x, z - c.z) > JUMP_M) {
          // teleport (respawn, portal): allowed a few times; start a fresh speed window from here
          if (++c.jumps > MAX_JUMPS) voidRace(r, `${id}: ${c.jumps} teleports`);
          c.ax = x; c.az = z; c.at = now;
        } else if (now - c.at >= WINDOW_MS) {
          const v = Math.hypot(x - c.ax, z - c.az) / ((now - c.at) / 1000);
          if (v > MAX_SPEED && ++c.strikes >= SPEED_STRIKES) voidRace(r, `${id}: ${Math.round(v)} m/s`);
          c.ax = x; c.az = z; c.at = now;
        }
        c.x = x; c.z = z; c.t = now;
      }
      if (lap !== c.lap) {
        if (lap < c.lap) { /* an old snapshot arriving late: ignore (laps only ever go up) */ }
        else if (lap - c.lap > 1) voidRace(r, `${id}: skipped from lap ${c.lap} to ${lap}`);
        else {
          if (c.lap >= 1) {
            // a real lap (lap 0 → 1 is just crossing the line from the grid)
            if (now - c.lapStart < MIN_LAP_MS) voidRace(r, `${id}: lap in ${now - c.lapStart} ms`); // NaN (unknown start) never trips
            c.laps++;
          }
          c.lap = lap;
          c.lapStart = now;
        }
      }
      if (finished && c.finishedAt === null) {
        if (c.laps < LAPS) voidRace(r, `${id}: finished after ${c.laps} laps`);
        c.finishedAt = now;
      }
    }
  }

  /**
   * Is this ranked result trustworthy? `raceKey` is `${room}:${seed}`.
   * Unknown race (the relay restarted, say): no verdict — the two-screen agreement still applies.
   */
  function verdict(room: string, raceKey: string, userId: number, place: number): { ok: boolean; why?: string } {
    const seed = Number(raceKey.slice(room.length + 1));
    const r = rooms.get(room)?.find((x) => x.seed === seed);
    if (!r) return { ok: true };
    if (r.voided) return { ok: false, why: r.voided };
    // who crossed first, by the relay's own clock
    let first: { user: number; at: number } | null = null;
    for (const [id, c] of r.cars) {
      if (c.finishedAt === null) continue;
      const user = r.users.get(Number(id.split(':')[0]));
      if (user !== undefined && (!first || c.finishedAt < first.at)) first = { user, at: c.finishedAt };
    }
    if (first && (first.user === userId) !== (place === 1)) return { ok: false, why: 'result disagrees with the finish the relay saw' };
    return { ok: true };
  }

  function forget(room: string) { rooms.delete(room); }

  return { observe, verdict, forget };
}
