/**
 * Accounts + power-up stock (lobby). Talks to server/api.ts.
 * Power-ups are free to claim (up to a cap) and kept on the account; a race spends them.
 */
import { escapeHtml } from './game/hud';

export interface Me { user: { id: number; username: string } | null; inventory: Record<string, number> }
export interface ShopItem { id: string; name: string; blurb: string }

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

export class Account {
  me: Me = { user: null, inventory: {} };
  items: ShopItem[] = [];
  private max = 9;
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
    void this.refresh();
  }

  async refresh() {
    try {
      const [me, shop] = await Promise.all([api<Me>('GET', '/me'), api<{ items: ShopItem[]; max: number }>('GET', '/shop')]);
      this.items = shop.items;
      this.max = shop.max;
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

  // ---- power-up stock ----------------------------------------------------------------------------
  openShop() {
    if (!this.me.user) { this.openAuth('login', 'Sign in to collect power-ups — they stay on your account.'); return; }
    const inv = this.me.inventory;
    this.open(`
      <h3>POWER-UPS</h3>
      <p class="note">Free. Claim up to ${this.max} of each; in a race, tap one (or press 1–5) to use it — once per race each.</p>
      <ul class="shop">${this.items.map((it, k) => `
        <li><div><b><kbd>${k + 1}</kbd> ${escapeHtml(it.name)}</b><span>${escapeHtml(it.blurb)}</span></div>
          <em class="own">${inv[it.id] ? `×${inv[it.id]}` : ''}</em>
          <button data-id="${it.id}" ${(inv[it.id] ?? 0) >= this.max ? 'disabled' : ''}>${(inv[it.id] ?? 0) >= this.max ? 'FULL' : 'CLAIM'}</button></li>`).join('')}
      </ul>
      <p class="status"></p>`);
    this.modal.querySelectorAll<HTMLButtonElement>('.shop button').forEach((b) => b.addEventListener('click', () => void this.claim(b.dataset.id!)));
  }

  private status(text: string, bad = false) {
    const s = this.modal.querySelector<HTMLElement>('.status');
    if (s) { s.textContent = text; s.classList.toggle('bad', bad); }
  }

  private async claim(item: string) {
    try {
      const r = await api<{ inventory: Record<string, number> }>('POST', '/shop/claim', { item });
      this.set({ ...this.me, inventory: r.inventory });
      this.openShop();
      this.status(`${this.items.find((i) => i.id === item)?.name ?? item} ×${r.inventory[item]}`);
    } catch (e) {
      this.status((e as Error).message, true);
    }
  }

  /** Spend one charge (called by the race). Resolves true if the server agreed. */
  async use(item: string): Promise<boolean> {
    if (!this.me.user || !(this.me.inventory[item] > 0)) return false;
    try {
      const r = await api<{ inventory: Record<string, number> }>('POST', '/inventory/use', { item });
      this.set({ ...this.me, inventory: r.inventory });
      return true;
    } catch {
      return false;
    }
  }
}
