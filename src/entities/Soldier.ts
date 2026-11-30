import * as THREE from 'three';
import { merged, part } from '../utils/geometry';
import { WEAPONS, type WeaponDef, type WeaponId } from '../game/data';

export type Team = 'player' | 'ally' | 'enemy';

export class WeaponState {
  def: WeaponDef;
  clip: number;
  ammo: number;
  cooldown = 0;
  reloadTimer = 0;
  kick = 0;

  constructor(id: WeaponId, ammoOverride?: number) {
    this.def = WEAPONS[id];
    this.clip = this.def.clip;
    this.ammo = ammoOverride ?? this.def.ammo;
  }

  get reloading(): boolean {
    return this.reloadTimer > 0;
  }

  startReload(): boolean {
    if (this.reloading || this.clip >= this.def.clip || this.ammo <= 0) return false;
    this.reloadTimer = this.def.reload;
    return true;
  }

  update(dt: number): boolean {
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.kick = Math.max(0, this.kick - this.def.recover * dt);
    if (this.reloadTimer > 0) {
      this.reloadTimer -= dt;
      if (this.reloadTimer <= 0) {
        this.reloadTimer = 0;
        const need = this.def.clip - this.clip;
        const take = Math.min(need, this.ammo);
        this.clip += take;
        if (Number.isFinite(this.ammo)) this.ammo -= take;
        return true;
      }
    }
    return false;
  }
}

const SKIN = '#c99b78';
const DARK = '#2b2a24';
const GUN_WOOD = '#5a3b22';
const GUN_METAL = '#25272a';
const BOOT = '#2a2219';

/** shared by every gun: one draw call per gun */
const GUN_MAT = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.35 });

const UNIFORM: Record<Team, { cloth: string; helmet: string; pack: string; ring: string }> = {
  player: { cloth: '#6b6a3a', helmet: '#4f5a2c', pack: '#7d7652', ring: '#ffd24a' },
  ally: { cloth: '#66663c', helmet: '#4b552c', pack: '#7a7350', ring: '#7cff6b' },
  enemy: { cloth: '#5f6b66', helmet: '#4a524f', pack: '#3d3a33', ring: '#ff4b3a' },
};

// body / leg geometry is identical per team: build once and share
const bodyCache = new Map<Team, { body: THREE.BufferGeometry; leg: THREE.BufferGeometry }>();
function teamGeometry(team: Team) {
  const cached = bodyCache.get(team);
  if (cached) return cached;
  const u = UNIFORM[team];
  const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
  const parts = [
    part(box(0.38, 0.6, 0.56), u.cloth, 0, 1.04, 0),
    part(box(0.4, 0.08, 0.58), DARK, 0, 0.78, 0),
    part(box(0.22, 0.42, 0.44), u.pack, -0.28, 1.08, 0),
    part(new THREE.SphereGeometry(0.15, 8, 6), SKIN, 0, 1.48, 0),
    part(new THREE.SphereGeometry(0.23, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), u.helmet, 0, 1.5, 0, 0, 1, team === 'enemy' ? 0.95 : 1, 1),
    part(box(0.42, 0.13, 0.13), u.cloth, 0.18, 1.12, 0.22, 0.5),
    part(box(0.36, 0.13, 0.13), u.cloth, 0.12, 1.1, -0.2, -0.35),
  ];
  if (team === 'enemy') parts.push(part(new THREE.CylinderGeometry(0.24, 0.29, 0.1, 10, 1, true), u.helmet, 0, 1.47, 0));
  else parts.push(part(new THREE.CylinderGeometry(0.26, 0.26, 0.03, 12), u.helmet, 0, 1.5, 0));
  const leg = merged([part(box(0.2, 0.62, 0.2), u.cloth, 0, -0.31, 0), part(box(0.26, 0.14, 0.2), BOOT, 0.04, -0.62, 0)]);
  const res = { body: merged(parts), leg };
  bodyCache.set(team, res);
  return res;
}

const gunCache = new Map<string, { geo: THREE.BufferGeometry; length: number }>();
function gunGeometry(def: WeaponDef) {
  const cached = gunCache.get(def.id);
  if (cached) return cached;
  let length = 0.95;
  if (def.sound === 'smg') length = 0.62;
  if (def.sound === 'pistol') length = 0.28;
  if (def.id === 'mg42' || def.id === 'bar') length = 1.1;
  const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
  const parts = [part(box(length, 0.06, 0.06), GUN_METAL, length / 2, 0, 0)];
  if (def.sound !== 'pistol') parts.push(part(box(length * 0.45, 0.1, 0.08), GUN_WOOD, length * 0.18, -0.03, 0));
  if (def.sound === 'smg') parts.push(part(box(0.06, 0.2, 0.05), GUN_METAL, length * 0.4, -0.12, 0));
  if (def.id === 'mg42') parts.push(part(box(0.14, 0.14, 0.14), GUN_METAL, 0.35, -0.05, 0.1));
  const res = { geo: merged(parts), length };
  gunCache.set(def.id, res);
  return res;
}

const RING_GEO = new THREE.RingGeometry(0.5, 0.6, 24);
// half-arc in front of a soldier: "pressed against a barricade — can shoot over it"
const COVER_GEO = new THREE.RingGeometry(0.66, 0.8, 16, 1, -Math.PI / 2.4, Math.PI / 1.2);
const COVER_MAT = new THREE.MeshBasicMaterial({ color: '#cfe6ff', transparent: true, opacity: 0.7, depthWrite: false });

export class Soldier {
  readonly group = new THREE.Group();
  readonly body = new THREE.Group();
  private readonly legL = new THREE.Group();
  private readonly legR = new THREE.Group();
  private readonly gunHolder = new THREE.Group();
  readonly muzzle = new THREE.Object3D();
  private readonly cloth: THREE.MeshStandardMaterial;
  private readonly ring: THREE.Mesh;
  private readonly coverMark: THREE.Mesh;
  private walkPhase = 0;
  private hitFlash = 0;

  hp: number;
  maxHp: number;
  alive = true;
  deadTime = 0;
  crouched = false;
  /** AI: last think found a straight shot at its target */
  clearShot = true;
  facing = 0;
  readonly vel = new THREE.Vector3();
  weapon: WeaponState;
  secondary: WeaponState | null = null;
  radius = 0.42;

  // AI scratch
  aiState: 'idle' | 'alert' | 'move' | 'hold' = 'idle';
  target: Soldier | null = null;
  reaction = 0;
  burst = 0;
  burstPause = 0;
  thinkTimer = 0;
  readonly moveTarget = new THREE.Vector3();
  hasOrder = false;
  lastSeen = new THREE.Vector3();
  seenTimer = 0;
  shotsFired = 0;
  shotsHit = 0;
  mg = false;
  home = new THREE.Vector3();

  constructor(readonly team: Team, weaponId: WeaponId, hp: number) {
    this.hp = hp;
    this.maxHp = hp;
    this.weapon = new WeaponState(weaponId);
    const u = UNIFORM[team];
    // one material per soldier so the hit flash only tints this soldier
    this.cloth = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, emissive: '#000000' });
    const geo = teamGeometry(team);

    for (const [leg, z] of [[this.legL, 0.13], [this.legR, -0.13]] as const) {
      const m = new THREE.Mesh(geo.leg, this.cloth);
      m.castShadow = true;
      leg.add(m);
      leg.position.set(0, 0.72, z);
      this.body.add(leg);
    }
    const bodyMesh = new THREE.Mesh(geo.body, this.cloth);
    bodyMesh.castShadow = true;
    this.body.add(bodyMesh);

    this.gunHolder.position.set(0.18, 1.12, -0.02);
    this.body.add(this.gunHolder);
    this.buildGun();

    this.group.add(this.body);

    this.ring = new THREE.Mesh(
      RING_GEO,
      new THREE.MeshBasicMaterial({ color: u.ring, transparent: true, opacity: team === 'enemy' ? 0.0 : 0.55, depthWrite: false }),
    );
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.position.y = 0.03;
    this.ring.visible = team !== 'enemy';
    this.group.add(this.ring);

    this.coverMark = new THREE.Mesh(COVER_GEO, COVER_MAT);
    this.coverMark.rotation.x = -Math.PI / 2;
    this.coverMark.position.y = 0.05;
    this.coverMark.visible = false;
    this.group.add(this.coverMark);
  }

  buildGun(): void {
    this.gunHolder.clear();
    const g = gunGeometry(this.weapon.def);
    const mesh = new THREE.Mesh(g.geo, GUN_MAT);
    mesh.castShadow = true;
    this.gunHolder.add(mesh);
    this.muzzle.position.set(g.length + 0.05, 0, 0);
    this.gunHolder.add(this.muzzle);
  }

  get pos(): THREE.Vector3 {
    return this.group.position;
  }

  setAlertRing(alert: boolean): void {
    if (this.team !== 'enemy') return;
    const on = alert && this.alive;
    this.ring.visible = on;
    (this.ring.material as THREE.MeshBasicMaterial).opacity = on ? 0.45 : 0;
  }

  setCovered(covered: boolean): void {
    this.coverMark.visible = covered;
  }

  hit(dmg: number): void {
    this.hp -= dmg;
    this.hitFlash = 0.1;
  }

  updateVisual(dt: number, moving: number): void {
    if (!this.alive) {
      this.deadTime += dt;
      const t = Math.min(1, this.deadTime / 0.35);
      this.body.rotation.z = (-Math.PI / 2) * (1 - (1 - t) * (1 - t));
      this.body.position.y = 0.18 * t;
      this.body.position.x = -0.4 * t;
      this.cloth.emissive.setRGB(0, 0, 0);
      return;
    }
    this.group.rotation.y = -this.facing;
    const crouchTarget = this.crouched ? 0.7 : 1;
    this.body.scale.y += (crouchTarget - this.body.scale.y) * Math.min(1, dt * 14);
    if (moving > 0.2) {
      this.walkPhase += dt * (6 + moving * 1.6);
      const swing = Math.sin(this.walkPhase) * 0.7 * Math.min(1, moving / 3);
      this.legL.rotation.z = swing;
      this.legR.rotation.z = -swing;
      this.body.position.y = Math.abs(Math.cos(this.walkPhase)) * 0.05;
    } else {
      this.legL.rotation.z *= 0.8;
      this.legR.rotation.z *= 0.8;
      this.body.position.y *= 0.8;
    }
    // recoil kick on the gun
    this.gunHolder.position.x += (0.18 - this.gunHolder.position.x) * Math.min(1, dt * 18);
    if (this.hitFlash > 0) {
      this.hitFlash -= dt;
      this.cloth.emissive.setRGB(0.8, 0.1, 0.05);
    } else {
      this.cloth.emissive.setRGB(0, 0, 0);
    }
  }

  recoilKick(): void {
    this.gunHolder.position.x = 0.06;
  }

  muzzleWorld(out: THREE.Vector3): THREE.Vector3 {
    this.group.updateMatrixWorld(true);
    return this.muzzle.getWorldPosition(out);
  }

  setRingVisible(v: boolean): void {
    this.ring.visible = v;
  }

  dispose(): void {
    // geometry is shared per team / weapon; only per-soldier materials are freed
    this.cloth.dispose();
    (this.ring.material as THREE.Material).dispose();
  }
}
