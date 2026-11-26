import * as THREE from 'three';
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

const SKIN = new THREE.MeshStandardMaterial({ color: '#c99b78', roughness: 0.8 });
const DARK = new THREE.MeshStandardMaterial({ color: '#2b2a24', roughness: 0.8 });
const GUN_WOOD = new THREE.MeshStandardMaterial({ color: '#5a3b22', roughness: 0.7 });
const GUN_METAL = new THREE.MeshStandardMaterial({ color: '#25272a', roughness: 0.45, metalness: 0.7 });
const BOOT = new THREE.MeshStandardMaterial({ color: '#2a2219', roughness: 0.9 });

const UNIFORM: Record<Team, { cloth: string; helmet: string; pack: string; ring: string }> = {
  player: { cloth: '#6b6a3a', helmet: '#4f5a2c', pack: '#7d7652', ring: '#ffd24a' },
  ally: { cloth: '#66663c', helmet: '#4b552c', pack: '#7a7350', ring: '#7cff6b' },
  enemy: { cloth: '#5f6b66', helmet: '#4a524f', pack: '#3d3a33', ring: '#ff4b3a' },
};

const box = (w: number, h: number, d: number, mat: THREE.Material) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.castShadow = true;
  return m;
};

export class Soldier {
  readonly group = new THREE.Group();
  readonly body = new THREE.Group();
  private readonly legL = new THREE.Group();
  private readonly legR = new THREE.Group();
  private readonly gunHolder = new THREE.Group();
  readonly muzzle = new THREE.Object3D();
  private readonly cloth: THREE.MeshStandardMaterial;
  private readonly ring: THREE.Mesh;
  private walkPhase = 0;
  private hitFlash = 0;

  hp: number;
  maxHp: number;
  alive = true;
  deadTime = 0;
  crouched = false;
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
    this.cloth = new THREE.MeshStandardMaterial({ color: u.cloth, roughness: 0.9, emissive: '#000000' });
    const helmetMat = new THREE.MeshStandardMaterial({ color: u.helmet, roughness: 0.6, metalness: 0.2 });
    const packMat = new THREE.MeshStandardMaterial({ color: u.pack, roughness: 0.9 });

    // legs (pivot at hip)
    for (const [leg, z] of [[this.legL, 0.13], [this.legR, -0.13]] as const) {
      const thigh = box(0.2, 0.62, 0.2, this.cloth);
      thigh.position.y = -0.31;
      const boot = box(0.26, 0.14, 0.2, BOOT);
      boot.position.set(0.04, -0.62, 0);
      leg.add(thigh, boot);
      leg.position.set(0, 0.72, z);
      this.body.add(leg);
    }

    const torso = box(0.38, 0.6, 0.56, this.cloth);
    torso.position.y = 1.04;
    const belt = box(0.4, 0.08, 0.58, DARK);
    belt.position.y = 0.78;
    const pack = box(0.22, 0.42, 0.44, packMat);
    pack.position.set(-0.28, 1.08, 0);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.15, 10, 8), SKIN);
    head.position.y = 1.48;
    head.castShadow = true;
    const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.23, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), helmetMat);
    helmet.position.y = 1.5;
    helmet.castShadow = true;
    if (team === 'enemy') {
      // flared skirt of the German helmet
      const skirt = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.29, 0.1, 12, 1, true), helmetMat);
      skirt.position.y = 1.47;
      this.body.add(skirt);
      helmet.scale.set(1, 0.95, 1);
    } else {
      const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.03, 14), helmetMat);
      brim.position.y = 1.5;
      this.body.add(brim);
    }

    // arms reaching forward to the gun
    const armL = box(0.42, 0.13, 0.13, this.cloth);
    armL.position.set(0.18, 1.12, 0.22);
    armL.rotation.y = 0.5;
    const armR = box(0.36, 0.13, 0.13, this.cloth);
    armR.position.set(0.12, 1.1, -0.2);
    armR.rotation.y = -0.35;
    this.body.add(torso, belt, pack, head, helmet, armL, armR);

    this.gunHolder.position.set(0.18, 1.12, -0.02);
    this.body.add(this.gunHolder);
    this.buildGun();

    this.group.add(this.body);

    this.ring = new THREE.Mesh(
      new THREE.RingGeometry(0.5, 0.6, 28),
      new THREE.MeshBasicMaterial({ color: u.ring, transparent: true, opacity: team === 'enemy' ? 0.0 : 0.55, depthWrite: false }),
    );
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.position.y = 0.03;
    this.group.add(this.ring);
  }

  buildGun(): void {
    this.gunHolder.clear();
    const def = this.weapon.def;
    let length = 0.95;
    if (def.sound === 'smg') length = 0.62;
    if (def.sound === 'pistol') length = 0.28;
    if (def.id === 'mg42' || def.id === 'bar') length = 1.1;
    const barrel = box(length, 0.06, 0.06, GUN_METAL);
    barrel.position.x = length / 2;
    this.gunHolder.add(barrel);
    if (def.sound !== 'pistol') {
      const stock = box(length * 0.45, 0.1, 0.08, GUN_WOOD);
      stock.position.set(length * 0.18, -0.03, 0);
      this.gunHolder.add(stock);
    }
    if (def.sound === 'smg') {
      const mag = box(0.06, 0.2, 0.05, GUN_METAL);
      mag.position.set(length * 0.4, -0.12, 0);
      this.gunHolder.add(mag);
    }
    if (def.id === 'mg42') {
      const drum = box(0.14, 0.14, 0.14, GUN_METAL);
      drum.position.set(0.35, -0.05, 0.1);
      this.gunHolder.add(drum);
    }
    this.muzzle.position.set(length + 0.05, 0, 0);
    this.gunHolder.add(this.muzzle);
  }

  get pos(): THREE.Vector3 {
    return this.group.position;
  }

  setAlertRing(alert: boolean): void {
    if (this.team !== 'enemy') return;
    (this.ring.material as THREE.MeshBasicMaterial).opacity = alert && this.alive ? 0.45 : 0;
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
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh) o.geometry.dispose();
    });
    this.cloth.dispose();
  }
}
