// Disparo por raycast (hitscan), munição, recarga, dispersão e recuo.
// Sem dependência de render: tudo que o jogador vê sai dos eventos.

import { MOVE } from './config';
import type { EntityId, EventQueue } from './events';
import type { HitInfo, HitRegistry } from './HitRegistry';
import { approach, clamp, type Vec3 } from './math';
import { PhysicsWorld, RAPIER } from './PhysicsWorld';
import type { PlayerState } from './PlayerController';
import { Rng } from './rng';
import type { WeaponDef } from './weapons';
import type { BlockKind } from '../level/LevelData';

export interface WeaponState {
  def: WeaponDef;
  mag: number;
  reserve: number;
  reloading: boolean;
  /** 0 → 1 durante a recarga. */
  reloadProgress: number;
  /** Recuo atual somado à mira (pitch negativo = para cima). */
  recoilPitch: number;
  recoilYaw: number;
  /** Tempo desde o último tiro (para animações e retorno do recuo). */
  sinceLastShot: number;
  shotsFired: number;
  /** Luneta ligada (só armas com `scope`). */
  scoped: boolean;
}

/** O que a arma entrega à GameSim para ela aplicar colete, costas e morte. */
export interface DamageInfo {
  /** Dano já com parte do corpo e distância, antes do colete. */
  damage: number;
  def: WeaponDef;
  /** Direção do golpe ou tiro (para saber se pegou pelas costas). */
  direction: Vec3;
  /** Golpe de faca: dano de frente e de costas. */
  melee?: { front: number; back: number };
}

/**
 * Quanto cada metro de material gasta da penetração da arma. Caixote e
 * mureta são finos/macios; parede, pilar, contêiner e caminhão não passam.
 */
const PEN_FACTOR: Partial<Record<BlockKind, number>> = { crate: 0.4 };

/** Multiplicador por parte do corpo (cabeça vem da arma). */
export const LEG_MULTIPLIER = 0.75;

/** Direção de visão a partir de yaw/pitch (pitch positivo = para baixo). */
export function viewDirection(yaw: number, pitch: number): Vec3 {
  const cp = Math.cos(pitch);
  return { x: Math.sin(yaw) * cp, y: -Math.sin(pitch), z: Math.cos(yaw) * cp };
}

export class WeaponController {
  readonly state: WeaponState;
  /** Granada: quem cria o projétil (a GameSim). */
  throwHook?: (def: WeaponDef, eye: Vec3, dir: Vec3) => void;
  private cooldown = 0;
  private reloadTimer = 0;
  private triggerWasDown = false;

  /**
   * @param owner entidade que segura a arma (vai nos eventos)
   * @param applyDamage aplica o dano na entidade atingida (decidido pela GameSim)
   */
  constructor(
    def: WeaponDef,
    private readonly owner: EntityId,
    private readonly physics: PhysicsWorld,
    private readonly hits: HitRegistry,
    private readonly events: EventQueue,
    private readonly applyDamage: (hit: HitInfo, info: DamageInfo) => void,
    private readonly rng = new Rng(),
    reserve = def.reserve,
  ) {
    this.state = {
      def,
      mag: def.magSize,
      reserve,
      reloading: false,
      reloadProgress: 0,
      recoilPitch: 0,
      recoilYaw: 0,
      sinceLastShot: 99,
      shotsFired: 0,
      scoped: false,
    };
  }

  /**
   * @param input.alt ação secundária neste tick (luneta liga/desliga; faca: golpe forte)
   * @param blocked sacando a arma: nada de tiro nem recarga
   */
  step(
    input: { fire: boolean; reload: boolean; alt?: boolean },
    player: PlayerState,
    eye: Vec3,
    exclude: RAPIER.Collider,
    dt: number,
    blocked = false,
  ): void {
    const s = this.state;
    const def = s.def;
    this.cooldown = Math.max(0, this.cooldown - dt);
    s.sinceLastShot += dt;

    if (def.melee) {
      this.stepMelee(input, player, eye, exclude, blocked);
      return;
    }
    if (blocked) {
      this.triggerWasDown = input.fire;
      return;
    }
    if (input.alt && def.scope && !s.reloading) s.scoped = !s.scoped;

    // Recarga
    if (s.reloading) {
      this.reloadTimer -= dt;
      s.reloadProgress = clamp(1 - this.reloadTimer / def.reloadTime, 0, 1);
      if (this.reloadTimer <= 0) {
        const take = Math.min(def.magSize - s.mag, s.reserve);
        s.mag += take;
        s.reserve -= take;
        s.reloading = false;
        s.reloadProgress = 0;
        this.events.push({ type: 'reloadEnd', shooter: this.owner });
      }
    } else if (input.reload) {
      this.startReload();
    }

    // Disparo
    const triggerPressed = input.fire && (def.automatic || !this.triggerWasDown);
    // Tolerância: somas de 1/60 acumulam erro de ponto flutuante
    if (triggerPressed && !s.reloading && this.cooldown <= 1e-6) {
      if (s.mag > 0) {
        this.fire(player, eye, exclude);
        this.cooldown += def.fireInterval;
      } else if (!this.triggerWasDown) {
        this.events.push({ type: 'dryFire', shooter: this.owner });
        this.startReload(); // recarga automática ao tentar atirar sem bala
      }
    }
    this.triggerWasDown = input.fire;

    // Retorno do recuo ao centro
    if (s.sinceLastShot > def.recoil.recoveryDelay) {
      const r = def.recoil.recoveryPerSec * dt;
      s.recoilPitch = approach(s.recoilPitch, 0, r);
      s.recoilYaw = approach(s.recoilYaw, 0, r * 0.5);
    }
    if (!input.fire && s.sinceLastShot > def.recoil.recoveryDelay) s.shotsFired = 0;
  }

  /** Nova rodada: pente e reserva cheios, sem recarga ou recuo pendente. */
  refill(): void {
    const s = this.state;
    s.mag = s.def.magSize;
    s.reserve = Math.max(s.reserve, s.def.reserve);
    this.holster();
    s.recoilPitch = s.recoilYaw = 0;
    this.cooldown = 0;
  }

  /** Arma guardada (troca ou soltou): cancela a recarga e desliga a luneta. */
  holster(): void {
    const s = this.state;
    s.reloading = false;
    s.reloadProgress = 0;
    s.scoped = false;
    this.reloadTimer = 0;
    this.triggerWasDown = false;
  }

  /** Dispersão atual em radianos (exposta para a mira dinâmica do HUD). */
  currentSpread(player: PlayerState): number {
    const sp = this.state.def.spread;
    const speed = Math.hypot(player.velocity.x, player.velocity.z);
    let spread = sp.base + sp.moving * clamp(speed / MOVE.runSpeed, 0, 1);
    if (!player.grounded) spread += sp.air;
    if (player.crouching) spread *= sp.crouchMultiplier;
    const sc = this.state.def.scope;
    if (sc && !this.state.scoped) spread += sc.unscopedSpread;
    return spread + Math.abs(this.state.recoilPitch) * sp.fromRecoil;
  }

  private startReload(): void {
    const s = this.state;
    if (s.reloading || s.mag >= s.def.magSize || s.reserve <= 0) return;
    s.reloading = true;
    s.reloadProgress = 0;
    s.scoped = false;
    this.reloadTimer = s.def.reloadTime;
    this.events.push({ type: 'reloadStart', shooter: this.owner, duration: s.def.reloadTime });
  }

  private fire(player: PlayerState, eye: Vec3, exclude: RAPIER.Collider): void {
    const s = this.state;
    const def = s.def;
    if (def.grenade) {
      // Arremesso: a mira é a direção; sem dispersão nem recuo
      s.mag--;
      s.shotsFired++;
      s.sinceLastShot = 0;
      this.throwHook?.(def, eye, viewDirection(player.yaw, player.pitch));
      return;
    }

    // Dispersão: ponto aleatório num disco com raio = spread
    const spread = this.currentSpread(player);
    const r = Math.sqrt(this.rng.next()) * spread;
    const a = this.rng.next() * Math.PI * 2;
    const yaw = player.yaw + s.recoilYaw + Math.cos(a) * r;
    const pitch = player.pitch + s.recoilPitch + Math.sin(a) * r;
    const dir = viewDirection(yaw, pitch);

    s.mag--;
    const n = s.shotsFired;
    s.shotsFired++;
    s.sinceLastShot = 0;
    this.events.push({ type: 'shot', shooter: this.owner, origin: eye, direction: dir, weapon: def.id });

    // Recuo aplicado DEPOIS do tiro: o primeiro tiro é preciso. Padrão fixo:
    // sobe reto e depois puxa para um lado e para o outro.
    const rc = def.recoil;
    s.recoilPitch = Math.max(s.recoilPitch - rc.pitchPerShot, -rc.maxPitch);
    const sway = rc.climbShots !== undefined && n >= rc.climbShots ? Math.sin((n - rc.climbShots) * 0.5 + 0.6) * (rc.sway ?? 0) : 0;
    s.recoilYaw += sway + (this.rng.next() * 2 - 1) * rc.yawJitter;

    if (def.pellets <= 1) {
      this.trace(eye, dir, exclude, def.range, (part, dist) => this.bulletDamage(part, dist));
      return;
    }
    // Escopeta: leque de chumbos em volta da direção do tiro. Cada um causa
    // dano separado; os que pegam no mesmo alvo somam num só acerto.
    const total = new Map<string, { hit: HitInfo; damage: number }>();
    for (let i = 0; i < def.pellets; i++) {
      const pr = Math.sqrt(this.rng.next()) * (def.spread.pellet ?? 0.05);
      const pa = this.rng.next() * Math.PI * 2;
      const d = viewDirection(yaw + Math.cos(pa) * pr, pitch + Math.sin(pa) * pr);
      this.trace(
        eye,
        d,
        exclude,
        def.range,
        (part, dist) => this.bulletDamage(part, dist),
        (hit, damage) => {
          const key = `${hit.victim}|${hit.part}`;
          const cur = total.get(key);
          if (cur) cur.damage += damage;
          else total.set(key, { hit, damage });
        },
        i > 2, // decalques só dos primeiros: no celular, 9 por tiro pesa
      );
    }
    for (const { hit, damage } of total.values()) this.applyDamage(hit, { damage, def, direction: dir });
  }

  private bulletDamage(part: HitInfo['part'], dist: number): number {
    const def = this.state.def;
    const mult = part === 'head' ? def.headshotMultiplier : part === 'legs' ? LEG_MULTIPLIER : 1;
    return def.damage * mult * Math.pow(def.falloff, dist / 10);
  }

  /**
   * Um raio de tiro. Sem `collect`, aplica o dano direto; com ele, entrega
   * o acerto para quem chamou somar (chumbos da escopeta).
   */
  private trace(
    eye: Vec3,
    dir: Vec3,
    exclude: RAPIER.Collider,
    range: number,
    damageOf: (part: HitInfo['part'], dist: number) => number,
    collect?: (hit: HitInfo, damage: number) => void,
    silent = false,
  ): boolean {
    let from = eye;
    let left = range;
    let travelled = 0;
    let mult = 1;
    let pen = this.state.def.penetration;
    for (let layer = 0; layer < 3; layer++) {
      const ray = new RAPIER.Ray(from, dir);
      const hit = this.physics.world.castRayAndGetNormal(ray, left, true, undefined, undefined, exclude);
      if (!hit) return false;
      const t = hit.timeOfImpact;
      const point = { x: from.x + dir.x * t, y: from.y + dir.y * t, z: from.z + dir.z * t };
      const info = this.hits.resolve(hit.collider, point);
      if (!silent || info) this.events.push({ type: 'impact', point, normal: { ...hit.normal }, onEntity: !!info });
      if (info) {
        const damage = damageOf(info.part, travelled + t) * mult;
        if (collect) collect(info, damage);
        else this.applyDamage(info, { damage, def: this.state.def, direction: dir });
        return true;
      }
      // Atravessa material fino: caixote, mureta (madeira conta menos que metal)
      const factor = PEN_FACTOR[this.physics.kinds.get(hit.collider.handle) ?? 'wall'] ?? Infinity;
      if (pen <= 0 || !Number.isFinite(factor)) return false;
      const maxLen = pen / factor + 0.02;
      const far = { x: point.x + dir.x * maxLen, y: point.y + dir.y * maxLen, z: point.z + dir.z * maxLen };
      // Raio de volta, só contra o mesmo bloco: acha a face de saída
      const back = this.physics.world.castRay(
        new RAPIER.Ray(far, { x: -dir.x, y: -dir.y, z: -dir.z }),
        maxLen,
        true,
        undefined,
        undefined,
        undefined,
        undefined,
        (c) => c.handle === hit.collider.handle,
      );
      if (!back || back.timeOfImpact <= 1e-4) return false; // mais grosso do que a arma atravessa
      const thick = maxLen - back.timeOfImpact;
      const used = thick * factor;
      pen -= used;
      mult *= Math.max(0, 1 - used / this.state.def.penetration) * 0.8;
      if (mult < 0.08) return false;
      const exit = maxLen - back.timeOfImpact + 0.01;
      from = { x: point.x + dir.x * exit, y: point.y + dir.y * exit, z: point.z + dir.z * exit };
      travelled += t + exit;
      left -= t + exit;
      if (left <= 0) return false;
    }
    return false;
  }

  /** Faca: gatilho = golpe rápido (repete segurando); ação secundária = golpe forte. */
  private stepMelee(
    input: { fire: boolean; alt?: boolean },
    player: PlayerState,
    eye: Vec3,
    exclude: RAPIER.Collider,
    blocked: boolean,
  ): void {
    const s = this.state;
    const m = s.def.melee!;
    if (blocked || this.cooldown > 1e-6) return;
    const attack = input.alt ? m.heavy : input.fire ? m.light : null;
    if (!attack) return;
    const heavy = attack === m.heavy;
    this.cooldown = attack.interval;
    s.sinceLastShot = 0;
    s.shotsFired++;
    const dir = viewDirection(player.yaw, player.pitch);
    // Dois raios (centro e um pouco abaixo): a faca pega o tronco mesmo com a mira na altura da cabeça
    let landed = false;
    for (const dp of [0, 0.18]) {
      const d = dp ? viewDirection(player.yaw, player.pitch + dp) : dir;
      landed = this.trace(eye, d, exclude, m.range, () => attack.damage, (hit) =>
        this.applyDamage(hit, { damage: attack.damage, def: s.def, direction: d, melee: { front: attack.damage, back: attack.backDamage } }),
      );
      if (landed) break;
    }
    this.events.push({ type: 'melee', shooter: this.owner, heavy, landed });
  }
}
