/**
 * Installable app + full screen, shared by the game screen and the phone controller.
 *
 * - Android / desktop Chrome & Edge: the browser's own install prompt, kept for our INSTALL button.
 * - iPhone / iPad: no install prompt and no fullscreen API in Safari; Add to Home Screen gives a
 *   full-screen app, so the button explains how.
 * - Installing (and the service worker) needs a trusted HTTPS address. The dev server's self-signed
 *   certificate isn't one: `npm run tunnel` gives a trusted https://….trycloudflare.com link instead.
 */
interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export const isIOS = /iP(hone|od|ad)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isStandalone = () =>
  matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

let deferred: InstallPrompt | null = null;
/** The service worker was refused (an untrusted certificate, most likely): installing won't work from this address. */
export let untrusted = false;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((f) => f());

addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e as InstallPrompt; changed(); });
addEventListener('appinstalled', () => { deferred = null; changed(); });

export function onInstallChange(f: () => void) { listeners.add(f); }
/** Worth showing an INSTALL button: not already running as the installed app. */
export const installOffered = () => !isStandalone();

export function registerSW() {
  if (!('serviceWorker' in navigator)) { untrusted = location.protocol !== 'https:' && location.hostname !== 'localhost'; return; }
  const go = () => navigator.serviceWorker.register('/sw.js').then(() => { untrusted = false; changed(); }).catch(() => { untrusted = true; changed(); });
  if (document.readyState === 'complete') go(); else addEventListener('load', go, { once: true });
}

export type InstallResult = 'installed' | 'dismissed' | 'ios' | 'untrusted' | 'menu';
/** Ask to install. Anything other than the browser's prompt comes back as a reason to explain. */
export async function install(): Promise<InstallResult> {
  if (deferred) {
    const d = deferred;
    try {
      await d.prompt();
    } catch {
      return 'menu'; // not allowed right now (no real tap): keep the prompt for the next press
    }
    deferred = null;
    const r = await d.userChoice;
    changed();
    return r.outcome === 'accepted' ? 'installed' : 'dismissed';
  }
  if (isIOS) return 'ios';
  if (untrusted) return 'untrusted';
  return 'menu'; // the browser can still do it from its own menu (Firefox, Samsung Internet, or after a dismissal)
}

export const installHelp: Record<Exclude<InstallResult, 'installed' | 'dismissed'>, string> = {
  ios: 'On iPhone: tap Share (the square with the arrow) → Add to Home Screen, then open Dunesday from your home screen for full screen.',
  untrusted: "Installing needs a trusted https address, and this one uses the dev server's own certificate. On the computer run: npm run tunnel, then open the trycloudflare.com link it prints.",
  menu: "Use your browser's menu: Install app / Add to Home screen.",
};

export const canFullscreen = () => !!document.documentElement.requestFullscreen && !isStandalone();
export const isFullscreen = () => !!document.fullscreenElement || isStandalone();

/** Go full screen (and landscape on phones). Needs a tap or key press to be allowed. */
export async function enterFullscreen(landscape = true) {
  try {
    if (document.documentElement.requestFullscreen && !document.fullscreenElement && !isStandalone()) {
      await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    }
  } catch { /* refused */ }
  if (landscape) {
    try { await (screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> }).lock?.('landscape'); } catch { /* unsupported */ }
  }
}

export async function toggleFullscreen() {
  if (document.fullscreenElement) { try { await document.exitFullscreen(); } catch { /* ignore */ } }
  else await enterFullscreen(matchMedia('(pointer: coarse)').matches);
}
