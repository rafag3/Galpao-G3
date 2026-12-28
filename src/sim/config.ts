// Parâmetros de movimento. Ficam num lugar só para ajuste de "feel".
// Unidades: metros, segundos, radianos.

export const SIM_HZ = 60;
export const SIM_DT = 1 / SIM_HZ;

export const MOVE = {
  walkSpeed: 4.6,
  runSpeed: 6.4,
  crouchSpeed: 2.2,
  groundAccel: 45, // m/s² para atingir a velocidade alvo no chão
  airAccel: 8, // controle no ar, propositalmente baixo
  gravity: 20,
  jumpSpeed: 6.0, // pulo de ~0,9 m
  maxFallSpeed: 30,
};

export const BODY = {
  radius: 0.35,
  standHeight: 1.8,
  crouchHeight: 1.15,
  /** Distância do topo da cabeça até os olhos. */
  eyeFromTop: 0.12,
  /** Velocidade de transição da câmera ao agachar/levantar (m/s). */
  eyeLerpSpeed: 6,
  stepHeight: 0.35,
  maxSlopeDeg: 45,
};

export const LOOK = {
  maxPitch: (89 * Math.PI) / 180,
};

/** Silhueta dos alvos (também usada pelo render, para bater com a hitbox). */
export const TARGET = {
  health: 100,
  respawnSeconds: 3,
  body: { width: 0.5, height: 1.5, depth: 0.3 }, // de y = 0 a 1,5 m
  head: { size: 0.26, centerY: 1.66 },
};

export const COMBAT = {
  playerHealth: 100,
  botHealth: 100,
  playerRespawnSeconds: 3,
  botRespawnSeconds: 6,
};

/**
 * Parâmetros da IA (dificuldade "normal", calibrada para touch). Ângulos em radianos.
 * Referência medida: jogador parado a 13 m morre em ~2 s.
 * Os bots usam a MESMA arma do jogador: dispersão e recuo valem para eles.
 */
export const BOT = {
  /** Tempo entre ver o inimigo e o primeiro tiro. */
  reactionSeconds: 0.6,
  viewDistance: 45, // tela de celular: além disso o alvo vira poucos pixels
  /** Meio-ângulo do campo de visão. */
  halfFov: (60 * Math.PI) / 180,
  /** Perto assim, percebe mesmo de costas (passos). */
  proximitySense: 4,
  /** Ouve tiros até esta distância. */
  hearingDistance: 30,
  /** Intervalo entre checagens de visão (raycast é caro). */
  visionInterval: 0.15,
  /** Velocidade máxima de giro da mira. */
  turnSpeed: 4.5,
  /** Erro de mira ao avistar → erro após rastrear por `aimSettleSeconds`. */
  aimErrorStart: 0.1,
  aimErrorEnd: 0.016,
  aimSettleSeconds: 2,
  /** Só atira com a mira a menos disto do alvo. */
  fireCone: 0.05,
  burstSeconds: [0.2, 0.45] as const,
  pauseSeconds: [0.3, 0.65] as const,
  /** Tempo indo à última posição conhecida antes de desistir. */
  chaseSeconds: 8,
  /** Quanto tempo a informação de um avistamento vale para a equipe. */
  teamInfoSeconds: 6,
  repathSeconds: 1,
  arriveRadius: 0.7,
  /** Só agacha para trocar tiro com alvo a mais disto (perto, agachar é só ficar lento). */
  crouchMinDistance: 9,
};

/** Regras de rodada (CS simplificado, tempos encurtados para celular). */
export const ROUND = {
  /** Preparação: tempo para comprar sem sair do lugar (no celular, 3 s não davam). */
  freezeSeconds: 8,
  /** Depois da preparação, ainda dá para comprar dentro da base por este tempo. */
  buySeconds: 15,
  roundSeconds: 90,
  bombSeconds: 35,
  plantSeconds: 3,
  defuseSeconds: 5,
  /** Desarme com o kit. */
  defuseKitSeconds: 3,
  /** Distância máxima até a bomba para desarmar. */
  defuseRange: 1.6,
  /** Passar a menos disto de uma bomba caída a pega. */
  pickupRange: 1.2,
  postRoundSeconds: 5,
  winsToMatch: 5,
  /** Troca de lado depois desta rodada (como o intervalo do CS). */
  halftimeAfterRound: 4,
  /** Explosão: letal até `lethalRadius`, dano cai a zero em `maxRadius`. */
  explosionLethalRadius: 8,
  explosionMaxRadius: 20,
  /** Quem planta/desarma precisa estar quase parado. */
  maxUseSpeed: 0.6,
};

/** Parte da IA que muda com a dificuldade. */
export interface BotSkill {
  reactionSeconds: number;
  viewDistance: number;
  turnSpeed: number;
  aimErrorStart: number;
  aimErrorEnd: number;
  aimSettleSeconds: number;
  burstSeconds: readonly [number, number];
  pauseSeconds: readonly [number, number];
  /**
   * Chance de trocar tiro agachado (por avistamento, alvo distante): mira
   * mais precisa e corpo menor, em troca de ficar parado.
   */
  crouchChance: number;
}

export type Difficulty = 'easy' | 'normal' | 'hard';

/**
 * Referência medida (jogador parado a 13 m, mediana do tempo até morrer):
 * fácil ~2,9 s · normal ~1,7 s · difícil ~1,0 s.
 */
export const SKILLS: Record<Difficulty, BotSkill> = {
  easy: {
    reactionSeconds: 0.95,
    viewDistance: 35,
    turnSpeed: 3,
    aimErrorStart: 0.16,
    aimErrorEnd: 0.035,
    aimSettleSeconds: 3,
    burstSeconds: [0.15, 0.3],
    pauseSeconds: [0.5, 0.9],
    crouchChance: 0.25,
  },
  normal: {
    reactionSeconds: BOT.reactionSeconds,
    viewDistance: BOT.viewDistance,
    turnSpeed: BOT.turnSpeed,
    aimErrorStart: BOT.aimErrorStart,
    aimErrorEnd: BOT.aimErrorEnd,
    aimSettleSeconds: BOT.aimSettleSeconds,
    burstSeconds: BOT.burstSeconds,
    pauseSeconds: BOT.pauseSeconds,
    crouchChance: 0.45,
  },
  hard: {
    reactionSeconds: 0.38,
    viewDistance: 55,
    turnSpeed: 6,
    aimErrorStart: 0.06,
    aimErrorEnd: 0.009,
    aimSettleSeconds: 1.2,
    burstSeconds: [0.25, 0.5],
    pauseSeconds: [0.25, 0.5],
    crouchChance: 0.6,
  },
};

/** Economia (dinheiro em $). Valores do Galpão G3, no espírito dos FPS táticos. */
export const ECON = {
  start: 800,
  max: 16000,
  win: { elimination: 3250, time: 3250, bomb: 3500, defused: 3500 },
  /** Derrota: base + passo por derrota seguida, até o teto. */
  lossBase: 1400,
  lossStep: 500,
  lossMax: 3400,
  /** Ataque que plantou e perdeu ainda leva isto (cada um). */
  plantTeamBonus: 800,
  /** Quem plantou ou desarmou. */
  objectivePersonal: 300,
};

/** Equipamento à venda além das armas. */
export const GEAR = {
  armor: { price: 650, name: 'Colete' },
  armorHelmet: { price: 1000, name: 'Colete + capacete' },
  kit: { price: 400, name: 'Kit de desarme' },
};

/** Armas no chão. */
export const GROUND = {
  /** Passar a menos disto pega a arma, se o slot estiver vazio. */
  pickupRange: 1.0,
  /** Segurar a ação a menos disto troca pela arma do mesmo slot. */
  swapRange: 1.7,
  /** Quem soltou não pega de volta sem querer logo em seguida. */
  regrabSeconds: 1,
  max: 16,
  /** Bot sem arma principal desvia até esta distância para pegar uma. */
  botSeek: 14,
};

/** Passos: acima desta velocidade fazem barulho (devagar ou agachado é silencioso). */
export const STEPS = {
  minSpeed: 3.2,
  /** Bots ouvem passos até aqui (tiros: `BOT.hearingDistance`). */
  hearing: 11,
  /** Distância entre passos. */
  stride: 1.7,
};
