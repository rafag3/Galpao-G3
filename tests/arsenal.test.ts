// Arsenal e economia: slots e troca, faca, pistola semiautomática, escopeta,
// luneta, colete e partes do corpo, compra e dinheiro, armas no chão, kit de
// desarme.

import { beforeAll, describe, expect, it } from 'vitest';
import { emptyIntent, type MoveIntent } from '../src/input/InputIntents';
import { galpao } from '../src/level/galpao';
import { testRange } from '../src/level/testRange';
import { ECON, GEAR, ROUND, SIM_HZ } from '../src/sim/config';
import type { SimEvent } from '../src/sim/events';
import { GameSim, type SimOptions } from '../src/sim/GameSim';
import { initPhysics } from '../src/sim/PhysicsWorld';
import { FLASHBANG, HE_GRENADE, HEAVY_PISTOL, KNIFE, PISTOL, RIFLE_556, RIFLE_762, SHOTGUN, SNIPER } from '../src/sim/weapons';

beforeAll(async () => {
  await initPhysics();
});

function run(sim: GameSim, seconds: number, intent: Partial<MoveIntent> = {}, events: SimEvent[] = []) {
  for (let i = 0; i < Math.max(1, Math.round(seconds * SIM_HZ)); i++) {
    const s = sim.player.state;
    sim.tick({ ...emptyIntent(s.yaw, s.pitch), ...intent });
    events.push(...sim.drainEvents());
  }
  return events;
}

function aimAt(sim: GameSim, x: number, y: number, z: number) {
  const eye = sim.player.eyePosition();
  const dx = x - eye.x;
  const dz = z - eye.z;
  return { yaw: Math.atan2(dx, dz), pitch: Math.atan2(eye.y - y, Math.hypot(dx, dz)) };
}

/** Campo de treino: começa com fuzil, pistola e faca. */
function range() {
  const sim = new GameSim({ ...testRange, spawn: { x: 0, y: 0.5, z: 0 }, spawnYaw: 0 });
  run(sim, 1);
  return sim;
}

/** Galpão em rodadas, sem bots, com a preparação já passada. */
function rounds(opts: SimOptions = {}) {
  const sim = new GameSim(galpao, 3, { bots: false, ...opts });
  sim.drainEvents();
  return sim;
}

const bodyAim = (sim: GameSim) => aimAt(sim, 0, 0.9, 17);

describe('slots e troca de arma', () => {
  it('no treino tem fuzil, pistola e faca e começa no fuzil', () => {
    const sim = range();
    expect(sim.human.inventory.list().map((x) => x.def.id)).toEqual([RIFLE_762.id, PISTOL.id, KNIFE.id]);
    expect(sim.weapon.state.def.id).toBe(RIFLE_762.id);
  });

  it('trocar leva o tempo de sacar: não atira antes disso', () => {
    const sim = range();
    const ev = run(sim, 1 / SIM_HZ, { switchTo: 'secondary' });
    expect(ev).toContainEqual(expect.objectContaining({ type: 'weaponSwitch', weapon: PISTOL.id }));
    const early = run(sim, PISTOL.deployTime - 0.1, { ...bodyAim(sim), fire: true });
    expect(early.some((e) => e.type === 'shot')).toBe(false);
    run(sim, 0.2);
    const late = run(sim, 1 / SIM_HZ, { ...bodyAim(sim), fire: true });
    expect(late).toContainEqual(expect.objectContaining({ type: 'shot', weapon: PISTOL.id }));
  });

  it('Q volta para a arma anterior; roda do mouse gira entre as três', () => {
    const sim = range();
    const tap = (switchTo: MoveIntent['switchTo']) => run(sim, 1 / SIM_HZ, { switchTo });
    tap('melee');
    expect(sim.human.inventory.active).toBe('melee');
    tap('last');
    expect(sim.human.inventory.active).toBe('primary');
    tap('next');
    expect(sim.human.inventory.active).toBe('secondary');
    tap('prev');
    expect(sim.human.inventory.active).toBe('primary');
  });

  it('pistola é semiautomática: segurar o gatilho dá um tiro só', () => {
    const sim = range();
    run(sim, 1, { switchTo: 'secondary' });
    const ev = run(sim, 1, { yaw: 0, pitch: -0.8, fire: true });
    expect(ev.filter((e) => e.type === 'shot')).toHaveLength(1);
  });

  it('com a faca anda mais rápido do que com o fuzil', () => {
    const sim = range();
    run(sim, 1, { moveZ: 1, run: true });
    const rifle = Math.hypot(sim.player.state.velocity.x, sim.player.state.velocity.z);
    run(sim, 0.05, { switchTo: 'melee' });
    run(sim, 1, { moveZ: 1, run: true });
    const knife = Math.hypot(sim.player.state.velocity.x, sim.player.state.velocity.z);
    expect(knife).toBeGreaterThan(rifle * 1.1);
  });
});

describe('faca, escopeta e luneta', () => {
  it('faca só pega de perto e não faz barulho de tiro', () => {
    const sim = range();
    run(sim, 1, { switchTo: 'melee' });
    const far = run(sim, 0.5, { ...bodyAim(sim), fire: true });
    expect(far.some((e) => e.type === 'hit')).toBe(false);
    expect(far.some((e) => e.type === 'shot')).toBe(false);
    expect(far).toContainEqual(expect.objectContaining({ type: 'melee', landed: false }));

    // Encosta no alvo do centro (z = 17) e golpeia
    sim.player.teleport({ x: 0, y: 0.05, z: 15.9 }, 0);
    run(sim, 0.4);
    const near = run(sim, 0.05, { ...aimAt(sim, 0, 1.1, 17), fire: true });
    expect(near).toContainEqual(expect.objectContaining({ type: 'hit', victim: 'target:1', damage: KNIFE.melee!.light.damage }));
  });

  it('escopeta junta os chumbos num acerto só por parte do corpo', () => {
    const sim = range();
    sim.human.inventory.give(SHOTGUN, { equip: true });
    run(sim, 1);
    sim.player.teleport({ x: 0, y: 0.05, z: 12 }, 0);
    run(sim, 0.4);
    const ev = run(sim, 1 / SIM_HZ, { ...aimAt(sim, 0, 0.9, 17), fire: true });
    const hits = ev.filter((e) => e.type === 'hit');
    expect(hits.length).toBeGreaterThanOrEqual(1);
    expect(hits.length).toBeLessThanOrEqual(2); // corpo e talvez cabeça
    expect(hits.reduce((a, h) => a + (h.type === 'hit' ? h.damage : 0), 0)).toBeGreaterThan(SHOTGUN.damage * 2);
  });

  it('precisão é imprecisa sem luneta e precisa com ela; recarregar tira a luneta', () => {
    const sim = range();
    sim.human.inventory.give(SNIPER, { equip: true });
    run(sim, 1.5);
    const without = sim.weapon.currentSpread(sim.player.state);
    run(sim, 1 / SIM_HZ, { alt: true });
    expect(sim.weapon.state.scoped).toBe(true);
    const withScope = sim.weapon.currentSpread(sim.player.state);
    expect(without).toBeGreaterThan(withScope * 20);
    run(sim, 1 / SIM_HZ, { yaw: 0, pitch: -0.8, fire: true });
    run(sim, 2);
    run(sim, 1 / SIM_HZ, { reload: true });
    expect(sim.weapon.state.scoped).toBe(false);
  });
});

describe('colete, capacete e partes do corpo', () => {
  /** Jogador no ataque; um CT parado à frente dele no spawn. */
  function duel() {
    const sim = new GameSim(galpao, 3, { allies: 0 });
    run(sim, ROUND.freezeSeconds + 0.1);
    const ct = sim.bots[0].combatant;
    for (const b of sim.bots.slice(1)) sim.kill(b.combatant, null);
    const me = sim.player.state.feet;
    ct.controller.teleport({ x: me.x, y: me.y, z: me.z + 8 }, Math.PI);
    sim.bots[0].brain.reset(Math.PI);
    sim.human.inventory.give(RIFLE_762, { equip: true });
    run(sim, 1, { switchTo: 'primary' });
    return { sim, ct };
  }

  const shoot = (sim: GameSim, y: number) => {
    const ct = sim.bots[0].combatant.controller.state.feet;
    return run(sim, 1 / SIM_HZ, { ...aimAt(sim, ct.x, ct.y + y, ct.z), fire: true }).find((e) => e.type === 'hit');
  };

  it('perna leva menos que o corpo; o colete segura parte do dano e se gasta', () => {
    const { sim, ct } = duel();
    const legs = shoot(sim, 0.4);
    expect(legs).toMatchObject({ part: 'legs', damage: Math.round(RIFLE_762.damage * 0.75) });
    run(sim, 0.6);
    ct.health = 100;
    ct.armor = 100;
    const body = shoot(sim, 1.2);
    expect(body).toMatchObject({ part: 'body', armored: true, damage: Math.round(RIFLE_762.damage * RIFLE_762.armorPen) });
    expect(ct.armor).toBeLessThan(100);
  });

  it('capacete protege a cabeça', () => {
    const { sim, ct } = duel();
    ct.armor = 100;
    ct.helmet = true;
    const head = shoot(sim, 1.66);
    expect(head).toMatchObject({ part: 'head', armored: true });
    expect(head && head.type === 'hit' && head.damage).toBeLessThan(RIFLE_762.damage * 4);
  });

  it('abate dá o dinheiro da arma e a arma do morto cai no chão', () => {
    const { sim, ct } = duel();
    const before = sim.human.money;
    ct.health = 1;
    shoot(sim, 1.2);
    expect(ct.alive).toBe(false);
    // Abate + vitória da rodada (era o último CT vivo)
    expect(sim.human.money).toBe(before + RIFLE_762.killReward + ECON.win.elimination);
    expect(sim.ground.map((g) => g.def.id)).toContain(PISTOL.id);
  });
});

describe('compra e dinheiro', () => {
  it(`começa com $${ECON.start}, faca e pistola; compra só o que cabe no bolso`, () => {
    const sim = rounds();
    expect(sim.human.money).toBe(ECON.start);
    expect(sim.human.inventory.list().map((x) => x.def.id)).toEqual([PISTOL.id, KNIFE.id]);
    expect(sim.buy(sim.human, RIFLE_762.id)).toBe('money');
    expect(sim.buy(sim.human, HEAVY_PISTOL.id)).toBe('ok');
    expect(sim.human.money).toBe(ECON.start - HEAVY_PISTOL.price);
    expect(sim.weapon.state.def.id).toBe(HEAVY_PISTOL.id);
    // A pistola trocada fica no chão
    expect(sim.ground.map((g) => g.def.id)).toContain(PISTOL.id);
  });

  it('fuzil de cada lado é só daquele lado; fora da base não compra; depois do tempo, fecha', () => {
    const sim = rounds();
    sim.human.money = 9000;
    expect(sim.buy(sim.human, RIFLE_556.id)).toBe('team');
    expect(sim.buy(sim.human, 'kit')).toBe('team');
    expect(sim.buy(sim.human, RIFLE_762.id)).toBe('ok');
    run(sim, ROUND.freezeSeconds + 0.1);
    sim.player.teleport({ x: 36, y: 0.05, z: 30 }, 0); // meio do mapa
    run(sim, 0.1);
    expect(sim.buy(sim.human, 'armor')).toBe('outside');
    sim.player.teleport({ x: 36, y: 0.05, z: 6 }, 0);
    run(sim, ROUND.buySeconds);
    expect(sim.buy(sim.human, 'armor')).toBe('closed');
  });

  it('colete + capacete custa a diferença para quem já tem colete', () => {
    const sim = rounds();
    sim.human.money = 2000;
    expect(sim.buy(sim.human, 'armor')).toBe('ok');
    expect(sim.buy(sim.human, 'armorHelmet')).toBe('ok');
    expect(sim.human.money).toBe(2000 - GEAR.armorHelmet.price);
    expect(sim.human.helmet).toBe(true);
  });

  it('fim de rodada paga vitória e derrota (com bônus crescente) e quem morreu perde as armas', () => {
    const sim = new GameSim(galpao, 3, { allies: 0 });
    sim.drainEvents();
    sim.human.money = 5000;
    sim.buy(sim.human, RIFLE_762.id);
    run(sim, ROUND.freezeSeconds + 0.1);
    const enemy = sim.bots[0].combatant;
    const enemyMoney = enemy.money;
    sim.kill(sim.human, enemy);
    const ev = run(sim, 0.1);
    expect(ev).toContainEqual(expect.objectContaining({ type: 'roundEnd', winner: 'defense' }));
    expect(enemy.money).toBe(enemyMoney + ECON.win.elimination + PISTOL.killReward);
    const humanMoney = sim.human.money;
    run(sim, ROUND.postRoundSeconds + 0.1);
    expect(sim.human.inventory.slots.primary).toBeNull();
    // Segunda derrota seguida paga mais que a primeira
    sim.kill(sim.human, enemy);
    run(sim, ROUND.freezeSeconds + 0.2);
    expect(sim.human.money - humanMoney).toBe(ECON.lossBase + ECON.lossStep);
  });

  it('quem sobrevive fica com a arma na rodada seguinte', () => {
    const sim = rounds({ side: 'defense' });
    sim.human.money = 5000;
    sim.buy(sim.human, RIFLE_556.id);
    run(sim, ROUND.freezeSeconds + ROUND.roundSeconds + ROUND.postRoundSeconds + 0.3);
    expect(sim.rounds!.state.round).toBe(2);
    expect(sim.human.inventory.slots.primary?.state.def.id).toBe(RIFLE_556.id);
  });

  it('bots compram fuzil e colete quando têm dinheiro', () => {
    const sim = new GameSim(galpao, 3, {});
    for (const b of sim.bots) b.combatant.money = 6000;
    // Rodada seguinte: tempo esgota
    run(sim, ROUND.freezeSeconds + ROUND.roundSeconds + ROUND.postRoundSeconds + 0.3);
    const armed = sim.bots.filter((b) => b.combatant.inventory.slots.primary && b.combatant.armor === 100);
    expect(armed.length).toBe(sim.bots.length);
  });
});

describe('armas no chão', () => {
  it('soltar com G, passar por cima pega de volta; segurar a ação troca', () => {
    const sim = rounds();
    sim.human.money = 5000;
    sim.buy(sim.human, RIFLE_762.id);
    run(sim, 0.1);
    const ev = run(sim, 1 / SIM_HZ, { drop: true });
    expect(ev).toContainEqual(expect.objectContaining({ type: 'weaponDrop', weapon: RIFLE_762.id }));
    expect(sim.human.inventory.slots.primary).toBeNull();
    run(sim, 1.2);
    // Anda até a arma (ela caiu à frente)
    const g = sim.ground.find((x) => x.def.id === RIFLE_762.id)!;
    sim.player.teleport({ x: g.position.x, y: 0.05, z: g.position.z }, 0);
    const pick = run(sim, 0.2);
    expect(pick).toContainEqual(expect.objectContaining({ type: 'weaponPickup', weapon: RIFLE_762.id }));
    expect(sim.human.inventory.slots.primary?.state.def.id).toBe(RIFLE_762.id);

    // Escopeta no chão ao lado: segurar a ação troca o fuzil por ela
    // (depois da preparação: nela ninguém se mexe nem usa a ação)
    run(sim, ROUND.freezeSeconds);
    const s = sim.player.state.feet;
    sim.ground.push({ id: 999, def: SHOTGUN, mag: 7, reserve: 28, position: { ...s, x: s.x + 0.5 }, yaw: 0, droppedBy: null, noRegrabUntil: 0 });
    const swap = run(sim, 0.1, { use: true });
    expect(swap).toContainEqual(expect.objectContaining({ type: 'weaponPickup', weapon: SHOTGUN.id }));
    expect(sim.human.inventory.slots.primary?.state.def.id).toBe(SHOTGUN.id);
    expect(sim.ground.some((x) => x.def.id === RIFLE_762.id)).toBe(true);
  });

  it('a munição da arma no chão vai junto', () => {
    const sim = range();
    run(sim, 0.5, { yaw: 0, pitch: -0.8, fire: true });
    const mag = sim.weapon.state.mag;
    run(sim, 1 / SIM_HZ, { drop: true });
    expect(sim.ground[0].mag).toBe(mag);
  });

  it('armas no chão somem na rodada seguinte', () => {
    const sim = rounds();
    run(sim, 1 / SIM_HZ, { drop: true });
    expect(sim.ground.length).toBe(1);
    run(sim, ROUND.freezeSeconds + ROUND.roundSeconds + ROUND.postRoundSeconds + 0.3);
    expect(sim.ground.length).toBe(0);
  });
});

describe('kit de desarme', () => {
  it(`com o kit, desarma em ${ROUND.defuseKitSeconds} s`, () => {
    const sim = rounds({ side: 'defense' });
    sim.human.money = 1000;
    expect(sim.buy(sim.human, 'kit')).toBe('ok');
    run(sim, ROUND.freezeSeconds + 0.05);
    const site = galpao.bombsites!.find((b) => b.id === 'A')!;
    const spot = { x: site.plantSpot![0], y: 0.05, z: site.plantSpot![1] };
    sim.rounds!.debugPlant('A', spot);
    sim.player.teleport(spot, 0);
    run(sim, 0.3);
    const ev = run(sim, ROUND.defuseKitSeconds + 0.1, { use: true });
    expect(ev).toContainEqual(expect.objectContaining({ type: 'bombDefused', by: 'player' }));
  });
});


describe('granadas', () => {
  /** Jogador na base do ataque, um CT parado a `dz` m à frente. */
  function setup(dz = 6) {
    const sim = new GameSim(galpao, 3, { allies: 0 });
    run(sim, ROUND.freezeSeconds + 0.1);
    const ct = sim.bots[0].combatant;
    for (const b of sim.bots.slice(1)) sim.kill(b.combatant, null);
    const me = sim.player.state.feet;
    ct.controller.teleport({ x: me.x, y: me.y, z: me.z + dz }, Math.PI);
    sim.bots[0].brain.reset(Math.PI);
    return { sim, ct };
  }

  it('compra respeita o limite de cada tipo (luz: 2)', () => {
    const sim = rounds();
    sim.human.money = 5000;
    expect(sim.buy(sim.human, HE_GRENADE.id)).toBe('ok');
    expect(sim.buy(sim.human, HE_GRENADE.id)).toBe('owned');
    expect(sim.buy(sim.human, FLASHBANG.id)).toBe('ok');
    expect(sim.buy(sim.human, FLASHBANG.id)).toBe('ok');
    expect(sim.buy(sim.human, FLASHBANG.id)).toBe('owned');
    expect(sim.human.inventory.grenadeCount).toBe(3);
  });

  it('arremesso gasta a granada e a explosiva fere quem está perto', () => {
    const { sim, ct } = setup(5);
    sim.human.inventory.addGrenade(HE_GRENADE);
    run(sim, 1 / SIM_HZ, { switchTo: 'grenade' });
    run(sim, 0.7);
    const f = ct.controller.state.feet;
    const ev = run(sim, 1 / SIM_HZ, { ...aimAt(sim, f.x, 0.2, f.z), fire: true });
    expect(ev).toContainEqual(expect.objectContaining({ type: 'grenadeThrow', grenade: 'he' }));
    expect(sim.human.inventory.grenadeCount).toBe(0);
    const after = run(sim, 2.5);
    expect(after).toContainEqual(expect.objectContaining({ type: 'grenadeDetonate', grenade: 'he' }));
    expect(after).toContainEqual(expect.objectContaining({ type: 'hit', victim: ct.id, weapon: HE_GRENADE.id }));
    expect(ct.health).toBeLessThan(100);
  });

  it('granada de luz cega quem olha para ela', () => {
    const { sim, ct } = setup(8);
    sim.human.health = sim.human.maxHealth = 10000; // o CT atira; o teste é a granada
    sim.human.inventory.addGrenade(FLASHBANG);
    run(sim, 1 / SIM_HZ, { switchTo: 'grenade' });
    run(sim, 0.7);
    const f = ct.controller.state.feet;
    run(sim, 1 / SIM_HZ, { ...aimAt(sim, f.x, 0, f.z - 5), fire: true });
    // O jogador vira de costas para não se cegar
    const ev = run(sim, 2, { yaw: Math.PI, pitch: 0 });
    expect(ev).toContainEqual(expect.objectContaining({ type: 'flashed', id: ct.id }));
    expect(ct.blindUntil).toBeGreaterThan(sim.time);
    expect(sim.human.blindUntil < sim.time || sim.human.blindTotal < 1.5).toBe(true);
  });

  it('fumaça tapa a visão entre dois pontos enquanto dura', () => {
    const sim = rounds();
    const p = { x: 36, y: 0.05, z: 20 };
    sim.grenades.smokes.push({ id: 1, position: p, startedAt: sim.time - 2, until: sim.time + 5 });
    expect(sim.smokeBlocks({ x: 36, y: 1.6, z: 14 }, { x: 36, y: 1.6, z: 26 })).toBe(true);
    expect(sim.smokeBlocks({ x: 30, y: 1.6, z: 14 }, { x: 30, y: 1.6, z: 26 })).toBe(false);
    run(sim, 6);
    expect(sim.smokeBlocks({ x: 36, y: 1.6, z: 14 }, { x: 36, y: 1.6, z: 26 })).toBe(false);
  });
});

describe('bots e armas no chão', () => {
  it('bot sem arma principal desvia para pegar uma por perto', () => {
    const sim = new GameSim(galpao, 3, { allies: 1 });
    run(sim, ROUND.freezeSeconds + 0.1);
    const ally = sim.bots.find((b) => b.combatant.team === sim.human.team)!.combatant;
    ally.inventory.remove('primary');
    const f = ally.controller.state.feet;
    sim.ground.push({ id: 500, def: RIFLE_762, mag: 30, reserve: 90, position: { x: f.x + 3, y: f.y, z: f.z + 3 }, yaw: 0, droppedBy: null, noRegrabUntil: 0 });
    run(sim, 4);
    expect(ally.inventory.slots.primary?.state.def.id).toBe(RIFLE_762.id);
  });
});
