/**
 * Accounts (lobby): sign in so your name, unlocked drivers and race history follow you.
 * Talks to server/api.ts. Locked drivers are unlocked once per account through a Bachs checkout:
 * card details never touch our pages (Bachs hosts the payment form), and the server checks with
 * Bachs before unlocking anything — the checkout window only drives what's shown here.
 */
import { escapeHtml } from './game/hud';
import { HEROES } from './game/heroes';
import { MAPS } from './game/maps';
import { TIER_NAME, formatPrice, priceOf, tierOf } from './shared/catalog';

export interface Me { user: { id: number; username: string } | null; unlocks: string[] }

interface Profile {
  user: { id: number; username: string; joined: number };
  stats: { races: number; wins: number; podiums: number; finishes: number; score: number };
  ranked: { played: number; wins: number; rating: number; rank: number | null };
  best: { map: string; time_ms: number }[];
  favourites: { hero: string; n: number; wins: number }[];
  recent: { map: string; hero: string; place: number; field: number; humans: number; time_ms: number | null; laps: number; score: number; created_at: number; ranked: number }[];
  unlocks: string[];
}
interface Board { rows: { username: string; rating: number; played: number; wins: number }[]; times: { map: string; username: string; time_ms: number; hero: string }[] }

async function api<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const r = await fetch(`/api${path}`, {
    method, credentials: 'same-origin',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string }).error || `Request failed (${r.status})`);
  return j as T;
}

// ---- Bachs checkout window (loaded only when someone buys) -------------------------------------
type BachsEvent = { type?: string; name?: string; event?: string };
interface BachsJs { Initialize(o: { baseUrl?: string; onEvent?: (e: BachsEvent) => void }): void; Checkout: { open(o: { checkoutUrl: string; onEvent?: (e: BachsEvent) => void }): Promise<unknown> | void; close(): void } }
let bachsJs: Promise<BachsJs> | null = null;
/** Load bachs.js from the same origin as the checkout (sandbox-checkout.bachs.io for sandbox keys). */
function loadBachs(checkoutUrl: string): Promise<BachsJs> {
  return (bachsJs ??= new Promise((resolve, reject) => {
    const w = window as unknown as { Bachs?: BachsJs };
    if (w.Bachs) return resolve(w.Bachs);
    const s = document.createElement('script');
    s.src = `${new URL(checkoutUrl).origin}/bachs.js`;
    s.async = true;
    s.onload = () => (w.Bachs ? (w.Bachs.Initialize({ baseUrl: new URL(checkoutUrl).origin }), resolve(w.Bachs)) : reject(new Error('Bachs failed to load')));
    s.onerror = () => { bachsJs = null; reject(new Error('Could not load the payment window — check your connection')); };
    document.head.appendChild(s);
  }));
}
const evName = (e: BachsEvent) => e.type ?? e.name ?? e.event ?? '';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const heroName = (id: string) => HEROES.find((h) => h.id === id)?.name ?? id.toUpperCase();
const mapName = (id: string) => (MAPS as Record<string, { name: string } | undefined>)[id]?.name ?? id;
export const raceTime = (ms: number) => { const s = ms / 1000; return `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`; };
const ord = (n: number) => `${n}${['th', 'st', 'nd', 'rd'][(n % 100 > 10 && n % 100 < 14) || n % 10 > 3 ? 0 : n % 10]}`;
const ago = (t: number) => {
  const s = Date.now() / 1000 - t;
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(t * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};

export class Account {
  me: Me = { user: null, unlocks: [] };
  payments = false;
  private chip: HTMLElement;
  private modal: HTMLElement;
  /** Called when the signed-in user or what they own changes. */
  onChange: (me: Me) => void = () => {};
  /** A driver was just unlocked (select it). */
  onUnlocked: (heroId: string) => void = () => {};
  toast: (text: string, kind: 'good' | 'bad' | 'info') => void = () => {};

  constructor(mount: HTMLElement) {
    this.chip = document.createElement('div');
    this.chip.className = 'acct';
    mount.appendChild(this.chip);
    this.modal = document.createElement('div');
    this.modal.className = 'modal hidden';
    document.body.appendChild(this.modal);
    this.modal.addEventListener('pointerdown', (e) => { if (e.target === this.modal) this.close(); });
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && !this.modal.classList.contains('hidden')) this.close(); });
    this.renderChip();
    void this.refresh().then(() => this.returnFromCheckout());
  }

  get signedIn() { return !!this.me.user; }

  async refresh() {
    try {
      const [me, cat] = await Promise.all([api<Me>('GET', '/me'), api<{ payments: boolean }>('GET', '/catalog')]);
      this.payments = cat.payments;
      this.set(me);
    } catch { /* offline: play without an account */ }
  }

  private set(me: Me) {
    this.me = { user: me.user, unlocks: me.unlocks ?? [] };
    this.renderChip();
    this.onChange(this.me);
  }

  private renderChip() {
    const u = this.me.user;
    this.chip.innerHTML = u
      ? `<button class="ghost small who" data-a="profile">◆ ${escapeHtml(u.username)}</button>
         <button class="ghost small" data-a="board">LEADERBOARD</button>`
      : `<button class="ghost small" data-a="in">SIGN IN</button>
         <button class="ghost small" data-a="board">LEADERBOARD</button>`;
    this.chip.querySelectorAll<HTMLElement>('button').forEach((b) => b.addEventListener('click', () => {
      const a = b.dataset.a;
      if (a === 'in') this.openAuth('login');
      else if (a === 'profile') void this.openProfile();
      else if (a === 'board') void this.openBoard();
    }));
  }

  private open(html: string, cls = '') {
    this.modal.innerHTML = `<div class="sheet ${cls}">${html}<button class="x ghost small" aria-label="Close">✕</button></div>`;
    this.modal.querySelector('.x')!.addEventListener('click', () => this.close());
    this.modal.classList.remove('hidden');
  }
  close() { this.modal.classList.add('hidden'); this.modal.innerHTML = ''; }

  // ---- sign in / create account -----------------------------------------------------------
  /** `then` runs once signed in (e.g. carry on buying the driver that asked for an account). */
  openAuth(mode: 'login' | 'register', note = '', then?: () => void) {
    const login = mode === 'login';
    this.open(`
      <h3>${login ? 'SIGN IN' : 'CREATE ACCOUNT'}</h3>
      ${note ? `<p class="note">${escapeHtml(note)}</p>` : ''}
      <form class="auth" autocomplete="on">
        <label>Username<input name="username" autocomplete="username" maxlength="20" required pattern="[A-Za-z0-9_]{3,20}" autocapitalize="off" spellcheck="false" /></label>
        <label>Password<input name="password" type="password" autocomplete="${login ? 'current-password' : 'new-password'}" minlength="8" maxlength="128" required /></label>
        <p class="err"></p>
        <button type="submit">${login ? 'SIGN IN' : 'CREATE ACCOUNT'}</button>
      </form>
      <p class="swap">${login ? 'New here?' : 'Have an account?'} <a href="#">${login ? 'Create an account' : 'Sign in'}</a></p>`);
    const form = this.modal.querySelector<HTMLFormElement>('form')!;
    form.querySelector<HTMLInputElement>('input')!.focus();
    this.modal.querySelector('.swap a')!.addEventListener('click', (e) => { e.preventDefault(); this.openAuth(login ? 'register' : 'login', note, then); });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      const btn = form.querySelector('button')!;
      btn.disabled = true;
      try {
        const me = await api<Me>('POST', login ? '/auth/login' : '/auth/register', { username: fd.get('username'), password: fd.get('password') });
        this.set(me);
        this.toast(login ? `Welcome back, ${me.user!.username}` : `Welcome, ${me.user!.username}`, 'good');
        this.close();
        then?.();
      } catch (err) {
        form.querySelector('.err')!.textContent = (err as Error).message;
        btn.disabled = false;
      }
    });
  }

  private async signOut() {
    try { await api('POST', '/auth/logout', {}); } catch { /* ignore */ }
    this.set({ user: null, unlocks: [] });
    this.close();
    this.toast('Signed out', 'info');
  }

  // ---- unlocking a driver -----------------------------------------------------------------
  /** UNLOCK on a locked driver: sign in first if needed, then a confirm sheet, then Bachs. */
  unlockHero(heroId: string) {
    const name = heroName(heroId), price = formatPrice(priceOf(heroId)), tier = TIER_NAME[tierOf(heroId)];
    if (!this.signedIn) {
      this.openAuth('register', `Create an account (or sign in) to unlock ${name}. Unlocks belong to your account, on every device.`, () => this.unlockHero(heroId));
      return;
    }
    if (this.me.unlocks.includes(heroId)) { this.onUnlocked(heroId); return; }
    this.open(`
      <h3>UNLOCK ${escapeHtml(name)}</h3>
      <p class="note"><b class="tier t-${tierOf(heroId)}">${tier}</b> One payment of <b>${price}</b>, and ${escapeHtml(name)} is yours on this account for good. Everyone racing on your screen can drive them too.</p>
      ${this.payments ? '' : '<p class="note bad">Payments aren’t switched on on this server yet.</p>'}
      <p class="status"></p>
      <div class="row"><button class="buy" ${this.payments ? '' : 'disabled'}>PAY ${price}</button><button class="ghost cancel">NOT NOW</button></div>
      <p class="fine">Paid securely with Bachs (card or bank transfer). One-time, no subscription.</p>`, 'unlock');
    this.modal.querySelector('.cancel')!.addEventListener('click', () => this.close());
    this.modal.querySelector<HTMLButtonElement>('.buy')!.addEventListener('click', () => void this.buy(heroId));
  }

  private status(text: string, bad = false) {
    const s = this.modal.querySelector<HTMLElement>('.status');
    if (s) { s.textContent = text; s.classList.toggle('bad', bad); }
  }

  private async buy(heroId: string) {
    const name = heroName(heroId);
    const btn = this.modal.querySelector<HTMLButtonElement>('.buy');
    if (btn) btn.disabled = true;
    this.status('Opening secure checkout…');
    try {
      const { orderId, checkoutUrl } = await api<{ orderId: string; checkoutUrl: string }>('POST', '/heroes/checkout', { hero: heroId });
      // the checkout window first; if it can't open, Bachs' full page (it sends the buyer back with ?checkout_id=…)
      const toHostedPage = () => { this.status('Opening the payment page…'); location.href = checkoutUrl; };
      let bachs: BachsJs;
      try { bachs = await loadBachs(checkoutUrl); } catch { toHostedPage(); return; }
      let completed = false, failedToOpen = false;
      await new Promise<void>((done) => {
        try {
          // bachs.js may refuse before our onEvent is attached (e.g. wrong origin) — it rejects the promise instead
          const opened = bachs.Checkout.open({
            checkoutUrl,
            onEvent: (e) => {
              const t = evName(e);
              if (t === 'checkout.completed') completed = true;
              if (t === 'checkout.error' && !completed) failedToOpen = true;
              if (t === 'checkout.closed' || t === 'checkout.expired' || t === 'checkout.failed' || t === 'checkout.error') done();
            },
          });
          if (opened && typeof (opened as Promise<unknown>).catch === 'function') (opened as Promise<unknown>).catch(() => { failedToOpen = true; done(); });
        } catch { failedToOpen = true; done(); }
      });
      if (failedToOpen) { toHostedPage(); return; }
      this.status(completed ? 'Confirming payment…' : 'Checking payment…');
      const r = await this.confirm({ orderId }, completed ? 12 : 2);
      if (r === 'paid') { this.close(); this.toast(`${name} unlocked`, 'good'); this.onUnlocked(heroId); }
      else if (r === 'pending') this.status(completed ? 'Payment received — it’ll unlock in a moment (reopen the driver list).' : 'Payment not finished. Nothing was charged.');
      else this.status(r === 'expired' || r === 'cancelled' ? 'Checkout expired — nothing was charged.' : 'Something went wrong — if you were charged, the driver unlocks automatically.', true);
    } catch (e) {
      this.status((e as Error).message, true);
    } finally {
      if (btn) btn.disabled = !this.payments;
    }
  }

  /** Ask the server (which asks Bachs) a few times; sandbox payments settle in about a second. */
  private async confirm(q: { orderId?: string; checkoutId?: string }, tries: number) {
    let status = 'pending';
    for (let i = 0; i < tries; i++) {
      const r = await api<{ status: string; unlocks: string[] }>('POST', '/heroes/confirm', q);
      status = r.status;
      if (status !== 'pending') { this.set({ ...this.me, unlocks: r.unlocks }); break; }
      await sleep(1500);
    }
    return status;
  }

  /** Bachs' hosted page sends buyers back here with ?checkout_id=…: confirm that purchase. */
  private async returnFromCheckout() {
    const url = new URL(location.href);
    const checkoutId = url.searchParams.get('checkout_id');
    if (!checkoutId) return;
    url.searchParams.delete('checkout_id');
    history.replaceState(null, '', url.pathname + url.search + url.hash);
    if (!this.me.user) return;
    const before = new Set(this.me.unlocks);
    try {
      if ((await this.confirm({ checkoutId }, 8)) === 'paid') {
        const got = this.me.unlocks.find((h) => !before.has(h));
        if (got) { this.toast(`${heroName(got)} unlocked`, 'good'); this.onUnlocked(got); }
      }
    } catch { /* the webhook still unlocks it */ }
  }

  // ---- races -------------------------------------------------------------------------------
  /** Log a finished race on the signed-in account (quietly: a failure never bothers the player). */
  recordMatch(m: { raceKey: string; map: string; hero: string; place: number; field: number; humans: number; timeMs: number | null; laps: number; score: number; ranked?: { room: string; opponent: string } }) {
    if (!this.me.user) return;
    void api('POST', '/matches', m).catch(() => {});
  }

  // ---- profile & leaderboard ---------------------------------------------------------------
  /** Ranked rating and record (null: signed out or offline). */
  async rankedStats(): Promise<Profile['ranked'] | null> {
    if (!this.signedIn) return null;
    try { return (await api<Profile>('GET', '/profile')).ranked; } catch { return null; }
  }

  async openProfile() {
    if (!this.me.user) { this.openAuth('login'); return; }
    this.open('<h3>PROFILE</h3><p class="note">Loading…</p>', 'profile');
    let p: Profile;
    try { p = await api<Profile>('GET', '/profile'); } catch (e) { this.status((e as Error).message, true); return; }
    const s = p.stats;
    const last = p.recent[0];
    const owned = HEROES.filter((h) => tierOf(h.id) === 'starter' || p.unlocks.includes(h.id));
    const locked = HEROES.length - owned.length;
    const row = (r: Profile['recent'][number]) => `<li class="${r.place === 1 ? 'win' : ''}">
        <b class="pl">${ord(r.place)}<small>/${r.field}</small></b>
        <span class="wh">${escapeHtml(heroName(r.hero))}<small>${escapeHtml(mapName(r.map))}${r.ranked ? ' · <em>RANKED 1V1</em>' : r.humans > 1 ? ` · ${r.humans} players` : ''}</small></span>
        <span class="tm">${r.time_ms ? raceTime(r.time_ms) : 'DNF'}<small>${ago(r.created_at)}</small></span></li>`;
    this.open(`
      <div class="pf-head">
        <div class="pf-avatar">${escapeHtml(p.user.username.slice(0, 1).toUpperCase())}</div>
        <div><h3>${escapeHtml(p.user.username)}</h3><p class="note">Racing since ${new Date(p.user.joined * 1000).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</p></div>
      </div>
      <div class="pf-stats">
        <div><b>${s.races}</b><span>RACES</span></div>
        <div><b>${s.wins}</b><span>WINS</span></div>
        <div><b>${s.podiums}</b><span>PODIUMS</span></div>
        <div><b>${s.races ? Math.round((s.wins / s.races) * 100) : 0}%</b><span>WIN RATE</span></div>
        <div class="rk"><b>${p.ranked.rating}</b><span>RANKED${p.ranked.rank ? ` · #${p.ranked.rank}` : ''}</span></div>
      </div>
      ${last ? `<h4>LAST MATCH</h4><ul class="pf-list last">${row(last)}</ul>` : '<p class="note">No races yet — finish one signed in and it shows up here.</p>'}
      ${p.best.length ? `<h4>BEST TIMES</h4><div class="pf-best">${p.best.map((b) => `<div><span>${escapeHtml(mapName(b.map))}</span><b>${raceTime(b.time_ms)}</b></div>`).join('')}</div>` : ''}
      ${p.recent.length > 1 ? `<h4>RECENT RACES</h4><ul class="pf-list">${p.recent.slice(1).map(row).join('')}</ul>` : ''}
      <h4>DRIVERS <small>${owned.length}/${HEROES.length}${locked ? ` · ${locked} to unlock` : ''}</small></h4>
      <div class="pf-heroes">${HEROES.map((h) => {
        const has = owned.includes(h);
        return `<span class="${has ? '' : 'lk'}" style="--a:${h.ui.a};--b:${h.ui.b}" title="${has ? '' : `${TIER_NAME[tierOf(h.id)]} · ${formatPrice(priceOf(h.id))}`}">${has ? '' : '🔒 '}${escapeHtml(h.name)}</span>`;
      }).join('')}</div>
      <div class="row"><button class="ghost small out">SIGN OUT</button></div>`, 'profile');
    this.modal.querySelector('.out')!.addEventListener('click', () => void this.signOut());
  }

  async openBoard() {
    this.open('<h3>LEADERBOARD</h3><p class="note">Loading…</p>', 'board');
    let b: Board;
    try { b = await api<Board>('GET', '/leaderboard'); } catch (e) { this.status((e as Error).message, true); return; }
    const me = this.me.user?.username;
    this.open(`
      <h3>LEADERBOARD</h3>
      <p class="note">Ranked 1v1 only: real players, no bots. A result counts when both racers' screens report the same race.</p>
      ${b.rows.length ? `<ol class="lb">${b.rows.map((r, i) => `<li class="${r.username === me ? 'me' : ''}"><b>${i + 1}</b><span>${escapeHtml(r.username)}</span><em>${r.wins}W · ${r.played - r.wins}L</em><strong>${r.rating}</strong></li>`).join('')}</ol>`
        : '<p class="note">Nobody on the board yet — play a RANKED 1V1 to be first.</p>'}
      ${b.times.length ? `<h4>FASTEST RANKED TIMES</h4><div class="pf-best">${b.times.map((t) => `<div><span>${escapeHtml(mapName(t.map))}</span><b>${raceTime(t.time_ms)}</b><small>${escapeHtml(t.username)} · ${escapeHtml(heroName(t.hero))}</small></div>`).join('')}</div>` : ''}`, 'board');
  }
}
