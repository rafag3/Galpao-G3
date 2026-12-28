// Estado completo da partida. Recebe o intent do jogador, gera os dos bots,
// avança ticks e emite eventos. Não conhece render, DOM ou dispositivo:
// roda no navegador ou no Node.
//
// Dois modos:
//   rodadas  → mapa com bombsites e zonas de spawn (Galpão): plantar/desarmar
//   treino   → sem rodadas (campo de testes): todos renascem sozinhos

import type { MoveIntent } from '../input/InputIntents';
import type { Area, LevelData } from '../level/LevelData';
import { BotBrain, type Noise, objectiveFromPost, type TeamMemory } from './ai/BotBrain';
import { TeamCommander } from './ai/TeamCommander';
import { type Combatant, type Team } from './Combatant';
import { COMBAT, type Difficulty, ECON, GEAR, GROUND, SIM_DT, SKILLS, STEPS } from './config';
import { type EntityId, EventQueue, type HitPart, type SimEvent } from './events';
import { type HitInfo, HitRegistry } from './HitRegistry';
import type { Vec3 } from './math';
import { NavGrid } from './nav/NavGrid';
import { PhysicsWorld } from './PhysicsWorld';
import { PlayerController } from './PlayerController';
import { Rng } from './rng';
import { RoundSystem } from './RoundSystem';
import { Inventory } from './Inventory';
import { Grenades } from './Grenades';
import { TargetSystem } from './TargetSystem';
import { sightPoint } from './vision';
import { type DamageInfo, viewDirection, WeaponController } from './WeaponController';
import { FLASHBANG, HE_GRENADE, HEAVY_PISTOL, PISTOL, RIFLE_LIGHT, SMG, SMOKE_GRENADE, teamRifle, type WeaponDef, weaponById } from './weapons';
import { RAPIER } from './PhysicsWorld';

/** Arma largada no chão (morte ou soltou), com a munição que tinha. */
export interface GroundWeapon {
  id: number;
  def: WeaponDef;
  mag: number;
  reserve: number;
  position: Vec3;
  /** Direção em que ficou deitada (só visual). */
  yaw: number;
  /** Quem soltou e até quando não pega de volta sozinho. */
  droppedBy: EntityId | null;
  noRegrabUntil: number;
}

export type BuyItem = string; // id de arma, 'armor', 'armorHelmet' ou 'kit'
export type BuyResult = 'ok' | 'closed' | 'outside' | 'money' | 'team' | 'owned' | 'unknown';

export interface Bot {
  combatant: Combatant;
  brain: BotBrain;
}

export interface SimOptions {
  /** false = sem nenhum bot. */
  bots?: boolean;
  /** Aliados bots do jogador (padrão 2: partida 3x3). */
  allies?: number;
  /** Lado em que o jogador humano começa (padrão: ataque). Troca no intervalo. */
  side?: Team;
  /** false = desliga rodadas mesmo em mapa competitivo. */
  rounds?: boolean;
  /**
   * Dificuldade de TODOS os bots, aliados e adversários (padrão: normal).
   * Simétrica de propósito: com aliados mais fortes que os adversários, a
   * defesa (que já espera posicionada) vencia sozinha 15 de 16 rodadas.
   */
  difficulty?: Difficulty;
}

const emptyMemory = (): TeamMemory => ({ lastKnown: null, at: -99, spotter: null, responder: null });
/** Avistamento pelo humano: metade do campo de visão horizontal da câmera na horizontal e alcance. */
const SPOT = { halfFov: 0.95, maxDistance: 60 };
const other = (t: Team): Team => (t === 'attack' ? 'defense' : 'attack');
const spawnYaw = (level: LevelData, t: Team) => (t === 'attack' ? level.spawnYaw : Math.PI);

export class GameSim {
  readonly physics: PhysicsWorld;
  readonly hits = new HitRegistry();
  readonly nav: NavGrid;
  readonly targets: TargetSystem;
  readonly human: Combatant;
  readonly bots: Bot[] = [];
  readonly rounds: RoundSystem | null = null;
  private readonly commander: TeamCommander | null = null;
  private readonly events = new EventQueue();
  private readonly rng: Rng;
  private teams: Record<Team, TeamMemory> = { attack: emptyMemory(), defense: emptyMemory() };
  private noises: Noise[] = [];
  private commanderTimer = 0;
  /** Lado inicial do humano; volta a ele ao recomeçar a partida. */
  private startSide: Team;
  /** Armas no chão (render e HUD leem; a sim mantém). */
  readonly ground: GroundWeapon[] = [];
  readonly grenades: Grenades;
  private nextGroundId = 1;
  /** Modo com rodadas: dinheiro, compra e começar só de pistola. */
  readonly economy: boolean;
  private lossStreak: Record<Team, number> = { attack: 0, defense: 0 };
  /** Intervalo ou partida nova: todos voltam a $800 e só pistola. */
  private resetLoadouts = true;
  private useWas = new Map<EntityId, boolean>();
  /** Última compra do humano (botão "Repetir compra"). */
  lastPurchase: BuyItem[] = [];
  private roundPurchase: BuyItem[] = [];
  tickCount = 0;

  /** Requer `await initPhysics()` antes. */
  constructor(
    readonly level: LevelData,
    seed = 1,
    opts: SimOptions = {},
  ) {
    this.rng = new Rng(seed);
    this.physics = new PhysicsWorld(level);
    this.nav = new NavGrid(level);
    this.targets = new TargetSystem(this.physics, level, this.hits, this.events);
    this.grenades = new Grenades(this.physics, this.events);

    const side = opts.side ?? 'attack';
    this.startSide = side;
    this.economy = opts.rounds !== false && !!level.bombsites?.length && !!level.spawnZones;
    this.human = this.createCombatant('player', side, level.spawn, level.spawnYaw, COMBAT.playerHealth, COMBAT.playerRespawnSeconds);

    // Dois times fixos (o do jogador e o adversário); o LADO de cada um troca
    // no intervalo. Adversários: um por posto de defesa (3). Aliados: `allies`.
    const zones = level.spawnZones;
    if (opts.bots !== false && level.defensePosts && zones) {
      let n = 0;
      const enemySide = other(side);
      level.defensePosts.forEach((post) => {
        const c = this.createCombatant(`bot:${n}`, enemySide, this.spawnPoint(zones[enemySide], n, level.defensePosts!.length), spawnYaw(level, enemySide), COMBAT.botHealth, COMBAT.botRespawnSeconds, 9999);
        // Sem rodadas não há comandante: a defesa vai direto ao posto
        const goal = enemySide === 'defense' ? objectiveFromPost(post) : { point: { x: c.respawnAt.x, z: c.respawnAt.z }, watchYaw: c.respawnYaw };
        const brain = new BotBrain(goal, n, SKILLS[opts.difficulty ?? 'normal']);
        brain.reset(c.respawnYaw);
        this.bots.push({ combatant: c, brain });
        n++;
      });
      const allies = opts.allies ?? 2;
      for (let i = 0; i < allies; i++) {
        const spawn = this.spawnPoint(zones[side], i + 1, allies + 1);
        const c = this.createCombatant(`bot:${n}`, side, spawn, spawnYaw(level, side), COMBAT.botHealth, COMBAT.botRespawnSeconds, 9999);
        const brain = new BotBrain({ point: { x: spawn.x, z: spawn.z }, watchYaw: c.respawnYaw }, n, SKILLS[opts.difficulty ?? 'normal']);
        brain.reset(c.respawnYaw);
        this.bots.push({ combatant: c, brain });
        n++;
      }
    }

    if (opts.rounds !== false && level.bombsites?.length && zones) {
      this.commander = new TeamCommander(level, this.nav);
      this.rounds = new RoundSystem(
        level,
        {
          combatants: () => this.combatants(),
          kill: (c) => this.kill(c, null),
          resetPositions: () => this.resetPositions(),
          swapSides: () => this.swapSides(),
        },
        this.events,
        () => this.bombCarrier(),
      );
      this.rounds.startRound();
      this.commander.onRoundStart(this.rng);
    }
    // Um step inicial para o broad-phase registrar os colliders estáticos
    this.physics.step(SIM_DT);
  }

  /** Posição `i` de `n` espalhada ao longo da zona de spawn. */
  private spawnPoint(zone: Area, i: number, n: number): Vec3 {
    const x = zone.min[0] + ((i + 1) / (n + 1)) * (zone.max[0] - zone.min[0]);
    return { x, y: 0.05, z: (zone.min[1] + zone.max[1]) / 2 };
  }

  private createCombatant(
    id: EntityId,
    team: Team,
    spawn: Vec3,
    yaw: number,
    health: number,
    respawnSeconds: number,
    reserve?: number,
  ): Combatant {
    const controller = new PlayerController(this.physics, spawn, yaw);
    // Hitbox = a própria cápsula; a parte depende da altura do impacto
    this.hits.register(controller.collider, id, (p): HitPart =>
      p.y >= controller.headLineY() ? 'head' : p.y < controller.legLineY() ? 'legs' : 'body',
    );
    const make = (def: WeaponDef, r?: number) => {
      const w = new WeaponController(
        def,
        id,
        this.physics,
        this.hits,
        this.events,
        (hit, info) => this.applyDamage(id, hit, info),
        new Rng(this.rng.next() * 2 ** 32),
        r,
      );
      if (def.grenade) w.throwHook = (d, eye, dir) => this.grenades.spawn(id, d, eye, dir);
      return w;
    };
    const inventory = new Inventory(id, this.events, make);
    inventory.reset(PISTOL);
    // Treino (sem rodadas): já começa com o fuzil do lado
    if (!this.economy) inventory.give(teamRifle(team), { reserve, equip: true });
    inventory.select(inventory.slots.primary ? 'primary' : 'secondary');
    this.events.drain(); // trocas iniciais não são eventos de jogo
    return {
      id,
      team,
      controller,
      inventory,
      get weapon() {
        return inventory.weapon;
      },
      health,
      maxHealth: health,
      armor: 0,
      helmet: false,
      defuseKit: false,
      money: ECON.start,
      blindUntil: -99,
      blindTotal: 0,
      alive: true,
      diedAt: -99,
      respawnAt: { ...spawn },
      respawnYaw: yaw,
      respawnSeconds,
      kills: 0,
      deaths: 0,
    };
  }

  /** Compatibilidade: controlador e arma do jogador humano. */
  get player(): PlayerController {
    return this.human.controller;
  }
  get weapon(): WeaponController {
    return this.human.weapon;
  }

  get time(): number {
    return this.tickCount * SIM_DT;
  }

  combatants(): Combatant[] {
    return [this.human, ...this.bots.map((b) => b.combatant)];
  }

  find(id: EntityId): Combatant | undefined {
    return id === 'player' ? this.human : this.bots.find((b) => b.combatant.id === id)?.combatant;
  }

  private applyDamage(attacker: EntityId, hit: HitInfo, info: DamageInfo): void {
    if (hit.victim.startsWith('target:')) {
      this.targets.applyDamage(Number(hit.victim.slice(7)), hit.part, info.damage, attacker, this.time);
      return;
    }
    const victim = this.find(hit.victim);
    const killer = this.find(attacker);
    if (!victim?.alive) return;
    // Sem fogo amigo
    if (killer && killer.team === victim.team) return;

    let raw = info.damage;
    let back = false;
    if (info.melee) {
      // Pelas costas: o golpe vai na mesma direção em que a vítima olha
      const f = viewDirection(victim.controller.state.yaw, 0);
      const h = Math.hypot(info.direction.x, info.direction.z) || 1;
      back = (f.x * info.direction.x + f.z * info.direction.z) / h > 0.45;
      raw = back ? info.melee.back : info.melee.front;
    }
    // Colete protege o corpo; o capacete, a cabeça. Pernas ficam de fora.
    const covered = victim.armor > 0 && (hit.part === 'body' || (hit.part === 'head' && victim.helmet));
    let damage = raw;
    if (covered) {
      damage = raw * info.def.armorPen;
      let armorCost = (raw - damage) * 0.5;
      if (armorCost > victim.armor) {
        damage += (armorCost - victim.armor) * 2;
        armorCost = victim.armor;
      }
      victim.armor = Math.max(0, Math.round(victim.armor - armorCost));
    }
    damage = Math.max(1, Math.round(damage));
    victim.health = Math.max(0, victim.health - damage);
    const killed = victim.health === 0;
    this.events.push({ type: 'hit', attacker, victim: victim.id, part: hit.part, damage, killed, weapon: info.def.id, armored: covered, back });
    if (killed) this.kill(victim, killer ?? null, info.def);
  }

  /** Dano da granada explosiva: o colete segura parte; sem fogo amigo (como os tiros). */
  private grenadeDamage(attacker: EntityId, victim: Combatant, amount: number, def: WeaponDef): void {
    const killer = this.find(attacker);
    if (killer && killer.team === victim.team && killer !== victim) return;
    let damage = amount;
    const armored = victim.armor > 0;
    if (armored) {
      damage = amount * def.armorPen;
      victim.armor = Math.max(0, Math.round(victim.armor - (amount - damage) * 0.5));
    }
    damage = Math.max(1, Math.round(damage));
    victim.health = Math.max(0, victim.health - damage);
    const killed = victim.health === 0;
    this.events.push({ type: 'hit', attacker, victim: victim.id, part: 'body', damage, killed, weapon: def.id, armored });
    if (killed) this.kill(victim, killer && killer !== victim ? killer : null, def);
  }

  /** Nada do cenário entre a e b (pessoas não contam). */
  clearLine(a: Vec3, b: Vec3): boolean {
    const v = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
    const d = Math.hypot(v.x, v.y, v.z);
    if (d < 1e-3) return true;
    const dir = { x: v.x / d, y: v.y / d, z: v.z / d };
    return !this.physics.world.castRay(new RAPIER.Ray(a, dir), d - 0.05, true, undefined, undefined, undefined, undefined, (c) =>
      this.physics.kinds.has(c.handle),
    );
  }

  /** Visão entre dois pontos passa por fumaça? (bots, radar e marcas usam) */
  smokeBlocks(a: Vec3, b: Vec3): boolean {
    return this.grenades.blocksSight(a, b, this.time);
  }

  /** Mata um combatente (tiro, faca ou explosão). A arma principal cai no chão. */
  kill(victim: Combatant, killer: Combatant | null, weapon?: WeaponDef): void {
    if (!victim.alive) return;
    victim.health = 0;
    victim.alive = false;
    victim.diedAt = this.time;
    victim.deaths++;
    if (killer) {
      killer.kills++;
      if (this.economy && killer.team !== victim.team) this.credit(killer, (weapon ?? killer.weapon.state.def).killReward, 'kill');
    }
    victim.controller.setActive(false);
    // Cai a melhor arma (principal, senão a pistola); a faca nunca cai
    const inv = victim.inventory;
    const slot = inv.slots.primary ? 'primary' : inv.slots.secondary ? 'secondary' : null;
    if (slot) {
      const w = inv.remove(slot)!;
      this.dropToGround(victim, w, victim.controller.state.feet, false);
    }
    victim.defuseKit = false;
  }

  private credit(c: Combatant, amount: number, reason: 'kill' | 'win' | 'loss' | 'plant' | 'defuse'): void {
    if (amount <= 0) return;
    c.money = Math.min(ECON.max, c.money + amount);
    this.events.push({ type: 'money', id: c.id, amount, reason });
  }

  // ------------------------------------------------------- armas no chão

  private dropToGround(owner: Combatant, w: WeaponController, at: Vec3, thrown: boolean): void {
    const s = w.state;
    const g: GroundWeapon = {
      id: this.nextGroundId++,
      def: s.def,
      mag: s.mag,
      reserve: s.reserve,
      position: { x: at.x, y: at.y + 0.04, z: at.z },
      yaw: owner.controller.state.yaw + (thrown ? 0.4 : 1.3),
      droppedBy: owner.id,
      noRegrabUntil: this.time + (thrown ? GROUND.regrabSeconds : 0),
    };
    this.ground.push(g);
    while (this.ground.length > GROUND.max) this.ground.shift();
    this.events.push({ type: 'weaponDrop', id: owner.id, weapon: s.def.id, ground: g.id });
  }

  /** Soltar a arma na mão: cai um pouco à frente (ou no pé, se houver parede). */
  private dropActive(c: Combatant): void {
    const slot = c.inventory.active;
    if (slot === 'melee') return;
    const w = c.inventory.remove(slot);
    if (!w) return;
    const f = c.controller.state.feet;
    const dir = viewDirection(c.controller.state.yaw, 0);
    const from = { x: f.x, y: f.y + 0.4, z: f.z };
    const hit = this.physics.world.castRay(new RAPIER.Ray(from, dir), 1.3, true, undefined, undefined, c.controller.collider);
    const d = hit ? Math.max(0, hit.timeOfImpact - 0.35) : 1.2;
    this.dropToGround(c, w, { x: f.x + dir.x * d, y: f.y, z: f.z + dir.z * d }, true);
  }

  private takeFromGround(c: Combatant, g: GroundWeapon, swap: boolean): void {
    this.ground.splice(this.ground.indexOf(g), 1);
    const old = swap ? c.inventory.remove(g.def.slot) : null;
    c.inventory.give(g.def, { mag: g.mag, reserve: g.reserve, equip: swap || c.inventory.active === 'melee' });
    if (old) this.dropToGround(c, old, g.position, true);
    this.events.push({ type: 'weaponPickup', id: c.id, weapon: g.def.id, ground: g.id });
  }

  /** Arma do chão mais perto ao alcance de troca (para o botão "Pegar"). */
  groundWeaponNear(c: Combatant): GroundWeapon | null {
    if (!c.alive) return null;
    const f = c.controller.state.feet;
    let best: GroundWeapon | null = null;
    let bestD = GROUND.swapRange;
    for (const g of this.ground) {
      const d = Math.hypot(g.position.x - f.x, g.position.z - f.z);
      if (d < bestD && Math.abs(g.position.y - f.y) < 1.2) {
        best = g;
        bestD = d;
      }
    }
    return best;
  }

  /** Pega sozinho se o slot está vazio; segurando a ação, troca. */
  private updatePickups(intents: Map<Combatant, MoveIntent>): void {
    for (const c of this.combatants()) {
      const use = !!intents.get(c)?.use;
      const pressed = use && !this.useWas.get(c.id);
      this.useWas.set(c.id, use);
      if (!c.alive || !this.ground.length) continue;
      const f = c.controller.state.feet;
      for (const g of [...this.ground]) {
        const d = Math.hypot(g.position.x - f.x, g.position.z - f.z);
        if (d > GROUND.pickupRange || Math.abs(g.position.y - f.y) > 1.2) continue;
        if (g.droppedBy === c.id && this.time < g.noRegrabUntil) continue;
        if (!c.inventory.slots[g.def.slot]) this.takeFromGround(c, g, false);
      }
      if (pressed && !this.rounds?.bombActionFor(c)) {
        const g = this.groundWeaponNear(c);
        if (g) this.takeFromGround(c, g, true);
      }
    }
  }

  // ------------------------------------------------------------- compra

  /** Pode comprar agora: janela aberta e dentro da base do seu lado. */
  canBuy(c: Combatant): boolean {
    const r = this.rounds;
    const zone = this.level.spawnZones?.[c.team];
    if (!this.economy || !r?.buyOpen || !c.alive || !zone) return false;
    const f = c.controller.state.feet;
    // Base com folga de 3 m: a zona de spawn é estreita
    return f.x >= zone.min[0] - 3 && f.x <= zone.max[0] + 3 && f.z >= zone.min[1] - 3 && f.z <= zone.max[1] + 3;
  }

  /** Preço e nome de um item da loja (arma ou equipamento). */
  static itemInfo(item: BuyItem): { name: string; price: number; team?: Team } | null {
    if (item === 'armor' || item === 'armorHelmet') return GEAR[item];
    if (item === 'kit') return { ...GEAR.kit, team: 'defense' };
    const w = weaponById(item);
    return w && w.price > 0 ? { name: w.name, price: w.price, team: w.team } : null;
  }

  buy(c: Combatant, item: BuyItem): BuyResult {
    const info = GameSim.itemInfo(item);
    if (!info) return 'unknown';
    if (!this.rounds?.buyOpen) return 'closed';
    if (!this.canBuy(c)) return 'outside';
    if (info.team && info.team !== c.team) return 'team';
    if (item === 'armor' && c.armor >= 100) return 'owned';
    if (item === 'armorHelmet' && c.armor >= 100 && c.helmet) return 'owned';
    if (item === 'kit' && c.defuseKit) return 'owned';
    const def = weaponById(item);
    if (def?.grenade) {
      if (c.inventory.grenades[def.grenade] >= (def.carryMax ?? 1)) return 'owned';
      if (c.inventory.grenadeCount >= 4) return 'owned'; // no máximo 4 granadas
    } else if (def && c.inventory.slots[def.slot]?.state.def.id === def.id) return 'owned';
    // Já com colete cheio, o capacete sai pela diferença
    const price = item === 'armorHelmet' && c.armor >= 100 ? GEAR.armorHelmet.price - GEAR.armor.price : info.price;
    if (c.money < price) return 'money';
    c.money -= price;
    if (item === 'armor') c.armor = 100;
    else if (item === 'armorHelmet') {
      c.armor = 100;
      c.helmet = true;
    } else if (item === 'kit') c.defuseKit = true;
    else if (def?.grenade) c.inventory.addGrenade(def);
    else if (def) {
      const old = c.inventory.give(def, { equip: true });
      if (old) this.dropToGround(c, old, c.controller.state.feet, true);
    }
    if (c === this.human) this.roundPurchase.push(item);
    this.events.push({ type: 'purchase', id: c.id, item });
    return 'ok';
  }

  /** Compra de bot: fuzil do lado se der, senão algo mais barato; colete e kit. */
  private botBuy(c: Combatant): void {
    const r = () => this.rng.next();
    if (!c.inventory.slots.primary) {
      const rifle = teamRifle(c.team);
      const choice =
        c.money >= rifle.price + GEAR.armor.price
          ? rifle
          : c.money >= RIFLE_LIGHT.price + GEAR.armor.price && r() < 0.6
            ? RIFLE_LIGHT
            : c.money >= SMG.price + GEAR.armor.price
              ? SMG
              : null;
      if (choice) this.buy(c, choice.id);
      else if (c.money >= HEAVY_PISTOL.price + GEAR.armor.price && r() < 0.4) this.buy(c, HEAVY_PISTOL.id);
    }
    if (c.armor < 50 || !c.helmet) this.buy(c, c.money >= GEAR.armorHelmet.price + 300 ? 'armorHelmet' : 'armor');
    if (c.team === 'defense' && r() < 0.6) this.buy(c, 'kit');
    // Sobrando dinheiro: granada explosiva e às vezes uma de luz (bots não usam fumaça)
    if (c.money >= HE_GRENADE.price + 200 && r() < 0.55) this.buy(c, HE_GRENADE.id);
    if (c.money >= FLASHBANG.price + 400 && r() < 0.3) this.buy(c, FLASHBANG.id);
  }

  /** Itens de granada (para o menu de compra). */
  static readonly grenadeItems = [HE_GRENADE, FLASHBANG, SMOKE_GRENADE];

  /** Repete a compra da rodada anterior (o que ainda faltar). */
  rebuy(): BuyResult[] {
    return this.lastPurchase.map((i) => this.buy(this.human, i));
  }

  /** Dinheiro do fim de rodada: vitória, derrota com bônus crescente e plantio. */
  private payRound(winner: Team, reason: 'elimination' | 'bomb' | 'defused' | 'time', planted: boolean): void {
    const loser = other(winner);
    const lossBonus = Math.min(ECON.lossMax, ECON.lossBase + ECON.lossStep * this.lossStreak[loser]);
    for (const c of this.combatants()) {
      if (c.team === winner) this.credit(c, ECON.win[reason], 'win');
      else this.credit(c, lossBonus + (c.team === 'attack' && planted ? ECON.plantTeamBonus : 0), 'loss');
    }
    this.lossStreak[loser]++;
    this.lossStreak[winner] = Math.max(0, this.lossStreak[winner] - 1);
  }

  private revive(c: Combatant, at: Vec3, yaw: number): void {
    c.controller.teleport(at, yaw);
    c.controller.setActive(true);
    c.health = c.maxHealth;
    c.alive = true;
    this.bots.find((b) => b.combatant === c)?.brain.reset(yaw);
    this.events.push({ type: 'respawn', id: c.id });
  }

  /** Quem começa a rodada com a bomba: o humano no ataque, senão um bot do ataque. */
  private bombCarrier(): EntityId | null {
    if (this.human.team === 'attack') return this.human.id;
    const attackers = this.bots.filter((b) => b.combatant.team === 'attack');
    if (!attackers.length) return null;
    return attackers[Math.floor(this.rng.next() * attackers.length)].combatant.id;
  }

  /** Intervalo: todos passam para o outro lado (e recomeçam com $800 e pistola). */
  private swapSides(): void {
    for (const c of this.combatants()) {
      c.team = other(c.team);
      c.respawnYaw = spawnYaw(this.level, c.team);
    }
    this.resetLoadouts = true;
  }

  /** Início de rodada: cada equipe na sua zona, vida e munição cheias. */
  private resetPositions(): void {
    const zones = this.level.spawnZones!;
    for (const team of ['attack', 'defense'] as const) {
      const members = this.combatants().filter((c) => c.team === team);
      // O humano fica no centro; os bots ocupam as vagas em volta
      const bots = members.filter((c) => c !== this.human);
      const slots = members.length;
      const middle = Math.floor(slots / 2);
      const free = Array.from({ length: slots }, (_, k) => k).filter((k) => !members.includes(this.human) || k !== middle);
      members.forEach((c) => {
        const at = this.spawnPoint(zones[team], c === this.human ? middle : free[bots.indexOf(c)], slots);
        c.respawnAt = { ...at };
        // Quem morreu (ou começo de tempo) volta só com faca e pistola, sem colete
        if (this.economy && (!c.alive || this.resetLoadouts)) {
          c.inventory.reset(PISTOL);
          c.armor = 0;
          c.helmet = false;
          c.defuseKit = false;
        }
        if (this.economy && this.resetLoadouts) c.money = ECON.start;
        this.revive(c, at, spawnYaw(this.level, team));
        c.inventory.refill();
        c.inventory.selectBest();
      });
    }
    if (this.resetLoadouts) this.lossStreak = { attack: 0, defense: 0 };
    this.resetLoadouts = false;
    this.ground.length = 0;
    this.grenades.clear();
    this.teams = { attack: emptyMemory(), defense: emptyMemory() };
    if (this.roundPurchase.length) this.lastPurchase = this.roundPurchase;
    this.roundPurchase = [];
    if (this.economy) for (const b of this.bots) this.botBuy(b.combatant);
  }

  /**
   * Inimigos que alguém do time `team` está vendo agora (radar). Bots contam
   * o alvo que estão combatendo; o humano conta quem está no campo de visão
   * da câmera e sem parede no caminho. Só lê o estado: não altera a partida.
   */
  spottedBy(team: Team): Set<EntityId> {
    const out = new Set<EntityId>();
    for (const b of this.bots) {
      const seen = b.combatant.alive && b.combatant.team === team ? b.brain.seenTarget : null;
      if (seen) out.add(seen);
    }
    if (this.human.team === team) for (const id of this.seenByHuman(out)) out.add(id);
    return out;
  }

  /**
   * Inimigos que o humano está vendo agora: no campo de visão da câmera e
   * sem parede no caminho (marcação na tela não pode atravessar paredes).
   * `skip`: já conhecidos, não precisam de raycast.
   */
  seenByHuman(skip?: ReadonlySet<EntityId>): Set<EntityId> {
    const out = new Set<EntityId>();
    const h = this.human;
    if (!h.alive || h.blindUntil > this.time) return out;
    const eye = h.controller.eyePosition();
    for (const e of this.combatants()) {
      if (!e.alive || e.team === h.team || skip?.has(e.id)) continue;
      const f = e.controller.state.feet;
      const dx = f.x - eye.x;
      const dz = f.z - eye.z;
      if (Math.hypot(dx, dz) > SPOT.maxDistance) continue;
      let off = Math.atan2(dx, dz) - h.controller.state.yaw;
      off = Math.atan2(Math.sin(off), Math.cos(off));
      if (Math.abs(off) > SPOT.halfFov) continue;
      const p = sightPoint(this.physics, this.hits, h, e);
      if (p && !this.smokeBlocks(eye, p)) out.add(e.id);
    }
    return out;
  }

  /** Dificuldade de todos os bots (ver `SimOptions.difficulty`). */
  setDifficulty(d: Difficulty): void {
    for (const b of this.bots) b.brain.skill = SKILLS[d];
  }

  /**
   * Recomeça a partida (botão "Jogar de novo" ou troca de lado no menu).
   * @param side lado inicial do jogador; omitido mantém o da partida anterior
   */
  restartMatch(side: Team = this.startSide): void {
    if (!this.rounds) return;
    this.startSide = side;
    if (this.human.team !== side) this.swapSides();
    this.resetLoadouts = true;
    this.lastPurchase = [];
    for (const c of this.combatants()) {
      c.kills = 0;
      c.deaths = 0;
    }
    this.rounds.restartMatch();
    this.commander?.onRoundStart(this.rng);
  }

  tick(intent: MoveIntent, dt = SIM_DT): void {
    const time = this.time;
    const all = this.combatants();
    const rounds = this.rounds;

    // Objetivos da equipe (2x por segundo basta)
    this.commanderTimer -= dt;
    if (this.commander && rounds && this.commanderTimer <= 0) {
      this.commanderTimer = 0.5;
      this.commander.update(this.bots, this.human, rounds.bomb);
    }

    this.assignPickups();

    // Intents: humano vem de fora; bots pensam com o estado do tick anterior
    const intents = new Map<Combatant, MoveIntent>([[this.human, { ...intent }]]);
    this.updateResponders();
    for (const bot of this.bots) {
      if (!bot.combatant.alive) continue;
      const enemies = all.filter((c) => c.team !== bot.combatant.team);
      intents.set(
        bot.combatant,
        bot.brain.think({
          time,
          dt,
          self: bot.combatant,
          enemies,
          physics: this.physics,
          hits: this.hits,
          nav: this.nav,
          team: this.teams[bot.combatant.team],
          noises: this.noises,
          rng: this.rng,
          smoke: (a, b) => this.smokeBlocks(a, b),
        }),
      );
    }

    const evStart = this.events.peek().length;
    rounds?.preStep(intents, dt);

    for (const c of all) {
      if (!c.alive) {
        // Sem rodadas (treino): renasce sozinho
        if (!rounds && time - c.diedAt >= c.respawnSeconds) this.revive(c, c.respawnAt, c.respawnYaw);
        continue;
      }
      const i = intents.get(c)!;
      if (i.drop) this.dropActive(c);
      c.controller.step(i, dt, c.weapon.state.def.speed);
      c.inventory.step(i, c.controller.state, c.controller.eyePosition(), c.controller.collider, dt);
    }
    this.updatePickups(intents);

    this.grenades.step(dt, time, {
      combatants: () => all,
      damage: (attacker, victim, amount, def) => this.grenadeDamage(attacker, victim, amount, def),
      clear: (a, b) => this.clearLine(a, b),
    });
    this.targets.update(time);
    this.physics.step(dt);

    const before = rounds?.state.round;
    rounds?.postStep(dt);
    if (this.economy) this.payObjectives(evStart);
    if (rounds && rounds.state.round !== before) this.commander?.onRoundStart(this.rng);

    // Tiros e passos deste tick viram "barulho" que os bots ouvem no próximo
    this.noises = this.events
      .peek()
      .filter((e): e is Extract<SimEvent, { type: 'shot' }> => e.type === 'shot')
      .map((e) => ({ origin: e.origin, source: e.shooter }));
    for (const c of all) {
      const s = c.controller.state;
      if (c.alive && s.grounded && Math.hypot(s.velocity.x, s.velocity.z) > STEPS.minSpeed)
        this.noises.push({ origin: s.feet, source: c.id, radius: STEPS.hearing });
    }
    this.tickCount++;
  }

  /**
   * Bot sem arma principal vai buscar a arma principal caída mais perto (até
   * `GROUND.botSeek` m, sem inimigo à vista). Pegar é o mesmo de qualquer um:
   * passar por cima com o slot vazio.
   */
  private assignPickups(): void {
    for (const b of this.bots) {
      const c = b.combatant;
      let best: GroundWeapon | null = null;
      if (c.alive && !c.inventory.slots.primary && !b.brain.canSeeEnemy) {
        const f = c.controller.state.feet;
        let bestD = GROUND.botSeek;
        for (const g of this.ground) {
          if (g.def.slot !== 'primary' || g.def.kind === 'sniper') continue; // bots não usam a luneta
          const d = Math.hypot(g.position.x - f.x, g.position.z - f.z);
          if (d < bestD) {
            bestD = d;
            best = g;
          }
        }
      }
      b.brain.pickup = best ? { x: best.position.x, z: best.position.z } : null;
    }
  }

  /** Escolhe o bot mais próximo do avistamento para ir apoiar. */
  private updateResponders(): void {
    for (const team of ['attack', 'defense'] as const) {
      const mem = this.teams[team];
      if (!mem.lastKnown || this.time - mem.at > 0.5 || mem.responder) continue;
      let best: Bot | null = null;
      let bestD = Infinity;
      for (const b of this.bots) {
        if (b.combatant.team !== team || !b.combatant.alive || b.combatant.id === mem.spotter) continue;
        const f = b.combatant.controller.state.feet;
        const d = Math.hypot(f.x - mem.lastKnown.x, f.z - mem.lastKnown.z);
        if (d < bestD) {
          bestD = d;
          best = b;
        }
      }
      mem.responder = best?.combatant.id ?? null;
    }
  }

  /** Dinheiro pelos eventos deste tick: plantio, desarme e fim de rodada. */
  private payObjectives(from: number): void {
    const evs = this.events.peek();
    for (let k = from; k < evs.length; k++) {
      const e = evs[k];
      if (e.type === 'bombPlanted') {
        const c = this.find(e.by);
        if (c) this.credit(c, ECON.objectivePersonal, 'plant');
      } else if (e.type === 'bombDefused') {
        const c = this.find(e.by);
        if (c) this.credit(c, ECON.objectivePersonal, 'defuse');
      } else if (e.type === 'roundEnd') {
        const planted = evs.some((x) => x.type === 'bombPlanted') || this.plantedThisRound();
        this.payRound(e.winner, e.reason, planted);
      }
    }
  }

  private plantedThisRound(): boolean {
    const st = this.rounds?.bomb.status;
    return st === 'planted' || st === 'defused' || st === 'exploded';
  }

  drainEvents(): SimEvent[] {
    return this.events.drain();
  }

  dispose(): void {
    this.physics.dispose();
  }
}
