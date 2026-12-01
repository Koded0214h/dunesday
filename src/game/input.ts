import { emptyInput, type CarInput } from './car';

export type Action = 'start' | 'reset' | 'pause';

/** What a phone controller sends (see controller.ts). */
export interface RemoteInput { s: number; b: number; d: number; x: number; g?: number }

/**
 * Merges every input source into one CarInput for the player.
 * Auto-accelerate is on for touch & phone controllers (like most mobile kart racers).
 */
export class InputManager {
  private keys = new Set<string>();
  private touch = { left: false, right: false, drift: false, boost: false, brake: false };
  remote: RemoteInput | null = null;
  remoteAt = 0;
  private listeners: ((a: Action) => void)[] = [];
  private padPrev: boolean[] = [];

  constructor() {
    addEventListener('keydown', (e) => {
      if (e.repeat) return;
      this.keys.add(e.code);
      if (e.code === 'Enter') this.fire('start');
      if (e.code === 'KeyR') this.fire('reset');
      if (e.code === 'Escape' || e.code === 'KeyP') this.fire('pause');
      if (['Space', 'ArrowUp', 'ArrowDown'].includes(e.code)) e.preventDefault();
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
  }

  onAction(cb: (a: Action) => void) { this.listeners.push(cb); }
  fire(a: Action) { for (const l of this.listeners) l(a); }

  setRemote(r: RemoteInput) { this.remote = r; this.remoteAt = performance.now(); }
  get remoteActive() { return this.remote !== null && performance.now() - this.remoteAt < 1500; }

  /** Wire up the on-screen touch buttons (only shown on touch devices without a phone controller). */
  bindTouch(root: HTMLElement) {
    const bind = (sel: string, key: keyof InputManager['touch']) => {
      const el = root.querySelector<HTMLElement>(sel);
      if (!el) return;
      const on = (e: PointerEvent) => { e.preventDefault(); this.touch[key] = true; el.classList.add('on'); el.setPointerCapture(e.pointerId); };
      const off = () => { this.touch[key] = false; el.classList.remove('on'); };
      el.addEventListener('pointerdown', on);
      el.addEventListener('pointerup', off);
      el.addEventListener('pointercancel', off);
      el.addEventListener('lostpointercapture', off);
    };
    bind('[data-t=left]', 'left');
    bind('[data-t=right]', 'right');
    bind('[data-t=drift]', 'drift');
    bind('[data-t=boost]', 'boost');
    bind('[data-t=brake]', 'brake');
  }

  read(): CarInput & { auto: boolean } {
    const k = this.keys;
    const i = emptyInput() as CarInput & { auto: boolean };
    i.auto = false;
    const kbSteer = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    i.steer = kbSteer;
    i.throttle = k.has('KeyW') || k.has('ArrowUp') ? 1 : 0;
    i.brake = k.has('KeyS') || k.has('ArrowDown') ? 1 : 0;
    i.drift = k.has('Space');
    i.boost = k.has('ShiftLeft') || k.has('ShiftRight');

    // Gamepad (standard mapping)
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const p of pads) {
      if (!p) continue;
      const ax = p.axes[0] ?? 0;
      if (Math.abs(ax) > 0.12) i.steer = ax;
      const rt = p.buttons[7]?.value ?? 0, lt = p.buttons[6]?.value ?? 0;
      if (rt > 0.05 || p.buttons[0]?.pressed) i.throttle = Math.max(i.throttle, p.buttons[0]?.pressed ? 1 : rt);
      if (lt > 0.05) i.brake = Math.max(i.brake, lt);
      if (p.buttons[5]?.pressed || p.buttons[1]?.pressed) i.drift = true;
      if (p.buttons[2]?.pressed || p.buttons[4]?.pressed) i.boost = true;
      const startNow = !!p.buttons[9]?.pressed, resetNow = !!p.buttons[3]?.pressed;
      if (startNow && !this.padPrev[9]) this.fire('start');
      if (resetNow && !this.padPrev[3]) this.fire('reset');
      this.padPrev[9] = startNow; this.padPrev[3] = resetNow;
      break;
    }

    // On-screen touch
    const t = this.touch;
    if (t.left || t.right || t.drift || t.boost || t.brake) {
      i.steer = (t.right ? 1 : 0) - (t.left ? 1 : 0);
      i.drift ||= t.drift;
      i.boost ||= t.boost;
      if (t.brake) i.brake = 1;
      i.auto = true;
    }

    // Phone controller
    if (this.remoteActive && this.remote) {
      const r = this.remote;
      i.steer = Math.max(-1, Math.min(1, r.s));
      i.brake = Math.max(i.brake, r.b);
      i.drift ||= !!r.d;
      i.boost ||= !!r.x;
      i.auto = true;
    }
    if (i.auto && i.brake === 0) i.throttle = 1;
    return i;
  }
}
