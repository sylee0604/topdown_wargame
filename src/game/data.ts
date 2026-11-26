export type WeaponId = 'garand' | 'thompson' | 'bar' | 'colt' | 'kar98' | 'mp40' | 'mg42';

export interface WeaponDef {
  id: WeaponId;
  name: string;
  caliber: string;
  /** seconds between shots */
  fireInterval: number;
  auto: boolean;
  damage: number;
  clip: number;
  /** spare ammo when found / issued; Infinity = unlimited */
  ammo: number;
  reload: number;
  /** base spread (radians) */
  spread: number;
  /** spread added per shot */
  kick: number;
  /** max spread from recoil */
  maxKick: number;
  /** spread recovery per second */
  recover: number;
  pellets?: number;
  range: number;
  sound: 'rifle' | 'smg' | 'pistol' | 'mg' | 'bolt';
  /** can be carried by the player */
  portable: boolean;
}

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  garand: {
    id: 'garand', name: 'M1 개런드', caliber: '.30-06', fireInterval: 0.2, auto: false, damage: 60,
    clip: 8, ammo: 64, reload: 1.6, spread: 0.012, kick: 0.045, maxKick: 0.16, recover: 0.35, range: 34,
    sound: 'rifle', portable: true,
  },
  thompson: {
    id: 'thompson', name: '톰슨 M1A1', caliber: '.45 ACP', fireInterval: 0.085, auto: true, damage: 26,
    clip: 30, ammo: 150, reload: 2.0, spread: 0.035, kick: 0.022, maxKick: 0.2, recover: 0.4, range: 24,
    sound: 'smg', portable: true,
  },
  bar: {
    id: 'bar', name: 'M1918 BAR', caliber: '.30-06', fireInterval: 0.13, auto: true, damage: 44,
    clip: 20, ammo: 120, reload: 2.4, spread: 0.022, kick: 0.035, maxKick: 0.22, recover: 0.32, range: 32,
    sound: 'mg', portable: true,
  },
  colt: {
    id: 'colt', name: '콜트 M1911', caliber: '.45 ACP', fireInterval: 0.18, auto: false, damage: 30,
    clip: 7, ammo: Infinity, reload: 1.2, spread: 0.03, kick: 0.05, maxKick: 0.18, recover: 0.5, range: 20,
    sound: 'pistol', portable: true,
  },
  kar98: {
    id: 'kar98', name: 'Kar98k', caliber: '7.92mm', fireInterval: 0.95, auto: false, damage: 95,
    clip: 5, ammo: 30, reload: 2.2, spread: 0.006, kick: 0.09, maxKick: 0.12, recover: 0.3, range: 38,
    sound: 'bolt', portable: true,
  },
  mp40: {
    id: 'mp40', name: 'MP40', caliber: '9mm', fireInterval: 0.1, auto: true, damage: 24,
    clip: 32, ammo: 96, reload: 2.0, spread: 0.035, kick: 0.02, maxKick: 0.18, recover: 0.42, range: 24,
    sound: 'smg', portable: true,
  },
  mg42: {
    id: 'mg42', name: 'MG42', caliber: '7.92mm', fireInterval: 0.055, auto: true, damage: 22,
    clip: 50, ammo: Infinity, reload: 3.2, spread: 0.05, kick: 0.012, maxKick: 0.16, recover: 0.5, range: 36,
    sound: 'mg', portable: false,
  },
};

export type Theme = 'bocage' | 'village' | 'forest';

export interface MissionDef {
  id: number;
  title: string;
  date: string;
  place: string;
  brief: string;
  difficulty: number;
  theme: Theme;
  startWeapon: WeaponId;
  allies: number;
  length: number;
  enemyDensity: number;
  mgNests: number;
  seed: number;
}

export const MISSIONS: MissionDef[] = [
  {
    id: 1, title: '보카주 울타리', date: '1944년 6월 12일', place: '노르망디, 프랑스',
    brief: '상륙 엿새째. 빽빽한 산울타리마다 독일군 소총수가 숨어 있다. 분대를 이끌고 울타리 지대를 돌파해 동쪽 집결지(녹색 연막)까지 전진하라. 울타리 틈은 사격 구역이다 — 엄폐를 놓치지 마라.',
    difficulty: 1, theme: 'bocage', startWeapon: 'garand', allies: 3, length: 110, enemyDensity: 0.8, mgNests: 0, seed: 1944,
  },
  {
    id: 2, title: '폐허 마을', date: '1944년 7월 25일', place: '생로 외곽, 프랑스',
    brief: '폭격으로 무너진 마을에 적 분대와 MG42 기관총 진지가 버티고 있다. 기관총은 정면으로 상대하지 마라 — 측면으로 돌거나 수류탄(우클릭/스페이스)을 써라. 마을 동쪽 끝 집결지에 도달하라.',
    difficulty: 2, theme: 'village', startWeapon: 'thompson', allies: 2, length: 130, enemyDensity: 1.05, mgNests: 1, seed: 725,
  },
  {
    id: 3, title: '아르덴 숲', date: '1944년 12월 19일', place: '바스토뉴 인근, 벨기에',
    brief: '눈 덮인 숲에서 아군 전선이 무너졌다. 남은 병력은 너와 한 명뿐. 기관총 진지 두 곳이 길목을 막고 있다. 나무를 방패 삼아 동쪽 아군 진지까지 살아서 돌아가라.',
    difficulty: 3, theme: 'forest', startWeapon: 'bar', allies: 1, length: 150, enemyDensity: 1.3, mgNests: 2, seed: 1219,
  },
];
