// Orquestra input → simulação (passo fixo) → eventos → render/áudio/HUD.

import { SceneInstrumentation } from '@babylonjs/core/Instrumentation/sceneInstrumentation';
import { type Spatial, SoundFx } from '../audio/SoundFx';
import { BuyMenu } from '../ui/BuyMenu';
import { RAPIER } from '../sim/PhysicsWorld';
import { InputManager } from '../input/InputManager';
import { KeyboardMouseInput } from '../input/KeyboardMouseInput';
import { TouchInput } from '../input/TouchInput';
import type { LevelData } from '../level/LevelData';
import { GameRenderer } from '../render/GameRenderer';
import { LOOK, MOVE, SIM_DT, STEPS } from '../sim/config';
import { type Team, viewOf } from '../sim/Combatant';
import type { EntityId, SimEvent } from '../sim/events';
import { GameSim, type SimOptions } from '../sim/GameSim';
import { clamp, lerp, type Vec3 } from '../sim/math';
import { initPhysics } from '../sim/PhysicsWorld';
import { DebugHud } from '../ui/DebugHud';
import { Minimap } from '../ui/Minimap';
import { AllyTags } from '../ui/AllyTags';
import { KillFeed } from '../ui/KillFeed';
import { displayName } from '../ui/names';
import { Hud } from '../ui/Hud';
import { type BombAction, RoundHud } from '../ui/RoundHud';
import { StartOverlay } from '../ui/StartOverlay';
import { FixedStepLoop } from './FixedStepLoop';
import { settings } from './Settings';
import { trackViewport } from './viewport';

const touch = () => document.body.classList.contains('is-touch');

export const isTouchDevice = () =>
  window.matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;

export class Game {
  private sim!: GameSim;
  private renderer!: GameRenderer;
  private readonly input = new InputManager();
  private readonly sound = new SoundFx();
  private loop!: FixedStepLoop;
  private keyboard?: KeyboardMouseInput;
  private touch?: TouchInput;
  private debug?: DebugHud;
  private hud?: Hud;
  private roundHud?: RoundHud;
  private minimap?: Minimap;
  private killFeed?: KillFeed;
  private allyTags?: AllyTags;
  /** Inimigos avistados pelo time (radar); recalculado algumas vezes por segundo. */
  private spotted = new Set<EntityId>();
  /** Inimigos que o próprio jogador está vendo (marca vermelha na tela). */
  private seen = new Set<EntityId>();
  private spotTimer = 0;
  private instrumentation?: SceneInstrumentation;
  private running = false;
  /** Visão local do jogador: atualizada a cada frame, enviada à sim a cada tick. */
  private view = { yaw: 0, pitch: 0 };
  private prevEye: Vec3 = { x: 0, y: 0, z: 0 };
  private currEye: Vec3 = { x: 0, y: 0, z: 0 };
  private hits = 0;
  private kills = 0;
  /** Pés de cada combatente nos dois últimos ticks (interpolação do render). */
  private prevFeet = new Map<EntityId, Vec3>();
  private currFeet = new Map<EntityId, Vec3>();
  /** Distância andada desde o último passo, por combatente (som de passos). */
  private stepDist = new Map<EntityId, number>();
  private buyMenu?: BuyMenu;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly uiRoot: HTMLElement,
  ) {}

  async init(level: LevelData, simOptions: SimOptions = {}): Promise<void> {
    await initPhysics();
    this.sim = new GameSim(level, Date.now() % 100000, { difficulty: settings.difficulty, side: settings.side, ...simOptions });
    // ?graficos=leve força o modo leve (aparelhos fracos e testes automatizados)
    const quality = new URLSearchParams(location.search).get('graficos') === 'leve' ? 'low' : settings.graphics;
    this.renderer = new GameRenderer(this.canvas, level, this.sim.targets.targets, isTouchDevice(), quality);
    // Soldados e armas em .glb (com reserva feita por código se não carregarem)
    await Promise.all([this.renderer.combatants.loadModels(), this.renderer.viewModel.loadModels()]);
    this.resetView();

    const touch = isTouchDevice();
    if (touch) {
      document.body.classList.add('is-touch');
      this.touch = new TouchInput(this.uiRoot);
      this.input.add(this.touch);
    }
    // Teclado/mouse fica sempre ativo: tablets com teclado e PCs com tela touch
    this.keyboard = new KeyboardMouseInput(this.canvas);
    this.input.add(this.keyboard);

    this.captureFeet();
    this.prevFeet = new Map(this.currFeet);
    this.loop = new FixedStepLoop(SIM_DT, (dt) => {
      this.prevEye = this.currEye;
      this.prevFeet = this.currFeet;
      this.sim.tick(this.input.sampleTick(this.view.yaw, this.view.pitch), dt);
      this.currEye = this.sim.player.eyePosition();
      this.captureFeet();
      this.footsteps(dt);
      for (const e of this.sim.drainEvents()) this.onEvent(e);
    });

    this.hud = new Hud(this.uiRoot, (slot) => this.touch?.queue({ switchTo: slot }));
    this.minimap = new Minimap(this.uiRoot, level);
    this.killFeed = new KillFeed(this.uiRoot);
    this.allyTags = new AllyTags(this.uiRoot);
    if (this.sim.rounds) {
      this.roundHud = new RoundHud(this.uiRoot, () => {
        this.sim.restartMatch();
        this.input.clearLatched();
      });
    }
    if (this.sim.economy) this.setupBuyMenu(touch);
    this.debug = new DebugHud(this.uiRoot);
    this.instrumentation = new SceneInstrumentation(this.renderer.scene);

    const overlay = new StartOverlay(this.uiRoot, {
      isTouch: touch,
      onStart: () => {
        this.showControlsTip();
        this.sound.unlock();
        this.input.clearLatched();
        this.running = true;
        if (!touch) this.keyboard?.requestLock();
      },
      onVolumeChange: (v) => this.sound.setVolume(v),
      onDifficultyChange: (d) => this.sim.setDifficulty(d),
      onSideChange: (side) => this.restart(side),
      onRestart: () => this.restart(),
    });

    const pause = () => {
      if (!this.running) return;
      this.running = false;
      overlay.show();
    };
    // Engrenagem ao lado do radar: abre o menu (no celular é a única pausa)
    const gear = document.createElement('button');
    gear.type = 'button';
    gear.className = 'hud-gear';
    gear.setAttribute('aria-label', 'Menu');
    gear.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19.4 13a7.6 7.6 0 0 0 0-2l2.1-1.6-2-3.4-2.5 1a7.5 7.5 0 0 0-1.7-1L15 3.3h-4l-.4 2.7a7.5 7.5 0 0 0-1.7 1l-2.5-1-2 3.4L6.6 11a7.6 7.6 0 0 0 0 2l-2.1 1.6 2 3.4 2.5-1a7.5 7.5 0 0 0 1.7 1l.4 2.7h4l.4-2.7a7.5 7.5 0 0 0 1.7-1l2.5 1 2-3.4zM13 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z" transform="translate(-1 0)"/></svg>';
    gear.addEventListener('click', () => {
      if (!touch) document.exitPointerLock?.();
      pause();
    });
    this.uiRoot.append(gear);
    // PC: soltar o mouse (Esc) pausa
    document.addEventListener('pointerlockchange', () => {
      if (!touch && document.pointerLockElement !== this.canvas && !this.buyMenu?.open) pause();
    });
    // Celular: app em segundo plano pausa
    document.addEventListener('visibilitychange', () => document.hidden && pause());
    // Clique no canvas recaptura o mouse se o lock tiver caído
    this.canvas.addEventListener('click', () => {
      if (this.running && !touch) this.keyboard?.requestLock();
    });

    trackViewport(this.canvas, () => this.renderer.resize());

    this.renderer.engine.runRenderLoop(() => this.frame());

    // Gancho de diagnóstico para testes automatizados (somente leitura)
    const game = this;
    (window as unknown as { __galpao: unknown }).__galpao = {
      get state() {
        return structuredClone(game.sim.player.state);
      },
      get weapon() {
        const { def: _def, ...w } = game.sim.weapon.state;
        return structuredClone(w);
      },
      get targets() {
        return structuredClone(game.sim.targets.targets);
      },
      get stats() {
        return { hits: game.hits, kills: game.kills, health: game.sim.human.health, alive: game.sim.human.alive };
      },
      get bots() {
        return game.sim.bots.map((b) => ({ id: b.combatant.id, state: b.brain.state, alive: b.combatant.alive, ...viewOf(b.combatant).feet }));
      },
      /** Só para testes automatizados: reposiciona o jogador. */
      teleport(x: number, z: number, yaw = 0) {
        game.sim.human.controller.teleport({ x, y: 0.05, z }, yaw);
        game.view = { yaw, pitch: 0 };
        game.currEye = game.prevEye = game.sim.player.eyePosition();
      },
      get round() {
        const r = game.sim.rounds;
        return r && { ...structuredClone(r.state), bomb: structuredClone(r.bomb) };
      },
      restartMatch() {
        game.sim.restartMatch();
      },
      /** Só para testes automatizados: planta a bomba direto no ponto do site. */
      plant(site: 'A' | 'B') {
        const r = game.sim.rounds;
        const s = game.sim.level.bombsites?.find((b) => b.id === site);
        if (r && s?.plantSpot) r.debugPlant(site, { x: s.plantSpot[0], y: 0.05, z: s.plantSpot[1] });
      },
      get team() {
        return game.sim.human.team;
      },
      get running() {
        return game.running;
      },
    };
  }

  /** Menu de compra: botão "Comprar" (celular) ou tecla B (PC). */
  private setupBuyMenu(touch: boolean): void {
    this.buyMenu = new BuyMenu(this.uiRoot, {
      onBuy: (item) => this.sim.buy(this.sim.human, item),
      onRebuy: () => this.sim.rebuy(),
      onClose: () => {
        // PC: volta a capturar o mouse (o clique em Fechar é um gesto do usuário)
        if (!touch && this.running) this.keyboard?.requestLock();
      },
    });
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'hud-buy';
    b.textContent = touch ? 'Comprar' : 'Comprar (B)';
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.buyMenu?.toggle();
    });
    this.uiRoot.append(b);
    window.addEventListener('keydown', (e) => {
      if (!this.running || e.repeat) return;
      if (e.code === 'KeyB' && this.sim.canBuy(this.sim.human)) {
        if (this.buyMenu!.open) this.buyMenu!.close();
        else {
          this.buyMenu!.show();
          document.exitPointerLock?.(); // libera o mouse para clicar nos itens
        }
      } else if (e.code === 'Escape' && this.buyMenu!.open) this.buyMenu!.close();
    });
  }

  /** Lembrete de como trocar, comprar e pegar arma (início das primeiras rodadas). */
  private showControlsTip(): void {
    this.hud?.showTip(
      touch()
        ? 'Toque numa arma da lista (no alto) para trocar · Comprar fica na base no começo da rodada · Pegar aparece perto de uma arma no chão'
        : 'Armas: 1 principal · 2 pistola · 3 faca · 4 granada · Q anterior · roda do mouse · B compra · E pega do chão · G solta',
    );
  }

  /** Itens que o jogador já tem (botões da compra ficam marcados). */
  private owned(): Set<string> {
    const h = this.sim.human;
    const out = new Set<string>(h.inventory.list().filter((x) => !x.def.grenade).map((x) => x.def.id));
    for (const g of GameSim.grenadeItems) if (h.inventory.grenades[g.grenade!] >= (g.carryMax ?? 1)) out.add(g.id);
    if (h.armor >= 100) out.add('armor');
    if (h.armor >= 100 && h.helmet) out.add('armorHelmet');
    if (h.defuseKit) out.add('kit');
    return out;
  }

  /**
   * Som posicional: volume pela distância, lado pelo ângulo em relação à
   * câmera e abafado de longe ou atrás de parede.
   * @param ref até esta distância o som chega cheio
   */
  private spatial(p: Vec3, ref: number, maxGain = 1): Spatial {
    const me = this.sim.player.eyePosition();
    const dx = p.x - me.x;
    const dz = p.z - me.z;
    const d = Math.hypot(dx, dz, p.y - me.y);
    const a = Math.atan2(dx, dz) - this.view.yaw;
    let muffle = clamp(d / 80, 0, 0.55);
    if (d > 2 && this.blocked(me, p, d)) muffle = Math.min(1, muffle + 0.4);
    return { gain: Math.min(maxGain, ref / Math.max(ref, d)), pan: Math.sin(a) * 0.85, muffle };
  }

  /** Parede entre o jogador e um ponto (raio ignorando pessoas). */
  private blocked(from: Vec3, to: Vec3, d: number): boolean {
    const dir = { x: (to.x - from.x) / d, y: (to.y - from.y) / d, z: (to.z - from.z) / d };
    const hit = this.sim.physics.world.castRay(
      new RAPIER.Ray(from, dir),
      d - 0.4,
      true,
      undefined,
      undefined,
      this.sim.human.controller.collider,
      undefined,
      (c) => !this.sim.hits.ownerOf(c),
    );
    return !!hit;
  }

  /** Passos de todos: um a cada passada, quando vão rápido o bastante para fazer barulho. */
  private footsteps(dt: number): void {
    for (const c of this.sim.combatants()) {
      const s = c.controller.state;
      const speed = Math.hypot(s.velocity.x, s.velocity.z);
      if (!c.alive || !s.grounded || speed < STEPS.minSpeed) {
        this.stepDist.set(c.id, STEPS.stride * 0.6); // primeiro passo sai logo
        continue;
      }
      const acc = (this.stepDist.get(c.id) ?? 0) + speed * dt;
      if (acc < STEPS.stride) {
        this.stepDist.set(c.id, acc);
        continue;
      }
      this.stepDist.set(c.id, acc - STEPS.stride);
      if (c === this.sim.human) this.sound.footstep({ gain: 0.16, pan: 0, muffle: 0.3 });
      else this.sound.footstep(this.spatial(s.feet, 3, 0.7));
    }
  }

  /** Recomeça a partida pelo menu (troca de lado ou "Recomeçar partida"). */
  private restart(side?: Team): void {
    this.sim.restartMatch(side);
    this.sim.drainEvents();
    this.hits = this.kills = 0;
    this.input.clearLatched();
    this.roundHud?.reset();
    this.killFeed?.clear();
    this.resetView();
  }

  /** Câmera na posição e direção atuais do jogador (início e troca de lado). */
  private resetView(): void {
    this.view = { yaw: this.sim.human.controller.state.yaw, pitch: 0 };
    this.currEye = this.prevEye = this.sim.player.eyePosition();
    this.captureFeet();
    this.prevFeet = new Map(this.currFeet);
  }

  private reportKill(attacker: EntityId, victim: EntityId, head: boolean, weapon?: string): void {
    const k = this.sim.find(attacker);
    const v = this.sim.find(victim);
    if (!v) return;
    const mine = attacker === 'player' || victim === 'player';
    this.killFeed?.add(k ? { name: displayName(k.id), team: k.team } : null, { name: displayName(v.id), team: v.team }, head, mine, weapon);
  }

  /**
   * Marcas sobre a cabeça (projetadas da posição 3D): aliados em azul com nome
   * e vida; inimigos em vermelho só enquanto o próprio jogador os vê.
   */
  private updateAllyTags(feetOf: (id: EntityId) => Vec3): void {
    if (!this.allyTags) return;
    const human = this.sim.human;
    const live = this.sim.bots.map((b) => b.combatant).filter((c) => c.alive);
    const headOf = (c: (typeof live)[number]) => {
      const f = feetOf(c.id);
      return { x: f.x, y: f.y + (c.controller.state.crouching ? 1.45 : 2.05), z: f.z };
    };
    this.allyTags.update([
      ...live
        .filter((c) => c.team === human.team)
        .map((c) => ({ id: c.id, kind: 'ally' as const, name: displayName(c.id), health: c.health, screen: this.renderer.project(headOf(c)) })),
      ...live
        .filter((c) => c.team !== human.team && human.alive && this.seen.has(c.id))
        .map((c) => ({ id: c.id, kind: 'enemy' as const, name: '', health: c.health, screen: this.renderer.project(headOf(c)) })),
    ]);
  }

  private updateMinimap(dt: number, feetOf: (id: EntityId) => Vec3): void {
    if (!this.minimap) return;
    const human = this.sim.human;
    const team = human.team;
    // Raycasts de avistamento: ~7 vezes por segundo bastam para o radar
    this.spotTimer -= dt;
    if (this.spotTimer <= 0) {
      this.spotTimer = 0.15;
      this.spotted = this.sim.spottedBy(team);
      this.seen = this.sim.seenByHuman();
    }
    const others = this.sim.bots.map((b) => b.combatant).filter((c) => c.alive);
    const me = feetOf(human.id);
    const bomb = this.sim.rounds?.bomb ?? null;
    const carrier = bomb?.status === 'carried' && bomb.carrier ? this.sim.find(bomb.carrier) : undefined;
    this.minimap.update({
      x: me.x,
      z: me.z,
      yaw: this.view.yaw,
      team,
      allies: others.filter((c) => c.team === team).map((c) => feetOf(c.id)),
      enemies: others.filter((c) => c.team !== team && this.spotted.has(c.id)).map((c) => feetOf(c.id)),
      bomb,
      bombCarrier: carrier?.alive ? feetOf(carrier.id) : null,
      time: this.sim.time,
    });
  }

  private captureFeet(): void {
    const next = new Map<EntityId, Vec3>();
    for (const c of this.sim.combatants()) next.set(c.id, { ...c.controller.state.feet });
    this.currFeet = next;
  }

  private onEvent(e: SimEvent): void {
    const mine = (id: EntityId) => id === 'player';
    switch (e.type) {
      case 'shot':
        if (mine(e.shooter)) {
          this.renderer.viewModel.onShot();
          this.sound.shot(e.weapon);
        } else {
          this.renderer.combatants.onShot(e.shooter);
          this.sound.shot(e.weapon, this.spatial(e.origin, 6, 0.8));
        }
        break;
      case 'melee':
        if (mine(e.shooter)) {
          this.renderer.viewModel.onMelee(e.heavy);
          this.sound.melee(e.heavy, e.landed);
        } else {
          const c = this.sim.find(e.shooter);
          if (c) this.sound.melee(e.heavy, e.landed, this.spatial(c.controller.eyePosition(), 2, 0.8));
        }
        break;
      case 'weaponSwitch':
        if (mine(e.id)) this.sound.switchWeapon();
        break;
      case 'weaponPickup':
        if (mine(e.id)) this.sound.pickup();
        break;
      case 'purchase':
        if (mine(e.id)) this.sound.buy();
        break;
      case 'grenadeThrow':
        if (mine(e.by)) {
          this.renderer.viewModel.onThrow();
          this.sound.grenadeThrow();
        } else {
          const c = this.sim.find(e.by);
          if (c) this.sound.grenadeThrow(this.spatial(c.controller.eyePosition(), 3, 0.6));
        }
        break;
      case 'grenadeBounce':
        this.sound.grenadeBounce(this.spatial(e.position, 4, 0.6));
        break;
      case 'grenadeDetonate':
        this.renderer.grenades.burst(e.grenade, e.position);
        this.sound.grenadeDetonate(e.grenade, this.spatial(e.position, e.grenade === 'smoke' ? 4 : 10));
        break;
      case 'flashed':
        if (mine(e.id)) this.sound.ringing(e.seconds);
        break;
      case 'weaponDrop':
      case 'money':
        break;
      case 'impact':
        if (!e.onEntity) this.renderer.impacts.add(e.point, e.normal);
        break;
      case 'hit':
        if (e.killed && !e.victim.startsWith('target:')) this.reportKill(e.attacker, e.victim, e.part === 'head', e.weapon);
        if (mine(e.attacker)) {
          this.hits++;
          if (e.killed) this.kills++;
          this.hud?.showHit(e.part === 'head', e.killed);
          this.sound.hit(e.part === 'head', e.killed);
          if (e.armored) this.sound.armorHit(e.part === 'head');
        }
        if (e.victim.startsWith('target:')) this.renderer.targets.onHit(Number(e.victim.slice(7)));
        else if (mine(e.victim)) {
          this.hud?.showHurt();
          this.sound.hurt();
        } else this.renderer.combatants.onHit(e.victim);
        break;
      case 'dryFire':
        if (mine(e.shooter)) this.sound.dryFire();
        break;
      case 'reloadStart':
        if (mine(e.shooter)) this.sound.reload(e.duration);
        break;
      case 'respawn':
        if (mine(e.id)) {
          // Renasceu: visão volta para a direção do spawn
          this.view = { yaw: this.sim.human.respawnYaw, pitch: 0 };
          this.currEye = this.prevEye = this.sim.player.eyePosition();
        }
        break;
      case 'bombPlanted':
        this.sound.bombEvent(true);
        break;
      case 'bombDefused':
        this.sound.bombEvent(false);
        break;
      case 'bombExploded': {
        this.renderer.bomb.explode();
        const me = this.sim.player.eyePosition();
        const d = Math.hypot(e.position.x - me.x, e.position.z - me.z);
        this.sound.explosion(Math.min(1, 15 / Math.max(15, d)));
        if (d < 35) this.roundHud?.explosion();
        break;
      }
      case 'roundEnd':
        this.roundHud?.showRoundEnd(e.winner, e.reason, this.sim.human.team);
        this.sound.roundEnd(e.winner === this.sim.human.team);
        break;
      case 'matchEnd':
        if (this.sim.rounds) this.roundHud?.showMatchEnd(e.winner, this.sim.rounds.state, this.sim.human.team);
        break;
      case 'halftime':
        this.roundHud?.showHalftime(this.sim.human.team);
        break;
      case 'roundStart':
        if (e.round <= 3) this.showControlsTip();
        break;
      case 'reloadEnd':
      case 'freezeEnd':
      case 'bombPickup':
      case 'bombDropped':
        break;
    }
  }

  private frame(): void {
    const dt = Math.min(this.renderer.engine.getDeltaTime() / 1000, 0.1);
    const look = this.input.consumeLook();
    let alpha = 1;

    if (this.running) {
      // Com a luneta, o mesmo arraste gira menos (proporcional ao zoom)
      const w0 = this.sim.weapon.state;
      const zoom = w0.scoped && w0.def.scope ? w0.def.scope.fov / GameRenderer.FOV : 1;
      this.view.yaw = (this.view.yaw + look.yaw * zoom) % (Math.PI * 2);
      this.view.pitch = clamp(this.view.pitch + look.pitch * zoom, -LOOK.maxPitch, LOOK.maxPitch);
      this.input.pollFrame();
      alpha = this.loop.advance(dt);
    }

    const eye = {
      x: lerp(this.prevEye.x, this.currEye.x, alpha),
      y: lerp(this.prevEye.y, this.currEye.y, alpha),
      z: lerp(this.prevEye.z, this.currEye.z, alpha),
    };
    const human = this.sim.human;
    const p = this.sim.player.state;
    const w = this.sim.weapon.state;
    if (!human.alive) {
      // Câmera de morte: desce até perto do chão
      const t = Math.min(1, (this.sim.time - human.diedAt) * 2);
      eye.y = lerp(eye.y, p.feet.y + 0.35, t);
    }
    const lerpFeet = (id: EntityId) => {
      const a = this.prevFeet.get(id);
      const b = this.currFeet.get(id)!;
      if (!a) return b;
      return { x: lerp(a.x, b.x, alpha), y: lerp(a.y, b.y, alpha), z: lerp(a.z, b.z, alpha) };
    };
    this.renderer.combatants.update(dt, this.sim.bots.map((b) => viewOf(b.combatant)), lerpFeet);
    const speedNorm = clamp(Math.hypot(p.velocity.x, p.velocity.z) / MOVE.runSpeed, 0, 1);

    this.renderer.targets.update(dt, this.sim.targets.targets);
    this.renderer.viewModel.setTeam(human.team);
    this.renderer.viewModel.setVisible(human.alive);
    this.renderer.viewModel.update(dt, w, speedNorm, p.grounded, human.inventory.deployProgress);
    this.renderer.ground.update(this.sim.ground);
    this.renderer.grenades.update(dt, this.sim.grenades.flying, this.sim.grenades.smokes, this.sim.time);
    // Cegueira (cai devagar no fim) e cinza dentro da fumaça
    const blindLeft = human.alive ? human.blindUntil - this.sim.time : 0;
    const blind = blindLeft > 0 ? Math.min(1, blindLeft / Math.max(0.8, Math.min(1.6, human.blindTotal * 0.5))) : 0;
    let inSmoke = 0;
    for (const sm of this.sim.grenades.smokes) {
      const d = Math.hypot(eye.x - sm.position.x, (eye.y - sm.position.y - 1.2) * 1.6, eye.z - sm.position.z);
      const grow = Math.min(1, (this.sim.time - sm.startedAt) / 1.2) * Math.min(1, (sm.until - this.sim.time) / 2.5);
      inSmoke = Math.max(inSmoke, clamp((3.6 * grow - d) / 1.4, 0, 1));
    }
    this.hud?.setVision(blind, inSmoke);
    // Luneta: campo de visão estreito (a mira também fica mais lenta, ver acima)
    const fov = w.scoped && w.def.scope && human.alive ? w.def.scope.fov : GameRenderer.FOV;
    // O recuo desloca a câmera junto com a mira dos tiros
    this.renderer.render(eye, this.view.yaw + w.recoilYaw, this.view.pitch + w.recoilPitch, fov);

    const spreadPx = this.sim.weapon.currentSpread(p) * this.renderer.pixelsPerRadian();
    this.hud?.update(dt, w, spreadPx, {
      slots: human.inventory.list(),
      active: human.inventory.active,
      money: this.sim.economy ? human.money : null,
      armor: human.armor,
      helmet: human.helmet,
      scoped: w.scoped && human.alive,
    });
    this.touch?.setAltLabel(w.def.melee ? 'Golpe forte' : 'Mira');
    document.body.classList.toggle('can-alt', human.alive && (!!w.def.scope || !!w.def.melee));
    document.body.classList.toggle('can-drop', human.alive && w.def.slot !== 'melee' && w.def.slot !== 'grenade');
    this.hud?.updateStatus(
      dt,
      human.health,
      human.maxHealth,
      human.alive,
      this.sim.rounds ? -1 : human.respawnSeconds - (this.sim.time - human.diedAt),
      human.kills,
      human.deaths,
    );

    const rounds = this.sim.rounds;
    if (rounds) {
      const bomb = rounds.bomb;
      const action: BombAction = rounds.bombActionFor(human);
      // Sem bomba para plantar/desarmar, a ação pega a arma do chão (trocando)
      const near = action ? null : this.sim.groundWeaponNear(human);
      document.body.classList.toggle('can-use', action !== null || near !== null);
      this.touch?.setUseLabel(action === 'defuse' ? 'Desarmar' : action === 'plant' ? 'Plantar' : 'Pegar');
      this.hud?.setPrompt(near && !touch() ? `E: pegar ${near.def.name}` : near ? `Pegar ${near.def.name}` : '');
      const canBuy = this.sim.canBuy(human);
      document.body.classList.toggle('can-buy', canBuy);
      this.buyMenu?.update(dt, { canBuy, money: human.money, team: human.team, timeLeft: rounds.buyTimeLeft, owned: this.owned() });
      this.roundHud?.update(dt, rounds.state, bomb, this.sim.combatants(), human, action);
      if (this.renderer.bomb.update(dt, bomb)) this.sound.beep(this.spatial(bomb.position, 6));
    }
    this.updateMinimap(dt, lerpFeet);
    this.killFeed?.update(dt);
    this.updateAllyTags(lerpFeet);
    this.debug?.update(dt, this.renderer.engine, p, this.instrumentation?.drawCallsCounter.current ?? 0);
  }
}
