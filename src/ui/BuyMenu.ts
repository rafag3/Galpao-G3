// Menu de compra entre rodadas: botões grandes (celular), preço e estado de
// cada item. Abre na preparação e nos primeiros segundos da rodada, dentro da
// base; fecha sozinho quando a compra acaba. Quem compra de fato é a GameSim.

import type { Team } from '../sim/Combatant';
import { GEAR } from '../sim/config';
import type { BuyItem, BuyResult } from '../sim/GameSim';
import { FLASHBANG, HE_GRENADE, HEAVY_PISTOL, PISTOL, RIFLE_556, RIFLE_762, RIFLE_BULLPUP, RIFLE_LIGHT, SHOTGUN, SMG, SMG_COMPACT, SMOKE_GRENADE, SNIPER, type WeaponDef } from '../sim/weapons';
import { WEAPON_ICONS } from './Hud';

interface Entry {
  item: BuyItem;
  name: string;
  price: number;
  team?: Team;
  icon?: string;
  note?: string;
}

const w = (d: WeaponDef, note?: string): Entry => ({ item: d.id, name: d.name, price: d.price, team: d.team, icon: WEAPON_ICONS[d.kind], note });

const GROUPS: { title: string; items: Entry[] }[] = [
  { title: 'Pistolas', items: [w(PISTOL, 'reposição'), w(HEAVY_PISTOL, 'mata com 1 na cabeça')] },
  { title: 'Submetralhadoras', items: [w(SMG_COMPACT, 'barata, dispara muito rápido'), w(SMG, 'boa andando, $600 por abate'), w(SHOTGUN, 'escopeta: só de perto')] },
  { title: 'Fuzis', items: [w(RIFLE_LIGHT, 'barato'), w(RIFLE_762, 'tipo AK, só TR'), w(RIFLE_556, 'só CT'), w(RIFLE_BULLPUP, 'mira de aumento')] },
  { title: 'Precisão', items: [w(SNIPER, 'ferrolho com luneta, 1 tiro no corpo')] },
  { title: 'Granadas', items: [w(HE_GRENADE, 'dano em área'), w(FLASHBANG, 'cega, até 2'), w(SMOKE_GRENADE, 'tapa a visão')] },
  {
    title: 'Equipamento',
    items: [
      { item: 'armor', name: GEAR.armor.name, price: GEAR.armor.price },
      { item: 'armorHelmet', name: GEAR.armorHelmet.name, price: GEAR.armorHelmet.price },
      { item: 'kit', name: GEAR.kit.name, price: GEAR.kit.price, team: 'defense', note: 'desarma em 3 s' },
    ],
  },
];

const FAIL: Partial<Record<BuyResult, string>> = {
  money: 'Dinheiro insuficiente',
  team: 'Não é do seu lado',
  owned: 'Você já tem',
  outside: 'Volte para a base para comprar',
  closed: 'Tempo de compra acabou',
};

export interface BuyMenuOptions {
  onBuy(item: BuyItem): BuyResult;
  onRebuy(): void;
  onClose(): void;
}

export class BuyMenu {
  private readonly root: HTMLDivElement;
  private readonly money: HTMLSpanElement;
  private readonly time: HTMLSpanElement;
  private readonly toast: HTMLDivElement;
  private readonly buttons = new Map<BuyItem, HTMLButtonElement>();
  private toastTimer = 0;
  open = false;

  constructor(parent: HTMLElement, private readonly opts: BuyMenuOptions) {
    this.root = document.createElement('div');
    this.root.className = 'buy-menu';
    this.root.hidden = true;
    this.root.innerHTML = `
      <div class="buy-panel" role="dialog" aria-label="Comprar">
        <header><strong>Comprar</strong><span class="buy-money"></span><span class="buy-time"></span>
          <button type="button" class="buy-rebuy">Repetir compra</button>
          <button type="button" class="buy-close" aria-label="Fechar">Fechar</button></header>
        <div class="buy-groups"></div>
        <div class="buy-toast"></div>
      </div>`;
    this.money = this.root.querySelector('.buy-money')!;
    this.time = this.root.querySelector('.buy-time')!;
    this.toast = this.root.querySelector('.buy-toast')!;
    const groups = this.root.querySelector('.buy-groups')!;
    for (const g of GROUPS) {
      const col = document.createElement('section');
      col.innerHTML = `<h3>${g.title}</h3>`;
      for (const e of g.items) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'buy-item';
        b.dataset.item = e.item;
        b.dataset.team = e.team ?? '';
        b.innerHTML = `${e.icon ?? ''}<span class="bi-name">${e.name}</span><span class="bi-price">$ ${e.price}</span>${e.note ? `<span class="bi-note">${e.note}</span>` : ''}`;
        col.append(b);
        this.buttons.set(e.item, b);
      }
      groups.append(col);
    }
    // pointerdown: no celular o clique chega tarde e às vezes some
    this.root.addEventListener('pointerdown', (ev) => {
      const t = ev.target as HTMLElement;
      ev.preventDefault();
      if (t.closest('.buy-close') || t === this.root) return this.close();
      if (t.closest('.buy-rebuy')) return this.opts.onRebuy();
      const b = t.closest<HTMLButtonElement>('.buy-item');
      if (!b || b.disabled) return;
      const r = this.opts.onBuy(b.dataset.item!);
      if (r !== 'ok') this.say(FAIL[r] ?? 'Não deu para comprar');
    });
    parent.append(this.root);
  }

  private say(msg: string): void {
    this.toast.textContent = msg;
    this.toast.classList.add('show');
    this.toastTimer = 1.6;
  }

  show(): void {
    this.open = true;
    this.root.hidden = false;
    document.body.classList.add('buy-open');
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.root.hidden = true;
    document.body.classList.remove('buy-open');
    this.opts.onClose();
  }

  toggle(): void {
    if (this.open) this.close();
    else this.show();
  }

  /** Estado dos botões: preço, lado e o que já tem. Fecha quando a compra acaba. */
  update(dt: number, s: { canBuy: boolean; money: number; team: Team; timeLeft: number; owned: ReadonlySet<BuyItem> }): void {
    if (this.toastTimer > 0 && (this.toastTimer -= dt) <= 0) this.toast.classList.remove('show');
    if (!this.open) return;
    if (!s.canBuy) {
      this.close();
      return;
    }
    this.money.textContent = `$ ${s.money}`;
    this.time.textContent = `${Math.ceil(s.timeLeft)} s`;
    for (const [item, b] of this.buttons) {
      const team = b.dataset.team as Team | '';
      const other = !!team && team !== s.team;
      b.hidden = other;
      const owned = s.owned.has(item);
      const price = Number(b.querySelector('.bi-price')!.textContent!.replace(/\D/g, ''));
      b.disabled = owned || price > s.money;
      b.classList.toggle('owned', owned);
    }
  }
}
