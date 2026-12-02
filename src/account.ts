/**
 * Accounts (lobby): sign in so your name follows you. Talks to server/api.ts.
 * Power-ups are the heroes' own abilities, charged during each race, so nothing is stored here.
 */
import { escapeHtml } from './game/hud';

export interface Me { user: { id: number; username: string } | null }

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
  me: Me = { user: null };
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
      this.set(await api<Me>('GET', '/me'));
    } catch { /* offline: play without an account */ }
  }

  private set(me: Me) {
    this.me = me;
    this.renderChip();
    this.onChange(me);
  }

  private renderChip() {
    const u = this.me.user;
    this.chip.innerHTML = u
      ? `<span class="who">◆ ${escapeHtml(u.username)}</span>
         <button class="ghost small" data-a="out">SIGN OUT</button>`
      : `<button class="ghost small" data-a="in">SIGN IN</button>`;
    this.chip.querySelectorAll<HTMLElement>('button').forEach((b) => b.addEventListener('click', () => {
      if (b.dataset.a === 'in') this.openAuth('login');
      else void this.signOut();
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
        this.close();
      } catch (err) {
        form.querySelector('.err')!.textContent = (err as Error).message;
        btn.disabled = false;
      }
    });
  }

  private async signOut() {
    try { await api('POST', '/auth/logout', {}); } catch { /* ignore */ }
    this.set({ user: null });
    this.toast('Signed out', 'info');
  }
}
