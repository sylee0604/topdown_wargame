import { MISSIONS, WEAPONS, type MissionDef } from '../game/data';
import { QUALITY_LABEL, type QualityLevel } from '../core/Quality';
import type { WeaponState } from '../entities/Soldier';

// element lookups are cached: the HUD is updated every frame
const elCache = new Map<string, HTMLElement>();
const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => {
  let el = elCache.get(sel);
  if (!el) {
    el = document.querySelector<HTMLElement>(sel) ?? undefined;
    if (!el) throw new Error(`Missing ${sel}`);
    elCache.set(sel, el);
  }
  return el as T;
};

export interface ResultStats {
  win: boolean;
  mission: MissionDef;
  time: number;
  kills: number;
  shots: number;
  hits: number;
  alliesAlive: number;
  alliesTotal: number;
  hasNext: boolean;
}

export class Hud {
  private readonly cache = new Map<string, string>();
  readonly hud = $('#hud');
  readonly menu = $('#menu');
  readonly result = $('#result');
  readonly pause = $('#pause');
  readonly crosshair = $('#crosshair');
  private readonly vignette = $('#vignette');
  private readonly feed = $('#feed');
  private hitMarkerTimer = 0;
  selected = 0;

  constructor(
    private readonly onStart: (index: number) => void,
    private readonly onRetry: () => void,
    private readonly onMenu: () => void,
    private readonly onNext: () => void,
    private readonly onResume: () => void,
    private readonly onQuality: (q: QualityLevel) => void,
    private readonly onToggleFps: () => void,
  ) {
    document.querySelectorAll<HTMLButtonElement>('[data-settings] [data-q]').forEach((b) => {
      b.addEventListener('click', () => this.onQuality(b.dataset.q as QualityLevel));
    });
    document.querySelectorAll<HTMLButtonElement>('[data-settings] [data-fps]').forEach((b) => {
      b.addEventListener('click', () => this.onToggleFps());
    });
    this.buildMissionCards();
    $('#start-btn').addEventListener('click', () => this.onStart(this.selected));
    $('#retry-btn').addEventListener('click', () => this.onRetry());
    $('#menu-btn').addEventListener('click', () => this.onMenu());
    $('#next-btn').addEventListener('click', () => this.onNext());
    $('#resume-btn').addEventListener('click', () => this.onResume());
    $('#pause-retry-btn').addEventListener('click', () => this.onRetry());
    $('#pause-menu-btn').addEventListener('click', () => this.onMenu());
  }

  private completed(): Set<number> {
    try {
      return new Set(JSON.parse(localStorage.getItem('lf-completed') ?? '[]') as number[]);
    } catch {
      return new Set();
    }
  }

  markCompleted(id: number): void {
    const s = this.completed();
    s.add(id);
    try {
      localStorage.setItem('lf-completed', JSON.stringify([...s]));
    } catch {
      /* storage unavailable */
    }
  }

  buildMissionCards(): void {
    const wrap = $('#mission-cards');
    wrap.innerHTML = '';
    const done = this.completed();
    MISSIONS.forEach((m, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'mission-card' + (i === this.selected ? ' active' : '');
      b.innerHTML = `<span class="num">0${m.id}</span>
        <span><div class="t">${m.title}</div><div class="d">${m.place}</div></span>
        <span>${done.has(m.id) ? '<span class="done">완수 ✓</span>' : `<span class="stars">${'★'.repeat(m.difficulty)}${'☆'.repeat(3 - m.difficulty)}</span>`}</span>`;
      b.addEventListener('click', () => this.select(i));
      b.addEventListener('dblclick', () => this.onStart(i));
      wrap.appendChild(b);
    });
    this.select(this.selected);
  }

  select(i: number): void {
    this.selected = (i + MISSIONS.length) % MISSIONS.length;
    const m = MISSIONS[this.selected];
    document.querySelectorAll('.mission-card').forEach((el, idx) => el.classList.toggle('active', idx === this.selected));
    $('#brief-title').textContent = `${m.id}. ${m.title}`;
    $('#brief-meta').textContent = `${m.date} · ${m.place}`;
    $('#brief-diff').innerHTML = `<span class="stars">${'★'.repeat(m.difficulty)}${'☆'.repeat(3 - m.difficulty)}</span>`;
    const w = WEAPONS[m.startWeapon];
    $('#brief-weapon').textContent = `${w.name} (${w.caliber}) + 콜트 M1911, 수류탄 3`;
    $('#brief-allies').textContent = `${m.allies}명`;
    $('#brief-text').textContent = m.brief;
  }

  showScreen(name: 'menu' | 'play' | 'result' | 'pause'): void {
    this.menu.classList.toggle('hidden', name !== 'menu');
    this.result.classList.toggle('hidden', name !== 'result');
    this.pause.classList.toggle('hidden', name !== 'pause');
    this.hud.classList.toggle('hidden', name === 'menu');
    this.crosshair.classList.toggle('hidden', name !== 'play');
    if (name === 'menu') this.buildMissionCards();
  }

  showResult(s: ResultStats): void {
    this.result.classList.toggle('win', s.win);
    $('#result-stamp').textContent = s.win ? '임무 완수' : '전사';
    $('#result-title').textContent = s.win ? `${s.mission.title} 돌파` : '작전 실패';
    $('#result-sub').textContent = s.win ? '집결지에 도착했다.' : '분대장이 쓰러졌다. 엄폐물을 더 활용하라.';
    const acc = s.shots ? Math.round((s.hits / s.shots) * 100) : 0;
    $('#result-stats').innerHTML = `
      <dt>소요 시간</dt><dd>${fmtTime(s.time)}</dd>
      <dt>처치</dt><dd>${s.kills}</dd>
      <dt>명중률</dt><dd>${acc}% (${s.hits}/${s.shots})</dd>
      <dt>생존 분대원</dt><dd>${s.alliesAlive}/${s.alliesTotal}</dd>`;
    $('#next-btn').classList.toggle('hidden', !(s.win && s.hasNext));
    this.showScreen('result');
  }

  private readonly styleCache = new WeakMap<HTMLElement, Map<string, string>>();

  /** write an inline style only when it actually changed (avoids layout work) */
  private style(el: HTMLElement, prop: 'width' | 'opacity', value: string): void {
    let m = this.styleCache.get(el);
    if (!m) this.styleCache.set(el, (m = new Map()));
    if (m.get(prop) === value) return;
    m.set(prop, value);
    el.style[prop] = value;
  }

  private set(sel: string, value: string, html = false): void {
    if (this.cache.get(sel) === value) return;
    this.cache.set(sel, value);
    const el = $(sel);
    if (html) el.innerHTML = value;
    else el.textContent = value;
  }

  update(d: {
    hp: number; maxHp: number; weapon: WeaponState; slot: 1 | 2; nades: number; kills: number; time: number;
    dist: number; squad: Array<{ alive: boolean; order: boolean }>; prompt: string | null; crouched: boolean; cover: 'none' | 'safe' | 'exposed'; damageFlash: number;
  }): void {
    const hpPct = Math.max(0, d.hp / d.maxHp);
    const fill = $('#hp-fill');
    this.style(fill, 'width', `${(hpPct * 100).toFixed(1)}%`);
    fill.classList.toggle('ok', hpPct > 0.4);
    this.set('#hp-text', String(Math.max(0, Math.ceil(d.hp))));
    this.set('#kills', String(d.kills));
    this.set('#time', fmtTime(d.time));
    this.set('#objective-dist', `${Math.max(0, Math.round(d.dist))}m`);
    const w = d.weapon;
    this.set('#weapon-slot', d.slot === 1 ? '1 · 주무기' : '2 · 권총');
    this.set('#weapon-name', w.def.name);
    this.set('#weapon-caliber', `${w.def.caliber} · ${w.def.auto ? '자동' : w.def.sound === 'bolt' ? '볼트액션' : '반자동'}`);
    this.set('#clip', String(w.clip));
    this.set('#ammo', Number.isFinite(w.ammo) ? String(w.ammo) : '∞');
    const pips = Array.from({ length: w.def.clip }, (_, i) => `<i class="${i < w.clip ? '' : 'empty'}"></i>`).join('');
    this.set('#clip-pips', pips, true);
    $('#clip-pips').classList.toggle('dense', w.def.clip > 25);
    $('#reload-tag').classList.toggle('hidden', !w.reloading);
    $('#reload-bar').classList.toggle('hidden', !w.reloading);
    if (w.reloading) this.style($('#reload-fill'), 'width', `${((1 - w.reloadTimer / w.def.reload) * 100).toFixed(0)}%`);
    this.set('#nades', d.nades > 0 ? '●'.repeat(d.nades) : '—');
    this.set('#squad-list', d.squad.map((s) => `<i class="${s.alive ? (s.order ? 'order' : '') : 'dead'}"></i>`).join('') || '<span class="sub">없음</span>', true);
    const prompt = $('#prompt');
    prompt.classList.toggle('hidden', !d.prompt);
    if (d.prompt) this.set('#prompt', d.prompt, true);
    const stance = $('#stance');
    stance.classList.toggle('hidden', !d.crouched);
    this.set('#stance', d.cover === 'safe' ? '엄폐 중 · 안전' : d.cover === 'exposed' ? '사격 중 · 노출' : '앉음');
    stance.classList.toggle('safe', d.cover === 'safe');
    stance.classList.toggle('exposed', d.cover === 'exposed');
    this.style(this.vignette, 'opacity', Math.min(1, d.damageFlash + (hpPct < 0.3 ? 0.35 : 0)).toFixed(2));
    this.crosshair.classList.toggle('reloading', w.reloading);
  }

  setQualityUi(q: QualityLevel, showFps: boolean, needsReload: boolean): void {
    document.querySelectorAll<HTMLButtonElement>('[data-settings] [data-q]').forEach((b) => {
      b.classList.toggle('active', b.dataset.q === q);
    });
    document.querySelectorAll<HTMLButtonElement>('[data-settings] [data-fps]').forEach((b) => {
      b.classList.toggle('on', showFps);
      b.textContent = showFps ? 'FPS 표시 켬' : 'FPS 표시 끔';
    });
    document.querySelectorAll<HTMLElement>('[data-settings] [data-q-note]').forEach((n) => {
      n.textContent = needsReload ? '안티앨리어싱은 새로고침 후 적용' : `현재: ${QUALITY_LABEL[q]}`;
    });
    if (!showFps) $('#fps').classList.add('hidden');
  }

  setFps(fps: number | null, scale: number, shadows: boolean): void {
    const el = $('#fps');
    if (fps === null) {
      el.classList.add('hidden');
      return;
    }
    el.classList.remove('hidden');
    el.textContent = `${Math.round(fps)} FPS · 해상도 ${Math.round(scale * 100)}%${shadows ? '' : ' · 그림자 끔'}`;
    el.classList.toggle('warn', fps < 45 && fps >= 28);
    el.classList.toggle('bad', fps < 28);
  }

  private crosshairBars: HTMLElement[] | null = null;

  crosshairAt(x: number, y: number, radius: number, dt: number): void {
    this.crosshair.style.transform = `translate(${x}px, ${y}px)`;
    const r = Math.max(5, Math.min(70, radius));
    this.crosshairBars ??= Array.from(this.crosshair.querySelectorAll('i')) as HTMLElement[];
    const [a, b, c, e] = this.crosshairBars;
    a.style.left = `${-r - 9}px`;
    b.style.left = `${r}px`;
    c.style.top = `${-r - 9}px`;
    e.style.top = `${r}px`;
    if (this.hitMarkerTimer > 0) {
      this.hitMarkerTimer -= dt;
      if (this.hitMarkerTimer <= 0) this.crosshair.classList.remove('hit');
    }
  }

  hitMarker(): void {
    this.hitMarkerTimer = 0.12;
    this.crosshair.classList.add('hit');
  }

  message(text: string, kind: '' | 'warn' | 'bad' = ''): void {
    const div = document.createElement('div');
    div.textContent = text;
    if (kind) div.className = kind;
    this.feed.appendChild(div);
    while (this.feed.children.length > 4) this.feed.firstElementChild?.remove();
    window.setTimeout(() => div.remove(), 2500);
  }
}

export function fmtTime(t: number): string {
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
