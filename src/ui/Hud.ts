// HUD de combate: munição, recarga, mira dinâmica e marcador de acerto.
// DOM em vez de GUI do Babylon: texto nítido, CSS responsivo e barato.

import type { WeaponState } from '../sim/WeaponController';
import type { WeaponDef, WeaponKind, WeaponSlot } from '../sim/weapons';

/** Silhuetas originais por tipo de arma (cartão da arma, lista de slots, abates). */
export const WEAPON_ICONS: Record<WeaponKind, string> = {
  rifle: '<svg viewBox="0 0 64 20" aria-hidden="true"><path d="M2 8h6l2-3h22V3h5v2h13v2h9v3h-9l-2 2h-9l-3 7h-5l2-7h-9l-3 5h-6l2-5H9L8 11H2z"/></svg>',
  smg: '<svg viewBox="0 0 64 20" aria-hidden="true"><path d="M10 7h4l1-2h22v3h9v3h-9l-1 1h-5l-1 7h-5l1-7h-4l-2 4h-5l2-4h-3l-1-1h-3V8z"/></svg>',
  shotgun: '<svg viewBox="0 0 64 20" aria-hidden="true"><path d="M2 9l9-3h12v-1h38v3H31v2h14v2H29l-3 1h-5l-2 4h-5l2-4h-3L4 13z"/></svg>',
  sniper: '<svg viewBox="0 0 64 20" aria-hidden="true"><path d="M1 9l8-2h10l1-3h14l1 3h28v2H36l-2 2h-6l-2 6h-4l2-6h-4l-3 2H9l-8 1z"/></svg>',
  pistol: '<svg viewBox="0 0 64 20" aria-hidden="true"><path d="M18 4h28v6H34l-1 2h-5l-3 7h-6l3-9h-4z"/></svg>',
  grenade: '<svg viewBox="0 0 64 20" aria-hidden="true"><path d="M30 6h4V3h6v2h-4v1h2a7 7 0 1 1-8 0zM26 4h5v2h-5z"/></svg>',
  knife: '<svg viewBox="0 0 64 20" aria-hidden="true"><path d="M8 9h14l2-2h3v6h-3l-2-2H8zM27 8h18c6 0 12 1 16 3l-16 2H27z"/></svg>',
};

const SLOT_KEYS: Record<WeaponSlot, string> = { primary: '1', secondary: '2', melee: '3', grenade: '4' };

export interface HudLoadout {
  slots: { slot: WeaponSlot; def: WeaponDef }[];
  active: WeaponSlot;
  money: number | null;
  armor: number;
  helmet: boolean;
  scoped: boolean;
}

export class Hud {
  private readonly ammo: HTMLDivElement;
  private readonly mag: HTMLSpanElement;
  private readonly reserve: HTMLSpanElement;
  private readonly reloadBar: HTMLDivElement;
  private readonly crosshair: HTMLDivElement;
  private readonly hitmarker: HTMLDivElement;
  private readonly health: HTMLDivElement;
  private readonly healthValue: HTMLSpanElement;
  private readonly healthBar: HTMLDivElement;
  private readonly score: HTMLDivElement;
  private readonly vignette: HTMLDivElement;
  private readonly death: HTMLDivElement;
  private hurtTimer = 0;
  private lastHealth = -1;
  private hitTimer = 0;
  private lastMag = -1;
  private lastReserve = -1;
  private readonly icon: HTMLDivElement;
  private readonly name: HTMLDivElement;
  private readonly slots: HTMLDivElement;
  private readonly money: HTMLDivElement;
  private readonly armor: HTMLSpanElement;
  private readonly scope: HTMLDivElement;
  private lastLoadout = '';
  private lastDef: WeaponDef | null = null;
  private readonly prompt: HTMLDivElement;
  private readonly flash: HTMLDivElement;
  private readonly tip: HTMLDivElement;
  private tipTimer = 0;
  private readonly smoke: HTMLDivElement;

  /** @param onSlot toque num slot da lista de armas (celular) */
  constructor(parent: HTMLElement, onSlot?: (slot: WeaponSlot) => void) {
    this.crosshair = div('crosshair');
    for (const side of ['t', 'b', 'l', 'r']) this.crosshair.append(div(`ch ch-${side}`));

    this.hitmarker = div('hitmarker');

    this.ammo = div('hud-ammo');
    this.mag = document.createElement('span');
    this.mag.className = 'ammo-mag';
    this.reserve = document.createElement('span');
    this.reserve.className = 'ammo-reserve';
    this.reloadBar = div('reload-bar');
    // Cartão da arma: silhueta, munição e nome (por enquanto só o fuzil)
    const icon = (this.icon = div('weapon-icon'));
    icon.innerHTML = WEAPON_ICONS.rifle;
    const nums = document.createElement('div');
    nums.className = 'ammo-nums';
    nums.append(this.mag, this.reserve);
    const name = (this.name = div('weapon-name'));
    name.textContent = 'Fuzil';
    this.ammo.append(icon, nums, name, this.reloadBar);

    // Lista de armas (um botão por slot; no celular, tocar troca)
    this.slots = div('hud-slots');
    this.slots.addEventListener('pointerdown', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>('[data-slot]');
      if (!b || !onSlot) return;
      e.preventDefault();
      onSlot(b.dataset.slot as WeaponSlot);
    });
    this.money = div('hud-money');
    this.scope = div('scope-overlay');
    // Retículo duplex: hastes grossas vindo da borda e cruz fina no centro
    this.scope.innerHTML = '<i class="sp sp-t"></i><i class="sp sp-b"></i><i class="sp sp-l"></i><i class="sp sp-r"></i><i class="sp-dot"></i>';
    this.prompt = div('hud-prompt');
    this.flash = div('flash-overlay');
    this.tip = div('hud-tip');
    this.smoke = div('smoke-overlay');

    this.health = div('hud-health');
    this.healthValue = document.createElement('span');
    this.healthValue.className = 'health-value';
    const track = div('health-track');
    this.healthBar = div('health-bar');
    track.append(this.healthBar);
    this.score = div('hud-score');
    this.armor = document.createElement('span');
    this.armor.className = 'armor-value';
    this.health.append(this.healthValue, track, this.armor, this.score);

    this.vignette = div('hurt-vignette');
    this.death = div('death-screen');

    parent.append(this.smoke, this.flash, this.scope, this.vignette, this.crosshair, this.hitmarker, this.ammo, this.slots, this.money, this.prompt, this.tip, this.health, this.death);
  }

  /** Vida, placar pessoal e tela de morte (`respawnIn` < 0 = modo rodadas). */
  updateStatus(dt: number, health: number, maxHealth: number, alive: boolean, respawnIn: number, kills: number, deaths: number): void {
    if (health !== this.lastHealth) {
      this.healthValue.textContent = String(Math.ceil(health));
      this.healthBar.style.transform = `scaleX(${health / maxHealth})`;
      this.health.classList.toggle('low', health <= 30);
      this.lastHealth = health;
    }
    this.score.textContent = `${kills} abates · ${deaths} mortes`;
    this.hurtTimer = Math.max(0, this.hurtTimer - dt);
    this.vignette.style.opacity = String(Math.min(1, this.hurtTimer * 3));
    this.death.classList.toggle('show', !alive);
    // Classe, não estilo inline: o inline venceria a regra que esconde o HUD sob o menu
    this.crosshair.classList.toggle('dead', !alive);
    if (!alive)
      this.death.textContent =
        respawnIn < 0 ? 'Eliminado · aguardando a próxima rodada' : `Eliminado · renascendo em ${Math.max(0, Math.ceil(respawnIn))}`;
  }

  showHurt(): void {
    this.hurtTimer = 0.35;
  }

  /**
   * @param spreadPx dispersão atual convertida em pixels de tela
   */
  update(dt: number, weapon: WeaponState, spreadPx: number, loadout?: HudLoadout): void {
    if (weapon.def !== this.lastDef) {
      this.lastDef = weapon.def;
      this.icon.innerHTML = WEAPON_ICONS[weapon.def.kind];
      this.name.textContent = weapon.def.name;
      this.ammo.classList.toggle('melee', !!weapon.def.melee);
      this.lastMag = -1;
    }
    if (loadout) this.updateLoadout(loadout);
    if (weapon.mag !== this.lastMag || weapon.reserve !== this.lastReserve) {
      this.mag.textContent = String(weapon.mag);
      this.reserve.textContent = ` / ${weapon.reserve}`;
      this.ammo.classList.toggle('low', weapon.mag <= weapon.def.magSize * 0.2);
      this.lastMag = weapon.mag;
      this.lastReserve = weapon.reserve;
    }
    this.ammo.classList.toggle('reloading', weapon.reloading);
    this.reloadBar.style.transform = `scaleX(${weapon.reloadProgress})`;

    // Mira abre com a dispersão real da arma: o jogador vê quando o tiro é preciso
    const gap = Math.min(4 + spreadPx, 60);
    this.crosshair.style.setProperty('--gap', `${gap.toFixed(1)}px`);

    if (this.tipTimer > 0 && (this.tipTimer -= dt) <= 0) this.tip.classList.remove('show');
    if (this.hitTimer > 0) {
      this.hitTimer -= dt;
      if (this.hitTimer <= 0) this.hitmarker.className = 'hitmarker';
    }
  }

  private updateLoadout(l: HudLoadout): void {
    const key = `${l.slots.map((x) => x.def.id).join(',')}|${l.active}|${l.money}|${l.armor}|${l.helmet}`;
    this.scope.classList.toggle('show', l.scoped);
    this.crosshair.classList.toggle('scoped', l.scoped);
    if (key === this.lastLoadout) return;
    this.lastLoadout = key;
    this.slots.innerHTML = l.slots
      .map(
        ({ slot, def }) =>
          `<button type="button" class="slot${slot === l.active ? ' on' : ''}" data-slot="${slot}" aria-label="${def.name}"><span class="slot-key">${SLOT_KEYS[slot]}</span>${WEAPON_ICONS[def.kind]}</button>`,
      )
      .join('');
    this.money.hidden = l.money === null;
    this.money.textContent = `$ ${l.money ?? 0}`;
    this.armor.hidden = l.armor <= 0;
    // Escudo (colete); com capacete, escudo com faixa no topo
    this.armor.innerHTML = `<svg viewBox="0 0 12 14" aria-label="${l.helmet ? 'colete e capacete' : 'colete'}"><path d="M6 0l6 2v5c0 4-3 6-6 7-3-1-6-3-6-7V2z"/>${l.helmet ? '<path d="M1 2.4L6 .6l5 1.8v1.6L6 2.3 1 4z" fill="#ffd24a"/>' : ''}</svg>${l.armor}`;
  }

  /**
   * Cegueira (0..1, a tela fica branca e vai clareando) e quanto o olho está
   * dentro da fumaça (0..1, tela cinza).
   */
  setVision(blind: number, smoke: number): void {
    this.flash.style.opacity = blind > 0.01 ? String(Math.min(1, blind).toFixed(3)) : '0';
    this.smoke.style.opacity = smoke > 0.01 ? String((Math.min(1, smoke) * 0.92).toFixed(3)) : '0';
  }

  /** Dica de controles por alguns segundos (começo das primeiras rodadas). */
  showTip(text: string, seconds = 7): void {
    this.tip.textContent = text;
    this.tip.classList.add('show');
    this.tipTimer = seconds;
  }

  /** Aviso curto no centro, abaixo da mira (ex.: "E: pegar Fuzil 5.56"). */
  setPrompt(text: string): void {
    if (this.prompt.textContent !== text) this.prompt.textContent = text;
    this.prompt.classList.toggle('show', !!text);
  }

  showHit(head: boolean, killed: boolean): void {
    this.hitmarker.className = `hitmarker show${head ? ' head' : ''}${killed ? ' kill' : ''}`;
    this.hitTimer = killed ? 0.3 : 0.15;
  }
}

function div(className: string): HTMLDivElement {
  const d = document.createElement('div');
  d.className = className;
  return d;
}
