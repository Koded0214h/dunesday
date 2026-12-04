import type * as THREE from 'three';

/** Graphics quality. `auto` picks a tier from the device, then adapts resolution to keep the frame rate up. */
export type Tier = 'low' | 'mid' | 'high';
export type GfxPref = 'auto' | Tier;

export interface TierSpec {
  /** Render resolution range (× CSS pixels, capped by the screen's own density). Auto mode moves within it. */
  maxRatio: number;
  minRatio: number;
  /** Phones: their screens are 2-3× dense, so 1× looks soft. Auto mode starts here and backs off if the frame rate drops. */
  touchRatio: [max: number, min: number];
  shadow: number; // shadow map size
  shadowExt: number; // metres of shadowed area around the action
  shadowRadius: number;
  /** Post-processing (bloom, grading, sun glare). Off on low: plain render with the canvas' own anti-aliasing. */
  post: false | { samples: number; bloomScale: number };
  particles: number; // fraction of sand/spice particles kept
}

export const TIERS: Record<Tier, TierSpec> = {
  low: { maxRatio: 1, minRatio: 0.6, touchRatio: [1.5, 0.8], shadow: 1024, shadowExt: 55, shadowRadius: 1, post: false, particles: 0.5 },
  mid: { maxRatio: 1.25, minRatio: 0.75, touchRatio: [2, 1], shadow: 2048, shadowExt: 75, shadowRadius: 1.5, post: { samples: 2, bloomScale: 0.25 }, particles: 0.75 },
  high: { maxRatio: 1.5, minRatio: 0.9, touchRatio: [2.25, 1.2], shadow: 4096, shadowExt: 95, shadowRadius: 2.5, post: { samples: 4, bloomScale: 0.5 }, particles: 1 },
};

const ORDER: Tier[] = ['low', 'mid', 'high'];
export const lowerTier = (t: Tier): Tier => ORDER[Math.max(0, ORDER.indexOf(t) - 1)];
export const PREFS: GfxPref[] = ['auto', 'low', 'mid', 'high'];

/** `?q=low|mid|high` wins, then the saved choice, else auto. */
export function loadPref(): GfxPref {
  const q = new URLSearchParams(location.search).get('q');
  if (q === 'low' || q === 'mid' || q === 'high') return q;
  const saved = localStorage.getItem('dunesday-gfx');
  return saved === 'low' || saved === 'mid' || saved === 'high' ? saved : 'auto';
}
export function savePref(p: GfxPref) { localStorage.setItem('dunesday-gfx', p); }

/** Best guess at what this device can handle, from its GPU, memory and cores. */
export function detectTier(renderer: THREE.WebGLRenderer): Tier {
  let gpu = '';
  try {
    const gl = renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    gpu = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || '');
  } catch { /* unknown GPU */ }
  const nav = navigator as Navigator & { deviceMemory?: number };
  const mem = nav.deviceMemory ?? 4;
  const cores = nav.hardwareConcurrency ?? 4;
  const touch = matchMedia('(pointer: coarse)').matches;
  if (/swiftshader|llvmpipe|software|basic render/i.test(gpu)) return 'low';
  if (touch) {
    // recent iPhones/iPads and flagship Android GPUs can take the bloom pass
    const strong = /apple gpu|adreno \(tm\) (7[3-9]\d|[89]\d\d)|mali-g(7[1-9]|[89]\d)|immortalis|xclipse/i.test(gpu);
    return strong && mem >= 6 && cores >= 6 ? 'mid' : 'low';
  }
  if (/nvidia|geforce|rtx|quadro|radeon (rx|pro)|apple m\d|apple gpu/i.test(gpu)) return 'high';
  if (/intel|uhd|iris|radeon\(tm\) graphics|vega/i.test(gpu)) return cores >= 8 ? 'mid' : 'low';
  return mem >= 8 ? 'high' : 'mid';
}
