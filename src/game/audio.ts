type Vowel = 'aah' | 'ooh';
/** Formants [Hz, Q, gain] for a sung vowel. */
const VOWELS: Record<Vowel, [number, number, number][]> = {
  aah: [[850, 6, 1], [1220, 8, 0.6], [2810, 10, 0.32]],
  ooh: [[350, 6, 1], [720, 8, 0.4], [2500, 10, 0.12]],
};

/** Synthesised audio (engine drone, worm rumble, wind, blips) plus a few recorded clips. */
/** Overall volume. */
const MASTER = 0.75;

/** The music file is mastered loud; this sits it above the engine at default settings. */
const MUSIC_GAIN = 1.3;

/**
 * Race music: four tracks by MintoDog from "For Racing Game" on OpenGameArt (CC0, free to use, no credit needed),
 * loudness-matched. Every race starts a random one, never the one that just played, and all four come round
 * before any repeats. Streamed (not decoded into memory), so phones don't hold minutes of audio.
 */
const TRACKS = ['sunny-city', 'joyful-jungle', 'hot-roadway', 'pure-raceway'].map((n) => `/sfx/music/${n}.m4a`);
const BAG_KEY = 'dunesday-music-bag';
function nextTrack(): string {
  let bag: number[] = [], last = -1;
  try {
    const s = JSON.parse(localStorage.getItem(BAG_KEY) ?? '{}') as { bag?: unknown; last?: unknown };
    if (Array.isArray(s.bag) && s.bag.every((i) => Number.isInteger(i) && i >= 0 && i < TRACKS.length)) bag = s.bag as number[];
    if (typeof s.last === 'number') last = s.last;
  } catch { /* private mode: just shuffle */ }
  if (!bag.length) {
    bag = TRACKS.map((_, i) => i);
    for (let i = bag.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [bag[i], bag[j]] = [bag[j], bag[i]]; }
    if (bag[0] === last) [bag[0], bag[bag.length - 1]] = [bag[bag.length - 1], bag[0]]; // never the same one twice running
  }
  const i = bag.shift()!;
  try { localStorage.setItem(BAG_KEY, JSON.stringify({ bag, last: i })); } catch { /* fine */ }
  return TRACKS[i];
}

/** The player's mix (0..1 each), saved on this device. */
export interface AudioMix { master: number; music: number; engine: number; effects: number }
const MIX_KEY = 'dunesday-audio-v2'; // v2: music louder, engine quieter by default
const DEFAULT_MIX: AudioMix = { master: 1, music: 0.9, engine: 0.6, effects: 0.85 };
function loadMix(): AudioMix {
  try {
    const m = JSON.parse(localStorage.getItem(MIX_KEY) ?? '{}') as Partial<AudioMix>;
    const out = { ...DEFAULT_MIX };
    for (const k of Object.keys(out) as (keyof AudioMix)[]) if (typeof m[k] === 'number' && m[k]! >= 0 && m[k]! <= 1) out[k] = m[k]!;
    return out;
  } catch { return { ...DEFAULT_MIX }; }
}

export class Sfx {
  ctx: AudioContext | null = null;
  /** Everything ends here: master volume (and mute). */
  private out!: GainNode;
  /** Effects bus (hits, powers, worm, blips, clips). Named `master` from before the mixer. */
  private master!: GainNode;
  /** Car engine, wind and ground rumble. */
  private engineBus!: GainNode;
  private musicBus!: GainNode;
  /** The track playing (streamed) and its own fader, for the change between races. */
  private musicEl: HTMLAudioElement | null = null;
  private musicFade!: GainNode;
  private musicSwap = 0;
  private musicWanted = true;
  mix: AudioMix = loadMix();
  private engOsc!: OscillatorNode;
  private engOsc2!: OscillatorNode;
  private engGain!: GainNode;
  private engFilter!: BiquadFilterNode;
  private rumbleGain!: GainNode;
  private windGain!: GainNode;
  private windFilter!: BiquadFilterNode;
  muted = false;

  unlock() {
    if (this.ctx) {
      void this.ctx.resume();
      // the first try may have come before any tap (a phone pressing a button): start the track now
      if (this.musicEl?.paused && this.musicWanted) void this.musicEl.play().catch(() => {});
      return;
    }
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.out = ctx.createGain();
    this.out.connect(ctx.destination);
    this.master = ctx.createGain();
    this.master.connect(this.out);
    this.engineBus = ctx.createGain();
    this.engineBus.connect(this.out);
    this.musicBus = ctx.createGain();
    this.musicBus.connect(this.out);
    this.applyMix();
    this.startMusic();
    void this.load('knockout', '/sfx/knockout.m4a');
    void this.loadRideTrack(); // optional: your own track replaces the synthesised one

    // Engine: two detuned saws through a low-pass
    this.engFilter = ctx.createBiquadFilter();
    this.engFilter.type = 'lowpass';
    this.engFilter.frequency.value = 600;
    this.engGain = ctx.createGain();
    this.engGain.gain.value = 0;
    this.engOsc = ctx.createOscillator();
    this.engOsc.type = 'sawtooth';
    this.engOsc2 = ctx.createOscillator();
    this.engOsc2.type = 'square';
    this.engOsc2.detune.value = 702; // a fifth up: gives laptop/phone speakers something they can actually play
    this.engOsc.connect(this.engFilter);
    this.engOsc2.connect(this.engFilter);
    this.engFilter.connect(this.engGain).connect(this.engineBus);
    this.engOsc.start();
    this.engOsc2.start();

    const noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = noise.getChannelData(0);
    let last = 0;
    for (let i = 0; i < d.length; i++) { last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02; d[i] = last * 3.5; }

    // Worm rumble: brown noise, very low
    const rumble = ctx.createBufferSource();
    rumble.buffer = noise; rumble.loop = true;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 90;
    this.rumbleGain = ctx.createGain(); this.rumbleGain.gain.value = 0;
    rumble.connect(lp).connect(this.rumbleGain).connect(this.engineBus);
    rumble.start();

    // Wind
    const wind = ctx.createBufferSource();
    wind.buffer = noise; wind.loop = true; wind.playbackRate.value = 1.7;
    this.windFilter = ctx.createBiquadFilter(); this.windFilter.type = 'bandpass'; this.windFilter.frequency.value = 800; this.windFilter.Q.value = 0.6;
    this.windGain = ctx.createGain(); this.windGain.gain.value = 0.05;
    wind.connect(this.windFilter).connect(this.windGain).connect(this.engineBus);
    wind.start();
  }

  setMuted(m: boolean) { this.muted = m; this.applyMix(); }

  /** Change one channel (0..1); saved for next time. */
  setMix(k: keyof AudioMix, v: number) {
    this.mix[k] = Math.max(0, Math.min(1, v));
    try { localStorage.setItem(MIX_KEY, JSON.stringify(this.mix)); } catch { /* private mode */ }
    if (k === 'master' && v > 0 && this.muted) this.muted = false; // dragging the master up un-mutes
    this.applyMix();
  }

  private applyMix() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    // perceptual curve: the slider's middle sounds like half as loud
    const c = (v: number) => v * v;
    this.out.gain.setTargetAtTime(this.muted ? 0 : MASTER * c(this.mix.master), t, 0.03);
    this.master.gain.setTargetAtTime(c(this.mix.effects), t, 0.03);
    this.engineBus.gain.setTargetAtTime(c(this.mix.engine), t, 0.03);
    this.musicBus.gain.setTargetAtTime(MUSIC_GAIN * c(this.mix.music), t, 0.03);
  }

  /** Background music: loops under everything, rides included. Started from a tap, so later changes may autoplay. */
  private startMusic() {
    if (!this.ctx || this.musicEl || !this.musicWanted) return;
    const el = new Audio();
    el.loop = true;
    el.preload = 'auto';
    this.musicFade = this.ctx.createGain();
    try { this.ctx.createMediaElementSource(el).connect(this.musicFade).connect(this.musicBus); } catch { return; }
    el.src = nextTrack();
    void el.play().catch(() => { /* no tap yet: unlock() tries again */ });
    this.musicEl = el;
  }

  /** A race is starting: fade out, and a different track comes in. */
  nextMusic() {
    const el = this.musicEl, ctx = this.ctx;
    if (!el || !ctx) return;
    const g = this.musicFade.gain;
    const t = ctx.currentTime;
    g.cancelScheduledValues(t);
    g.setValueAtTime(g.value, t);
    g.linearRampToValueAtTime(0, t + 0.6);
    clearTimeout(this.musicSwap);
    this.musicSwap = window.setTimeout(() => {
      el.src = nextTrack();
      if (this.musicWanted) void el.play().catch(() => {});
      const t2 = ctx.currentTime;
      g.cancelScheduledValues(t2);
      g.setValueAtTime(0, t2);
      g.linearRampToValueAtTime(1, t2 + 1);
    }, 650);
  }


  /** @param vol  0..1, e.g. quieter for the lobby's attract race */
  engine(speed: number, boosting: boolean, on: boolean, vol = 1) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const f = 85 + speed * 3.4 + (boosting ? 45 : 0);
    this.engOsc.frequency.setTargetAtTime(f, t, 0.05);
    this.engOsc2.frequency.setTargetAtTime(f, t, 0.05);
    this.engFilter.frequency.setTargetAtTime(750 + speed * 40 + (boosting ? 1100 : 0), t, 0.08);
    this.engGain.gain.setTargetAtTime(on ? (0.13 + Math.min(speed, 50) * 0.0024) * vol : 0, t, 0.1);
    this.windGain.gain.setTargetAtTime(0.03 + speed * 0.0025, t, 0.2);
    this.windFilter.frequency.setTargetAtTime(500 + speed * 25, t, 0.2);
  }

  rumble(level: number) {
    if (!this.ctx) return;
    this.rumbleGain.gain.setTargetAtTime(Math.min(1.4, level * 1.4), this.ctx.currentTime, 0.15);
  }

  private blip(freq: number, dur: number, type: OscillatorType = 'sine', vol = 0.15, slide = 0) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, freq + slide), t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur);
  }

  private clips = new Map<string, AudioBuffer>();
  private clipSrc = new Map<string, AudioBufferSourceNode>();
  private async load(name: string, url: string) {
    try {
      const r = await fetch(url);
      if (!r.ok || (r.headers.get('content-type') ?? '').includes('text/html')) return false; // the dev server answers a missing file with the page
      this.clips.set(name, await this.ctx!.decodeAudioData(await r.arrayBuffer()));
      return true;
    } catch { return false; /* missing or undecodable: stay silent */ }
  }

  /** Where the worm-ride track starts (seconds) and how loud it plays. From public/sfx/worm-ride.json. */
  private rideCfg = { start: 0, volume: 1 };
  private async loadRideTrack() {
    for (const ext of ['mp3', 'm4a', 'ogg', 'wav']) if (await this.load('wormride', `/sfx/worm-ride.${ext}`)) break;
    try {
      const r = await fetch('/sfx/worm-ride.json');
      if (r.ok && (r.headers.get('content-type') ?? '').includes('json')) {
        const c = await r.json() as { start?: unknown; volume?: unknown };
        if (typeof c.start === 'number' && c.start >= 0) this.rideCfg.start = c.start;
        if (typeof c.volume === 'number' && c.volume > 0) this.rideCfg.volume = Math.min(3, c.volume);
      }
    } catch { /* no settings: play from the top */ }
  }
  /** Play a recorded clip. A clip already playing restarts instead of stacking. */
  clip(name: string, vol = 1) {
    const b = this.clips.get(name);
    if (!this.ctx || this.muted || !b) return;
    try { this.clipSrc.get(name)?.stop(); } catch { /* already ended */ }
    const src = this.ctx.createBufferSource();
    src.buffer = b;
    const g = this.ctx.createGain();
    g.gain.value = vol * 1.4;
    src.connect(g).connect(this.master);
    src.start();
    this.clipSrc.set(name, src);
  }

  spice() { this.blip(880, 0.12, 'triangle', 0.08, 500); }
  water() { this.blip(520, 0.25, 'sine', 0.12, -200); }
  boost() { this.blip(180, 0.4, 'sawtooth', 0.06, 300); }
  hit() { this.blip(120, 0.5, 'square', 0.18, -90); }
  roar() { this.blip(70, 1.6, 'sawtooth', 0.22, -40); this.blip(46, 1.8, 'square', 0.18, -20); }
  count(final: boolean) { this.blip(final ? 880 : 440, final ? 0.5 : 0.18, 'square', 0.1); }
  lap() { this.blip(660, 0.15, 'triangle', 0.1); setTimeout(() => this.blip(990, 0.25, 'triangle', 0.1), 120); }
  safe() { this.blip(330, 0.3, 'sine', 0.1, 330); }

  // ---- hero abilities ---------------------------------------------------------------------
  /** Filtered noise burst: whooshes, blasts, crackles. */
  private noise(dur: number, freq: number, q: number, vol: number, sweep = 0) {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const buf = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * dur), ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = q;
    f.frequency.setValueAtTime(freq, t);
    if (sweep) f.frequency.exponentialRampToValueAtTime(Math.max(40, freq + sweep), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t);
  }
  /** A thumper striking the sand: a deep, dry thud. */
  /** Rock shattering under a ridden worm: a deep crack, then grit. */
  smash(vol = 1) {
    if (!this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    if (now - this.lastSmash < 0.06) return; // a whole slalom row at once is one crash, not a buzz
    this.lastSmash = now;
    this.drum(this.master, now, 0.55 * vol, 'low', []);
    this.noise(0.35, 900, 0.8, 0.22 * vol, -600);
    this.noise(0.6, 2600, 1.4, 0.08 * vol, -1800);
  }
  private lastSmash = 0;
  thump() {
    if (!this.ctx || this.muted) return;
    this.drum(this.master, this.ctx.currentTime, 0.7, 'low', []);
  }
  whoosh() { this.noise(0.5, 600, 1.2, 0.5, 2400); }
  // ---- the Shattered World --------------------------------------------------------------------
  /** The leviathan's cry: a metallic shriek sliding down over a huge, grinding roar. */
  leviathan(vol = 1) {
    if (!this.ctx || this.muted || vol <= 0) return;
    const v = Math.min(1, vol);
    this.blip(1400, 1.1, 'sawtooth', 0.05 * v, -900);
    this.blip(1460, 1.0, 'square', 0.03 * v, -1000);
    this.blip(62, 1.8, 'sawtooth', 0.22 * v, -24);
    this.blip(41, 2.0, 'square', 0.16 * v, -12);
    this.noise(1.4, 700, 0.9, 0.3 * v, -500);
  }
  /** The beacon's pulse: a bright, rising ping with a little shimmer. */
  beacon() { this.blip(660, 0.22, 'sine', 0.12, 660); this.blip(1320, 0.14, 'triangle', 0.04, 600); }
  /** A sorcerer's portal: a crackling rush of sparks. */
  portal() { this.noise(0.7, 1800, 1.4, 0.45, -1300); this.noise(0.4, 5200, 3, 0.18, -3000); this.blip(330, 0.5, 'sine', 0.08, 330); }
  /** A piece of the moon on its way down. */
  meteorWarn() { this.blip(1800, 1.1, 'sine', 0.05, -1500); }
  /** ...and landing. */
  impact(vol = 1) {
    if (!this.ctx || this.muted || vol <= 0) return;
    const v = Math.min(1, vol);
    this.noise(1.1, 200, 0.6, 0.9 * v, -150);
    this.blip(48, 0.9, 'sine', 0.35 * v, -20);
    this.noise(0.5, 2400, 1.2, 0.15 * v, -2000);
  }
  missile() { this.noise(0.9, 900, 0.8, 0.35, -500); this.blip(220, 0.6, 'sawtooth', 0.05, 400); }
  boom() { this.noise(0.8, 160, 0.7, 0.9, -110); this.blip(60, 0.7, 'sine', 0.3, -30); }
  zap() { this.noise(0.35, 3200, 2, 0.4, -2000); this.blip(1200, 0.18, 'square', 0.06, -900); }
  shieldUp() { this.blip(440, 0.5, 'sine', 0.1, 440); this.blip(660, 0.6, 'triangle', 0.06, 660); }
  blink() { this.blip(1500, 0.25, 'sine', 0.1, -1300); this.noise(0.25, 2400, 3, 0.2, 2000); }

  // ---- the worm ride ------------------------------------------------------------------------
  private impulse(sec: number, decay: number) {
    const ctx = this.ctx!;
    const len = Math.floor(ctx.sampleRate * sec);
    const b = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = b.getChannelData(ch);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** decay;
    }
    return b;
  }

  /**
   * Music while riding a sandworm.
   * Your own track wins: drop it at public/sfx/worm-ride.mp3 (or .m4a/.ogg/.wav), and put
   * {"start": 95} in public/sfx/worm-ride.json to jump straight to the part you want.
   * Otherwise an original desert-epic piece is synthesised: a brass hit, war drums, a choir
   * moving i–VI–VII–i, and a solo voice that climbs and soars over the climax.
   * Returns a stop function (fades out).
   */
  wormRide(dur: number, heroic = false): () => void {
    const ctx = this.ctx;
    if (!ctx || this.muted) return () => {};
    const t0 = ctx.currentTime + 0.05, end = t0 + dur + 1;
    const srcs: AudioScheduledSourceNode[] = [];
    const bus = ctx.createGain();
    // the Shattered World's leviathan ride gets the synthesised piece in a heroic major key, never the desert clip
    const custom = heroic ? undefined : this.clips.get('wormride');
    if (custom) {
      // play it as-is: no reverb, a short fade in so it lands on the moment
      const { start, volume } = this.rideCfg;
      const s = ctx.createBufferSource();
      s.buffer = custom;
      const from = start < custom.duration - 1 ? start : 0;
      if (custom.duration - from < dur + 1) { s.loop = true; s.loopStart = from; s.loopEnd = custom.duration; }
      bus.gain.setValueAtTime(0.0001, t0);
      bus.gain.exponentialRampToValueAtTime(volume, t0 + 0.35);
      s.connect(bus).connect(this.master);
      s.start(t0, from);
      srcs.push(s);
    } else {
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14; comp.ratio.value = 4; comp.attack.value = 0.01; comp.release.value = 0.25;
      bus.gain.setValueAtTime(0.0001, t0);
      bus.gain.exponentialRampToValueAtTime(0.85, t0 + 0.15);
      bus.connect(comp).connect(this.master);
      const rev = ctx.createConvolver();
      rev.buffer = this.impulse(4.2, 2.0);
      const wet = ctx.createGain();
      wet.gain.value = 0.55;
      bus.connect(rev).connect(wet).connect(comp);
      const k = dur / 12, T = (x: number) => t0 + x * k; // the piece is written for 12 s and stretches to fit
      const CL = 7.2; // the climax

      // brass hits: at the eruption and at the climax
      this.braam(bus, T(0), 2.8, 0.42, srcs);
      this.braam(bus, T(CL), 3.6, 0.5, srcs);

      // drone: low open fifths
      for (const [f, v] of [[36.71, 0.12], [55, 0.09], [73.42, 0.04]] as const) {
        const o = ctx.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = f;
        o.detune.value = (Math.random() - 0.5) * 14;
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(180, t0);
        lp.frequency.linearRampToValueAtTime(420, T(CL));
        const g = ctx.createGain();
        g.gain.value = v;
        o.connect(lp).connect(g).connect(bus);
        o.start(t0); o.stop(end + 1.5);
        srcs.push(o);
      }

      // war drums: steady, then a roll that builds into the climax, then everything
      const beat = 0.43;
      for (let n = 0, t = T(0.35); t < t0 + dur - 0.3; n++, t += beat) {
        const x = (t - t0) / k;
        if (x < CL - 1.8) {
          this.drum(bus, t, n % 4 === 0 ? 0.95 : n % 2 === 0 ? 0.55 : 0.3, 'low', srcs);
          if (n % 4 === 3) this.drum(bus, t + beat / 2, 0.35, 'tom', srcs);
        } else if (x < CL) {
          for (let j = 0; j < 4; j++) this.drum(bus, t + (j * beat) / 4, 0.25 + 0.6 * ((x - (CL - 1.8)) / 1.8), j % 2 ? 'tom' : 'mid', srcs);
        } else {
          this.drum(bus, t, n % 2 === 0 ? 1 : 0.7, 'low', srcs);
          this.drum(bus, t + beat / 2, 0.45, 'tom', srcs);
          if (n % 2) this.drum(bus, t + beat * 0.75, 0.3, 'mid', srcs);
        }
      }
      this.drum(bus, T(CL), 1.3, 'low', srcs);
      this.riser(bus, T(CL - 2.4), T(CL), 0.22, srcs);

      // the choir: Dm – Bb – C – Dm, "ooh" until the climax, then it opens to "aah"
      const D3 = 146.83, A3 = 220, D4 = 293.66, F4 = 349.23, Bb2 = 116.54, F3 = 174.61, C3 = 130.81, G3 = 196, C4 = 261.63, E4 = 329.63, A4 = 440;
      const Fs4 = 369.99;
      const chords: [number, number[]][] = [[0.3, [D3, A3, D4, heroic ? Fs4 : F4]], [3.4, [Bb2, F3, D4, F4]], [5.4, [C3, G3, C4, E4]], [CL, [D3, A3, D4, A4]]];
      for (let v = 0; v < 4; v++) {
        this.voice(bus, chords.map(([x, c]) => [T(x), c[v], 0.25] as [number, number, number]), T(0.3), t0 + dur, v === 0 ? 0.07 : 0.055, srcs,
          { ensemble: 3, vibrato: 0.006, vowelAt: T(CL), from: 'ooh', to: 'aah', attack: 1.2 });
      }

      // the solo voice: holds, swells upward, falls back, climbs and soars over the climax
      const D5 = 587.33, E5 = 659.25, F5 = heroic ? 739.99 : 698.46, G4 = 392;
      this.voice(bus, [
        [T(0.5), D4, 0], [T(1.8), D4, 0], [T(2.6), A4, 0.8], [T(3.5), A4, 0], [T(3.9), G4, 0.35], [T(4.3), F4, 0.3],
        [T(4.9), F4, 0], [T(5.6), A4, 0.7], [T(6.0), A4, 0], [T(CL), D5, 1.2], [T(8.6), D5, 0], [T(9.2), F5, 0.6],
        [T(9.9), F5, 0], [T(10.4), E5, 0.4], [T(10.9), E5, 0], [T(11.5), D5, 0.5],
      ], T(0.5), t0 + dur, 0.17, srcs, { ensemble: 1, vibrato: 0.016, from: 'aah', to: 'aah', attack: 0.9 });
    }
    return () => {
      const now = ctx.currentTime;
      bus.gain.cancelScheduledValues(now);
      bus.gain.setValueAtTime(Math.max(0.0001, bus.gain.value), now);
      bus.gain.exponentialRampToValueAtTime(0.0001, now + 1.4);
      for (const s of srcs) { try { s.stop(now + 1.5); } catch { /* already stopped */ } }
    };
  }

  /** A low brass "braam": detuned saws, gritty, the filter opening then closing. */
  private braam(out: AudioNode, t: number, dur: number, vol: number, srcs: AudioScheduledSourceNode[]) {
    const ctx = this.ctx!;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 2;
    lp.frequency.setValueAtTime(140, t);
    lp.frequency.exponentialRampToValueAtTime(1500, t + 0.35);
    lp.frequency.exponentialRampToValueAtTime(260, t + dur);
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) { const x = i / 128 - 1; curve[i] = Math.tanh(x * 2.4); }
    shaper.curve = curve;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.07);
    g.gain.exponentialRampToValueAtTime(vol * 0.5, t + 0.8);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    for (const f of [36.71, 36.71, 73.42, 73.42, 110]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      o.detune.value = (Math.random() - 0.5) * 22;
      o.connect(shaper);
      o.start(t); o.stop(t + dur + 0.1);
      srcs.push(o);
    }
    shaper.connect(lp).connect(g).connect(out);
  }

  private noiseBuf: AudioBuffer | null = null;
  private whiteNoise() {
    const ctx = this.ctx!;
    if (!this.noiseBuf) {
      this.noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    const s = ctx.createBufferSource();
    s.buffer = this.noiseBuf;
    s.loop = true;
    return s;
  }

  /** Taiko-style drums: a pitched thump plus a slap of noise. */
  private drum(out: AudioNode, t: number, vol: number, kind: 'low' | 'mid' | 'tom', srcs: AudioScheduledSourceNode[]) {
    const ctx = this.ctx!;
    const [f0, f1, dec, slap] = kind === 'low' ? [95, 34, 0.6, 0.25] : kind === 'mid' ? [150, 70, 0.32, 0.4] : [230, 120, 0.2, 0.5];
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(f1, t + dec * 0.7);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.001, t + dec);
    o.connect(g).connect(out);
    o.start(t); o.stop(t + dec + 0.05);
    const n = this.whiteNoise();
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = f0 * 6;
    bp.Q.value = 0.9;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.0001, t);
    ng.gain.exponentialRampToValueAtTime(vol * slap, t + 0.004);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    n.connect(bp).connect(ng).connect(out);
    n.start(t, Math.random()); n.stop(t + 0.12);
    srcs.push(o, n);
  }

  /** Rising wind of noise into a hit. */
  private riser(out: AudioNode, t: number, until: number, vol: number, srcs: AudioScheduledSourceNode[]) {
    const ctx = this.ctx!;
    const n = this.whiteNoise();
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 1.4;
    bp.frequency.setValueAtTime(300, t);
    bp.frequency.exponentialRampToValueAtTime(7000, until);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, until - 0.05);
    g.gain.exponentialRampToValueAtTime(0.0001, until + 0.12);
    n.connect(bp).connect(g).connect(out);
    n.start(t); n.stop(until + 0.2);
    srcs.push(n);
  }

  /**
   * A sung line on a vowel: sawtooth(s) shaped by vowel formants, gliding between notes.
   * `notes` = [time, frequency, glide seconds]; `ensemble` > 1 makes it a section (detuned voices).
   */
  private voice(out: AudioNode, notes: [number, number, number][], t0: number, tEnd: number, vol: number, srcs: AudioScheduledSourceNode[],
    o: { ensemble: number; vibrato: number; from: Vowel; to: Vowel; vowelAt?: number; attack: number }) {
    const ctx = this.ctx!;
    const sum = ctx.createGain();
    sum.gain.setValueAtTime(0.0001, t0);
    sum.gain.exponentialRampToValueAtTime(vol, t0 + o.attack);
    sum.gain.setValueAtTime(vol, tEnd - 1.0);
    sum.gain.exponentialRampToValueAtTime(0.0001, tEnd + 0.8);
    const forms = VOWELS[o.from].map(([fq, q, g], i) => {
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(fq, t0);
      if (o.vowelAt && o.to !== o.from) {
        bp.frequency.setValueAtTime(fq, o.vowelAt - 0.4);
        bp.frequency.exponentialRampToValueAtTime(VOWELS[o.to][i][0], o.vowelAt + 0.3);
      }
      bp.Q.value = q;
      const gg = ctx.createGain();
      gg.gain.value = g;
      bp.connect(gg).connect(sum);
      return bp;
    });
    for (let e = 0; e < o.ensemble; e++) {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.detune.value = o.ensemble > 1 ? (e - (o.ensemble - 1) / 2) * 9 : 0;
      const f = osc.frequency;
      f.setValueAtTime(notes[0][1], t0);
      for (let i = 1; i < notes.length; i++) {
        const [t, fq, glide] = notes[i];
        if (glide > 0) { f.setValueAtTime(notes[i - 1][1], Math.max(t0, t - glide)); f.exponentialRampToValueAtTime(fq, t); }
        else f.setValueAtTime(fq, t);
      }
      // vibrato that blooms in after each onset
      const vib = ctx.createOscillator();
      vib.frequency.value = 5.1 + e * 0.37;
      const amt = ctx.createGain();
      amt.gain.setValueAtTime(0, t0);
      amt.gain.linearRampToValueAtTime(notes[0][1] * o.vibrato, t0 + 1.2);
      vib.connect(amt).connect(f);
      for (const bp of forms) osc.connect(bp);
      osc.start(t0); vib.start(t0);
      osc.stop(tEnd + 1); vib.stop(tEnd + 1);
      srcs.push(osc, vib);
    }
    // breath
    const n = this.whiteNoise();
    const hp = ctx.createBiquadFilter();
    hp.type = 'bandpass'; hp.frequency.value = 3000; hp.Q.value = 0.7;
    const ng = ctx.createGain();
    ng.gain.value = 0.04;
    n.connect(hp).connect(ng).connect(sum);
    n.start(t0); n.stop(tEnd + 1);
    srcs.push(n);
    sum.connect(out);
  }

}
