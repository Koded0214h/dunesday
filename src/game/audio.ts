/** Synthesised audio (engine drone, worm rumble, wind, blips) plus a few recorded clips. */
/** Overall volume. */
const MASTER = 0.75;

export class Sfx {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private engOsc!: OscillatorNode;
  private engOsc2!: OscillatorNode;
  private engGain!: GainNode;
  private engFilter!: BiquadFilterNode;
  private rumbleGain!: GainNode;
  private windGain!: GainNode;
  private windFilter!: BiquadFilterNode;
  muted = false;

  unlock() {
    if (this.ctx) { void this.ctx.resume(); return; }
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = MASTER;
    this.master.connect(ctx.destination);
    void this.load('knockout', '/sfx/knockout.m4a');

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
    this.engFilter.connect(this.engGain).connect(this.master);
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
    rumble.connect(lp).connect(this.rumbleGain).connect(this.master);
    rumble.start();

    // Wind
    const wind = ctx.createBufferSource();
    wind.buffer = noise; wind.loop = true; wind.playbackRate.value = 1.7;
    this.windFilter = ctx.createBiquadFilter(); this.windFilter.type = 'bandpass'; this.windFilter.frequency.value = 800; this.windFilter.Q.value = 0.6;
    this.windGain = ctx.createGain(); this.windGain.gain.value = 0.05;
    wind.connect(this.windFilter).connect(this.windGain).connect(this.master);
    wind.start();
  }

  setMuted(m: boolean) { this.muted = m; if (this.master) this.master.gain.value = m ? 0 : MASTER; }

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
      const buf = await (await fetch(url)).arrayBuffer();
      this.clips.set(name, await this.ctx!.decodeAudioData(buf));
    } catch { /* missing or undecodable: stay silent */ }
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
}
