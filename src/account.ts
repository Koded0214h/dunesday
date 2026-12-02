/**
 * Accounts + power-up shop UI (lobby). Talks to server/api.ts; payments open the Bachs checkout overlay.
 * Card details never touch our pages: Bachs hosts the whole payment form.
 */
import { escapeHtml } from './game/hud';

export interface Me { user: { id: number; username: string } | null; inventory: Record<string, number> }
interface ShopItem { id: string; name: string; blurb: string; price: { amount: string; currency: string } }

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

/** The display font has no ₦ glyph, so the symbol is set in a system font. */
const money = (p: ShopItem['price']) => (p.currency === 'NGN' ? `<i class="cur">₦</i>${Number(p.amount).toLocaleString()}` : `${p.amount} ${p.currency}`);

// ---- Bachs overlay (loaded only when someone buys) --------------------------------------
type BachsEvent = { type?: string; name?: string; event?: string };
interface BachsJs { Initialize(o: { onEvent?: (e: BachsEvent) => void }): void; Checkout: { open(o: { checkoutUrl: string; onEvent?: (e: BachsEvent) => void }): void; close(): void } }
let bachsJs: Promise<BachsJs> | null = null;
/** Load bachs.js from the same origin as the checkout (sandbox-checkout.bachs.io for sandbox keys). */
function loadBachs(checkoutUrl: string): Promise<BachsJs> {
  return (bachsJs ??= new Promise((resolve, reject) => {
    const w = window as unknown as { Bachs?: BachsJs };
    if (w.Bachs) return resolve(w.Bachs);
    const s = document.createElement('script');
    s.src = `${new URL(checkoutUrl).origin}/bachs.js`;
    s.async = true;
    s.onload = () => (w.Bachs ? (w.Bachs.Initialize({}), resolve(w.Bachs)) : reject(new Error('Bachs failed to load')));
    s.onerror = () => { bachsJs = null; reject(new Error('Could not load the payment window — check your connection')); };
    document.head.appendChild(s);
  }));
}
const evName = (e: BachsEvent) => e.type ?? e.name ?? e.event ?? '';

export class Account {
  me: Me = { user: null, inventory: {} };
  private items: ShopItem[] = [];
  private paymentsOn = false;
  private chip: HTMLElement;
  private modal: HTMLElement;
  /** Called when the signed-in user changes (to use their name in the game). */
  onChange: (me: Me) => void = () => {};
  toast: (text: string, kind: 'good' | 'bad' | 'info') => void = () => {};

  constructor(menu: HTMLElement) {
    this.chip = document.createElement('div');
    this.chip.className = 'acct';
    (menu.querySelector('.menu-btns') ?? menu).insertAdjacentElement('afterend', this.chip);
    this.modal = document.createElement('div');
    this.modal.className = 'modal hidden';
    document.body.appendChild(this.modal);
    this.modal.addEventListener('pointerdown', (e) => { if (e.target === this.modal) this.close(); });
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && !this.modal.classList.contains('hidden')) this.close(); });
    this.renderChip();
    void this.refresh().then(() => this.returnFromCheckout());
  }

  /** Bachs' hosted page sends buyers back here with ?checkout_id=…: confirm that purchase. */
  private async returnFromCheckout() {
    const url = new URL(location.href);
    const checkoutId = url.searchParams.get('checkout_id');
    if (!checkoutId) return;
    url.searchParams.delete('checkout_id');
    history.replaceState(null, '', url.pathname + (url.search || '') + url.hash);
    if (!this.me.user) return;
    for (let i = 0; i < 8; i++) {
      try {
        const r = await api<{ status: string; item: string | null; inventory: Record<string, number> }>('POST', '/shop/confirm', { checkoutId });
        if (r.status === 'paid') {
          this.set({ ...this.me, inventory: r.inventory });
          this.toast(`${this.items.find((x) => x.id === r.item)?.name ?? 'Power-up'} added`, 'good');
          return;
        }
        if (r.status !== 'pending') return;
      } catch { return; }
      await new Promise((res) => setTimeout(res, 1500));
    }
  }

  async refresh() {
    try {
      const [me, shop] = await Promise.all([api<Me>('GET', '/me'), api<{ items: ShopItem[]; payments: boolean }>('GET', '/shop')]);
      this.items = shop.items;
      this.paymentsOn = shop.payments;
      this.set(me);
    } catch { /* offline: play without an account */ }
  }

  private set(me: Me) {
    this.me = me;
    this.renderChip();
    this.onChange(me);
  }

  private renderChip() {
    const u = this.me.user;
    const owned = Object.values(this.me.inventory).reduce((a, b) => a + b, 0);
    this.chip.innerHTML = u
      ? `<span class="who">◆ ${escapeHtml(u.username)}</span>
         <button class="ghost small" data-a="shop">POWER-UPS${owned ? ` <b>${owned}</b>` : ''}</button>
         <button class="ghost small" data-a="out">SIGN OUT</button>`
      : `<button class="ghost small" data-a="in">SIGN IN</button><button class="ghost small" data-a="shop">POWER-UPS</button>`;
    this.chip.querySelectorAll<HTMLElement>('button').forEach((b) => b.addEventListener('click', () => {
      const a = b.dataset.a;
      if (a === 'in') this.openAuth('login');
      else if (a === 'out') void this.signOut();
      else this.openShop();
    }));
  }

  private open(html: string) {
    this.modal.innerHTML = `<div class="sheet">${html}<button class="x ghost small" aria-label="Close">✕</button></div>`;
    this.modal.querySelector('.x')!.addEventListener('click', () => this.close());
    this.modal.classList.remove('hidden');
  }
  close() { this.modal.classList.add('hidden'); this.modal.innerHTML = ''; }

  // ---- sign in / create account -----------------------------------------------------------
  openAuth(mode: 'login' | 'register', note = '') {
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
    this.modal.querySelector('.swap a')!.addEventListener('click', (e) => { e.preventDefault(); this.openAuth(login ? 'register' : 'login', note); });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      const btn = form.querySelector('button')!;
      btn.disabled = true;
      try {
        const me = await api<Me>('POST', login ? '/auth/login' : '/auth/register', { username: fd.get('username'), password: fd.get('password') });
        this.set(me);
        this.toast(login ? `Welcome back, ${me.user!.username}` : `Welcome, ${me.user!.username}`, 'good');
        if (note) this.openShop(); else this.close();
      } catch (err) {
        form.querySelector('.err')!.textContent = (err as Error).message;
        btn.disabled = false;
      }
    });
  }

  private async signOut() {
    try { await api('POST', '/auth/logout', {}); } catch { /* ignore */ }
    this.set({ user: null, inventory: {} });
    this.toast('Signed out', 'info');
  }

  // ---- shop ------------------------------------------------------------------------------------
  openShop() {
    if (!this.me.user) { this.openAuth('login', 'Sign in to buy power-ups — they stay on your account.'); return; }
    const inv = this.me.inventory;
    this.open(`
      <h3>POWER-UPS</h3>
      <p class="note">Each one lasts a race. Paid securely with Bachs (card or bank transfer).</p>
      ${this.paymentsOn ? '' : '<p class="err">Payments aren’t set up on this server yet.</p>'}
      <ul class="shop">${this.items.map((it) => `
        <li><div><b>${escapeHtml(it.name)}</b><span>${escapeHtml(it.blurb)}</span></div>
          <em class="own">${inv[it.id] ? `×${inv[it.id]}` : ''}</em>
          <button data-id="${it.id}" ${this.paymentsOn ? '' : 'disabled'}>${money(it.price)}</button></li>`).join('')}
      </ul>
      <p class="status"></p>`);
    this.modal.querySelectorAll<HTMLButtonElement>('.shop button').forEach((b) => b.addEventListener('click', () => void this.buy(b.dataset.id!)));
  }

  private status(text: string, bad = false) {
    const s = this.modal.querySelector<HTMLElement>('.status');
    if (s) { s.textContent = text; s.classList.toggle('bad', bad); }
  }

  private async buy(item: string) {
    const name = this.items.find((i) => i.id === item)?.name ?? item;
    this.modal.querySelectorAll<HTMLButtonElement>('.shop button').forEach((b) => (b.disabled = true));
    this.status('Opening secure checkout…');
    try {
      const { orderId, checkoutUrl } = await api<{ orderId: string; checkoutUrl: string }>('POST', '/shop/checkout', { item });
      // Popup first; if it can't open, go to Bachs' full page (it redirects back here with ?checkout_id=…).
      const toHostedPage = () => { this.status('Opening the payment page…'); location.href = checkoutUrl; };
      let bachs: BachsJs;
      try { bachs = await loadBachs(checkoutUrl); } catch { toHostedPage(); return; }
      let completed = false, failedToOpen = false;
      await new Promise<void>((done) => {
        try {
          bachs.Checkout.open({
            checkoutUrl,
            onEvent: (e) => {
              const t = evName(e);
              if (t === 'checkout.completed') completed = true;
              if (t === 'checkout.error' && !completed) failedToOpen = true;
              if (t === 'checkout.closed' || t === 'checkout.expired' || t === 'checkout.failed' || t === 'checkout.error') done();
            },
          });
        } catch { failedToOpen = true; done(); }
      });
      if (failedToOpen) { toHostedPage(); return; }
      // The overlay only drives the UI — the server checks with Bachs before handing anything over.
      this.status(completed ? 'Confirming payment…' : 'Checking payment…');
      const r = await this.confirm(orderId, completed ? 12 : 2);
      if (r === 'paid') { this.toast(`${name} added`, 'good'); this.openShop(); this.status(`${name} added to your account ✓`); }
      else if (r === 'pending') this.status(completed ? 'Payment received by Bachs — it’ll show up here shortly.' : 'Payment not finished. Nothing was charged for this item.');
      else this.status(r === 'expired' || r === 'cancelled' ? 'Checkout expired — nothing was charged.' : 'Something went wrong — if you were charged, it will be applied automatically.', true);
    } catch (e) {
      this.status((e as Error).message, true);
    } finally {
      this.modal.querySelectorAll<HTMLButtonElement>('.shop button').forEach((b) => (b.disabled = !this.paymentsOn));
    }
  }

  /** Ask the server (which asks Bachs) a few times; sandbox payments settle in about a second. */
  private async confirm(orderId: string, tries: number) {
    let status = 'pending';
    for (let i = 0; i < tries; i++) {
      const r = await api<{ status: string; inventory: Record<string, number> }>('POST', '/shop/confirm', { orderId });
      status = r.status;
      if (status !== 'pending') { this.set({ ...this.me, inventory: r.inventory }); break; }
      await new Promise((res) => setTimeout(res, 1500));
    }
    return status;
  }
}
