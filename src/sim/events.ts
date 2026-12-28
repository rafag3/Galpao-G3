// Eventos emitidos pela simulação a cada tick. Render, áudio e HUD reagem a
// eles sem que a simulação saiba que existem.
//
// Ids de entidade: 'player', 'bot:0', 'bot:1'…, 'target:0'…

import type { Vec3 } from './math';

export type HitPart = 'head' | 'body' | 'legs';
export type EntityId = string;

export type SimEvent =
  | { type: 'shot'; shooter: EntityId; origin: Vec3; direction: Vec3; weapon: string }
  /** Golpe de faca (acertou ou não). Faca não faz barulho de tiro. */
  | { type: 'melee'; shooter: EntityId; heavy: boolean; landed: boolean }
  | { type: 'impact'; point: Vec3; normal: Vec3; onEntity: boolean }
  | {
      type: 'hit';
      attacker: EntityId;
      victim: EntityId;
      part: HitPart;
      damage: number;
      killed: boolean;
      /** Arma do atacante (lista de abates, sons). */
      weapon?: string;
      /** O colete ou o capacete segurou parte do dano. */
      armored?: boolean;
      /** Faca pelas costas. */
      back?: boolean;
    }
  | { type: 'weaponSwitch'; id: EntityId; weapon: string }
  | { type: 'grenadeThrow'; by: EntityId; grenade: 'he' | 'flash' | 'smoke' }
  | { type: 'grenadeBounce'; position: Vec3 }
  | { type: 'grenadeDetonate'; grenade: 'he' | 'flash' | 'smoke'; position: Vec3; by: EntityId }
  /** Cegou com a granada de luz (segundos de cegueira). */
  | { type: 'flashed'; id: EntityId; seconds: number; by: EntityId }
  | { type: 'weaponDrop'; id: EntityId; weapon: string; ground: number }
  | { type: 'weaponPickup'; id: EntityId; weapon: string; ground: number }
  | { type: 'purchase'; id: EntityId; item: string }
  /** Dinheiro creditado (abate, fim de rodada, plantio). */
  | { type: 'money'; id: EntityId; amount: number; reason: MoneyReason }
  | { type: 'dryFire'; shooter: EntityId }
  | { type: 'reloadStart'; shooter: EntityId; duration: number }
  | { type: 'reloadEnd'; shooter: EntityId }
  | { type: 'respawn'; id: EntityId }
  | { type: 'roundStart'; round: number }
  /** Intervalo: todos trocaram de lado (o placar acompanha cada time). */
  | { type: 'halftime' }
  | { type: 'freezeEnd' }
  | { type: 'bombPickup'; by: EntityId }
  | { type: 'bombDropped'; position: Vec3 }
  | { type: 'bombPlanted'; by: EntityId; site: 'A' | 'B'; position: Vec3 }
  | { type: 'bombDefused'; by: EntityId }
  | { type: 'bombExploded'; position: Vec3 }
  | { type: 'roundEnd'; winner: 'attack' | 'defense'; reason: RoundEndReason }
  | { type: 'matchEnd'; winner: 'attack' | 'defense' };

export type RoundEndReason = 'elimination' | 'bomb' | 'defused' | 'time';
export type MoneyReason = 'kill' | 'win' | 'loss' | 'plant' | 'defuse';

export class EventQueue {
  private events: SimEvent[] = [];

  push(e: SimEvent): void {
    this.events.push(e);
  }

  /** Eventos do tick atual, sem consumir (usado pela IA para "ouvir" tiros). */
  peek(): readonly SimEvent[] {
    return this.events;
  }

  /** Retorna e esvazia a fila. */
  drain(): SimEvent[] {
    const out = this.events;
    this.events = [];
    return out;
  }
}
