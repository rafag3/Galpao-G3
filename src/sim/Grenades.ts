// Granadas: arremesso com quique (raycast contra o cenário), pavio e efeito.
//   explosiva → dano em área, só com linha livre até a vítima (o colete segura metade)
//   luz       → cega quem a vê, mais forte de frente e de perto
//   fumaça    → nuvem que bloqueia a visão (bots, radar e marcas) por um tempo
// Sem render nem DOM: o render lê `flying` e `smokes`.

import type { Combatant } from './Combatant';
import type { EntityId, EventQueue } from './events';
import type { Vec3 } from './math';
import { type PhysicsWorld, RAPIER } from './PhysicsWorld';
import type { GrenadeType, WeaponDef } from './weapons';

export const GRENADE = {
  /** Velocidade do arremesso (m/s) e um pouco de subida extra. */
  throwSpeed: 15,
  upBoost: 2.5,
  gravity: 18,
  /** Quanto da velocidade sobra a cada quique. */
  bounce: 0.42,
  radius: 0.06,
  he: { fuse: 1.6, radius: 7, maxDamage: 98 },
  flash: { fuse: 1.4, range: 30, maxSeconds: 4.2 },
  smoke: { fuse: 1.8, radius: 3.6, seconds: 15, bloom: 1.2 },
};

export interface FlyingGrenade {
  id: number;
  owner: EntityId;
  type: GrenadeType;
  def: WeaponDef;
  position: Vec3;
  velocity: Vec3;
  fuseLeft: number;
  resting: boolean;
}

export interface Smoke {
  id: number;
  position: Vec3;
  startedAt: number;
  until: number;
}

export interface GrenadeHost {
  combatants(): Combatant[];
  /** Dano de granada (o host aplica colete e morte). */
  damage(attacker: EntityId, victim: Combatant, amount: number, def: WeaponDef): void;
  /** Livre entre dois pontos (só o cenário bloqueia). */
  clear(a: Vec3, b: Vec3): boolean;
}

const len = (v: Vec3) => Math.hypot(v.x, v.y, v.z);

export class Grenades {
  readonly flying: FlyingGrenade[] = [];
  readonly smokes: Smoke[] = [];
  private nextId = 1;

  constructor(
    private readonly physics: PhysicsWorld,
    private readonly events: EventQueue,
  ) {}

  spawn(owner: EntityId, def: WeaponDef, eye: Vec3, dir: Vec3): void {
    const type = def.grenade!;
    const v = { x: dir.x * GRENADE.throwSpeed, y: dir.y * GRENADE.throwSpeed + GRENADE.upBoost, z: dir.z * GRENADE.throwSpeed };
    this.flying.push({
      id: this.nextId++,
      owner,
      type,
      def,
      position: { x: eye.x + dir.x * 0.4, y: eye.y - 0.1 + dir.y * 0.4, z: eye.z + dir.z * 0.4 },
      velocity: v,
      fuseLeft: GRENADE[type].fuse,
      resting: false,
    });
    this.events.push({ type: 'grenadeThrow', by: owner, grenade: type });
  }

  /** Nova rodada: nada voando nem fumaça no ar. */
  clear(): void {
    this.flying.length = 0;
    this.smokes.length = 0;
  }

  step(dt: number, time: number, host: GrenadeHost): void {
    for (let i = this.smokes.length - 1; i >= 0; i--) if (time >= this.smokes[i].until) this.smokes.splice(i, 1);
    for (let i = this.flying.length - 1; i >= 0; i--) {
      const g = this.flying[i];
      if (!g.resting) this.move(g, dt);
      g.fuseLeft -= dt;
      // A fumaça só abre parada (no chão ou encostada)
      const ready = g.fuseLeft <= 0 && (g.type !== 'smoke' || g.resting || g.fuseLeft < -2);
      if (!ready) continue;
      this.flying.splice(i, 1);
      this.detonate(g, time, host);
    }
  }

  private move(g: FlyingGrenade, dt: number): void {
    const v = g.velocity;
    v.y -= GRENADE.gravity * dt;
    let remaining = dt;
    for (let k = 0; k < 3 && remaining > 0; k++) {
      const speed = len(v);
      if (speed < 1e-3) break;
      const dir = { x: v.x / speed, y: v.y / speed, z: v.z / speed };
      const dist = speed * remaining;
      // Pessoas não param granada (o raio ignora colliders de combatentes)
      const hit = this.physics.world.castRayAndGetNormal(
        new RAPIER.Ray(g.position, dir),
        dist + GRENADE.radius,
        true,
        undefined,
        undefined,
        undefined,
        undefined,
        (c) => this.physics.kinds.has(c.handle),
      );
      if (!hit) {
        g.position.x += dir.x * dist;
        g.position.y += dir.y * dist;
        g.position.z += dir.z * dist;
        break;
      }
      const t = Math.max(0, hit.timeOfImpact - GRENADE.radius);
      g.position.x += dir.x * t;
      g.position.y += dir.y * t;
      g.position.z += dir.z * t;
      remaining -= t / speed;
      // Reflete na superfície e perde energia
      const n = hit.normal;
      const dot = v.x * n.x + v.y * n.y + v.z * n.z;
      v.x = (v.x - 2 * dot * n.x) * GRENADE.bounce;
      v.y = (v.y - 2 * dot * n.y) * GRENADE.bounce;
      v.z = (v.z - 2 * dot * n.z) * GRENADE.bounce;
      if (Math.abs(dot) > 2) this.events.push({ type: 'grenadeBounce', position: { ...g.position } });
      if (n.y > 0.7 && len(v) < 1.2) {
        g.resting = true;
        v.x = v.y = v.z = 0;
        break;
      }
    }
  }

  private detonate(g: FlyingGrenade, time: number, host: GrenadeHost): void {
    const at = { ...g.position };
    this.events.push({ type: 'grenadeDetonate', grenade: g.type, position: at, by: g.owner });
    if (g.type === 'smoke') {
      this.smokes.push({ id: g.id, position: at, startedAt: time, until: time + GRENADE.smoke.seconds });
      return;
    }
    for (const c of host.combatants()) {
      if (!c.alive) continue;
      if (g.type === 'he') {
        const chest = { x: c.controller.state.feet.x, y: c.controller.chestY(), z: c.controller.state.feet.z };
        const d = Math.hypot(chest.x - at.x, chest.y - at.y, chest.z - at.z);
        if (d > GRENADE.he.radius || !host.clear({ ...at, y: at.y + 0.2 }, chest)) continue;
        const dmg = GRENADE.he.maxDamage * (1 - d / GRENADE.he.radius) ** 1.3;
        if (dmg >= 1) host.damage(g.owner, c, dmg, g.def);
      } else {
        const eye = c.controller.eyePosition();
        const d = Math.hypot(eye.x - at.x, eye.y - at.y, eye.z - at.z);
        if (d > GRENADE.flash.range || !host.clear({ ...at, y: at.y + 0.15 }, eye)) continue;
        // De frente cega muito; de costas, quase nada
        const s = c.controller.state;
        const look = { x: Math.sin(s.yaw) * Math.cos(s.pitch), y: -Math.sin(s.pitch), z: Math.cos(s.yaw) * Math.cos(s.pitch) };
        const facing = ((at.x - eye.x) * look.x + (at.y - eye.y) * look.y + (at.z - eye.z) * look.z) / (d || 1);
        const angle = facing > 0.3 ? 1 : facing > -0.3 ? 0.45 : 0.12;
        const amount = angle * (1 - d / GRENADE.flash.range) ** 0.7;
        const seconds = GRENADE.flash.maxSeconds * amount;
        if (seconds < 0.25) continue;
        c.blindUntil = Math.max(c.blindUntil, time + seconds);
        c.blindTotal = Math.max(seconds, c.blindUntil - time);
        this.events.push({ type: 'flashed', id: c.id, seconds, by: g.owner });
      }
    }
  }

  /** Segmento a-b passa por alguma fumaça aberta (visão bloqueada). */
  blocksSight(a: Vec3, b: Vec3, time: number): boolean {
    for (const s of this.smokes) {
      const grow = Math.min(1, (time - s.startedAt) / GRENADE.smoke.bloom);
      const r = GRENADE.smoke.radius * grow;
      if (r < 0.5) continue;
      // Centro da nuvem um pouco acima do chão
      const c = { x: s.position.x, y: s.position.y + 1.2, z: s.position.z };
      const ab = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
      const L2 = ab.x * ab.x + ab.y * ab.y + ab.z * ab.z || 1;
      const t = Math.max(0, Math.min(1, ((c.x - a.x) * ab.x + (c.y - a.y) * ab.y + (c.z - a.z) * ab.z) / L2));
      const p = { x: a.x + ab.x * t - c.x, y: (a.y + ab.y * t - c.y) * 1.6, z: a.z + ab.z * t - c.z };
      if (len(p) < r) return true;
    }
    return false;
  }
}
