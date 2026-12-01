/**
 * Steering-wheel tilt from the accelerometer: the angle of gravity in the screen plane,
 * relative to a calibrated centre. Rotating the phone clockwise steers right.
 * Shared by the phone controller and phone-only play.
 */
export class TiltSteer {
  steer = 0; // -1..1
  angle = 0;
  invert = localStorage.getItem('dunesday-invert') === '1';
  maxDeg = 32;
  private zero: number | null = null;
  private lastEvent = 0;
  private listening = false;

  get active() { return performance.now() - this.lastEvent < 1500; }

  /** Must be called from a tap (iOS asks for permission). Resolves false if denied/unavailable. */
  async enable(): Promise<boolean> {
    const DME = (globalThis as any).DeviceMotionEvent as { requestPermission?: () => Promise<string> } | undefined;
    if (!DME) return false;
    if (typeof DME.requestPermission === 'function') {
      try {
        if ((await DME.requestPermission()) !== 'granted') return false;
      } catch { return false; }
    }
    if (!this.listening) {
      addEventListener('devicemotion', this.onMotion);
      this.listening = true;
    }
    // give the sensor a moment to report
    await new Promise((r) => setTimeout(r, 700));
    return this.active;
  }

  center() { this.zero = this.angle; }
  setInvert(v: boolean) { this.invert = v; localStorage.setItem('dunesday-invert', v ? '1' : '0'); }

  private onMotion = (e: DeviceMotionEvent) => {
    const g = e.accelerationIncludingGravity;
    if (!g || g.x === null || g.y === null) return;
    this.lastEvent = performance.now();
    const a = Math.atan2(g.x, g.y!);
    this.angle = this.zero === null ? a : this.angle + wrap(a - this.angle) * 0.5; // light smoothing
    if (this.zero === null) this.zero = this.angle;
    let s = -wrap(this.angle - this.zero) / ((this.maxDeg * Math.PI) / 180);
    if (this.invert) s = -s;
    if (Math.abs(s) < 0.04) s = 0;
    this.steer = Math.max(-1, Math.min(1, s));
  };
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
