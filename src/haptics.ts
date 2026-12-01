/**
 * Phone haptics.
 * - Android (and anything with the Vibration API): navigator.vibrate, with buzzes stretched so they can be felt —
 *   many phones barely register anything under ~50 ms.
 * - iPhone / iPad: Safari has no Vibration API. iOS 18+ plays its system haptic tick when a `<input type="checkbox" switch>`
 *   is toggled, so each pulse becomes one tick (best effort: older iOS simply stays silent).
 */
const canVibrate = typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';
const isIOS = typeof navigator !== 'undefined'
  && (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

let iosSwitch: HTMLLabelElement | null = null;
function iosTick() {
  if (!iosSwitch) {
    iosSwitch = document.createElement('label');
    iosSwitch.setAttribute('aria-hidden', 'true');
    iosSwitch.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;pointer-events:none';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('switch', '');
    input.tabIndex = -1;
    iosSwitch.appendChild(input);
    document.body.appendChild(iosSwitch);
  }
  iosSwitch.click();
}

/** Buzz with a phone-style pattern (on, off, on, …); `power` 0..1 lengthens the buzz on Android. */
export function buzz(ms: number | number[], power = 0.5) {
  const segs = Array.isArray(ms) ? ms : [ms];
  if (canVibrate) {
    const k = 0.7 + power * 0.8;
    const out = segs.map((d, i) => (i % 2 === 0 ? Math.round(Math.max(55, d * k)) : d));
    try { navigator.vibrate(out); } catch { /* blocked until the first tap */ }
    return;
  }
  if (!isIOS) return;
  // one tick per pulse; long or strong pulses get a second tick
  let at = 0;
  segs.forEach((d, i) => {
    if (i % 2 === 0) {
      setTimeout(iosTick, at);
      if (d >= 150 || power >= 0.8) setTimeout(iosTick, at + Math.min(d, 120));
    }
    at += d;
  });
}

export const hapticsSupport = canVibrate ? 'vibrate' : isIOS ? 'ios-switch' : 'none';
