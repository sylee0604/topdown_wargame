import * as THREE from 'three';
import { Input } from '../core/Input';
import { Loop } from '../core/Loop';
import { createRenderer, resizeRenderer } from '../core/Renderer';
import { AutoScaler, loadQuality, loadShowFps, qualityProfile, saveQuality, saveShowFps, type QualityLevel, type QualityProfile } from '../core/Quality';
import { Soldier, WeaponState, type Team } from '../entities/Soldier';
import { Fx } from '../systems/Fx';
import { Sfx } from '../systems/Sfx';
import { Hud } from '../ui/Hud';
import { createSeededRandom } from '../utils/random';
import { MISSIONS, WEAPONS, type MissionDef, type WeaponId } from './data';
import { buildLevel, type LevelData, type Obstacle } from './Level';

type State = 'menu' | 'play' | 'paused' | 'dead' | 'win';

interface Bullet {
  x: number; z: number; y: number;
  dx: number; dz: number;
  speed: number;
  travelled: number;
  range: number;
  damage: number;
  team: Team;
  shooter: Soldier;
  /** shooter position when fired: decides which barricade they shoot over */
  ox: number;
  oz: number;
  passed: number[];
  alive: boolean;
}

interface Grenade {
  mesh: THREE.Mesh;
  marker: THREE.Mesh;
  vel: THREE.Vector3;
  fuse: number;
  team: Team;
  thrower: Soldier;
}

interface Pickup {
  mesh: THREE.Group;
  type: 'medkit' | 'ammo' | 'grenade';
  active: boolean;
}

interface Drop {
  mesh: THREE.Group;
  weapon: WeaponState;
}

/**
 * Barricade rule (purely positional, no hidden state):
 * low obstacles (sandbags, hedges, window sills, furniture) ALWAYS stop
 * bullets — except the one the shooter is pressed against (within this many
 * metres when firing), which they shoot over.
 */
const ATTACH_RANGE = 1.3;
const BULLET_SPEED = 58;
const PLAYER_SPEED = 4.3;
const GRAVITY = 20;

export class Game {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(38, 1, 0.5, 140);
  private readonly world = new THREE.Group();
  private readonly input: Input;
  private readonly hud: Hud;
  private readonly sfx = new Sfx();
  private rng = createSeededRandom(1);
  private readonly fx: Fx;
  private readonly sun = new THREE.DirectionalLight('#fff1d6', 2.4);
  private readonly hemi = new THREE.HemisphereLight('#e9ecf2', '#3a3a2a', 1.3);
  private readonly loop = new Loop((d, e) => this.update(d, e), () => this.render());

  private state: State = 'menu';
  private mission: MissionDef = MISSIONS[0];
  private missionIndex = 0;
  private level: LevelData | null = null;
  private player!: Soldier;
  private allies: Soldier[] = [];
  private enemies: Soldier[] = [];
  private bullets: Bullet[] = [];
  private grenades: Grenade[] = [];
  private pickups: Pickup[] = [];
  private drops: Drop[] = [];
  private nades = 3;
  private slot: 1 | 2 = 1;
  private switchTimer = 0;
  private damageFlash = 0;
  private stats = { time: 0, kills: 0, shots: 0, hits: 0 };
  private readonly aim = new THREE.Vector3();
  private readonly camFocus = new THREE.Vector3();
  private readonly raycaster = new THREE.Raycaster();
  private readonly aimPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -1.0);
  private readonly ndc = new THREE.Vector2();
  private readonly tmpV = new THREE.Vector3();
  private readonly tmpV2 = new THREE.Vector3();
  private frame = 0;
  private alertAnnounced = false;
  private mgAnnounced = false;
  private godMode = false;
  private pausedForScreenshot = false;
  private reducedMotion = false;
  private menuTime = 0;
  private extractionSmoke = 0;

  private quality: QualityLevel = loadQuality();
  private profile: QualityProfile = qualityProfile(this.quality);
  private scaler = new AutoScaler(this.profile);
  private readonly bootAntialias = this.profile.antialias;
  private showFps = loadShowFps();
  private fpsAcc = 0;
  private fpsFrames = 0;
  private fps = 0;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = createRenderer(canvas, this.profile.antialias);
    this.input = new Input(canvas);
    this.fx = new Fx(() => this.rng());
    this.hud = new Hud(
      (i) => this.startMission(i),
      () => this.startMission(this.missionIndex),
      () => this.toMenu(),
      () => this.startMission(this.missionIndex + 1),
      () => this.setPaused(false),
      (q) => this.setQuality(q),
      () => this.toggleFps(),
    );
    this.scene.add(this.world, this.fx.group, this.hemi, this.sun, this.sun.target);
    // shadow frustum hugs the visible play area: sharper shadows from a smaller map
    const sc = this.sun.shadow.camera;
    sc.left = -24; sc.right = 24; sc.top = 19; sc.bottom = -19; sc.near = 1; sc.far = 70;
    this.sun.shadow.bias = -0.0008;

    window.addEventListener('keydown', this.onMenuKey);
    window.addEventListener('pointerdown', this.unlockAudio, { once: false });
    this.loadLevel(0);
    this.hud.showScreen('menu');
    this.installTestHooks();
    this.applyQuality();
    this.hud.setQualityUi(this.quality, this.showFps, false);
  }

  // ------------------------------------------------------------------ graphics quality
  private renderScale(): number {
    return this.profile.dynamic ? this.scaler.scale : this.profile.maxScale;
  }

  private applyQuality(): void {
    const shadows = this.profile.shadows && !this.scaler.shadowsOff;
    this.sun.castShadow = shadows;
    const size = this.profile.shadowSize;
    if (this.sun.shadow.mapSize.x !== size) {
      this.sun.shadow.mapSize.set(size, size);
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }
    this.fx.density = this.profile.particles;
    resizeRenderer(this.renderer, this.camera, this.renderScale());
  }

  private setQuality(q: QualityLevel): void {
    this.quality = q;
    saveQuality(q);
    this.profile = qualityProfile(q);
    this.scaler = new AutoScaler(this.profile);
    this.applyQuality();
    // antialiasing is fixed when the WebGL context is created
    this.hud.setQualityUi(q, this.showFps, this.profile.antialias !== this.bootAntialias);
    this.sfx.ui();
  }

  private toggleFps(): void {
    this.showFps = !this.showFps;
    saveShowFps(this.showFps);
    this.hud.setQualityUi(this.quality, this.showFps, this.profile.antialias !== this.bootAntialias);
  }

  private measureFps(delta: number): void {
    this.fpsAcc += delta;
    this.fpsFrames += 1;
    if (this.fpsAcc >= 0.5) {
      this.fps = this.fpsFrames / this.fpsAcc;
      this.fpsAcc = 0;
      this.fpsFrames = 0;
      this.hud.setFps(this.showFps ? this.fps : null, this.renderScale(), this.sun.castShadow);
    }
    if (this.state === 'play' && this.scaler.sample(delta)) this.applyQuality();
  }

  start(): void {
    this.loop.start();
  }

  dispose(): void {
    this.loop.stop();
    this.input.dispose();
    this.sfx.dispose();
    window.removeEventListener('keydown', this.onMenuKey);
    window.removeEventListener('pointerdown', this.unlockAudio);
    this.renderer.dispose();
  }

  private readonly unlockAudio = () => this.sfx.unlock();

  private readonly onMenuKey = (e: KeyboardEvent) => {
    this.sfx.unlock();
    if (e.code === 'KeyM') this.sfx.setMuted(!this.sfx.muted);
    if (this.state === 'menu') {
      if (e.code === 'ArrowDown' || e.code === 'KeyS') this.hud.select(this.hud.selected + 1);
      if (e.code === 'ArrowUp' || e.code === 'KeyW') this.hud.select(this.hud.selected - 1);
      if (e.code === 'Enter' || e.code === 'Space') this.startMission(this.hud.selected);
      if (e.code.startsWith('Digit')) {
        const n = Number(e.code.slice(5)) - 1;
        if (n >= 0 && n < MISSIONS.length) this.hud.select(n);
      }
    } else if (this.state === 'dead' || this.state === 'win') {
      if (e.code === 'KeyR') this.startMission(this.missionIndex);
      if (e.code === 'Escape') this.toMenu();
      if (e.code === 'Enter' && this.state === 'win' && this.missionIndex + 1 < MISSIONS.length) this.startMission(this.missionIndex + 1);
    } else if (this.state === 'paused') {
      if (e.code === 'Escape') this.setPaused(false);
      if (e.code === 'KeyR') this.startMission(this.missionIndex);
    } else if (this.state === 'play') {
      if (e.code === 'Escape') this.setPaused(true);
    }
  };

  // ------------------------------------------------------------------ setup
  private loadLevel(index: number): void {
    this.clearWorld();
    this.missionIndex = index;
    this.mission = MISSIONS[index];
    this.rng = createSeededRandom(this.mission.seed * 7 + 3);
    const level = buildLevel(this.mission);
    this.level = level;
    this.world.add(level.group);
    this.scene.background = level.fogColor;
    this.scene.fog = new THREE.Fog(level.fogColor, 40, 75);
    if (this.mission.theme === 'forest') {
      this.hemi.intensity = 1.6;
      this.sun.color.set('#e6eefc');
      this.sun.intensity = 1.7;
    } else if (this.mission.theme === 'village') {
      this.hemi.intensity = 1.25;
      this.sun.color.set('#ffd9a8');
      this.sun.intensity = 2.5;
    } else {
      this.hemi.intensity = 1.3;
      this.sun.color.set('#fff1d6');
      this.sun.intensity = 2.4;
    }

    this.player = new Soldier('player', this.mission.startWeapon, 100);
    this.player.secondary = new WeaponState('colt');
    this.player.pos.copy(level.start);
    this.world.add(this.player.group);

    for (let i = 0; i < this.mission.allies; i += 1) {
      const a = new Soldier('ally', i % 2 === 0 ? 'garand' : 'thompson', 70);
      a.weapon.ammo = Infinity;
      a.pos.set(level.start.x - 1.5 - (i % 2), 0, level.start.z + (i - (this.mission.allies - 1) / 2) * 1.6);
      a.aiState = 'alert';
      this.allies.push(a);
      this.world.add(a.group);
    }

    for (const s of level.enemies) {
      const e = new Soldier('enemy', s.weapon, s.mg ? 110 : 90);
      e.weapon.ammo = Infinity;
      e.mg = s.mg;
      e.pos.set(s.x, 0, s.z);
      e.home.copy(e.pos);
      e.facing = Math.PI + (this.rng() - 0.5) * 0.8;
      e.thinkTimer = this.rng() * 0.3;
      if (s.mg) e.crouched = true;
      this.enemies.push(e);
      this.world.add(e.group);
    }

    this.soldiers = [this.player, ...this.allies, ...this.enemies];

    for (const p of level.pickups) {
      const mesh = makePickupMesh(p.type);
      mesh.position.set(p.x, 0, p.z);
      this.world.add(mesh);
      this.pickups.push({ mesh, type: p.type, active: true });
    }

    this.nades = 3;
    this.slot = 1;
    this.stats = { time: 0, kills: 0, shots: 0, hits: 0 };
    this.sinceHurt = 0;
    this.alertAnnounced = false;
    this.mgAnnounced = false;
    this.damageFlash = 0;
    this.aim.set(this.player.pos.x + 5, 1, this.player.pos.z);
    this.camFocus.copy(this.player.pos);
    this.fx.clear();
    for (const s of [this.player, ...this.allies, ...this.enemies]) s.updateVisual(0, 0);
  }

  private clearWorld(): void {
    for (const s of [...this.allies, ...this.enemies]) s.dispose();
    this.player?.dispose();
    this.world.clear();
    this.allies = [];
    this.enemies = [];
    this.bullets = [];
    this.grenades = [];
    this.pickups = [];
    this.drops = [];
    if (this.level) {
      this.level.group.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.geometry.dispose();
          const m = o.material as THREE.Material & { map?: THREE.Texture | null };
          m.map?.dispose();
          m.dispose();
        }
      });
    }
  }

  private startMission(index: number): void {
    if (index < 0 || index >= MISSIONS.length) return;
    this.sfx.unlock();
    this.sfx.ui();
    this.hud.select(index);
    this.loadLevel(index);
    this.state = 'play';
    this.hud.showScreen('play');
    this.hud.message(`${this.mission.title} — 동쪽 집결지(녹색 연막)로 전진하라`, 'warn');
  }

  private toMenu(): void {
    this.sfx.ui();
    this.state = 'menu';
    this.hud.showScreen('menu');
  }

  private setPaused(p: boolean): void {
    if (p && this.state === 'play') {
      this.state = 'paused';
      this.hud.showScreen('pause');
    } else if (!p && this.state === 'paused') {
      this.state = 'play';
      this.hud.showScreen('play');
    }
  }

  // ------------------------------------------------------------------ loop
  private perf = { update: 0, render: 0 };

  private update(delta: number, _elapsed: number): void {
    const t0 = performance.now();
    this.updateInner(delta);
    this.perf.update += (performance.now() - t0 - this.perf.update) * 0.05;
  }

  private updateInner(delta: number): void {
    this.frame += 1;
    resizeRenderer(this.renderer, this.camera, this.renderScale());
    this.measureFps(delta);
    const dt = this.pausedForScreenshot ? 0 : delta;

    if (this.state === 'menu') {
      this.menuTime += dt;
      this.updateMenuCamera();
    } else if (this.state === 'play') {
      this.updatePlay(dt);
    } else if (this.state === 'dead' || this.state === 'win') {
      // world keeps simulating softly behind the result card
      this.updateWorld(dt * 0.35, false);
      this.updateCamera(dt);
    } else {
      this.updateCamera(0);
    }
    if (!this.reducedMotion) this.fx.update(dt);
    this.input.endFrame();
    this.publishDiagnostics();
  }

  private render(): void {
    const t0 = performance.now();
    this.renderer.render(this.scene, this.camera);
    this.perf.render += (performance.now() - t0 - this.perf.render) * 0.05;
  }

  private updateMenuCamera(): void {
    const L = this.level?.length ?? 100;
    const x = 10 + ((this.menuTime * 1.5) % (L - 20));
    this.camera.position.set(x - 8, 22, 18);
    this.camera.lookAt(x + 4, 0, 0);
    this.sun.position.set(x - 10, 30, 14);
    this.sun.target.position.set(x, 0, 0);
  }

  private updatePlay(dt: number): void {
    this.stats.time += dt;
    this.updateAim();
    this.updatePlayer(dt);
    this.updateWorld(dt, true);
    this.updateCamera(dt);
    this.updateHud(dt);
    this.sfx.update(dt, this.alertAnnounced);

    const lv = this.level!;
    // like the original: reaching the far side of the map completes the mission
    if (this.player.alive && this.player.pos.x > lv.extraction.x - 1.5) {
      this.win();
    }
  }

  private updateWorld(dt: number, live: boolean): void {
    if (dt <= 0) return;
    for (const a of this.allies) this.updateAlly(a, dt);
    for (const e of this.enemies) this.updateEnemy(e, dt);
    this.updateBullets(dt);
    this.updateGrenades(dt);
    for (const s of this.allSoldiers()) {
      s.setCovered(s.alive && this.atBarricade(s.pos.x, s.pos.z));
      const moving = Math.hypot(s.vel.x, s.vel.z);
      s.updateVisual(dt, moving);
    }
    // pickups bob
    for (const p of this.pickups) {
      if (!p.active) continue;
      p.mesh.rotation.y += dt * 1.2;
    }
    // green smoke at extraction
    this.extractionSmoke -= dt;
    if (this.extractionSmoke <= 0 && this.level) {
      this.extractionSmoke = 0.12;
      this.fx.smoke(this.level.extraction.x + 1.5, this.level.extraction.z + 1.5, '#7fbf6a');
    }
    this.damageFlash = Math.max(0, this.damageFlash - dt * 1.8);
    if (live) {
      this.updateCanopies();
      this.updateRoofs();
    }
  }

  /** flat cached list (rebuilt on level load) — avoids generator allocations in hot loops */
  private soldiers: Soldier[] = [];

  private allSoldiers(): Soldier[] {
    return this.soldiers;
  }

  // ------------------------------------------------------------------ player
  private updateAim(): void {
    if (!this.input.hasMouse) return;
    const rect = this.canvas.getBoundingClientRect();
    this.ndc.set(((this.input.mouseX - rect.left) / rect.width) * 2 - 1, -((this.input.mouseY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.camera);
    const hit = this.raycaster.ray.intersectPlane(this.aimPlane, this.tmpV);
    if (hit) this.aim.copy(hit);
  }

  private sinceHurt = 0;

  private updatePlayer(dt: number): void {
    const p = this.player;
    if (!p.alive) return;
    // out of fire for 5 s: slowly patch up to 60 HP (medkits still needed above that)
    this.sinceHurt += dt;
    if (this.sinceHurt > 5 && p.hp < p.maxHp * 0.6) p.hp = Math.min(p.maxHp * 0.6, p.hp + 6 * dt);
    const inp = this.input;

    if (inp.wasPressed('KeyC') || inp.wasPressed('ControlLeft') || inp.wasPressed('ControlRight')) p.crouched = !p.crouched;
    const running = inp.isDown('ShiftLeft') || inp.isDown('ShiftRight');
    if (running && p.crouched) p.crouched = false;

    let mx = 0;
    let mz = 0;
    if (inp.isDown('KeyW') || inp.isDown('ArrowUp')) mz -= 1;
    if (inp.isDown('KeyS') || inp.isDown('ArrowDown')) mz += 1;
    if (inp.isDown('KeyA') || inp.isDown('ArrowLeft')) mx -= 1;
    if (inp.isDown('KeyD') || inp.isDown('ArrowRight')) mx += 1;
    const len = Math.hypot(mx, mz) || 1;
    let speed = PLAYER_SPEED * (p.crouched ? 0.5 : running ? 1.45 : 1);
    speed *= this.wireFactor(p.pos.x, p.pos.z);
    const tvx = (mx / len) * speed;
    const tvz = (mz / len) * speed;
    const accel = Math.min(1, dt * 14);
    p.vel.x += (tvx - p.vel.x) * accel;
    p.vel.z += (tvz - p.vel.z) * accel;
    this.moveSoldier(p, p.vel.x * dt, p.vel.z * dt);

    p.facing = Math.atan2(this.aim.z - p.pos.z, this.aim.x - p.pos.x);

    // weapon switching
    if (inp.wasPressed('Digit1') && this.slot !== 1) this.switchSlot(1);
    if (inp.wasPressed('Digit2') && this.slot !== 2) this.switchSlot(2);
    if (inp.wasPressed('KeyQ') && this.allies.some((a) => a.alive)) this.orderAllies(true);
    if (inp.wasPressed('KeyF') && this.allies.some((a) => a.alive)) this.orderAllies(false);
    this.switchTimer = Math.max(0, this.switchTimer - dt);

    const w = this.currentWeapon();
    if (w.update(dt)) this.sfx.reload();
    p.secondary?.update(0);

    if (inp.wasPressed('KeyR') && w.startReload()) this.sfx.click();

    const wantsFire = w.def.auto ? inp.mouseDown : inp.mousePressed;
    if (wantsFire && this.switchTimer <= 0 && !w.reloading && w.cooldown <= 0) {
      if (w.clip > 0) {
        let spreadMul = p.crouched ? 0.6 : 1;
        const moveSpeed = Math.hypot(p.vel.x, p.vel.z);
        if (moveSpeed > 1) spreadMul *= running ? 2.2 : 1.35;
        this.fire(p, w, p.facing, spreadMul, 0);
        this.makeNoise(p.pos, 18);
      } else {
        this.sfx.click();
        w.cooldown = 0.25;
        if (!w.startReload() && this.slot === 1) this.hud.message('탄약 없음 — 2번 권총으로 교체하거나 무기를 주워라', 'warn');
      }
    }
    if (w.clip === 0 && !w.reloading && w.ammo > 0 && !inp.mouseDown) w.startReload();

    if ((inp.rightPressed || inp.wasPressed('Space')) && this.nades > 0) {
      this.nades -= 1;
      this.throwGrenade(p, this.aim.x, this.aim.z);
    }

    this.handlePickups();
  }

  /** the active weapon is always player.weapon; player.secondary holds the other slot */
  private currentWeapon(): WeaponState {
    return this.player.weapon;
  }

  private switchSlot(s: 1 | 2): void {
    this.slot = s;
    this.switchTimer = 0.3;
    const p = this.player;
    // the soldier model shows the active weapon: swap active <-> holstered
    if (p.secondary) {
      const holstered = p.secondary;
      p.secondary = p.weapon;
      p.weapon = holstered;
    }
    p.buildGun();
    this.sfx.click();
  }

  private orderAllies(toPoint: boolean): void {
    const alive = this.allies.filter((a) => a.alive);
    if (toPoint) {
      const dx = this.aim.x - this.player.pos.x;
      const dz = this.aim.z - this.player.pos.z;
      const l = Math.hypot(dx, dz) || 1;
      const px = -dz / l;
      const pz = dx / l;
      alive.forEach((a, i) => {
        const off = (i - (alive.length - 1) / 2) * 1.6;
        a.moveTarget.set(this.aim.x + px * off, 0, this.aim.z + pz * off);
        a.hasOrder = true;
        a.crouched = false;
      });
      this.hud.message('분대: 지정 지점으로 이동!');
      this.fx.decal(this.aim.x, this.aim.z, 0.5, '#7cff6b', 0.5);
    } else {
      for (const a of alive) a.hasOrder = false;
      this.hud.message('분대: 집결!');
    }
    this.sfx.ui();
  }

  private handlePickups(): void {
    const p = this.player;
    for (const pk of this.pickups) {
      if (!pk.active) continue;
      if (Math.hypot(pk.mesh.position.x - p.pos.x, pk.mesh.position.z - p.pos.z) > 1.1) continue;
      if (pk.type === 'medkit') {
        if (p.hp >= p.maxHp) continue;
        p.hp = Math.min(p.maxHp, p.hp + 50);
        this.hud.message('구급 키트 +50', '');
      } else if (pk.type === 'ammo') {
        const prim = this.slot === 1 ? p.weapon : p.secondary!;
        prim.ammo = Math.max(prim.ammo, prim.def.ammo);
        this.nades = Math.min(5, this.nades + 1);
        this.hud.message(`탄약 보급 — ${prim.def.name}`, '');
      } else {
        if (this.nades >= 5) continue;
        this.nades = Math.min(5, this.nades + 2);
        this.hud.message('수류탄 +2', '');
      }
      pk.active = false;
      pk.mesh.visible = false;
      this.sfx.pickup();
    }

    // dropped weapons: auto-absorb matching ammo, G to swap
    const prim = this.slot === 1 ? p.weapon : p.secondary!;
    let nearest: Drop | null = null;
    let nd = 1.6;
    for (const d of this.drops) {
      const dist = Math.hypot(d.mesh.position.x - p.pos.x, d.mesh.position.z - p.pos.z);
      if (d.weapon.def.id === prim.def.id && dist < 1.0 && d.weapon.ammo + d.weapon.clip > 0) {
        prim.ammo += d.weapon.ammo + d.weapon.clip;
        d.weapon.ammo = 0;
        d.weapon.clip = 0;
        this.removeDrop(d);
        this.sfx.pickup();
        this.hud.message(`${prim.def.name} 탄약 획득`);
        return;
      }
      if (dist < nd && d.weapon.def.id !== prim.def.id) {
        nd = dist;
        nearest = d;
      }
    }
    this.promptText = nearest ? `<kbd>G</kbd> ${nearest.weapon.def.name} 줍기 <span class="sub">(${nearest.weapon.clip}/${nearest.weapon.ammo})</span>` : null;
    if (nearest && this.input.wasPressed('KeyG')) {
      const old = prim;
      this.removeDrop(nearest);
      if (this.slot === 1) {
        p.weapon = nearest.weapon;
        p.buildGun();
      } else {
        p.secondary = nearest.weapon;
      }
      this.spawnDrop(old, p.pos.x + 0.6, p.pos.z + 0.3);
      this.sfx.reload();
      this.hud.message(`${nearest.weapon.def.name} 획득`);
    }
  }

  private promptText: string | null = null;

  // ------------------------------------------------------------------ combat
  private fire(s: Soldier, w: WeaponState, angle: number, spreadMul: number, extraError: number): void {
    w.cooldown = w.def.fireInterval;
    w.clip -= 1;
    const spread = (w.def.spread + w.kick) * spreadMul + extraError;
    w.kick = Math.min(w.def.maxKick, w.kick + w.def.kick);
    const a = angle + (this.rng() + this.rng() - 1) * spread;
    const m = s.muzzleWorld(this.tmpV2);
    this.bullets.push({
      x: m.x, z: m.z, y: m.y,
      dx: Math.cos(a), dz: Math.sin(a),
      speed: BULLET_SPEED, travelled: 0, range: w.def.range + 6,
      damage: w.def.damage, team: s.team, shooter: s, ox: s.pos.x, oz: s.pos.z, passed: [], alive: true,
    });
    s.recoilKick();
    s.shotsFired += 1;
    this.fx.muzzleFlash(m, angle, w.def.id === 'mg42' ? 1.3 : w.def.sound === 'pistol' ? 0.6 : 1);
    const dist = s === this.player ? 0 : Math.hypot(s.pos.x - this.player.pos.x, s.pos.z - this.player.pos.z);
    this.sfx.shot(w.def.sound, dist);
    if (s === this.player) {
      this.stats.shots += 1;
      this.fx.playerLight(m);
      this.fx.addTrauma(w.def.sound === 'bolt' || w.def.sound === 'rifle' ? 0.12 : 0.06);
    }
  }

  private updateBullets(dt: number): void {
    const obs = this.level!.obstacles;
    for (const b of this.bullets) {
      if (!b.alive) continue;
      let step = b.speed * dt;
      const startX = b.x;
      const startZ = b.z;
      let guard = 0;
      while (step > 0 && b.alive && guard < 4) {
        guard += 1;
        const ex = b.x + b.dx * step;
        const ez = b.z + b.dz * step;
        let bestT = 2;
        let bestObs = -1;
        const near = this.level!.grid.query(Math.min(b.x, ex), Math.min(b.z, ez), Math.max(b.x, ex), Math.max(b.z, ez));
        for (const i of near) {
          const o = obs[i];
          if (o.kind === 'wire') continue;
          if (o.kind === 'low' && b.passed.includes(i)) continue;
          const t = segAabb(b.x, b.z, ex, ez, o);
          if (t >= 0 && t < bestT) {
            bestT = t;
            bestObs = i;
          }
        }
        let bestSoldier: Soldier | null = null;
        for (const s of this.allSoldiers()) {
          if (!s.alive || s.team === b.team || (b.team !== 'enemy' && s.team !== 'enemy')) continue;
          if (b.team === 'enemy' && s.team === 'enemy') continue;
          const r = s.crouched ? 0.34 : 0.45;
          const t = segCircle(b.x, b.z, ex, ez, s.pos.x, s.pos.z, r);
          if (t >= 0 && t < bestT) {
            bestT = t;
            bestSoldier = s;
            bestObs = -1;
          }
        }
        if (bestT > 1) {
          b.x = ex;
          b.z = ez;
          b.travelled += step;
          step = 0;
          break;
        }
        const hx = b.x + b.dx * step * bestT;
        const hz = b.z + b.dz * step * bestT;
        if (bestSoldier) {
          this.onBulletHit(b, bestSoldier, hx, hz);
          b.x = hx;
          b.z = hz;
          b.alive = false;
        } else {
          const o = obs[bestObs];
          // walls always stop bullets; barricades too, unless it's the shooter's own
          const blocked = o.kind !== 'low' || !attached(o, b.ox, b.oz);
          if (blocked) {
            b.x = hx;
            b.z = hz;
            b.alive = false;
            this.tmpV.set(hx, o.kind === 'low' ? 0.5 : b.y, hz);
            this.fx.impact(this.tmpV, o.kind === 'low' ? 'bag' : 'wall');
          } else {
            b.passed.push(bestObs);
            const used = step * bestT + 0.001;
            b.x = hx + b.dx * 0.001;
            b.z = hz + b.dz * 0.001;
            b.travelled += used;
            step -= used;
          }
        }
      }
      // tracer for this frame's travel
      this.tmpV.set(startX, b.y, startZ);
      this.tmpV2.set(b.x, b.y, b.z);
      this.fx.tracer(this.tmpV, this.tmpV2, b.team === 'enemy');
      if (b.alive && b.travelled > b.range) {
        b.alive = false;
        this.tmpV.set(b.x, 0.05, b.z);
        this.fx.impact(this.tmpV, 'dirt');
      }
    }
    this.bullets = this.bullets.filter((b) => b.alive);
  }

  /**
   * Can `from` hit `to` with a straight shot? Walls block; barricades block
   * unless `from` is pressed against that barricade. Used by the AI so it
   * doesn't waste fire into sandbags.
   */
  private shotClear(from: Soldier, to: Soldier): boolean {
    const obs = this.level!.obstacles;
    const ax = from.pos.x;
    const az = from.pos.z;
    const bx = to.pos.x;
    const bz = to.pos.z;
    for (const i of this.level!.grid.query(Math.min(ax, bx), Math.min(az, bz), Math.max(ax, bx), Math.max(az, bz))) {
      const o = obs[i];
      if (o.kind === 'wire') continue;
      const t = segAabb(ax, az, bx, bz, o);
      if (t < 0 || t > 1) continue;
      if (o.kind === 'wall') return false;
      if (!attached(o, ax, az)) return false;
    }
    return true;
  }

  /** pressed against some barricade (can shoot over it) */
  private atBarricade(x: number, z: number): boolean {
    return this.nearLowCover(x, z, ATTACH_RANGE);
  }

  private onBulletHit(b: Bullet, s: Soldier, hx: number, hz: number): void {
    let dmg = b.damage;
    if (b.team === 'enemy') dmg *= s === this.player ? this.enemyDamageScale() : 0.45;
    if (s === this.player && this.godMode) dmg = 0;
    this.applyDamage(s, dmg, b.shooter);
    this.tmpV.set(hx, s.crouched ? 0.8 : 1.1, hz);
    this.fx.impact(this.tmpV, 'flesh');
    if (b.shooter === this.player) {
      this.stats.hits += 1;
      this.hud.hitMarker();
      this.sfx.hit();
    }
    b.shooter.shotsHit += 1;
  }

  private enemyDamageScale(): number {
    return [0.3, 0.3, 0.38, 0.45][this.mission.difficulty];
  }

  private applyDamage(s: Soldier, dmg: number, from: Soldier | null): void {
    if (!s.alive || dmg <= 0) return;
    s.hit(dmg);
    if (s === this.player) {
      this.sinceHurt = 0;
      this.damageFlash = Math.min(0.9, this.damageFlash + dmg / 40);
      this.fx.addTrauma(0.2);
      this.sfx.hurt();
    }
    if (s.team === 'enemy' && from) {
      // getting shot alerts the victim and his neighbours
      this.alertEnemy(s, from);
    }
    if (s.hp <= 0) this.kill(s, from);
  }

  private kill(s: Soldier, from: Soldier | null): void {
    s.alive = false;
    s.hp = 0;
    s.vel.set(0, 0, 0);
    s.setRingVisible(false);
    s.crouched = false;
    s.body.scale.y = 1;
    this.fx.decal(s.pos.x - Math.cos(s.facing) * 0.6, s.pos.z - Math.sin(s.facing) * 0.6, 0.55, '#4a0c0a', 0.6);
    if (s.team === 'enemy') {
      if (from === this.player) this.stats.kills += 1;
      if (s.weapon.def.portable) {
        const drop = new WeaponState(s.weapon.def.id, s.weapon.def.clip * 2);
        drop.clip = s.weapon.def.clip;
        this.spawnDrop(drop, s.pos.x + 0.4, s.pos.z + 0.2);
      }
    } else if (s.team === 'ally') {
      this.hud.message('분대원 전사!', 'bad');
    } else if (s === this.player) {
      this.die();
    }
  }

  private spawnDrop(w: WeaponState, x: number, z: number): void {
    const g = new THREE.Group();
    const len = w.def.sound === 'smg' ? 0.62 : w.def.sound === 'pistol' ? 0.3 : 0.95;
    const metal = new THREE.Mesh(new THREE.BoxGeometry(len, 0.07, 0.07), new THREE.MeshStandardMaterial({ color: '#2a2c2f', metalness: 0.6, roughness: 0.4 }));
    metal.position.set(0, 0.06, 0);
    const wood = new THREE.Mesh(new THREE.BoxGeometry(len * 0.45, 0.09, 0.1), new THREE.MeshStandardMaterial({ color: '#5a3b22' }));
    wood.position.set(-len * 0.25, 0.06, 0);
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.45, 0.52, 20), new THREE.MeshBasicMaterial({ color: '#f0d27a', transparent: true, opacity: 0.45, depthWrite: false }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.02;
    g.add(metal, wood, ring);
    g.position.set(x, 0, z);
    g.rotation.y = this.rng() * Math.PI;
    this.world.add(g);
    this.drops.push({ mesh: g, weapon: w });
    if (this.drops.length > 24) this.removeDrop(this.drops[0]);
  }

  private removeDrop(d: Drop): void {
    this.world.remove(d.mesh);
    d.mesh.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose();
        (o.material as THREE.Material).dispose();
      }
    });
    this.drops = this.drops.filter((x) => x !== d);
  }

  private throwGrenade(s: Soldier, tx: number, tz: number): void {
    let dx = tx - s.pos.x;
    let dz = tz - s.pos.z;
    const d = Math.hypot(dx, dz);
    const maxD = 14;
    if (d > maxD) {
      dx *= maxD / d;
      dz *= maxD / d;
    }
    const T = 0.55 + Math.min(d, maxD) * 0.035;
    const y0 = 1.4;
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.13, 8, 6), new THREE.MeshStandardMaterial({ color: s.team === 'enemy' ? '#3d4136' : '#3e4a2a', roughness: 0.6 }));
    mesh.castShadow = true;
    mesh.position.set(s.pos.x, y0, s.pos.z);
    const marker = new THREE.Mesh(new THREE.RingGeometry(0.3, 0.42, 20), new THREE.MeshBasicMaterial({ color: '#ff5533', transparent: true, opacity: 0.8, depthWrite: false }));
    marker.rotation.x = -Math.PI / 2;
    marker.position.y = 0.04;
    this.world.add(mesh, marker);
    this.grenades.push({
      mesh, marker,
      vel: new THREE.Vector3(dx / T, (-y0 + 0.5 * GRAVITY * T * T) / T, dz / T),
      fuse: 1.9,
      team: s.team,
      thrower: s,
    });
    this.sfx.click();
    if (s.team === 'enemy') this.hud.message('수류탄이다!', 'bad');
  }

  private updateGrenades(dt: number): void {
    for (const g of this.grenades) {
      g.fuse -= dt;
      const p = g.mesh.position;
      g.vel.y -= GRAVITY * dt;
      const nx = p.x + g.vel.x * dt;
      const nz = p.z + g.vel.z * dt;
      let ny = p.y + g.vel.y * dt;
      // bounce off solid obstacles (walls always, low cover when low)
      const obs = this.level!.obstacles;
      for (const i of this.level!.grid.query(nx, nz, nx, nz)) {
        const o = obs[i];
        if (o.kind === 'wire') continue;
        if (o.kind === 'low' && ny > 0.8) continue;
        if (nx > o.minX && nx < o.maxX && nz > o.minZ && nz < o.maxZ) {
          const inX = p.x > o.minX && p.x < o.maxX;
          if (!inX) g.vel.x *= -0.4;
          else g.vel.z *= -0.4;
          g.vel.multiplyScalar(0.7);
          break;
        }
      }
      p.x += g.vel.x * dt;
      p.z += g.vel.z * dt;
      if (ny < 0.13) {
        ny = 0.13;
        g.vel.y *= -0.3;
        g.vel.x *= 0.6;
        g.vel.z *= 0.6;
      }
      p.y = ny;
      g.marker.position.x = p.x;
      g.marker.position.z = p.z;
      const blink = Math.sin(g.fuse * (g.fuse < 0.7 ? 40 : 18)) > 0;
      (g.marker.material as THREE.MeshBasicMaterial).opacity = blink ? 0.9 : 0.3;
      g.marker.scale.setScalar(1 + (1.9 - g.fuse) * 1.2);
      if (g.fuse <= 0) this.explode(g);
    }
    this.grenades = this.grenades.filter((g) => g.fuse > 0);
  }

  private explode(g: Grenade): void {
    const p = g.mesh.position;
    const R = 4.4;
    this.world.remove(g.mesh, g.marker);
    g.mesh.geometry.dispose();
    g.marker.geometry.dispose();
    this.tmpV.set(p.x, 0.2, p.z);
    this.fx.explosion(this.tmpV, R);
    this.sfx.explosion(Math.hypot(p.x - this.player.pos.x, p.z - this.player.pos.z));
    this.makeNoise(this.tmpV, 22);
    for (const s of this.allSoldiers()) {
      if (!s.alive) continue;
      const d = Math.hypot(s.pos.x - p.x, s.pos.z - p.z);
      if (d > R) continue;
      if (!this.lineOfSight(p.x, p.z, s.pos.x, s.pos.z)) continue;
      let dmg = 150 * (1 - d / R) + 15;
      if (this.lowCoverBetween(p.x, p.z, s.pos.x, s.pos.z)) dmg *= 0.35;
      if (s.team !== 'enemy' && g.team !== 'enemy') dmg *= 0.5; // own grenades still hurt
      if (s === this.player) dmg *= g.team === 'enemy' ? 0.7 : 0.5;
      if (s === this.player && this.godMode) dmg = 0;
      this.applyDamage(s, dmg, g.thrower);
    }
  }

  private makeNoise(at: THREE.Vector3, radius: number): void {
    for (const e of this.enemies) {
      if (!e.alive || e.aiState !== 'idle') continue;
      if (Math.hypot(e.pos.x - at.x, e.pos.z - at.z) < radius) {
        e.aiState = 'alert';
        e.lastSeen.copy(this.player.pos);
        e.seenTimer = 0;
        e.reaction = 0.5 + this.rng() * 0.5;
      }
    }
  }

  private alertEnemy(e: Soldier, by: Soldier): void {
    if (e.aiState === 'idle') e.reaction = Math.max(e.reaction, 0.35);
    e.aiState = 'alert';
    e.lastSeen.copy(by.pos);
    for (const o of this.enemies) {
      if (o.alive && o.aiState === 'idle' && Math.hypot(o.pos.x - e.pos.x, o.pos.z - e.pos.z) < 9) {
        o.aiState = 'alert';
        o.lastSeen.copy(by.pos);
        o.reaction = 0.6 + this.rng() * 0.6;
      }
    }
  }

  // ------------------------------------------------------------------ AI
  private findTarget(s: Soldier, hostiles: Soldier[], range: number, coneCos: number | null): Soldier | null {
    let best: Soldier | null = null;
    let bestD = range;
    const fx = Math.cos(s.facing);
    const fz = Math.sin(s.facing);
    for (const h of hostiles) {
      if (!h.alive) continue;
      const dx = h.pos.x - s.pos.x;
      const dz = h.pos.z - s.pos.z;
      const d = Math.hypot(dx, dz);
      // crouched targets behind cover are harder to spot from afar
      const effective = h.crouched ? d * 1.3 : d;
      if (effective > bestD) continue;
      if (coneCos !== null && d > 7 && (dx * fx + dz * fz) / (d || 1) < coneCos) continue;
      if (!this.lineOfSight(s.pos.x, s.pos.z, h.pos.x, h.pos.z)) continue;
      best = h;
      bestD = effective;
    }
    return best;
  }

  private updateEnemy(e: Soldier, dt: number): void {
    if (!e.alive) return;
    const w = e.weapon;
    w.update(dt);
    e.thinkTimer -= dt;
    const hostiles = [this.player, ...this.allies];

    if (e.thinkTimer <= 0) {
      e.thinkTimer = 0.18 + this.rng() * 0.1;
      const range = e.aiState === 'idle' ? (e.mg ? 22 : 17) : e.mg ? 30 : 23;
      const t = this.findTarget(e, hostiles, range, e.aiState === 'idle' ? 0.35 : null);
      if (t) {
        if (e.aiState === 'idle') {
          e.reaction = (e.mg ? 0.5 : 0.75) + this.rng() * 0.5 - this.mission.difficulty * 0.08;
          this.alertEnemy(e, t);
          if (!this.alertAnnounced) {
            this.alertAnnounced = true;
            this.hud.message('적 발견!', 'warn');
          }
          if (e.mg && !this.mgAnnounced) {
            this.mgAnnounced = true;
            this.hud.message('기관총 진지! 측면으로 돌거나 수류탄을 써라', 'bad');
          }
        }
        e.aiState = 'alert';
        e.target = t;
        e.clearShot = this.shotClear(e, t);
        e.lastSeen.copy(t.pos);
        e.seenTimer = 0;
      } else {
        e.target = null;
      }
      // grenade against a target hiding behind cover
      if (!e.mg && e.aiState === 'alert' && this.mission.difficulty >= 2 && e.target === null && e.seenTimer > 2.5 && e.seenTimer < 6) {
        const d = Math.hypot(e.lastSeen.x - e.pos.x, e.lastSeen.z - e.pos.z);
        if (d < 13 && this.rng() < 0.05 * this.mission.difficulty) {
          this.throwGrenade(e, e.lastSeen.x + (this.rng() - 0.5) * 2, e.lastSeen.z + (this.rng() - 0.5) * 2);
          e.seenTimer = 7;
        }
      }
    }
    e.setAlertRing(e.aiState === 'alert');
    e.seenTimer += dt;
    e.vel.set(0, 0, 0);

    if (e.aiState === 'idle') {
      return;
    }

    if (e.reaction > 0) {
      e.reaction -= dt;
      this.turnToward(e, Math.atan2(e.lastSeen.z - e.pos.z, e.lastSeen.x - e.pos.x), dt, e.mg ? 1.8 : 5);
      return;
    }

    const target = e.target && e.target.alive ? e.target : null;
    if (target) {
      const want = Math.atan2(target.pos.z - e.pos.z, target.pos.x - e.pos.x);
      // MG42 is mounted: limited traverse arc and slow swing, so flanking works
      if (e.mg) {
        const rel = wrapAngle(want - Math.PI);
        const clamped = Math.PI + Math.max(-1.25, Math.min(1.25, rel));
        this.turnToward(e, clamped, dt, 1.5);
      } else {
        this.turnToward(e, want, dt, 5);
      }
      const err = Math.abs(wrapAngle(want - e.facing));
      const inCover = this.nearLowCover(e.pos.x, e.pos.z, 1.5);
      e.crouched = e.mg || inCover;

      if (w.clip <= 0) {
        w.startReload();
      } else if (err < 0.15 && w.cooldown <= 0 && !w.reloading) {
        if (e.burstPause > 0) {
          e.burstPause -= dt;
        } else if (!e.clearShot) {
          // a barricade (not his own) is in the way: don't waste ammo into it
          e.burstPause = 0.3;
        } else {
          const d = Math.hypot(target.pos.x - e.pos.x, target.pos.z - e.pos.z);
          const tSpeed = Math.hypot(target.vel.x, target.vel.z);
          let aimErr = 0.055 + d * 0.0018 + (tSpeed > 2 ? 0.05 : 0) + (target.crouched ? 0.03 : 0);
          aimErr *= [1, 1.25, 1, 0.85][this.mission.difficulty];
          this.fire(e, w, e.facing, e.crouched ? 0.8 : 1, aimErr);
          if (w.def.auto) {
            e.burst += 1;
            const maxBurst = e.mg ? 10 + Math.floor(this.rng() * 8) : 3 + Math.floor(this.rng() * 4);
            if (e.burst >= maxBurst) {
              e.burst = 0;
              e.burstPause = e.mg ? 0.7 + this.rng() * 0.6 : 0.6 + this.rng() * 0.8;
              // sometimes duck back down for a while (long enough to be safe again)
            }
          } else {
            e.burstPause = 0.7 + this.rng() * 1.1;
          }
        }
      }
      // SMG gunners push forward
      if (!e.mg && w.def.id === 'mp40') {
        const d = Math.hypot(target.pos.x - e.pos.x, target.pos.z - e.pos.z);
        if (d > 11 && !inCover) this.steer(e, target.pos.x, target.pos.z, 2.4, dt);
      }
    } else if (!e.mg) {
      // lost sight: hold briefly, then move toward last known position
      e.crouched = this.nearLowCover(e.pos.x, e.pos.z, 1.5);
      const homeD = Math.hypot(e.pos.x - e.home.x, e.pos.z - e.home.z);
      const limit = w.def.id === 'mp40' ? 16 : 7;
      if (e.seenTimer > 2.5 && e.seenTimer < 14 && homeD < limit) {
        const d = Math.hypot(e.lastSeen.x - e.pos.x, e.lastSeen.z - e.pos.z);
        if (d > 3) {
          e.crouched = false;
          this.steer(e, e.lastSeen.x, e.lastSeen.z, 2.6, dt);
          this.turnToward(e, Math.atan2(e.lastSeen.z - e.pos.z, e.lastSeen.x - e.pos.x), dt, 4);
        }
      }
    }
  }

  private updateAlly(a: Soldier, dt: number): void {
    if (!a.alive) return;
    const w = a.weapon;
    w.update(dt);
    a.thinkTimer -= dt;
    if (a.thinkTimer <= 0) {
      a.thinkTimer = 0.2 + this.rng() * 0.1;
      a.target = this.findTarget(a, this.enemies, 20, null);
      a.clearShot = a.target ? this.shotClear(a, a.target) : false;
    }
    a.vel.set(0, 0, 0);

    // movement
    let moving = false;
    if (a.hasOrder) {
      const d = Math.hypot(a.moveTarget.x - a.pos.x, a.moveTarget.z - a.pos.z);
      if (d > 0.5) {
        this.steer(a, a.moveTarget.x, a.moveTarget.z, 4.0, dt);
        moving = true;
      }
    } else {
      const idx = this.allies.indexOf(a);
      const back = Math.cos(this.player.facing);
      const side = Math.sin(this.player.facing);
      const off = (idx - (this.allies.length - 1) / 2) * 1.8;
      const tx = this.player.pos.x - back * 2.6 - side * off;
      const tz = this.player.pos.z - side * 2.6 + back * off;
      const d = Math.hypot(tx - a.pos.x, tz - a.pos.z);
      if (d > 1.4) {
        this.steer(a, tx, tz, d > 6 ? 5 : 3.8, dt);
        moving = true;
      }
    }
    a.crouched = !moving && (a.hasOrder || this.nearLowCover(a.pos.x, a.pos.z, 1.5) || a.target !== null);

    const t = a.target && a.target.alive ? a.target : null;
    if (t) {
      const want = Math.atan2(t.pos.z - a.pos.z, t.pos.x - a.pos.x);
      this.turnToward(a, want, dt, 6);
      const err = Math.abs(wrapAngle(want - a.facing));
      if (w.clip <= 0) w.startReload();
      else if (err < 0.15 && w.cooldown <= 0 && !w.reloading) {
        if (a.burstPause > 0) a.burstPause -= dt;
        else {
          const d = Math.hypot(t.pos.x - a.pos.x, t.pos.z - a.pos.z);
          if (a.clearShot) this.fire(a, w, a.facing, 1, 0.06 + d * 0.002);
          if (w.def.auto) {
            a.burst += 1;
            if (a.burst > 4) {
              a.burst = 0;
              a.burstPause = 0.5 + this.rng() * 0.5;
            }
          } else a.burstPause = 0.5 + this.rng() * 0.6;
        }
      }
    } else if (moving) {
      this.turnToward(a, Math.atan2(a.vel.z, a.vel.x), dt, 8);
    }
  }

  private steer(s: Soldier, tx: number, tz: number, speed: number, dt: number): void {
    let dx = tx - s.pos.x;
    let dz = tz - s.pos.z;
    const d = Math.hypot(dx, dz) || 1;
    dx /= d;
    dz /= d;
    const sp = speed * this.wireFactor(s.pos.x, s.pos.z);
    // avoid crowding
    for (const o of this.allSoldiers()) {
      if (o === s || !o.alive) continue;
      const ox = s.pos.x - o.pos.x;
      const oz = s.pos.z - o.pos.z;
      const od = Math.hypot(ox, oz);
      if (od < 1.1 && od > 0.001) {
        dx += (ox / od) * 0.6;
        dz += (oz / od) * 0.6;
      }
    }
    const l = Math.hypot(dx, dz) || 1;
    const vx = (dx / l) * sp;
    const vz = (dz / l) * sp;
    const bx = s.pos.x;
    const bz = s.pos.z;
    this.moveSoldier(s, vx * dt, vz * dt);
    const moved = Math.hypot(s.pos.x - bx, s.pos.z - bz);
    if (moved < sp * dt * 0.3) {
      // stuck against an obstacle: slide sideways
      const sideSign = (s.home.x + s.home.z) % 2 > 1 ? 1 : -1;
      this.moveSoldier(s, -dz * sp * dt * sideSign, dx * sp * dt * sideSign);
    }
    s.vel.set((s.pos.x - bx) / Math.max(dt, 1e-4), 0, (s.pos.z - bz) / Math.max(dt, 1e-4));
  }

  private turnToward(s: Soldier, angle: number, dt: number, rate: number): void {
    const diff = wrapAngle(angle - s.facing);
    const step = rate * dt;
    s.facing += Math.abs(diff) < step ? diff : Math.sign(diff) * step;
  }

  // ------------------------------------------------------------------ physics helpers
  private moveSoldier(s: Soldier, dx: number, dz: number): void {
    const r = 0.38;
    s.pos.x += dx;
    this.resolve(s, r);
    s.pos.z += dz;
    this.resolve(s, r);
    const lv = this.level!;
    s.pos.x = Math.max(0.5, Math.min(lv.length + 1.5, s.pos.x));
    s.pos.z = Math.max(-lv.halfWidth + 0.4, Math.min(lv.halfWidth - 0.4, s.pos.z));
  }

  private resolve(s: Soldier, r: number): void {
    const obs = this.level!.obstacles;
    for (const i of this.level!.grid.query(s.pos.x - r, s.pos.z - r, s.pos.x + r, s.pos.z + r)) {
      const o = obs[i];
      if (o.kind === 'wire') continue;
      const cx = Math.max(o.minX, Math.min(s.pos.x, o.maxX));
      const cz = Math.max(o.minZ, Math.min(s.pos.z, o.maxZ));
      const dx = s.pos.x - cx;
      const dz = s.pos.z - cz;
      const d2 = dx * dx + dz * dz;
      if (d2 >= r * r) continue;
      if (d2 > 1e-8) {
        const d = Math.sqrt(d2);
        s.pos.x += (dx / d) * (r - d);
        s.pos.z += (dz / d) * (r - d);
      } else {
        // centre inside the box: push out along the shallowest axis
        const pl = s.pos.x - o.minX;
        const pr = o.maxX - s.pos.x;
        const pt = s.pos.z - o.minZ;
        const pb = o.maxZ - s.pos.z;
        const m = Math.min(pl, pr, pt, pb);
        if (m === pl) s.pos.x = o.minX - r;
        else if (m === pr) s.pos.x = o.maxX + r;
        else if (m === pt) s.pos.z = o.minZ - r;
        else s.pos.z = o.maxZ + r;
      }
    }
  }

  private wireFactor(x: number, z: number): number {
    const obs = this.level!.obstacles;
    for (const i of this.level!.grid.query(x - 0.4, z, x + 0.4, z)) {
      const o = obs[i];
      if (o.kind === 'wire' && x > o.minX - 0.3 && x < o.maxX + 0.3 && z > o.minZ && z < o.maxZ) return 0.35;
    }
    return 1;
  }

  private lineOfSight(ax: number, az: number, bx: number, bz: number): boolean {
    const obs = this.level!.obstacles;
    for (const i of this.level!.grid.query(Math.min(ax, bx), Math.min(az, bz), Math.max(ax, bx), Math.max(az, bz))) {
      const o = obs[i];
      if (o.kind !== 'wall') continue;
      const t = segAabb(ax, az, bx, bz, o);
      if (t >= 0 && t <= 1) return false;
    }
    return true;
  }

  private lowCoverBetween(ax: number, az: number, bx: number, bz: number): boolean {
    const obs = this.level!.obstacles;
    for (const i of this.level!.grid.query(Math.min(ax, bx), Math.min(az, bz), Math.max(ax, bx), Math.max(az, bz))) {
      const o = obs[i];
      if (o.kind !== 'low') continue;
      const t = segAabb(ax, az, bx, bz, o);
      if (t > 0 && t <= 1) return true;
    }
    return false;
  }

  private nearLowCover(x: number, z: number, r: number): boolean {
    const obs = this.level!.obstacles;
    for (const i of this.level!.grid.query(x - r, z - r, x + r, z + r)) {
      const o = obs[i];
      if (o.kind !== 'low') continue;
      const cx = Math.max(o.minX, Math.min(x, o.maxX));
      const cz = Math.max(o.minZ, Math.min(z, o.maxZ));
      if ((x - cx) ** 2 + (z - cz) ** 2 < r * r) return true;
    }
    return false;
  }

  // ------------------------------------------------------------------ camera / visuals
  private updateCamera(dt: number): void {
    const p = this.player.pos;
    const ax = this.aim.x - p.x;
    const az = this.aim.z - p.z;
    const al = Math.min(Math.hypot(ax, az), 14);
    const k = al / (Math.hypot(ax, az) || 1);
    const fx = p.x + ax * k * 0.32;
    const fz = p.z + az * k * 0.32;
    const lerp = dt > 0 ? 1 - Math.exp(-dt * 6) : 1;
    this.camFocus.x += (fx - this.camFocus.x) * lerp;
    this.camFocus.z += (fz - this.camFocus.z) * lerp;
    const shake = this.reducedMotion ? 0 : this.fx.trauma * this.fx.trauma;
    const sx = (this.rng() - 0.5) * shake * 0.9;
    const sz = (this.rng() - 0.5) * shake * 0.9;
    this.camera.position.set(this.camFocus.x + sx, 30, this.camFocus.z + 11 + sz);
    this.camera.lookAt(this.camFocus.x + sx * 0.5, 0, this.camFocus.z + sz * 0.5);
    this.sun.position.set(this.camFocus.x - 12, 30, this.camFocus.z + 14);
    this.sun.target.position.set(this.camFocus.x, 0, this.camFocus.z);
  }

  private updateCanopies(): void {
    const c = this.level!.canopies;
    if (!c) return;
    const p = this.player.pos;
    const arr = c.alpha.array as Float32Array;
    let changed = false;
    for (let i = 0; i < arr.length; i += 1) {
      const x = c.centers[i * 2];
      const z = c.centers[i * 2 + 1];
      const near = (x - p.x) ** 2 + (z - p.z) ** 2 < 3.4 * 3.4 || (x - this.aim.x) ** 2 + (z - this.aim.z) ** 2 < 2.8 * 2.8;
      const target = near ? 0.28 : 0.95;
      const v = arr[i] + (target - arr[i]) * 0.15;
      if (Math.abs(v - arr[i]) > 0.002) {
        arr[i] = v;
        changed = true;
      }
    }
    if (changed) c.alpha.needsUpdate = true;
  }

  /** roofs hide interiors from afar; they fade when the player is near, inside, or aiming in */
  private updateRoofs(): void {
    const p = this.player.pos;
    for (const r of this.level!.roofs) {
      const inside = p.x > r.minX - 0.5 && p.x < r.maxX + 0.5 && p.z > r.minZ - 0.5 && p.z < r.maxZ + 0.5;
      const aimIn = this.aim.x > r.minX && this.aim.x < r.maxX && this.aim.z > r.minZ && this.aim.z < r.maxZ;
      const dx = Math.max(r.minX - p.x, 0, p.x - r.maxX);
      const dz = Math.max(r.minZ - p.z, 0, p.z - r.maxZ);
      const near = dx * dx + dz * dz < 7 * 7;
      const target = inside ? 0.0 : aimIn || near ? 0.35 : 1;
      const m = r.mesh.material as THREE.MeshStandardMaterial;
      m.opacity += (target - m.opacity) * 0.18;
      if (Math.abs(target - m.opacity) < 0.01) m.opacity = target;
      m.depthWrite = m.opacity > 0.97;
      r.mesh.visible = m.opacity > 0.02;
    }
  }

  private updateHud(dt: number): void {
    const lv = this.level!;
    const w = this.currentWeapon();
    this.hud.update({
      hp: this.player.hp,
      maxHp: this.player.maxHp,
      weapon: w,
      slot: this.slot,
      nades: this.nades,
      kills: this.stats.kills,
      time: this.stats.time,
      dist: lv.extraction.x - this.player.pos.x,
      squad: this.allies.map((a) => ({ alive: a.alive, order: a.hasOrder })),
      prompt: this.promptText,
      crouched: this.player.crouched,
      atBarricade: this.atBarricade(this.player.pos.x, this.player.pos.z),
      damageFlash: this.damageFlash,
    });
    // crosshair radius = projected spread at aim distance
    const p = this.player;
    let spreadMul = p.crouched ? 0.6 : 1;
    const moveSpeed = Math.hypot(p.vel.x, p.vel.z);
    if (moveSpeed > 1) spreadMul *= this.input.isDown('ShiftLeft') ? 2.2 : 1.35;
    const spread = (w.def.spread + w.kick) * spreadMul;
    const dist = Math.hypot(this.aim.x - p.pos.x, this.aim.z - p.pos.z);
    this.tmpV.copy(this.aim).project(this.camera);
    const perpX = -Math.sin(p.facing);
    const perpZ = Math.cos(p.facing);
    this.tmpV2.set(this.aim.x + perpX * spread * dist, this.aim.y, this.aim.z + perpZ * spread * dist).project(this.camera);
    const rect = this.canvas.getBoundingClientRect();
    const r = Math.hypot((this.tmpV2.x - this.tmpV.x) * rect.width * 0.5, (this.tmpV2.y - this.tmpV.y) * rect.height * 0.5);
    this.hud.crosshairAt(this.input.mouseX, this.input.mouseY, r, dt);
  }

  // ------------------------------------------------------------------ end states
  private die(): void {
    this.updateHud(0);
    this.state = 'dead';
    this.fx.addTrauma(0.6);
    window.setTimeout(() => {
      if (this.state !== 'dead') return;
      this.hud.showResult(this.resultStats(false));
    }, 900);
    this.hud.crosshair.classList.add('hidden');
  }

  private win(): void {
    this.updateHud(0);
    this.state = 'win';
    this.hud.markCompleted(this.mission.id);
    this.sfx.pickup();
    this.hud.showResult(this.resultStats(true));
  }

  private resultStats(win: boolean) {
    return {
      win,
      mission: this.mission,
      time: this.stats.time,
      kills: this.stats.kills,
      shots: this.stats.shots,
      hits: this.stats.hits,
      alliesAlive: this.allies.filter((a) => a.alive).length,
      alliesTotal: this.allies.length,
      hasNext: this.missionIndex + 1 < MISSIONS.length,
    };
  }

  // ------------------------------------------------------------------ test hooks / diagnostics
  private installTestHooks(): void {
    window.__THREE_GAME_TEST_HOOKS__ = {
      seed: (v: number) => {
        this.rng = createSeededRandom(v);
      },
      setState: (name: string) => {
        if (name === 'menu') {
          this.loadLevel(0);
          this.toMenu();
        } else if (name === 'active-play' || name.startsWith('mission-')) {
          const idx = name.startsWith('mission-') ? Number(name.slice(8)) - 1 : 0;
          this.startMission(idx);
        } else if (name === 'dead') {
          this.startMission(this.missionIndex);
          this.applyDamage(this.player, 999, null);
          this.hud.showResult(this.resultStats(false));
        } else if (name === 'complete' || name === 'win') {
          this.startMission(this.missionIndex);
          this.win();
        } else {
          throw new Error(`Unknown test state: ${name}`);
        }
        this.updateCamera(0);
        this.render();
        this.publishDiagnostics();
        return { state: name };
      },
      setPausedForScreenshot: (paused: boolean) => {
        this.pausedForScreenshot = paused;
      },
      setReducedMotion: (enabled: boolean) => {
        this.reducedMotion = enabled;
      },
      hideDebugUi: () => undefined,
      setQuality: (q: QualityLevel) => this.setQuality(q),
      godMode: (on: boolean) => {
        this.godMode = on;
      },
      teleport: (x: number, z: number) => {
        this.player.pos.set(x, 0, z);
        this.camFocus.copy(this.player.pos);
      },
      aimAt: (x: number, z: number) => {
        this.aim.set(x, 1, z);
      },
      worldToScreen: (x: number, z: number) => {
        const v = new THREE.Vector3(x, 1, z).project(this.camera);
        const r = this.canvas.getBoundingClientRect();
        return { x: r.left + (v.x + 1) * 0.5 * r.width, y: r.top + (1 - v.y) * 0.5 * r.height };
      },
      roofs: () => this.level!.roofs.map((r) => ({ minX: r.minX, maxX: r.maxX, minZ: r.minZ, maxZ: r.maxZ, opacity: (r.mesh.material as THREE.MeshStandardMaterial).opacity })),
      /**
       * Fires `shots` perfectly aimed bullets across the start barricade (x≈7, z=-2.5).
       * shooter 'player' at playerX → enemy at enemyX, or the reverse.
       */
      coverProbe: (playerX: number, enemyX: number, shooter: 'player' | 'enemy', crouched: boolean, shots: number) => {
        const e = this.enemies[0];
        e.alive = true;
        e.hp = 1e6;
        e.pos.set(enemyX, 0, -2.5);
        e.crouched = crouched;
        this.player.pos.set(playerX, 0, -2.5);
        this.player.crouched = crouched;
        this.player.hp = 1e6;
        const [src, dst] = shooter === 'player' ? [this.player, e] : [e, this.player];
        const angle = Math.atan2(dst.pos.z - src.pos.z, dst.pos.x - src.pos.x);
        src.facing = angle;
        let hits = 0;
        for (let i = 0; i < shots; i += 1) {
          const before = dst.hp;
          const w = src.weapon;
          w.clip = w.def.clip;
          w.kick = 0;
          this.fire(src, w, angle, 0, 0);
          for (let k = 0; k < 40 && this.bullets.length; k += 1) this.updateBullets(1 / 60);
          if (dst.hp < before) hits += 1;
        }
        this.player.hp = 100;
        return { hits, shots, shooterAtBarricade: this.atBarricade(src.pos.x, src.pos.z) };
      },
      nearestEnemy: () => {
        let best: { x: number; z: number; d: number } | null = null;
        for (const e of this.enemies) {
          if (!e.alive) continue;
          const d = Math.hypot(e.pos.x - this.player.pos.x, e.pos.z - this.player.pos.z);
          if (!best || d < best.d) best = { x: e.pos.x, z: e.pos.z, d };
        }
        return best;
      },
    };
  }

  private publishDiagnostics(): void {
    const info = this.renderer.info;
    const lv = this.level;
    window.__THREE_GAME_DIAGNOSTICS__ = {
      frame: this.frame,
      elapsed: this.stats.time,
      score: this.stats.kills,
      targetScore: this.enemies.length,
      complete: this.state === 'win',
      state: this.state,
      mission: this.mission.id,
      hp: this.player?.hp ?? 0,
      enemiesAlive: this.enemies.filter((e) => e.alive).length,
      enemiesAlert: this.enemies.filter((e) => e.alive && e.aiState === 'alert').length,
      alliesAlive: this.allies.filter((a) => a.alive).length,
      bullets: this.bullets.length,
      ammo: this.player ? { clip: this.currentWeapon().clip, reserve: this.currentWeapon().ammo, weapon: this.currentWeapon().def.id } : null,
      extractionX: lv?.extraction.x ?? 0,
      shots: this.stats.shots,
      perf: { ...this.perf },
      quality: { level: this.quality, scale: this.renderScale(), shadows: this.sun.castShadow, fps: this.fps },
      hits: this.stats.hits,
      player: {
        position: { x: this.player?.pos.x ?? 0, y: 0, z: this.player?.pos.z ?? 0 },
        speed: this.player ? Math.hypot(this.player.vel.x, this.player.vel.z) : 0,
      },
      renderer: {
        calls: info.render.calls,
        triangles: info.render.triangles,
        geometries: info.memory.geometries,
        textures: info.memory.textures,
      },
      canvas: {
        clientWidth: this.canvas.clientWidth,
        clientHeight: this.canvas.clientHeight,
        width: this.canvas.width,
        height: this.canvas.height,
        dpr: Math.min(window.devicePixelRatio || 1, 2),
      },
    };
  }
}

// ---------------------------------------------------------------------- helpers
function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function segAabb(ax: number, az: number, bx: number, bz: number, o: Obstacle): number {
  const dx = bx - ax;
  const dz = bz - az;
  let tmin = 0;
  let tmax = 1;
  if (Math.abs(dx) < 1e-9) {
    if (ax < o.minX || ax > o.maxX) return -1;
  } else {
    let t1 = (o.minX - ax) / dx;
    let t2 = (o.maxX - ax) / dx;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return -1;
  }
  if (Math.abs(dz) < 1e-9) {
    if (az < o.minZ || az > o.maxZ) return -1;
  } else {
    let t1 = (o.minZ - az) / dz;
    let t2 = (o.maxZ - az) / dz;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return -1;
  }
  return tmin;
}

function segCircle(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, r: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const fx = ax - cx;
  const fz = az - cz;
  const a = dx * dx + dz * dz;
  if (a < 1e-12) return -1;
  const b = 2 * (fx * dx + fz * dz);
  const c = fx * fx + fz * fz - r * r;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return -1;
  const s = Math.sqrt(disc);
  const t1 = (-b - s) / (2 * a);
  const t2 = (-b + s) / (2 * a);
  if (t1 >= 0 && t1 <= 1) return t1;
  if (t1 < 0 && t2 >= 0) return 0;
  return -1;
}

function makePickupMesh(type: 'medkit' | 'ammo' | 'grenade'): THREE.Group {
  const g = new THREE.Group();
  if (type === 'medkit') {
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.3, 0.45), new THREE.MeshStandardMaterial({ color: '#e8e2d0' }));
    box.position.y = 0.15;
    const c1 = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.02, 0.1), new THREE.MeshBasicMaterial({ color: '#c8281e' }));
    c1.position.y = 0.31;
    const c2 = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.02, 0.36), new THREE.MeshBasicMaterial({ color: '#c8281e' }));
    c2.position.y = 0.31;
    g.add(box, c1, c2);
  } else if (type === 'ammo') {
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.38, 0.5), new THREE.MeshStandardMaterial({ color: '#4e5a2e', roughness: 0.8 }));
    box.position.y = 0.19;
    const band = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.06, 0.52), new THREE.MeshStandardMaterial({ color: '#d6b54a' }));
    band.position.y = 0.3;
    g.add(box, band);
  } else {
    for (let i = 0; i < 2; i += 1) {
      const n = new THREE.Mesh(new THREE.SphereGeometry(0.15, 8, 6), new THREE.MeshStandardMaterial({ color: '#3e4a2a' }));
      n.position.set(i * 0.3 - 0.15, 0.15, 0);
      g.add(n);
    }
  }
  g.traverse((o) => {
    if (o instanceof THREE.Mesh) o.castShadow = true;
  });
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.62, 24), new THREE.MeshBasicMaterial({ color: '#f0d27a', transparent: true, opacity: 0.5, depthWrite: false }));
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.02;
  g.add(ring);
  return g;
}

export type { WeaponId };
void WEAPONS;

/** shooter at (x,z) is pressed against obstacle o (closest-point distance) */
function attached(o: Obstacle, x: number, z: number): boolean {
  const cx = Math.max(o.minX, Math.min(x, o.maxX));
  const cz = Math.max(o.minZ, Math.min(z, o.maxZ));
  return (x - cx) ** 2 + (z - cz) ** 2 < ATTACH_RANGE * ATTACH_RANGE;
}
