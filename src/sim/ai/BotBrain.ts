// Cérebro de um bot. Lê o mundo (visão por raycast, tiros ouvidos, informação
// da equipe) e produz o MESMO MoveIntent que o input do jogador produz.
//
// O "o quê" vem de fora: o comandante da equipe define um Objective (ir ao
// posto, ao site, plantar, desarmar, proteger a bomba). O cérebro decide o
// "como": caminhar, vigiar, perseguir, combater.
//
// Estados:
//   toGoal  → caminha até o ponto do objetivo
//   hold    → no ponto: vigia (varrendo o olhar) ou executa a ação (plantar/desarmar)
//   chase   → vai à última posição conhecida do inimigo
//   combat  → inimigo visível: mira com tempo de reação e erro, atira em rajadas

import { emptyIntent, type MoveIntent } from '../../input/InputIntents';
import type { BotPost } from '../../level/LevelData';
import type { Combatant } from '../Combatant';
import { BOT, type BotSkill, SKILLS } from '../config';
import type { EntityId } from '../events';
import type { HitRegistry } from '../HitRegistry';
import { clamp, lerp, type Vec3 } from '../math';
import { sightPoint } from '../vision';
import { NavGrid, type Point2 } from '../nav/NavGrid';
import type { PhysicsWorld } from '../PhysicsWorld';
import type { Rng } from '../rng';

export type BotState = 'toGoal' | 'hold' | 'chase' | 'combat';

export interface Objective {
  point: Point2;
  /** Direção a vigiar ao chegar. */
  watchYaw: number;
  /** Ao chegar, segura o botão de ação (plantar/desarmar). */
  use?: boolean;
  /** Pode largar o objetivo para apoiar um colega (padrão: sim, se não for `use`). */
  canRespond?: boolean;
}

export const objectiveFromPost = (post: BotPost): Objective => ({
  point: { x: post.position[0], z: post.position[1] },
  watchYaw: post.watchYaw,
});

/** Informação compartilhada pela equipe (comportamento simples de equipe). */
export interface TeamMemory {
  lastKnown: Vec3 | null;
  at: number;
  spotter: EntityId | null;
  /** Bot designado para ir apoiar; os demais seguram seus postos. */
  responder: EntityId | null;
}

export interface Noise {
  origin: Vec3;
  source: EntityId;
  /** Até onde se ouve (padrão: `BOT.hearingDistance`, o de um tiro). */
  radius?: number;
}

export interface BotContext {
  time: number;
  dt: number;
  self: Combatant;
  enemies: readonly Combatant[];
  physics: PhysicsWorld;
  hits: HitRegistry;
  nav: NavGrid;
  team: TeamMemory;
  noises: readonly Noise[];
  rng: Rng;
  /** Fumaça entre dois pontos (bloqueia a visão). */
  smoke?: (a: Vec3, b: Vec3) => boolean;
}

const wrap = (a: number) => {
  a = (a + Math.PI) % (Math.PI * 2);
  return (a < 0 ? a + Math.PI * 2 : a) - Math.PI;
};
const dist2 = (a: Point2, b: Point2) => Math.hypot(a.x - b.x, a.z - b.z);

export class BotBrain {
  state: BotState = 'toGoal';
  private triggerPulse = false;
  /** Arma no chão que vale buscar (posta pela GameSim quando o bot está sem arma principal). */
  pickup: Point2 | null = null;
  /** Arremesso de granada em andamento (no último ponto conhecido do inimigo). */
  private throwing: { target: Vec3; until: number; flash: boolean; count: number } | null = null;
  private lastThrowAt = -99;
  private lookAwayUntil = 0;
  private lookAwayYaw = 0;
  /** Visão atual do bot (o que vai no intent). */
  yaw = 0;
  pitch = 0;

  private path: Point2[] = [];
  private pathGoal: Point2 | null = null;
  private repathAt = 0;

  private visionTimer: number;
  private target: Combatant | null = null;
  private aimPoint: Vec3 | null = null;
  private visible = false;
  private firstSeenAt = 0;
  private lastKnown: Vec3 | null = null;
  private chaseUntil = 0;
  private lookAroundUntil = 0;

  private aimNoiseYaw = 0;
  private aimNoisePitch = 0;
  private firing = false;
  /** Decidido a cada novo avistamento: troca tiro agachado e sem se mover de lado. */
  private crouchFight = false;
  private phaseUntil = 0;
  private strafe = 0;

  private stuckCheckAt = 0;
  private stuckFrom: Point2 = { x: 0, z: 0 };
  private wantJump = false;
  private readonly sweepPhase: number;

  constructor(
    public objective: Objective,
    index: number,
    /** Dificuldade: reação, mira, alcance de visão. */
    public skill: BotSkill = SKILLS.normal,
  ) {
    this.visionTimer = index * 0.05; // escalona os raycasts entre bots
    this.sweepPhase = index * 2.1;
  }

  /** Inimigo que o bot está vendo agora (para o radar do time). */
  get seenTarget(): EntityId | null {
    return this.visible && this.target?.alive ? this.target.id : null;
  }

  /** Troca o objetivo; ignora mudanças pequenas para não ficar recalculando. */
  setObjective(o: Objective): void {
    const cur = this.objective;
    const changed = dist2(cur.point, o.point) > 1 || !!cur.use !== !!o.use;
    this.objective = o;
    if (!changed) return;
    if (this.state === 'hold' || (o.use && this.state === 'chase')) this.state = 'toGoal';
  }

  /** Chamado ao (re)nascer. */
  reset(yaw: number): void {
    this.state = 'toGoal';
    this.yaw = yaw;
    this.pitch = 0;
    this.path = [];
    this.pathGoal = null;
    this.visible = false;
    this.target = null;
    this.lastKnown = null;
    this.firing = false;
    this.crouchFight = false;
  }

  /** Para testes e diagnóstico. */
  get canSeeEnemy(): boolean {
    return this.visible;
  }

  think(ctx: BotContext): MoveIntent {
    this.perceive(ctx);
    this.decide(ctx);
    return this.act(ctx);
  }

  // ---------------------------------------------------------------- percepção

  private perceive(ctx: BotContext): void {
    const { time, dt, team, self } = ctx;
    this.visionTimer -= dt;

    // Cego pela granada de luz: não enxerga ninguém até passar
    if (self.blindUntil > time) {
      this.visible = false;
      this.target = null;
      return;
    }
    if (this.visionTimer <= 0) {
      this.visionTimer = BOT.visionInterval;
      const wasVisible = this.visible;
      this.visible = false;
      let bestD = Infinity;
      for (const e of ctx.enemies) {
        if (!e.alive) continue;
        const seen = this.lineOfSight(ctx, e);
        if (!seen) continue;
        const d = Math.hypot(e.controller.state.feet.x - self.controller.state.feet.x, e.controller.state.feet.z - self.controller.state.feet.z);
        if (d < bestD) {
          bestD = d;
          this.visible = true;
          this.target = e;
          this.aimPoint = seen;
        }
      }
      if (this.visible && this.target) {
        if (!wasVisible) {
          this.firstSeenAt = time;
          this.aimNoiseYaw = (ctx.rng.next() * 2 - 1) * this.skill.aimErrorStart;
          this.aimNoisePitch = (ctx.rng.next() * 2 - 1) * this.skill.aimErrorStart * 0.5;
          this.crouchFight = bestD > BOT.crouchMinDistance && ctx.rng.next() < this.skill.crouchChance;
        }
        this.lastKnown = { ...this.target.controller.state.feet };
        team.lastKnown = this.lastKnown;
        team.at = time;
        team.spotter = self.id;
      }
    } else if (this.visible && this.target?.alive) {
      // Entre checagens, segue o alvo que já está visível
      const t = this.target.controller;
      this.aimPoint = { x: t.state.feet.x, y: this.aimPoint && this.aimPoint.y > t.chestY() + 0.2 ? t.headLineY() + 0.12 : t.chestY(), z: t.state.feet.z };
      this.lastKnown = { ...t.state.feet };
    }
    if (this.target && !this.target.alive) this.visible = false;

    // Audição: tiro inimigo por perto revela a posição
    if (!this.visible) {
      for (const n of ctx.noises) {
        const enemy = ctx.enemies.some((e) => e.id === n.source);
        const feet = self.controller.state.feet;
        if (enemy && Math.hypot(n.origin.x - feet.x, n.origin.z - feet.z) < (n.radius ?? BOT.hearingDistance)) {
          this.lastKnown = { x: n.origin.x, y: 0, z: n.origin.z };
          team.lastKnown = this.lastKnown;
          team.at = time;
          team.spotter = self.id;
          this.startChase(time);
        }
      }
    }
  }

  /** Retorna o ponto visível do inimigo (peito ou cabeça), ou null. */
  private lineOfSight(ctx: BotContext, enemy: Combatant): Vec3 | null {
    const me = ctx.self.controller;
    const eye = me.eyePosition();
    const ef = enemy.controller.state.feet;
    const dx = ef.x - eye.x;
    const dz = ef.z - eye.z;
    const d = Math.hypot(dx, dz);
    if (d > this.skill.viewDistance) return null;
    const off = Math.abs(wrap(Math.atan2(dx, dz) - this.yaw));
    if (off > BOT.halfFov && d > BOT.proximitySense) return null;

    const p = sightPoint(ctx.physics, ctx.hits, ctx.self, enemy);
    return p && ctx.smoke?.(ctx.self.controller.eyePosition(), p) ? null : p;
  }

  // ------------------------------------------------------------------ decisão

  private startChase(time: number) {
    if (this.state !== 'combat') this.state = 'chase';
    this.chaseUntil = time + BOT.chaseSeconds;
    this.lookAroundUntil = 0;
  }

  private decide(ctx: BotContext): void {
    const { time, team, self } = ctx;
    const feet = self.controller.state.feet;

    if (this.visible) {
      this.state = 'combat';
      return;
    }
    if (this.state === 'combat') {
      this.startChase(time); // perdeu de vista: vai atrás
      this.state = 'chase';
    }

    // Apoio de equipe: só o bot designado larga o objetivo
    const canRespond = this.objective.canRespond ?? !this.objective.use;
    if (
      canRespond &&
      (this.state === 'hold' || this.state === 'toGoal') &&
      team.responder === self.id &&
      team.lastKnown &&
      time - team.at < BOT.teamInfoSeconds
    ) {
      this.lastKnown = team.lastKnown;
      this.startChase(time);
    }

    if (this.state === 'chase') {
      const arrived = this.lastKnown && dist2(feet, this.lastKnown) < 1.5;
      if (arrived && !this.lookAroundUntil) this.lookAroundUntil = time + 2;
      if (time > this.chaseUntil || (this.lookAroundUntil && time > this.lookAroundUntil)) {
        this.state = 'toGoal';
        this.lastKnown = null;
        if (team.responder === self.id) team.responder = null;
      }
    }

    if (this.state === 'toGoal' && dist2(feet, this.objective.point) < BOT.arriveRadius) this.state = 'hold';
    // Empurrado para fora do ponto (ou ponto mudou de lugar): volta
    if (this.state === 'hold' && dist2(feet, this.objective.point) > BOT.arriveRadius * 3) this.state = 'toGoal';
  }

  // ------------------------------------------------------------------- ação

  private act(ctx: BotContext): MoveIntent {
    const { time, dt, self } = ctx;
    const intent = emptyIntent(this.yaw, this.pitch);
    const weapon = self.weapon.state;
    // Sem principal e com uma arma por perto: desvia para pegar (não larga plantio/desarme)
    if (this.state === 'hold' && this.pickup && !this.objective.use) this.state = 'toGoal';
    if (this.throwGrenade(ctx, intent)) return this.finish(ctx, intent, this.throwYaw, this.throwPitch);
    let desiredYaw = this.yaw;
    let desiredPitch = 0;

    switch (this.state) {
      case 'combat': {
        const eye = self.controller.eyePosition();
        const p = this.aimPoint!;
        const dx = p.x - eye.x;
        const dz = p.z - eye.z;
        desiredYaw = Math.atan2(dx, dz);
        desiredPitch = Math.atan2(eye.y - p.y, Math.hypot(dx, dz));

        // Erro de mira: começa grande e assenta enquanto rastreia o alvo
        const settle = clamp((time - this.firstSeenAt) / this.skill.aimSettleSeconds, 0, 1);
        const err = lerp(this.skill.aimErrorStart, this.skill.aimErrorEnd, settle);
        this.aimNoiseYaw = clamp(this.aimNoiseYaw + (ctx.rng.next() - 0.5) * err * 4 * dt, -err, err);
        this.aimNoisePitch = clamp(this.aimNoisePitch + (ctx.rng.next() - 0.5) * err * 2 * dt, -err * 0.5, err * 0.5);
        this.aimNoiseYaw *= 1 - (1 - err / this.skill.aimErrorStart) * dt * 2;
        this.aimNoisePitch *= 1 - (1 - err / this.skill.aimErrorStart) * dt * 2;
        desiredYaw += this.aimNoiseYaw;
        desiredPitch += this.aimNoisePitch;

        // Alterna rajada (parado, preciso) e pausa (se movendo de lado)
        if (time >= this.phaseUntil) {
          this.firing = !this.firing;
          const [a, b] = this.firing ? this.skill.burstSeconds : this.skill.pauseSeconds;
          this.phaseUntil = time + a + ctx.rng.next() * (b - a);
          if (!this.firing) this.strafe = ctx.rng.next() < 0.5 ? -1 : 1;
        }
        const reacted = time - this.firstSeenAt >= this.skill.reactionSeconds;
        const onTarget =
          Math.abs(wrap(desiredYaw - this.yaw)) < BOT.fireCone && Math.abs(desiredPitch - this.pitch) < BOT.fireCone;
        if (this.crouchFight) {
          // Agachado: atira em rajadas e recarrega no lugar, sem andar de lado
          intent.crouch = true;
          if (weapon.mag === 0) intent.reload = true;
          else intent.fire = this.firing && reacted && onTarget;
        } else if (weapon.mag === 0) {
          intent.reload = true;
          intent.moveX = this.strafe || 1;
        } else if (this.firing) {
          intent.fire = reacted && onTarget;
        } else {
          intent.moveX = this.strafe;
        }
        break;
      }
      case 'chase':
      case 'toGoal': {
        const goal =
          this.state === 'chase' && this.lastKnown
            ? { x: this.lastKnown.x, z: this.lastKnown.z }
            : this.pickup && !this.objective.use
              ? this.pickup
              : this.objective.point;
        const dir = this.follow(ctx, goal);
        if (dir) {
          desiredYaw = Math.atan2(dir.x, dir.z);
          this.toLocal(intent, dir);
          intent.run = true;
        } else if (this.state === 'chase') {
          desiredYaw = this.yaw + dt * 2; // chegou: olha em volta
        }
        if (!this.visible && weapon.mag < weapon.def.magSize * 0.4) intent.reload = true;
        break;
      }
      case 'hold': {
        if (this.objective.use) {
          // Plantando/desarmando: agachado e parado, segurando a ação
          intent.use = true;
          intent.crouch = true;
          desiredYaw = this.objective.watchYaw;
        } else {
          desiredYaw = this.objective.watchYaw + Math.sin(time * 0.6 + this.sweepPhase) * 0.55;
          if (weapon.mag < weapon.def.magSize) intent.reload = true;
        }
        break;
      }
    }

    return this.finish(ctx, intent, desiredYaw, desiredPitch);
  }

  private throwYaw = 0;
  private throwPitch = 0;

  /**
   * Granada no inimigo que sumiu de vista: perseguindo, a 7-22 m do último
   * ponto conhecido, uma vez a cada 10 s no máximo. Saca, mira em arco e joga.
   * Depois de uma de luz, vira de costas para não se cegar.
   */
  private throwGrenade(ctx: BotContext, intent: MoveIntent): boolean {
    const { time, self } = ctx;
    const inv = self.inventory;
    const feet = self.controller.state.feet;
    if (!this.throwing) {
      if (this.state !== 'chase' || this.visible || !this.lastKnown || inv.grenadeCount === 0 || time - this.lastThrowAt < 10) return false;
      const d = dist2(feet, this.lastKnown);
      if (d < 7 || d > 22 || ctx.rng.next() > 0.03) return false;
      const g = inv.slots.grenade?.state.def.grenade;
      if (!g || g === 'smoke') return false;
      this.throwing = { target: { ...this.lastKnown }, until: time + 2.5, flash: g === 'flash', count: inv.grenadeCount };
    }
    const t = this.throwing;
    if (inv.grenadeCount < t.count || time > t.until || this.visible) {
      // Jogou (ou desistiu): volta à arma
      if (inv.grenadeCount < t.count) {
        this.lastThrowAt = time;
        if (t.flash) {
          this.lookAwayUntil = time + 1.8;
          this.lookAwayYaw = wrap(this.yaw + Math.PI);
        }
      } else if (inv.active === 'grenade') intent.switchTo = inv.slots.primary ? 'primary' : 'secondary';
      this.throwing = null;
      return false;
    }
    if (inv.active !== 'grenade') intent.switchTo = 'grenade';
    const d = dist2(feet, t.target);
    this.throwYaw = Math.atan2(t.target.x - feet.x, t.target.z - feet.z);
    // Arco: mais longe, mira mais alto (pitch negativo = para cima)
    this.throwPitch = -0.12 - 0.3 * Math.min(1, d / 22);
    const aimed = Math.abs(wrap(this.throwYaw - this.yaw)) < 0.08 && Math.abs(this.throwPitch - this.pitch) < 0.08;
    intent.fire = inv.active === 'grenade' && inv.ready && aimed;
    return true;
  }

  /** Giro limitado, pulo e gatilho das semiautomáticas: fim de todo `act`. */
  private finish(ctx: BotContext, intent: MoveIntent, desiredYaw: number, desiredPitch: number): MoveIntent {
    const { time, dt, self } = ctx;
    const weapon = self.weapon.state;
    if (time < this.lookAwayUntil && this.state !== 'combat') desiredYaw = this.lookAwayYaw;
    // Giro com velocidade limitada: o bot não "teleporta" a mira
    const maxTurn = this.skill.turnSpeed * dt;
    this.yaw = wrap(this.yaw + clamp(wrap(desiredYaw - this.yaw), -maxTurn, maxTurn));
    this.pitch += clamp(desiredPitch - this.pitch, -maxTurn, maxTurn);
    intent.yaw = this.yaw;
    intent.pitch = this.pitch;
    intent.jump = this.wantJump;
    this.wantJump = false;
    // Arma semiautomática (pistola, escopeta): aperta e solta o gatilho
    if (intent.fire && !weapon.def.automatic) {
      this.triggerPulse = !this.triggerPulse;
      intent.fire = this.triggerPulse;
    }
    return intent;
  }

  /** Converte direção de mundo em movimento relativo ao yaw atual. */
  private toLocal(intent: MoveIntent, dir: Point2) {
    const s = Math.sin(this.yaw);
    const c = Math.cos(this.yaw);
    intent.moveZ = dir.x * s + dir.z * c;
    intent.moveX = dir.x * c - dir.z * s;
  }

  /** Segue o caminho até `goal`; retorna a direção normalizada ou null se chegou. */
  private follow(ctx: BotContext, goal: Point2): Point2 | null {
    const { time, nav } = ctx;
    const feet = ctx.self.controller.state.feet;
    if (dist2(feet, goal) < BOT.arriveRadius) return null;

    const goalMoved = !this.pathGoal || dist2(this.pathGoal, goal) > 1;
    if (goalMoved || time >= this.repathAt || this.path.length === 0) {
      this.path = nav.findPath(feet, goal) ?? [];
      this.pathGoal = goal;
      this.repathAt = time + BOT.repathSeconds;
    }
    while (this.path.length > 1 && dist2(feet, this.path[0]) < 0.45) this.path.shift();
    const next = this.path[0];
    if (!next) return null;

    // Anti-travamento: se quase não andou em 1 s, recalcula e pula
    if (time >= this.stuckCheckAt) {
      if (dist2(feet, this.stuckFrom) < 0.3) {
        this.repathAt = 0;
        this.wantJump = true;
      }
      this.stuckFrom = { x: feet.x, z: feet.z };
      this.stuckCheckAt = time + 1;
    }

    const dx = next.x - feet.x;
    const dz = next.z - feet.z;
    const len = Math.hypot(dx, dz) || 1;
    return { x: dx / len, z: dz / len };
  }
}
