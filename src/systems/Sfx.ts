/**
 * Procedural Web Audio sound effects (no external files): gunshots, explosions,
 * reload clicks, hits, pickups and a low battlefield ambience.
 */
export type ShotSound = 'rifle' | 'smg' | 'pistol' | 'mg' | 'bolt';

export class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private ambience: AudioBufferSourceNode | null = null;
  private artilleryTimer = 6;
  muted = false;

  /** Must be called from a user gesture. */
  unlock(): void {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    this.ctx = new Ctor();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.55;
    const comp = this.ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 6;
    this.master.connect(comp).connect(this.ctx.destination);
    const len = this.ctx.sampleRate * 2;
    this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < len; i += 1) data[i] = Math.random() * 2 - 1;
    this.startAmbience();
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (this.master) this.master.gain.value = m ? 0 : 0.55;
  }

  private startAmbience(): void {
    if (!this.ctx || !this.noise || !this.master) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 380;
    const g = this.ctx.createGain();
    g.gain.value = 0.05;
    src.connect(lp).connect(g).connect(this.master);
    src.start();
    this.ambience = src;
  }

  private burst(opts: {
    gain: number; dur: number; freq: number; q?: number; type?: BiquadFilterType;
    body?: number; bodyDur?: number; delay?: number; rate?: number;
  }): void {
    if (!this.ctx || !this.noise || !this.master || this.muted) return;
    const t = this.ctx.currentTime + (opts.delay ?? 0);
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    src.playbackRate.value = opts.rate ?? 1;
    const f = this.ctx.createBiquadFilter();
    f.type = opts.type ?? 'bandpass';
    f.frequency.value = opts.freq;
    f.Q.value = opts.q ?? 0.8;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(opts.gain, t);
    g.gain.exponentialRampToValueAtTime(0.0008, t + opts.dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random() * 1.5, opts.dur + 0.05);
    if (opts.body) {
      const o = this.ctx.createOscillator();
      o.type = 'sine';
      o.frequency.setValueAtTime(opts.body, t);
      o.frequency.exponentialRampToValueAtTime(opts.body * 0.4, t + (opts.bodyDur ?? 0.1));
      const og = this.ctx.createGain();
      og.gain.setValueAtTime(opts.gain * 0.9, t);
      og.gain.exponentialRampToValueAtTime(0.0008, t + (opts.bodyDur ?? 0.1));
      o.connect(og).connect(this.master);
      o.start(t);
      o.stop(t + (opts.bodyDur ?? 0.1) + 0.02);
    }
  }

  /** distance in world units from listener (player) */
  shot(kind: ShotSound, distance: number): void {
    const att = Math.max(0.05, 1 / (1 + distance * 0.09));
    const far = distance > 18;
    const v = 0.9 + Math.random() * 0.2;
    switch (kind) {
      case 'rifle':
      case 'bolt':
        this.burst({ gain: 0.9 * att, dur: 0.32, freq: far ? 700 : 1500 * v, q: 0.6, body: 140, bodyDur: 0.12 });
        this.burst({ gain: 0.25 * att, dur: 0.6, freq: 400, type: 'lowpass', delay: 0.02 });
        break;
      case 'smg':
        this.burst({ gain: 0.55 * att, dur: 0.14, freq: far ? 900 : 2000 * v, q: 0.7, body: 190, bodyDur: 0.06 });
        break;
      case 'pistol':
        this.burst({ gain: 0.5 * att, dur: 0.16, freq: 2400 * v, q: 0.8, body: 220, bodyDur: 0.05 });
        break;
      case 'mg':
        this.burst({ gain: 0.7 * att, dur: 0.16, freq: far ? 800 : 1300 * v, q: 0.6, body: 120, bodyDur: 0.07 });
        break;
    }
  }

  explosion(distance: number): void {
    const att = Math.max(0.1, 1 / (1 + distance * 0.05));
    this.burst({ gain: 1.2 * att, dur: 1.4, freq: 300, type: 'lowpass', body: 70, bodyDur: 0.5, rate: 0.5 });
    this.burst({ gain: 0.6 * att, dur: 0.25, freq: 2500, q: 0.4 });
  }

  click(): void {
    this.burst({ gain: 0.25, dur: 0.04, freq: 3500, q: 4 });
  }

  reload(): void {
    this.burst({ gain: 0.25, dur: 0.05, freq: 2800, q: 5 });
    this.burst({ gain: 0.3, dur: 0.06, freq: 1800, q: 5, delay: 0.25 });
  }

  hit(): void {
    this.burst({ gain: 0.35, dur: 0.08, freq: 600, q: 1.5, body: 90, bodyDur: 0.08 });
  }

  hurt(): void {
    this.burst({ gain: 0.5, dur: 0.18, freq: 300, q: 1, body: 60, bodyDur: 0.2 });
  }

  pickup(): void {
    if (!this.ctx || !this.master || this.muted) return;
    const t = this.ctx.currentTime;
    for (const [i, f] of [660, 990].entries()) {
      const o = this.ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.value = f;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.12, t + i * 0.07);
      g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.07 + 0.15);
      o.connect(g).connect(this.master);
      o.start(t + i * 0.07);
      o.stop(t + i * 0.07 + 0.16);
    }
  }

  ui(): void {
    this.burst({ gain: 0.18, dur: 0.05, freq: 1200, q: 3 });
  }

  update(dt: number, inCombat: boolean): void {
    if (!this.ctx || this.muted) return;
    this.artilleryTimer -= dt;
    if (this.artilleryTimer <= 0) {
      this.artilleryTimer = 5 + Math.random() * 9;
      // distant artillery rumble
      this.burst({ gain: inCombat ? 0.18 : 0.28, dur: 2.2, freq: 120, type: 'lowpass', rate: 0.35, body: 45, bodyDur: 0.8 });
    }
  }

  dispose(): void {
    this.ambience?.stop();
    void this.ctx?.close();
  }
}
