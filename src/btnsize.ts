/**
 * Touch button sizes, chosen by the player and remembered on the device. Shared by the phone
 * controller and the game's own touch controls (same site, same storage).
 *  - all: every button (the thumb wheel and the steering pads), 70-140 %
 *  - big: the big BOOST / NOS button on top of that, 75-130 %
 */
export const BTN_LIMITS = { all: [0.7, 1.4], big: [0.75, 1.3] } as const;
const KEY = 'dunesday-buttons';

export interface BtnSize { all: number; big: number }

const clamp = (v: number, [a, b]: readonly [number, number]) => Math.max(a, Math.min(b, Number.isFinite(v) ? v : 1));

export function loadBtnSize(): BtnSize {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || '{}');
    return { all: clamp(s.all ?? 1, BTN_LIMITS.all), big: clamp(s.big ?? 1, BTN_LIMITS.big) };
  } catch {
    return { all: 1, big: 1 };
  }
}

export function saveBtnSize(s: BtnSize) {
  try { localStorage.setItem(KEY, JSON.stringify({ all: clamp(s.all, BTN_LIMITS.all), big: clamp(s.big, BTN_LIMITS.big) })); } catch { /* private mode */ }
}

/** The size panel's markup (two sliders, reset, done). Same on the controller and in the game. */
export function sizePanelHtml() {
  const pct = (v: number) => Math.round(v * 100);
  return `
    <b class="sz-title">BUTTON SIZE</b>
    <label><span>ALL BUTTONS</span><input type="range" class="sz-all" min="${pct(BTN_LIMITS.all[0])}" max="${pct(BTN_LIMITS.all[1])}" step="5" /><em class="sz-all-v"></em></label>
    <label><span>BIG BUTTON</span><input type="range" class="sz-big" min="${pct(BTN_LIMITS.big[0])}" max="${pct(BTN_LIMITS.big[1])}" step="5" /><em class="sz-big-v"></em></label>
    <div class="sz-row"><button class="sz-reset">RESET</button><button class="sz-done">DONE</button></div>`;
}

/** Wire a size panel: live updates while you drag, saved as you go. */
export function bindSizePanel(root: HTMLElement, get: () => BtnSize, apply: (s: BtnSize) => void, done: () => void) {
  const all = root.querySelector<HTMLInputElement>('.sz-all')!, big = root.querySelector<HTMLInputElement>('.sz-big')!;
  const show = () => {
    const s = get();
    all.value = String(Math.round(s.all * 100));
    big.value = String(Math.round(s.big * 100));
    root.querySelector('.sz-all-v')!.textContent = `${all.value}%`;
    root.querySelector('.sz-big-v')!.textContent = `${big.value}%`;
  };
  const change = () => {
    const s = { all: Number(all.value) / 100, big: Number(big.value) / 100 };
    saveBtnSize(s);
    apply(s);
    show();
  };
  all.addEventListener('input', change);
  big.addEventListener('input', change);
  root.querySelector('.sz-reset')!.addEventListener('click', () => { saveBtnSize({ all: 1, big: 1 }); apply({ all: 1, big: 1 }); show(); });
  root.querySelector('.sz-done')!.addEventListener('click', done);
  return show;
}
