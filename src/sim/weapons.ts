// Definições de armas como dados. Novas armas = novas entradas, sem código.
// Ângulos em radianos, tempos em segundos, distâncias em metros, dinheiro em $.
//
// Os nomes são genéricos (tipo + calibre) e os números são do Galpão G3:
// inspirados no equilíbrio dos FPS táticos, não copiados de nenhum jogo.

import type { Team } from './Combatant';

export type WeaponSlot = 'primary' | 'secondary' | 'melee' | 'grenade';
export type WeaponKind = 'rifle' | 'smg' | 'shotgun' | 'sniper' | 'pistol' | 'knife' | 'grenade';
export type GrenadeType = 'he' | 'flash' | 'smoke';

export interface MeleeAttack {
  damage: number;
  /** Dano quando o golpe pega pelas costas. */
  backDamage: number;
  /** Intervalo até o próximo golpe. */
  interval: number;
}

export interface WeaponDef {
  id: string;
  name: string;
  /** Nome curto para o cartão da arma e a lista de abates. */
  short: string;
  slot: WeaponSlot;
  kind: WeaponKind;
  /** Preço na compra (0 = não se compra). */
  price: number;
  /** Dinheiro por abate com esta arma. */
  killReward: number;
  /** Só um lado pode comprar (como os fuzis de cada lado nos FPS táticos). */
  team?: Team;
  magSize: number;
  reserve: number;
  /** Intervalo entre tiros (0,1 s = 600 tiros/min). */
  fireInterval: number;
  automatic: boolean;
  damage: number;
  headshotMultiplier: number;
  /** Fração do dano que atravessa o colete (o resto vai para o colete). */
  armorPen: number;
  /** Multiplicador de dano a cada 10 m (1 = não cai com a distância). */
  falloff: number;
  /** Projéteis por disparo (escopeta). */
  pellets: number;
  /**
   * Quanto material o tiro atravessa (m de madeira de caixote). Atravessar
   * gasta: o dano cai na proporção do que foi usado. 0 = não atravessa.
   */
  penetration: number;
  reloadTime: number;
  /** Tempo para sacar a arma (não atira enquanto isso). */
  deployTime: number;
  /** Multiplicador da velocidade de quem a segura. */
  speed: number;
  range: number;
  spread: {
    /** Dispersão parado, de pé. */
    base: number;
    /** Somado proporcionalmente à velocidade (na velocidade de corrida). */
    moving: number;
    /** Somado no ar. */
    air: number;
    /** Multiplicador agachado. */
    crouchMultiplier: number;
    /** Fração do recuo acumulado que vira dispersão extra (rajada). */
    fromRecoil: number;
    /** Escopeta: abertura do leque de chumbos. */
    pellet?: number;
  };
  recoil: {
    /** Subida da mira por tiro. */
    pitchPerShot: number;
    /** Desvio lateral aleatório por tiro (com sinal). */
    yawJitter: number;
    /** Recuo vertical máximo acumulado. */
    maxPitch: number;
    /** Velocidade de retorno da mira ao centro. */
    recoveryPerSec: number;
    /** Tempo após o último tiro antes de começar a voltar. */
    recoveryDelay: number;
    /**
     * Padrão fixo do spray: depois de `climbShots` tiros subindo reto, a mira
     * puxa para um lado e depois para o outro (amplitude em rad por tiro).
     * Fixo de propósito: o jogador aprende a compensar.
     */
    climbShots?: number;
    sway?: number;
  };
  /** Luneta: campo de visão com zoom e dispersão extra sem ela. */
  scope?: { fov: number; unscopedSpread: number };
  /** Granada: tipo (o efeito fica em `Grenades.ts`) e quantas se carrega. */
  grenade?: GrenadeType;
  carryMax?: number;
  /** Faca: golpe rápido (gatilho) e forte (ação secundária). */
  melee?: { range: number; light: MeleeAttack; heavy: MeleeAttack };
}

const steadySpread = { air: 0.09, crouchMultiplier: 0.6, fromRecoil: 0.25 };

/** Fuzil do ataque. Mantém os números do fuzil original do jogo. */
export const RIFLE_762: WeaponDef = {
  id: 'rifle762',
  name: 'Fuzil 7.62',
  short: '7.62',
  slot: 'primary',
  kind: 'rifle',
  price: 2700,
  killReward: 300,
  team: 'attack',
  magSize: 30,
  reserve: 90,
  fireInterval: 0.1,
  automatic: true,
  damage: 34,
  headshotMultiplier: 4,
  armorPen: 0.78,
  falloff: 1,
  pellets: 1,
  penetration: 1.0,
  reloadTime: 2.2,
  deployTime: 0.9,
  speed: 0.96,
  range: 120,
  spread: { base: 0.002, moving: 0.035, ...steadySpread },
  recoil: { pitchPerShot: 0.011, yawJitter: 0.004, maxPitch: 0.14, recoveryPerSec: 0.55, recoveryDelay: 0.12, climbShots: 7, sway: 0.006 },
};

export const RIFLE_556: WeaponDef = {
  ...RIFLE_762,
  id: 'rifle556',
  name: 'Fuzil 5.56',
  penetration: 0.9,
  short: '5.56',
  price: 3000,
  team: 'defense',
  fireInterval: 0.09,
  damage: 31,
  armorPen: 0.7,
  reloadTime: 2.4,
  speed: 0.98,
  spread: { base: 0.0018, moving: 0.033, ...steadySpread },
  recoil: { pitchPerShot: 0.0085, yawJitter: 0.003, maxPitch: 0.11, recoveryPerSec: 0.6, recoveryDelay: 0.11, climbShots: 9, sway: 0.004 },
};

export const RIFLE_LIGHT: WeaponDef = {
  ...RIFLE_762,
  id: 'rifleLight',
  name: 'Fuzil Leve',
  penetration: 0.8,
  short: 'Leve',
  price: 1900,
  team: undefined,
  magSize: 35,
  fireInterval: 0.09,
  damage: 29,
  armorPen: 0.72,
  speed: 0.98,
  reloadTime: 2.6,
  spread: { base: 0.0035, moving: 0.04, ...steadySpread },
  recoil: { pitchPerShot: 0.009, yawJitter: 0.005, maxPitch: 0.12, recoveryPerSec: 0.55, recoveryDelay: 0.12, climbShots: 6, sway: 0.007 },
};

export const SMG: WeaponDef = {
  ...RIFLE_762,
  id: 'smg',
  name: 'SMG .45',
  short: 'SMG .45',
  kind: 'smg',
  price: 1250,
  killReward: 600,
  team: undefined,
  magSize: 25,
  reserve: 100,
  fireInterval: 0.085,
  damage: 27,
  armorPen: 0.6,
  penetration: 0.45,
  falloff: 0.85,
  reloadTime: 2.1,
  deployTime: 0.7,
  speed: 1.04,
  range: 80,
  // Boa andando, ruim de longe
  spread: { base: 0.006, moving: 0.016, air: 0.07, crouchMultiplier: 0.7, fromRecoil: 0.3 },
  recoil: { pitchPerShot: 0.0075, yawJitter: 0.006, maxPitch: 0.1, recoveryPerSec: 0.7, recoveryDelay: 0.1, climbShots: 5, sway: 0.006 },
};

/** Submetralhadora compacta 9 mm: barata, cadência altíssima, pouco dano. */
export const SMG_COMPACT: WeaponDef = {
  ...SMG,
  id: 'smgCompact',
  name: 'SMG Compacta 9mm',
  short: 'SMG 9',
  price: 1050,
  magSize: 30,
  reserve: 120,
  fireInterval: 0.07,
  damage: 23,
  armorPen: 0.55,
  penetration: 0.35,
  falloff: 0.8,
  reloadTime: 2.0,
  deployTime: 0.6,
  speed: 1.06,
  spread: { base: 0.008, moving: 0.014, air: 0.07, crouchMultiplier: 0.7, fromRecoil: 0.35 },
  recoil: { pitchPerShot: 0.006, yawJitter: 0.008, maxPitch: 0.09, recoveryPerSec: 0.75, recoveryDelay: 0.1, climbShots: 4, sway: 0.007 },
};

/** Fuzil bullpup com mira de aumento (2x): caro, preciso de longe. */
export const RIFLE_BULLPUP: WeaponDef = {
  ...RIFLE_762,
  id: 'rifleBullpup',
  name: 'Fuzil Bullpup',
  short: 'Bullpup',
  price: 3300,
  team: undefined,
  fireInterval: 0.095,
  damage: 30,
  armorPen: 0.8,
  penetration: 0.9,
  reloadTime: 2.6,
  speed: 0.95,
  spread: { base: 0.0016, moving: 0.034, air: 0.09, crouchMultiplier: 0.6, fromRecoil: 0.22 },
  recoil: { pitchPerShot: 0.008, yawJitter: 0.003, maxPitch: 0.1, recoveryPerSec: 0.6, recoveryDelay: 0.11, climbShots: 8, sway: 0.004 },
  scope: { fov: 0.62, unscopedSpread: 0 },
};

export const SHOTGUN: WeaponDef = {
  ...RIFLE_762,
  id: 'shotgun',
  name: 'Escopeta 12',
  short: '12',
  kind: 'shotgun',
  price: 1100,
  killReward: 900,
  team: undefined,
  magSize: 7,
  reserve: 28,
  fireInterval: 0.85,
  automatic: false,
  damage: 22,
  headshotMultiplier: 2,
  armorPen: 0.75,
  penetration: 0.15,
  falloff: 0.45,
  pellets: 9,
  reloadTime: 2.8,
  deployTime: 0.8,
  speed: 0.95,
  range: 35,
  spread: { base: 0.01, moving: 0.03, air: 0.08, crouchMultiplier: 0.85, fromRecoil: 0.1, pellet: 0.055 },
  recoil: { pitchPerShot: 0.05, yawJitter: 0.01, maxPitch: 0.1, recoveryPerSec: 0.5, recoveryDelay: 0.15 },
};

export const SNIPER: WeaponDef = {
  ...RIFLE_762,
  id: 'sniper',
  name: 'Precisão .338',
  short: '.338',
  kind: 'sniper',
  price: 4750,
  killReward: 100,
  team: undefined,
  magSize: 5,
  reserve: 30,
  fireInterval: 1.45,
  automatic: false,
  damage: 115,
  headshotMultiplier: 4,
  armorPen: 0.97,
  penetration: 2.0,
  falloff: 1,
  reloadTime: 3.4,
  deployTime: 1.1,
  speed: 0.84,
  range: 150,
  // Com a luneta é preciso parado; sem ela, ou andando, é loteria
  spread: { base: 0.0004, moving: 0.12, air: 0.25, crouchMultiplier: 0.8, fromRecoil: 0 },
  recoil: { pitchPerShot: 0.06, yawJitter: 0.01, maxPitch: 0.08, recoveryPerSec: 0.25, recoveryDelay: 0.2 },
  scope: { fov: 0.32, unscopedSpread: 0.09 },
};

export const PISTOL: WeaponDef = {
  ...RIFLE_762,
  id: 'pistol',
  name: 'Pistola 9mm',
  short: '9mm',
  slot: 'secondary',
  kind: 'pistol',
  price: 200,
  killReward: 300,
  team: undefined,
  magSize: 18,
  reserve: 90,
  fireInterval: 0.15,
  automatic: false,
  damage: 28,
  headshotMultiplier: 4,
  armorPen: 0.47,
  penetration: 0.35,
  falloff: 0.88,
  reloadTime: 2.1,
  deployTime: 0.45,
  speed: 1.03,
  range: 80,
  spread: { base: 0.003, moving: 0.03, air: 0.08, crouchMultiplier: 0.75, fromRecoil: 0.35 },
  recoil: { pitchPerShot: 0.012, yawJitter: 0.005, maxPitch: 0.08, recoveryPerSec: 0.7, recoveryDelay: 0.08 },
};

export const HEAVY_PISTOL: WeaponDef = {
  ...PISTOL,
  id: 'heavyPistol',
  name: 'Pistola .50',
  short: '.50',
  price: 700,
  magSize: 7,
  reserve: 35,
  fireInterval: 0.26,
  damage: 60,
  armorPen: 0.93,
  penetration: 0.75,
  falloff: 0.82,
  reloadTime: 2.2,
  deployTime: 0.55,
  speed: 1.0,
  spread: { base: 0.004, moving: 0.06, air: 0.12, crouchMultiplier: 0.75, fromRecoil: 0.45 },
  recoil: { pitchPerShot: 0.04, yawJitter: 0.012, maxPitch: 0.12, recoveryPerSec: 0.45, recoveryDelay: 0.12 },
};

export const KNIFE: WeaponDef = {
  ...PISTOL,
  id: 'knife',
  name: 'Faca',
  short: 'Faca',
  slot: 'melee',
  kind: 'knife',
  price: 0,
  killReward: 1500,
  magSize: 0,
  reserve: 0,
  fireInterval: 0.4,
  automatic: true,
  damage: 40,
  headshotMultiplier: 1,
  armorPen: 0.85,
  penetration: 0,
  falloff: 1,
  deployTime: 0.35,
  speed: 1.1,
  range: 1.8,
  spread: { base: 0, moving: 0, air: 0, crouchMultiplier: 1, fromRecoil: 0 },
  recoil: { pitchPerShot: 0, yawJitter: 0, maxPitch: 0, recoveryPerSec: 1, recoveryDelay: 0 },
  melee: {
    range: 1.8,
    light: { damage: 40, backDamage: 90, interval: 0.4 },
    heavy: { damage: 65, backDamage: 180, interval: 1.0 },
  },
};

const grenadeBase: WeaponDef = {
  ...PISTOL,
  slot: 'grenade',
  kind: 'grenade',
  killReward: 300,
  magSize: 1,
  reserve: 0,
  fireInterval: 0.9,
  automatic: false,
  damage: 0,
  headshotMultiplier: 1,
  armorPen: 0.5,
  falloff: 1,
  penetration: 0,
  deployTime: 0.5,
  speed: 1.04,
  range: 0,
  spread: { base: 0, moving: 0, air: 0, crouchMultiplier: 1, fromRecoil: 0 },
  recoil: { pitchPerShot: 0, yawJitter: 0, maxPitch: 0, recoveryPerSec: 1, recoveryDelay: 0 },
};

export const HE_GRENADE: WeaponDef = { ...grenadeBase, id: 'heGrenade', name: 'Granada', short: 'Granada', price: 300, grenade: 'he', carryMax: 1 };
export const FLASHBANG: WeaponDef = { ...grenadeBase, id: 'flashbang', name: 'Granada de luz', short: 'Luz', price: 200, grenade: 'flash', carryMax: 2 };
export const SMOKE_GRENADE: WeaponDef = { ...grenadeBase, id: 'smokeGrenade', name: 'Fumaça', short: 'Fumaça', price: 300, grenade: 'smoke', carryMax: 1 };
export const GRENADES: readonly WeaponDef[] = [HE_GRENADE, FLASHBANG, SMOKE_GRENADE];

/** Compatibilidade: o fuzil original (hoje o 7.62 do ataque). */
export const RIFLE = RIFLE_762;

export const WEAPONS: readonly WeaponDef[] = [PISTOL, HEAVY_PISTOL, SMG_COMPACT, SMG, SHOTGUN, RIFLE_BULLPUP, RIFLE_LIGHT, RIFLE_762, RIFLE_556, SNIPER, KNIFE, HE_GRENADE, FLASHBANG, SMOKE_GRENADE];

export const weaponById = (id: string): WeaponDef | undefined => WEAPONS.find((w) => w.id === id);

/** Fuzil padrão de cada lado (bots e modo treino). */
export const teamRifle = (team: Team): WeaponDef => (team === 'attack' ? RIFLE_762 : RIFLE_556);
