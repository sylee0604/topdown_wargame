export type QualityLevel = 'auto' | 'low' | 'medium' | 'high';

export interface QualityProfile {
  /** max pixels-per-CSS-pixel the renderer may use */
  maxScale: number;
  /** min scale auto mode may drop to */
  minScale: number;
  shadows: boolean;
  shadowSize: number;
  antialias: boolean;
  /** multiplier for particle counts */
  particles: number;
  /** auto mode adjusts render scale (and finally shadows) from measured fps */
  dynamic: boolean;
}

export const QUALITY_LABEL: Record<QualityLevel, string> = {
  auto: '자동',
  low: '낮음',
  medium: '중간',
  high: '높음',
};

export function qualityProfile(level: QualityLevel): QualityProfile {
  const dpr = window.devicePixelRatio || 1;
  switch (level) {
    case 'low':
      return { maxScale: 0.7, minScale: 0.7, shadows: false, shadowSize: 512, antialias: false, particles: 0.5, dynamic: false };
    case 'medium':
      return { maxScale: 1, minScale: 1, shadows: true, shadowSize: 1024, antialias: false, particles: 0.8, dynamic: false };
    case 'high':
      return { maxScale: Math.min(dpr, 2), minScale: Math.min(dpr, 2), shadows: true, shadowSize: 2048, antialias: true, particles: 1, dynamic: false };
    default:
      return { maxScale: Math.min(dpr, 1.25), minScale: 0.55, shadows: true, shadowSize: 1024, antialias: false, particles: 0.8, dynamic: true };
  }
}

const KEY = 'lf-quality';
const FPS_KEY = 'lf-show-fps';

export function loadQuality(): QualityLevel {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'auto' || v === 'low' || v === 'medium' || v === 'high') return v;
  } catch {
    /* storage unavailable */
  }
  return 'auto';
}

export function saveQuality(q: QualityLevel): void {
  try {
    localStorage.setItem(KEY, q);
  } catch {
    /* storage unavailable */
  }
}

export function loadShowFps(): boolean {
  try {
    return localStorage.getItem(FPS_KEY) !== '0';
  } catch {
    return true;
  }
}

export function saveShowFps(v: boolean): void {
  try {
    localStorage.setItem(FPS_KEY, v ? '1' : '0');
  } catch {
    /* storage unavailable */
  }
}

/**
 * Dynamic resolution for "auto": watches frame times and nudges the render
 * scale so the game holds ~55+ fps; as a last resort it turns shadows off.
 */
export class AutoScaler {
  scale: number;
  shadowsOff = false;
  private acc = 0;
  private frames = 0;
  private cooldown = 1.5;

  constructor(private readonly profile: QualityProfile) {
    this.scale = profile.maxScale;
  }

  /** returns true when scale or shadows changed */
  sample(dt: number): boolean {
    if (!this.profile.dynamic || dt <= 0) return false;
    this.acc += dt;
    this.frames += 1;
    this.cooldown -= dt;
    if (this.acc < 1.0 || this.cooldown > 0) return false;
    const fps = this.frames / this.acc;
    this.acc = 0;
    this.frames = 0;
    if (fps < 48) {
      if (this.scale > this.profile.minScale + 0.01) {
        this.scale = Math.max(this.profile.minScale, this.scale * (fps < 30 ? 0.8 : 0.9));
        this.cooldown = 1.0;
        return true;
      }
      if (!this.shadowsOff && fps < 40) {
        this.shadowsOff = true;
        this.cooldown = 2.0;
        return true;
      }
    } else if (fps > 58 && this.scale < this.profile.maxScale - 0.01) {
      this.scale = Math.min(this.profile.maxScale, this.scale * 1.05);
      this.cooldown = 2.5;
      return true;
    }
    return false;
  }
}
