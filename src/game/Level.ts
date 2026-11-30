import * as THREE from 'three';
import type { MissionDef, Theme, WeaponId } from './data';
import { createSeededRandom } from '../utils/random';
import { merged, part } from '../utils/geometry';

export type ObstacleKind = 'wall' | 'low' | 'wire';

export interface Obstacle {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  kind: ObstacleKind;
}

export interface EnemySpawn {
  x: number;
  z: number;
  weapon: WeaponId;
  mg: boolean;
}

export interface PickupSpawn {
  x: number;
  z: number;
  type: 'medkit' | 'ammo' | 'grenade';
}

/** all tree crowns in one instanced draw; per-instance alpha lets crowns near the player fade */
export interface Canopies {
  mesh: THREE.InstancedMesh;
  centers: Float32Array;
  alpha: THREE.InstancedBufferAttribute;
}

/**
 * Uniform grid over obstacles so bullets, line-of-sight and movement only test
 * the few boxes near them instead of every obstacle in the map.
 */
export class ObstacleGrid {
  private readonly cells = new Map<number, number[]>();
  private readonly stamp: Uint32Array;
  private tick = 1;
  private readonly out: number[] = [];

  constructor(readonly obstacles: Obstacle[], private readonly size = 4) {
    this.stamp = new Uint32Array(obstacles.length);
    obstacles.forEach((o, i) => {
      for (let cx = Math.floor(o.minX / size); cx <= Math.floor(o.maxX / size); cx += 1) {
        for (let cz = Math.floor(o.minZ / size); cz <= Math.floor(o.maxZ / size); cz += 1) {
          const k = this.key(cx, cz);
          let list = this.cells.get(k);
          if (!list) this.cells.set(k, (list = []));
          list.push(i);
        }
      }
    });
  }

  private key(cx: number, cz: number): number {
    return (cx + 512) * 4096 + (cz + 512);
  }

  /** indices of obstacles whose cells overlap the box; the returned array is reused */
  query(minX: number, minZ: number, maxX: number, maxZ: number): number[] {
    const out = this.out;
    out.length = 0;
    this.tick += 1;
    const s = this.size;
    for (let cx = Math.floor(minX / s); cx <= Math.floor(maxX / s); cx += 1) {
      for (let cz = Math.floor(minZ / s); cz <= Math.floor(maxZ / s); cz += 1) {
        const list = this.cells.get(this.key(cx, cz));
        if (!list) continue;
        for (const i of list) {
          if (this.stamp[i] === this.tick) continue;
          this.stamp[i] = this.tick;
          out.push(i);
        }
      }
    }
    return out;
  }
}

/** footprint + roof mesh of an enterable building; the roof fades when the player is near/inside */
export interface Roof {
  mesh: THREE.Mesh;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export type BuildingStyle = 'farmhouse' | 'barn' | 'townhouse' | 'lodge';

export interface LevelData {
  grid: ObstacleGrid;
  roofs: Roof[];
  group: THREE.Group;
  obstacles: Obstacle[];
  enemies: EnemySpawn[];
  pickups: PickupSpawn[];
  start: THREE.Vector3;
  extraction: THREE.Vector3;
  halfWidth: number;
  length: number;
  canopies: Canopies | null;
  fogColor: THREE.Color;
}

const HALF_W = 13;

interface Palette {
  ground: string;
  groundDark: string;
  groundLight: string;
  bush: string;
  wall: string;
  wallTop: string;
  sandbag: string;
  canopy: string;
  sky: string;
}

const PALETTES: Record<Theme, Palette> = {
  bocage: {
    ground: '#4f5a2c', groundDark: '#3c4421', groundLight: '#6b7438', bush: '#2f4a1d', wall: '#8d8270',
    wallTop: '#a39985', sandbag: '#a18f68', canopy: '#2e4a22', sky: '#2a3020',
  },
  village: {
    ground: '#6a5f4b', groundDark: '#4f4636', groundLight: '#857a62', bush: '#3d4a26', wall: '#9b8f7d',
    wallTop: '#b5aa96', sandbag: '#a69470', canopy: '#3b4d28', sky: '#2d2a24',
  },
  forest: {
    ground: '#d9dde0', groundDark: '#b7bec4', groundLight: '#eef1f2', bush: '#4c5a46', wall: '#7c7a74',
    wallTop: '#e8ecee', sandbag: '#9c9278', canopy: '#3f5747', sky: '#9aa3aa',
  },
};

export function buildLevel(mission: MissionDef): LevelData {
  const rng = createSeededRandom(mission.seed);
  const pal = PALETTES[mission.theme];
  const group = new THREE.Group();
  const obstacles: Obstacle[] = [];
  const enemies: EnemySpawn[] = [];
  const pickups: PickupSpawn[] = [];
  const staticParts: THREE.BufferGeometry[] = [];
  const groundParts: THREE.BufferGeometry[] = [];
  const wireParts: THREE.BufferGeometry[] = [];
  const canopyList: Array<[number, number, number, number]> = [];
  const L = mission.length;
  const rand = (a: number, b: number) => a + (b - a) * rng();
  const pick = <T,>(list: T[]) => list[Math.floor(rng() * list.length)];

  // ---------- shared geometry / material ----------
  const sandbagGeo = new THREE.BoxGeometry(0.62, 0.32, 0.42);
  sandbagGeo.translate(0, 0.16, 0);
  const sandbagMat = new THREE.MeshStandardMaterial({ color: pal.sandbag, roughness: 0.95 });
  const sandbagMatrices: THREE.Matrix4[] = [];

  const bushGeo = new THREE.IcosahedronGeometry(0.75, 1);
  const bushMat = new THREE.MeshStandardMaterial({ color: pal.bush, roughness: 1, flatShading: true });
  const bushMatrices: THREE.Matrix4[] = [];

  const rubbleMat = new THREE.MeshStandardMaterial({ color: pal.wall, roughness: 1, flatShading: true });
  const rubbleGeo = new THREE.DodecahedronGeometry(0.35, 0);
  const rubbleMatrices: THREE.Matrix4[] = [];

  const trunkMat = new THREE.MeshStandardMaterial({ color: '#4a3a2a', roughness: 1 });
  const trunkGeo = new THREE.CylinderGeometry(0.22, 0.3, 3.2, 7);
  trunkGeo.translate(0, 1.6, 0);
  const trunkMatrices: THREE.Matrix4[] = [];

  const wireMat = new THREE.MeshStandardMaterial({ color: '#3b3630', roughness: 0.6, metalness: 0.5 });
  const postGeo = new THREE.BoxGeometry(0.1, 0.9, 0.1);
  postGeo.translate(0, 0.45, 0);
  const postMatrices: THREE.Matrix4[] = [];

  const tmp = new THREE.Object3D();
  const pushMatrix = (list: THREE.Matrix4[], x: number, y: number, z: number, ry: number, s = 1, sy = s) => {
    tmp.position.set(x, y, z);
    tmp.rotation.set(0, ry, 0);
    tmp.scale.set(s, sy, s);
    tmp.updateMatrix();
    list.push(tmp.matrix.clone());
  };

  const addObstacle = (cx: number, cz: number, w: number, d: number, kind: ObstacleKind) => {
    obstacles.push({ minX: cx - w / 2, maxX: cx + w / 2, minZ: cz - d / 2, maxZ: cz + d / 2, kind });
  };

  const free = (x: number, z: number, r: number) => {
    for (const o of obstacles) {
      if (x + r > o.minX && x - r < o.maxX && z + r > o.minZ && z - r < o.maxZ) return false;
    }
    return Math.abs(z) < HALF_W - 1 && x > 1 && x < L - 1;
  };

  // ---------- builders ----------
  const sandbagLine = (x1: number, z1: number, x2: number, z2: number) => {
    const dx = x2 - x1;
    const dz = z2 - z1;
    const len = Math.hypot(dx, dz);
    const ang = Math.atan2(dz, dx);
    const n = Math.max(1, Math.round(len / 0.6));
    for (let row = 0; row < 2; row += 1) {
      for (let i = 0; i < n; i += 1) {
        const t = (i + 0.5 + (row ? 0.5 : 0)) / n;
        if (row && t > 1) continue;
        pushMatrix(sandbagMatrices, x1 + dx * t, row * 0.3, z1 + dz * t, -ang + rand(-0.08, 0.08));
      }
    }
    const cx = (x1 + x2) / 2;
    const cz = (z1 + z2) / 2;
    if (Math.abs(dx) >= Math.abs(dz)) addObstacle(cx, cz, Math.abs(dx) + 0.4, Math.abs(dz) + 0.5, 'low');
    else addObstacle(cx, cz, Math.abs(dx) + 0.5, Math.abs(dz) + 0.4, 'low');
  };

  const hedge = (x: number, z1: number, z2: number) => {
    const n = Math.max(1, Math.round(Math.abs(z2 - z1) / 0.8));
    for (let i = 0; i <= n; i += 1) {
      const z = z1 + ((z2 - z1) * i) / n;
      const s = rand(0.85, 1.25);
      pushMatrix(bushMatrices, x + rand(-0.25, 0.25), 0.45 * s, z, rand(0, 6), s, s * 0.85);
    }
    addObstacle(x, (z1 + z2) / 2, 1.3, Math.abs(z2 - z1) + 1, 'low');
  };

  const wall = (cx: number, cz: number, w: number, d: number, h = 2.2) => {
    staticParts.push(part(new THREE.BoxGeometry(w, h, d), pal.wall, cx, h / 2, cz));
    staticParts.push(part(new THREE.BoxGeometry(w + 0.08, 0.12, d + 0.08), pal.wallTop, cx, h + 0.06, cz));
    addObstacle(cx, cz, w, d, 'wall');
  };

  const tree = (x: number, z: number) => {
    const s = rand(0.85, 1.3);
    pushMatrix(trunkMatrices, x, 0, z, rand(0, 6), s);
    const r = (mission.theme === 'forest' ? rand(1.2, 1.6) : rand(1.5, 2.1)) * s;
    canopyList.push([x, 3.6 * s, z, r]);
    addObstacle(x, z, 0.7 * s, 0.7 * s, 'wall');
  };

  const wire = (x: number, z1: number, z2: number) => {
    const n = Math.max(2, Math.round(Math.abs(z2 - z1) / 1.6));
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= n; i += 1) {
      const z = z1 + ((z2 - z1) * i) / n;
      pushMatrix(postMatrices, x, 0, z, 0);
    }
    for (let i = 0; i <= n * 8; i += 1) {
      const z = z1 + ((z2 - z1) * i) / (n * 8);
      const a = i * 1.3;
      pts.push(new THREE.Vector3(x + Math.cos(a) * 0.3, 0.45 + Math.sin(a) * 0.3, z));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    wireParts.push(part(new THREE.TubeGeometry(curve, pts.length * 3, 0.025, 4), '#3b3630'));
    addObstacle(x, (z1 + z2) / 2, 1.0, Math.abs(z2 - z1), 'wire');
  };

  const ruinedHouse = (cx: number, cz: number, w: number, d: number) => {
    const t = 0.45;
    // each side split with a gap (door / shell hole)
    const side = (x1: number, z1: number, x2: number, z2: number) => {
      const horizontal = Math.abs(x2 - x1) > Math.abs(z2 - z1);
      const len = horizontal ? Math.abs(x2 - x1) : Math.abs(z2 - z1);
      const gap = rand(1.4, 2.2);
      const gapAt = rand(0.25, 0.75) * len;
      const segA = gapAt - gap / 2;
      const segB = len - (gapAt + gap / 2);
      const h1 = rand(1.4, 2.4);
      const h2 = rand(1.0, 2.4);
      if (horizontal) {
        const x0 = Math.min(x1, x2);
        if (segA > 0.4) wall(x0 + segA / 2, z1, segA, t, h1);
        if (segB > 0.4) wall(x0 + len - segB / 2, z1, segB, t, h2);
      } else {
        const z0 = Math.min(z1, z2);
        if (segA > 0.4) wall(x1, z0 + segA / 2, t, segA, h1);
        if (segB > 0.4) wall(x1, z0 + len - segB / 2, t, segB, h2);
      }
    };
    side(cx - w / 2, cz - d / 2, cx + w / 2, cz - d / 2);
    side(cx - w / 2, cz + d / 2, cx + w / 2, cz + d / 2);
    side(cx - w / 2, cz - d / 2, cx - w / 2, cz + d / 2);
    side(cx + w / 2, cz - d / 2, cx + w / 2, cz + d / 2);
    groundParts.push(part(new THREE.PlaneGeometry(w, d), '#5c5348', cx, 0.015, cz, 0, 1, 1, 1, -Math.PI / 2));
    for (let i = 0; i < 10; i += 1) {
      pushMatrix(rubbleMatrices, cx + rand(-w / 2, w / 2), 0.1, cz + rand(-d / 2, d / 2), rand(0, 6), rand(0.5, 1.3));
    }
  };

  const mgNest = (x: number, z: number) => {
    const r = 1.5;
    const segs = 5;
    for (let i = 0; i < segs; i += 1) {
      const a1 = -Math.PI / 2 - 0.4 + ((Math.PI + 0.8) * i) / segs + Math.PI;
      const a2 = -Math.PI / 2 - 0.4 + ((Math.PI + 0.8) * (i + 1)) / segs + Math.PI;
      // arc opening toward +x (enemy side), sandbags facing -x (player)
      sandbagLine(x + Math.cos(a1) * r, z + Math.sin(a1) * r, x + Math.cos(a2) * r, z + Math.sin(a2) * r);
    }
    // gunner sits right behind the front sandbags so he can fire over them
    enemies.push({ x: x - 0.55, z, weapon: 'mg42', mg: true });
  };

  // ---------- enterable buildings ----------
  const roofs: Roof[] = [];
  const STYLE: Record<BuildingStyle, { wall: string; top: string; roof: string; ridge: string; floor: string; trim: string }> = {
    farmhouse: { wall: '#b9ad94', top: '#cfc4ab', roof: '#8a4a32', ridge: '#5e3122', floor: '#7a5b3c', trim: '#6d5a44' },
    barn: { wall: '#7a5236', top: '#8e6444', roof: '#4b4741', ridge: '#2f2c28', floor: '#6d5a3c', trim: '#4f3925' },
    townhouse: { wall: '#c8bba2', top: '#ddd2bb', roof: '#5b5f66', ridge: '#3b3e44', floor: '#6e5843', trim: '#7d6a52' },
    lodge: { wall: '#6a4a33', top: '#7d5a40', roof: '#e9edf0', ridge: '#c7ced3', floor: '#5f4732', trim: '#4a3424' },
  };

  /** solid block with its own colour (walls, lintels, furniture) */
  const block = (cx: number, cz: number, w: number, d: number, h: number, color: string, y0 = 0) => {
    staticParts.push(part(new THREE.BoxGeometry(w, h, d), color, cx, y0 + h / 2, cz));
  };

  type Opening = { at: number; width: number; kind: 'door' | 'window' };

  /**
   * One side of a building. Runs along x (horizontal) or z, from `a` to `b`,
   * with doors (open gaps) and windows (a sill you can shoot and see over,
   * but not walk through — it counts as low cover).
   */
  const buildingSide = (
    horizontal: boolean, fixed: number, a: number, b: number,
    openings: Opening[], H: number, T: number, st: (typeof STYLE)[BuildingStyle],
  ) => {
    const sorted = [...openings].sort((p, q) => p.at - q.at);
    let cursor = a;
    const seg = (from: number, to: number) => {
      const len = to - from;
      if (len < 0.15) return;
      const mid = (from + to) / 2;
      if (horizontal) {
        block(mid, fixed, len, T, H, st.wall);
        block(mid, fixed, len + 0.04, T + 0.06, 0.1, st.top, H);
        addObstacle(mid, fixed, len, T, 'wall');
      } else {
        block(fixed, mid, T, len, H, st.wall);
        block(fixed, mid, T + 0.06, len + 0.04, 0.1, st.top, H);
        addObstacle(fixed, mid, T, len, 'wall');
      }
    };
    for (const o of sorted) {
      const from = o.at - o.width / 2;
      const to = o.at + o.width / 2;
      seg(cursor, from);
      const mid = o.at;
      if (o.kind === 'window') {
        // sill (low cover) + lintel above (visual only)
        if (horizontal) {
          block(mid, fixed, o.width, T, 0.9, st.wall);
          block(mid, fixed, o.width, T + 0.08, 0.06, st.trim, 0.9);
          block(mid, fixed, o.width, T, H - 2.05, st.wall, 2.05);
          addObstacle(mid, fixed, o.width, T + 0.1, 'low');
        } else {
          block(fixed, mid, T, o.width, 0.9, st.wall);
          block(fixed, mid, T + 0.08, o.width, 0.06, st.trim, 0.9);
          block(fixed, mid, T, o.width, H - 2.05, st.wall, 2.05);
          addObstacle(fixed, mid, T + 0.1, o.width, 'low');
        }
      } else if (horizontal) {
        block(mid, fixed, o.width, T, H - 2.25, st.wall, 2.25);
      } else {
        block(fixed, mid, T, o.width, H - 2.25, st.wall, 2.25);
      }
      cursor = to;
    }
    seg(cursor, b);
  };

  const building = (cx: number, cz: number, w: number, d: number, style: BuildingStyle): Array<[number, number]> => {
    const st = STYLE[style];
    const H = style === 'barn' ? 3.0 : 2.6;
    const T = style === 'lodge' ? 0.42 : 0.35;
    const x0 = cx - w / 2;
    const x1 = cx + w / 2;
    const z0 = cz - d / 2;
    const z1 = cz + d / 2;
    const win = (at: number): Opening => ({ at, width: 1.1, kind: 'window' });
    const door = (at: number, width = 1.5): Opening => ({ at, width, kind: 'door' });
    const doorZ = cz + rand(-d / 4, d / 4);
    const westWinZ = doorZ > cz ? z0 + 1.1 : z1 - 1.1;

    // west side faces the player's approach; east side lets them continue forward
    buildingSide(false, x0, z0, z1, style === 'barn' ? [door(cz, 2.4)] : [door(doorZ), win(westWinZ)], H, T, st);
    buildingSide(false, x1, z0, z1, style === 'barn' ? [door(cz, 2.4)] : [door(cz + rand(-d / 4, d / 4)), win(doorZ > cz ? z1 - 1.1 : z0 + 1.1)], H, T, st);
    const sideWindows = (n: number) => Array.from({ length: n }, (_, i) => win(x0 + (w * (i + 1)) / (n + 1)));
    const nSide = style === 'barn' ? 1 : Math.max(1, Math.round(w / 3.4));
    buildingSide(true, z0, x0, x1, sideWindows(nSide), H, T, st);
    buildingSide(true, z1, x0, x1, sideWindows(nSide), H, T, st);
    // corner posts so the joints look solid
    for (const [px, pz] of [[x0, z0], [x1, z0], [x0, z1], [x1, z1]]) block(px, pz, T + 0.1, T + 0.1, H + 0.05, st.trim);

    // floor
    groundParts.push(part(new THREE.PlaneGeometry(w, d), st.floor, cx, 0.016, cz, 0, 1, 1, 1, -Math.PI / 2));

    // interior: partition wall with a doorway for the bigger houses
    const spots: Array<[number, number]> = [];
    // a defender at the west window (pressed against the sill, can fire out)
    if (style !== 'barn') spots.push([x0 + T / 2 + 0.55, westWinZ]);
    if (style !== 'barn' && w >= 6.5) {
      const px = cx + rand(-0.6, 0.6);
      const dz = cz + rand(-d / 5, d / 5);
      buildingSide(false, px, z0 + T / 2, z1 - T / 2, [door(dz, 1.3)], H, 0.25, st);
      spots.push([(x0 + px) / 2, cz + (dz > cz ? -d / 4 : d / 4)], [(px + x1) / 2, cz + (dz > cz ? -d / 4 : d / 4)]);
    } else {
      spots.push([cx - w / 5, cz + d / 5], [cx + w / 5, cz - d / 5]);
    }
    // furniture = low cover inside
    const furniture = style === 'barn' ? 3 : 2;
    for (let i = 0; i < furniture; i += 1) {
      const fx = cx + rand(-w / 2 + 1.2, w / 2 - 1.2);
      const fz = cz + rand(-d / 2 + 1.1, d / 2 - 1.1);
      if (!free(fx, fz, 0.9)) continue;
      if (style === 'barn') {
        // hay bales
        block(fx, fz, 1.2, 0.8, 0.8, '#c9a85a');
        addObstacle(fx, fz, 1.2, 0.8, 'low');
      } else if (i === 0) {
        block(fx, fz, 1.3, 0.75, 0.72, st.trim);
        addObstacle(fx, fz, 1.3, 0.75, 'low');
      } else {
        block(fx, fz, 0.7, 0.7, 0.7, '#7b6a4c');
        addObstacle(fx, fz, 0.7, 0.7, 'low');
      }
    }

    // gable roof: two slopes + ridge, one mesh per building so it can fade
    const ridgeAlongX = w >= d;
    const span = ridgeAlongX ? d + 0.6 : w + 0.6;
    const len = ridgeAlongX ? w + 0.6 : d + 0.6;
    const pitch = 0.5;
    const slopeW = span / 2 / Math.cos(pitch);
    const rise = Math.tan(pitch) * (span / 2);
    const roofParts: THREE.BufferGeometry[] = [];
    // the two slopes get different tones so the pitch reads from a top-down camera
    const shade = new THREE.Color(st.roof).multiplyScalar(0.72);
    for (const sgn of [-1, 1]) {
      const off = (sgn * span) / 4;
      const tone = sgn < 0 ? st.roof : shade;
      if (ridgeAlongX) {
        roofParts.push(part(new THREE.BoxGeometry(len, 0.12, slopeW), tone, cx, H + rise / 2, cz + off, 0, 1, 1, 1, sgn * pitch));
      } else {
        const g = new THREE.BoxGeometry(slopeW, 0.12, len);
        g.rotateZ(-sgn * pitch);
        roofParts.push(part(g, tone, cx + off, H + rise / 2, cz));
      }
    }
    roofParts.push(part(new THREE.BoxGeometry(ridgeAlongX ? len : 0.22, 0.14, ridgeAlongX ? 0.22 : len), st.ridge, cx, H + rise + 0.02, cz));
    const roof = new THREE.Mesh(
      merged(roofParts),
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, transparent: true, opacity: 1 }),
    );
    roof.receiveShadow = true;
    roof.renderOrder = 2;
    group.add(roof);
    roofs.push({ mesh: roof, minX: x0, maxX: x1, minZ: z0, maxZ: z1 });
    return spots;
  };

  const placeEnemyAt = (x: number, z: number, weapon?: WeaponId) => {
    for (let tries = 0; tries < 8; tries += 1) {
      const ex = x + rand(-0.4, 0.4);
      const ez = z + rand(-0.4, 0.4);
      if (free(ex, ez, 0.45)) {
        enemies.push({ x: ex, z: ez, weapon: weapon ?? (rng() < 0.55 ? 'kar98' : 'mp40'), mg: false });
        return;
      }
    }
  };

  const enemyCount = (base: number) => Math.max(1, Math.round(base * mission.enemyDensity + rand(-0.4, 0.6)));

  const placeEnemyNear = (x: number, z: number, weapon?: WeaponId) => {
    for (let tries = 0; tries < 12; tries += 1) {
      const ex = x + rand(-0.3, 0.3);
      const ez = z + rand(-1.5, 1.5);
      if (free(ex, ez, 0.5)) {
        enemies.push({ x: ex, z: ez, weapon: weapon ?? (rng() < 0.7 ? 'kar98' : 'mp40'), mg: false });
        return;
      }
    }
  };

  // ---------- borders ----------
  for (let x = -4; x < L + 6; x += 1.6) {
    for (const side of [-1, 1]) {
      const z = side * (HALF_W + 0.8 + rand(-0.3, 0.3));
      if (mission.theme === 'forest' && rng() < 0.5) tree(x, z + side * 0.8);
      else pushMatrix(bushMatrices, x, 0.6, z, rand(0, 6), rand(1.2, 1.7));
    }
  }
  addObstacle(L / 2, -HALF_W - 1, L + 20, 1.2, 'wall');
  addObstacle(L / 2, HALF_W + 1, L + 20, 1.2, 'wall');
  addObstacle(-2.5, 0, 1.2, HALF_W * 2 + 2, 'wall');
  addObstacle(L + 2.5, 0, 1.2, HALF_W * 2 + 2, 'wall');

  // ---------- sections ----------
  let x = 20;
  let mgLeft = mission.mgNests;
  const sectionStarts: number[] = [];
  while (x < L - 14) sectionStarts.push(x), (x += rand(13, 17));
  const mgSections = new Set<number>();
  for (let i = 0; i < mgLeft; i += 1) {
    const idx = Math.min(sectionStarts.length - 1, Math.floor(((i + 1) * sectionStarts.length) / (mgLeft + 1)) + 1);
    mgSections.add(idx);
  }

  sectionStarts.forEach((sx, idx) => {
    const theme = mission.theme;
    if (mgSections.has(idx) && mgLeft > 0) {
      mgLeft -= 1;
      const nz = rand(-6, 6);
      mgNest(sx + 4, nz);
      // flank cover for the player to approach
      sandbagLine(sx - 2, nz + (nz > 0 ? -7 : 7) - 1.5, sx - 2, nz + (nz > 0 ? -7 : 7) + 1.5);
      if (theme === 'forest') {
        for (let i = 0; i < 6; i += 1) {
          const tx = sx + rand(-4, 8);
          const tz = rand(-HALF_W + 1, HALF_W - 1);
          if (free(tx, tz, 1.2) && Math.hypot(tx - sx - 4, tz - nz) > 3) tree(tx, tz);
        }
      } else {
        wall(sx - 6, nz + (nz > 0 ? -4 : 4), 3, 0.45, 1.6);
      }
      for (let i = 0; i < enemyCount(2); i += 1) placeEnemyNear(sx + 6, rand(-9, 9));
      wire(sx + 0.5, nz - 3, nz + 3);
      return;
    }

    if (theme === 'bocage' && (idx === 1 || idx === 4)) {
      // Norman farm: stone farmhouse + barn in a hedged yard
      const fz = rng() < 0.5 ? -5.5 : 5.5;
      const spotsA = building(sx + 5, fz, 8, 5.6, 'farmhouse');
      const spotsB = building(sx + 6, -fz * 1.1 + (fz > 0 ? 1 : -1) * 0, 6.5, 4.6, 'barn');
      for (const [ex, ez] of [...spotsA, spotsB[0]]) placeEnemyAt(ex, ez);
      hedge(sx - 1, fz > 0 ? 0.8 : -HALF_W + 0.5, fz > 0 ? HALF_W - 0.5 : -0.8);
      for (let i = 0; i < enemyCount(1); i += 1) placeEnemyNear(sx + 11, rand(-3, 3));
    } else if (theme === 'bocage') {
      if (rng() < 0.6) {
        // hedge line with gaps
        const gaps = [rand(-10, -3), rand(3, 10)];
        let z = -HALF_W + 0.5;
        const pieces: Array<[number, number]> = [];
        for (const g of gaps.sort((a, b) => a - b)) {
          pieces.push([z, g - 1.4]);
          z = g + 1.4;
        }
        pieces.push([z, HALF_W - 0.5]);
        for (const [a, b] of pieces) if (b - a > 1) hedge(sx + 4, a, b);
        for (let i = 0; i < enemyCount(3); i += 1) placeEnemyNear(sx + 5.2, rand(-11, 11));
        for (let i = 0; i < 3; i += 1) {
          const tx = sx + rand(-3, 10);
          const tz = rand(-11, 11);
          if (free(tx, tz, 1.5)) tree(tx, tz);
        }
      } else {
        // open field with shell craters, carts and sandbags
        for (let i = 0; i < 3; i += 1) {
          const cz = rand(-10, 10);
          const cx = sx + rand(0, 10);
          if (free(cx, cz, 2)) sandbagLine(cx, cz - 1.3, cx, cz + 1.3);
        }
        for (let i = 0; i < 2; i += 1) {
          const tx = sx + rand(0, 10);
          const tz = rand(-11, 11);
          if (free(tx, tz, 1.5)) tree(tx, tz);
        }
        for (let i = 0; i < enemyCount(2); i += 1) placeEnemyNear(sx + rand(4, 11), rand(-10, 10));
        if (rng() < 0.6) wire(sx + 1, rand(-10, -2), rand(2, 10));
      }
    } else if (theme === 'village') {
      // a street of houses: intact (enterable, roofed) and bombed-out ones on both sides
      const intactSide = rng() < 0.5 ? -1 : 1;
      for (const side of [-1, 1]) {
        const hz = side * rand(6.2, 7.2);
        const hx = sx + rand(3, 6);
        if (side === intactSide || rng() < 0.35) {
          const spots = building(hx, hz, rand(7, 8.4), rand(5, 5.6), 'townhouse');
          spots.forEach(([ex, ez], i) => (i === 0 || rng() < 0.7) && placeEnemyAt(ex, ez));
        } else {
          ruinedHouse(hx, hz, rand(5, 6.5), rand(4, 5));
          placeEnemyNear(hx + rand(-1, 1), hz);
        }
      }
      // street barricade
      const bz = rand(-3, 3);
      sandbagLine(sx + 10, bz - 1.6, sx + 10, bz + 1.6);
      for (let i = 0; i < enemyCount(2); i += 1) placeEnemyNear(sx + 10.8, rand(-1.6, 1.6) + bz);
    } else if (theme === 'forest' && (idx === 1 || idx === 4)) {
      // forester's lodge in a clearing
      const lz = rand(-5, 5);
      const spots = building(sx + 5, lz, 7.4, 5.2, 'lodge');
      for (const [ex, ez] of spots) placeEnemyAt(ex, ez);
      for (let i = 0; i < 4; i += 1) {
        const tx = sx + rand(-2, 12);
        const tz = rand(-12, 12);
        if (free(tx, tz, 2.4)) tree(tx, tz);
      }
      for (let i = 0; i < enemyCount(1); i += 1) placeEnemyNear(sx + rand(9, 12), rand(-10, 10));
    } else {
      // forest
      for (let i = 0; i < 6; i += 1) {
        const tx = sx + rand(-2, 12);
        const tz = rand(-12, 12);
        if (free(tx, tz, 1.4)) tree(tx, tz);
      }
      // foxholes / log
      for (let i = 0; i < 2; i += 1) {
        const fz = rand(-9, 9);
        const fx = sx + rand(4, 10);
        if (free(fx, fz, 2)) {
          sandbagLine(fx - 0.9, fz - 1, fx - 0.9, fz + 1);
          placeEnemyNear(fx - 0.15, fz);
        }
      }
      for (let i = 0; i < enemyCount(2); i += 1) placeEnemyNear(sx + rand(5, 12), rand(-11, 11));
    }

    // supplies roughly every other section
    if (idx % 2 === 1) {
      for (let tries = 0; tries < 20; tries += 1) {
        const px = sx + rand(-3, 2);
        const pz = rand(-10, 10);
        if (free(px, pz, 0.8)) {
          pickups.push({ x: px, z: pz, type: idx % 4 === 1 ? 'medkit' : pick(['ammo', 'grenade', 'medkit'] as const) });
          break;
        }
      }
    }
  });

  // starting cover near spawn
  sandbagLine(7, -3.5, 7, -1.5);
  sandbagLine(7, 1.5, 7, 3.5);

  // ---------- instanced batches ----------
  const addInstanced = (geo: THREE.BufferGeometry, mat: THREE.Material, list: THREE.Matrix4[], shadow = true) => {
    if (!list.length) return;
    const mesh = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((m, i) => mesh.setMatrixAt(i, m));
    mesh.castShadow = shadow;
    mesh.receiveShadow = true;
    group.add(mesh);
  };
  addInstanced(sandbagGeo, sandbagMat, sandbagMatrices);
  addInstanced(bushGeo, bushMat, bushMatrices);
  addInstanced(rubbleGeo, rubbleMat, rubbleMatrices);
  addInstanced(trunkGeo, trunkMat, trunkMatrices);
  addInstanced(postGeo, wireMat, postMatrices, false);

  // ---------- ground ----------
  const groundTex = makeGroundTexture(pal, mission.theme, rng);
  groundTex.wrapS = groundTex.wrapT = THREE.RepeatWrapping;
  groundTex.repeat.set((L + 30) / 12, (HALF_W * 2 + 20) / 12);
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(L + 30, HALF_W * 2 + 20),
    new THREE.MeshStandardMaterial({ map: groundTex, roughness: 1 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(L / 2, 0, 0);
  ground.receiveShadow = true;
  group.add(ground);

  if (mission.theme === 'village') {
    const road = new THREE.Mesh(
      new THREE.PlaneGeometry(L + 10, 4.2),
      new THREE.MeshStandardMaterial({ color: '#7a6d57', roughness: 1, transparent: true, opacity: 0.75 }),
    );
    road.rotation.x = -Math.PI / 2;
    road.position.set(L / 2, 0.01, 0);
    road.receiveShadow = true;
    group.add(road);
  }

  // shell craters (decor) — opaque, baked into the ground batch
  const craterColor = new THREE.Color(pal.ground).lerp(new THREE.Color(pal.groundDark), 0.85);
  for (let i = 0; i < L / 6; i += 1) {
    groundParts.push(part(new THREE.CircleGeometry(rand(0.8, 1.8), 12), craterColor, rand(4, L - 4), 0.012, rand(-12, 12), 0, 1, 1, 1, -Math.PI / 2));
  }

  // extraction marker
  const extraction = new THREE.Vector3(L - 4, 0, 0);
  const zone = new THREE.Mesh(
    new THREE.RingGeometry(2.6, 3, 40),
    new THREE.MeshBasicMaterial({ color: '#7cff6b', transparent: true, opacity: 0.55 }),
  );
  zone.rotation.x = -Math.PI / 2;
  zone.position.set(extraction.x, 0.03, extraction.z);
  zone.name = 'extraction-ring';
  group.add(zone);
  const line = new THREE.Mesh(
    new THREE.PlaneGeometry(0.35, HALF_W * 2),
    new THREE.MeshBasicMaterial({ color: '#7cff6b', transparent: true, opacity: 0.35, depthWrite: false }),
  );
  line.rotation.x = -Math.PI / 2;
  line.position.set(extraction.x - 1.5, 0.03, 0);
  group.add(line);
  staticParts.push(part(new THREE.CylinderGeometry(0.05, 0.05, 3, 6), '#555555', extraction.x, 1.5, extraction.z));
  staticParts.push(part(new THREE.BoxGeometry(1.1, 0.7, 0.03), '#2f6d3a', extraction.x + 0.55, 2.6, extraction.z));

  // ---------- merged static batches (one draw call each) ----------
  if (staticParts.length) {
    const mesh = new THREE.Mesh(merged(staticParts), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92 }));
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  if (groundParts.length) {
    const mesh = new THREE.Mesh(
      merged(groundParts),
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
    );
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  if (wireParts.length) {
    group.add(new THREE.Mesh(merged(wireParts), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.5 })));
  }
  let canopies: Canopies | null = null;
  if (canopyList.length) {
    const geo = new THREE.IcosahedronGeometry(1, 1);
    const alpha = new THREE.InstancedBufferAttribute(new Float32Array(canopyList.length).fill(0.95), 1);
    alpha.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('instanceAlpha', alpha);
    const mat = new THREE.MeshStandardMaterial({ color: pal.canopy, roughness: 1, flatShading: true, transparent: true });
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float instanceAlpha;\nvarying float vInstAlpha;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvInstAlpha = instanceAlpha;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vInstAlpha;')
        .replace('vec4 diffuseColor = vec4( diffuse, opacity );', 'vec4 diffuseColor = vec4( diffuse, opacity * vInstAlpha );');
    };
    const mesh = new THREE.InstancedMesh(geo, mat, canopyList.length);
    const centers = new Float32Array(canopyList.length * 2);
    canopyList.forEach(([x, y, z, r], i) => {
      tmp.position.set(x, y, z);
      tmp.rotation.set(0, (x * 13.7 + z * 7.1) % 6.28, 0);
      tmp.scale.set(r, r * 0.75, r);
      tmp.updateMatrix();
      mesh.setMatrixAt(i, tmp.matrix);
      centers[i * 2] = x;
      centers[i * 2 + 1] = z;
    });
    mesh.castShadow = true;
    group.add(mesh);
    canopies = { mesh, centers, alpha };
  }

  return {
    group,
    roofs,
    grid: new ObstacleGrid(obstacles),
    obstacles,
    enemies,
    pickups,
    start: new THREE.Vector3(3, 0, 0),
    extraction,
    halfWidth: HALF_W,
    length: L,
    canopies,
    fogColor: new THREE.Color(pal.sky),
  };
}

function makeGroundTexture(pal: Palette, theme: Theme, rng: () => number): THREE.CanvasTexture {
  const size = 512;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  g.fillStyle = pal.ground;
  g.fillRect(0, 0, size, size);
  // mottled patches (tileable by wrapping draws)
  const blot = (color: string, count: number, rMin: number, rMax: number, alpha: number) => {
    g.fillStyle = color;
    for (let i = 0; i < count; i += 1) {
      const x = rng() * size;
      const y = rng() * size;
      const r = rMin + rng() * (rMax - rMin);
      g.globalAlpha = alpha * (0.4 + rng() * 0.6);
      for (const ox of [-size, 0, size]) {
        for (const oy of [-size, 0, size]) {
          g.beginPath();
          g.ellipse(x + ox, y + oy, r, r * (0.5 + rng() * 0.5), rng() * 3, 0, Math.PI * 2);
          g.fill();
        }
      }
    }
  };
  blot(pal.groundDark, 60, 10, 60, 0.35);
  blot(pal.groundLight, 50, 6, 40, 0.3);
  // fine grain / grass strokes
  g.globalAlpha = 0.35;
  for (let i = 0; i < 5000; i += 1) {
    const x = rng() * size;
    const y = rng() * size;
    g.fillStyle = rng() < 0.5 ? pal.groundDark : pal.groundLight;
    if (theme === 'forest') g.fillRect(x, y, 1.5, 1.5);
    else g.fillRect(x, y, 1, 2 + rng() * 3);
  }
  g.globalAlpha = 1;
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}
