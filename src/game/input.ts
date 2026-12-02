import { emptyInput, type CarInput } from './car';
import { TiltSteer } from '../tilt';

export type Action = 'start' | 'reset' | 'pause' | 'attack' | 'defend' | 'thumper' | 'heroNext' | 'heroPrev';

/** What a phone controller sends (see controller.ts). */
export interface RemoteInput { s: number; g?: number; b: number; d: number; x: number; a?: number }

export type InputSource = { type: 'local' } | { type: 'pad'; id: number };

/**
 * Collects every input device on this screen. Each local player reads from one source:
 *   local — keyboard + gamepad + on-screen touch (+ optional tilt when playing on a phone)
 *   pad   — a specific phone controller
 */
export class InputManager {
  private keys = new Set<string>();
  private touch = { left: false, right: false, drift: false, boost: false, brake: false };
  private pads = new Map<number, { inp: RemoteInput; at: number }>();
  private listeners: ((a: Action, source: InputSource) => void)[] = [];
  private padPrev: boolean[] = [];
  readonly tilt = new TiltSteer();
  useTilt = false;
  /** Phone-only play: always accelerate (like most mobile racers). */
  autoGas = false;

  constructor() {
    addEventListener('keydown', (e) => {
      if (e.repeat || (e.target as HTMLElement)?.tagName === 'INPUT') return;
      this.keys.add(e.code);
      if (e.code === 'Enter') this.fire('start');
      if (e.code === 'KeyR') this.fire('reset');
      if (e.code === 'Escape' || e.code === 'KeyP') this.fire('pause');
      if (e.code === 'KeyQ') this.fire('attack'); // hero ability: offence
      if (e.code === 'KeyE') this.fire('defend'); // hero ability: defence
      if (e.code === 'KeyT') this.fire('thumper'); // plant the thumper (at full honour)
      if (['Space', 'ArrowUp', 'ArrowDown'].includes(e.code)) e.preventDefault();
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
  }

  onAction(cb: (a: Action, source: InputSource) => void) { this.listeners.push(cb); }

  /** Rumble connected controllers (Chrome/Edge dual-rumble; Firefox pulse; elsewhere silently nothing). */
  rumble(strong: number, weak: number, ms: number) {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const c = (v: number) => Math.max(0, Math.min(1, v));
    for (const p of pads) {
      if (!p) continue;
      const g = p as Gamepad & { vibrationActuator?: { playEffect?: (t: string, o: object) => Promise<unknown> }; hapticActuators?: { pulse?: (v: number, ms: number) => void }[] };
      if (g.vibrationActuator?.playEffect) g.vibrationActuator.playEffect('dual-rumble', { duration: ms, strongMagnitude: c(strong), weakMagnitude: c(weak) }).catch(() => {});
      else g.hapticActuators?.[0]?.pulse?.(c(Math.max(strong, weak)), ms);
    }
  }

  /** Play a phone-style vibration pattern (on, off, on, …) on the controller. `power` 0..1. */
  rumblePattern(ms: number | number[], power: number) {
    const segs = Array.isArray(ms) ? ms : [ms];
    let at = 0;
    segs.forEach((d, i) => {
      if (i % 2 === 0) setTimeout(() => this.rumble(power, Math.min(1, power + 0.25), Math.max(40, d)), at);
      at += d;
    });
  }
  fire(a: Action, source: InputSource = { type: 'local' }) { for (const l of this.listeners) l(a, source); }

  setPad(id: number, inp: RemoteInput) { this.pads.set(id, { inp, at: performance.now() }); }
  dropPad(id: number) { this.pads.delete(id); }
  padActive(id: number) { const p = this.pads.get(id); return !!p && performance.now() - p.at < 1500; }

  /** Wire up the on-screen touch buttons (shown when playing directly on a phone). */
  bindTouch(root: HTMLElement) {
    const bind = (sel: string, key: keyof InputManager['touch']) => {
      const el = root.querySelector<HTMLElement>(sel);
      if (!el) return;
      const on = (e: PointerEvent) => { e.preventDefault(); this.touch[key] = true; el.classList.add('on'); el.setPointerCapture(e.pointerId); navigator.vibrate?.(8); };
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

  read(src: InputSource): CarInput {
    return src.type === 'pad' ? this.readPad(src.id) : this.readLocal();
  }

  private readPad(id: number): CarInput {
    const i = emptyInput();
    const p = this.pads.get(id);
    if (!p || performance.now() - p.at > 1500) return i; // controller went quiet: coast
    const r = p.inp;
    i.steer = Math.max(-1, Math.min(1, r.s || 0));
    i.brake = r.b ? 1 : 0;
    i.drift = !!r.d;
    i.boost = !!r.x;
    const auto = r.a === undefined ? true : !!r.a;
    i.throttle = i.brake ? 0 : auto ? 1 : (r.g ?? 0);
    return i;
  }

  private readLocal(): CarInput {
    const k = this.keys;
    const i = emptyInput();
    i.steer = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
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
      const atkNow = !!p.buttons[12]?.pressed, defNow = !!p.buttons[13]?.pressed; // d-pad up / down
      const thumpNow = !!p.buttons[14]?.pressed || !!p.buttons[15]?.pressed; // d-pad left / right
      if (startNow && !this.padPrev[9]) this.fire('start');
      if (resetNow && !this.padPrev[3]) this.fire('reset');
      if (atkNow && !this.padPrev[12]) this.fire('attack');
      if (defNow && !this.padPrev[13]) this.fire('defend');
      if (thumpNow && !this.padPrev[14]) this.fire('thumper');
      this.padPrev[9] = startNow; this.padPrev[3] = resetNow; this.padPrev[12] = atkNow; this.padPrev[13] = defNow; this.padPrev[14] = thumpNow;
      break;
    }

    // On-screen touch (+ tilt) when playing on a phone: auto-accelerate
    const t = this.touch;
    const touching = t.left || t.right || t.drift || t.boost || t.brake;
    if (this.useTilt && this.tilt.active) {
      i.steer = this.tilt.steer;
      i.throttle = 1;
    }
    if (touching) {
      if (t.left || t.right) i.steer = (t.right ? 1 : 0) - (t.left ? 1 : 0);
      i.drift ||= t.drift;
      i.boost ||= t.boost;
      i.throttle = 1;
    }
    if (this.autoGas) i.throttle = 1;
    if (t.brake) { i.brake = 1; i.throttle = 0; }
    return i;
  }
}
