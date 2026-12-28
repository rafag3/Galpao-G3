// Inventário por slots: principal (fuzis, SMG, escopeta, precisão),
// secundária (pistolas) e faca (sempre presente). Uma arma ativa por vez;
// trocar leva o tempo de sacar da arma nova, durante o qual ela não atira.
// A bomba não é um slot: o RoundSystem cuida dela.

import type { EntityId, EventQueue } from './events';
import type { RAPIER } from './PhysicsWorld';
import type { PlayerState } from './PlayerController';
import type { Vec3 } from './math';
import type { WeaponController } from './WeaponController';
import { KNIFE, type WeaponDef, type WeaponSlot } from './weapons';

export type SwitchRequest = WeaponSlot | 'last' | 'next' | 'prev';

export const SLOT_ORDER: readonly WeaponSlot[] = ['primary', 'secondary', 'melee'];

export interface InventoryInput {
  fire: boolean;
  reload: boolean;
  alt?: boolean;
  switchTo?: SwitchRequest | null;
}

export class Inventory {
  readonly slots: Record<WeaponSlot, WeaponController | null> = { primary: null, secondary: null, melee: null };
  active: WeaponSlot = 'melee';
  private previous: WeaponSlot = 'melee';
  private deployLeft = 0;
  private deployTotal = 1;

  /** @param make cria o controlador de uma arma (com munição de reserva opcional) */
  constructor(
    private readonly owner: EntityId,
    private readonly events: EventQueue,
    private readonly make: (def: WeaponDef, reserve?: number) => WeaponController,
  ) {
    this.slots.melee = make(KNIFE);
  }

  /** Arma na mão. */
  get weapon(): WeaponController {
    return this.slots[this.active] ?? this.slots.melee!;
  }

  /** 0 → 1 enquanto saca a arma; 1 = pronta. */
  get deployProgress(): number {
    return this.deployLeft <= 0 ? 1 : 1 - this.deployLeft / this.deployTotal;
  }

  /** Arma ativa (para o tempo de sacar não contar como pronta). */
  get ready(): boolean {
    return this.deployLeft <= 0;
  }

  /** Lista para o HUD: o que há em cada slot. */
  list(): { slot: WeaponSlot; def: WeaponDef }[] {
    return SLOT_ORDER.filter((s) => this.slots[s]).map((s) => ({ slot: s, def: this.slots[s]!.state.def }));
  }

  select(slot: WeaponSlot): boolean {
    if (!this.slots[slot] || slot === this.active) return false;
    this.weapon.holster();
    this.previous = this.active;
    this.active = slot;
    this.startDeploy();
    this.events.push({ type: 'weaponSwitch', id: this.owner, weapon: this.weapon.state.def.id });
    return true;
  }

  private startDeploy(): void {
    this.deployTotal = this.weapon.state.def.deployTime;
    this.deployLeft = this.deployTotal;
  }

  /** Melhor arma disponível: principal, depois pistola, depois faca. */
  selectBest(): void {
    const best = SLOT_ORDER.find((s) => this.slots[s])!;
    if (best !== this.active) this.select(best);
  }

  private request(r: SwitchRequest): void {
    if (r === 'last') {
      if (!this.select(this.previous)) this.select(this.active === 'melee' ? this.bestGun() : 'melee');
      return;
    }
    if (r === 'next' || r === 'prev') {
      const owned = SLOT_ORDER.filter((s) => this.slots[s]);
      const i = owned.indexOf(this.active);
      const j = (i + (r === 'next' ? 1 : owned.length - 1)) % owned.length;
      this.select(owned[j]);
      return;
    }
    this.select(r);
  }

  private bestGun(): WeaponSlot {
    return this.slots.primary ? 'primary' : this.slots.secondary ? 'secondary' : 'melee';
  }

  /**
   * Põe a arma no slot dela. Devolve a que estava lá (para cair no chão) ou
   * null. `equip` saca a arma nova (compra ou pegar do chão trocando).
   */
  give(def: WeaponDef, opts: { mag?: number; reserve?: number; equip?: boolean } = {}): WeaponController | null {
    const slot = def.slot;
    const old = this.slots[slot];
    if (old && slot === 'melee') return null; // a faca não sai
    const w = this.make(def, opts.reserve);
    if (opts.mag !== undefined) w.state.mag = opts.mag;
    if (old) old.holster();
    this.slots[slot] = w;
    if (opts.equip || slot === this.active) {
      if (slot === this.active) {
        this.startDeploy();
        this.events.push({ type: 'weaponSwitch', id: this.owner, weapon: def.id });
      } else this.select(slot);
    }
    return old;
  }

  /** Tira a arma do slot (soltar ou morrer). Não tira a faca. */
  remove(slot: WeaponSlot): WeaponController | null {
    if (slot === 'melee') return null;
    const w = this.slots[slot];
    if (!w) return null;
    w.holster();
    this.slots[slot] = null;
    if (this.active === slot) {
      this.active = 'melee'; // sem evento: selectBest emite o da arma nova
      this.selectBest();
      if (this.active === 'melee') this.startDeploy();
    }
    if (this.previous === slot) this.previous = 'melee';
    return w;
  }

  /** Começo de partida, intervalo ou morte: só faca e a pistola padrão. */
  reset(secondary: WeaponDef | null): void {
    for (const s of ['primary', 'secondary'] as const) this.slots[s] = null;
    if (secondary) this.slots.secondary = this.make(secondary);
    this.active = secondary ? 'secondary' : 'melee';
    this.previous = 'melee';
    this.deployLeft = 0;
  }

  refill(): void {
    for (const s of SLOT_ORDER) this.slots[s]?.refill();
  }

  step(input: InventoryInput, player: PlayerState, eye: Vec3, exclude: RAPIER.Collider, dt: number): void {
    if (input.switchTo) this.request(input.switchTo);
    // Principal vazia de vez (sem pente nem reserva): passa para a pistola
    const w = this.weapon;
    if (input.fire && w.state.def.slot === 'primary' && w.state.mag === 0 && w.state.reserve === 0 && !w.state.reloading) {
      this.select(this.slots.secondary ? 'secondary' : 'melee');
    }
    this.deployLeft = Math.max(0, this.deployLeft - dt);
    this.weapon.step(input, player, eye, exclude, dt, this.deployLeft > 0);
  }
}
