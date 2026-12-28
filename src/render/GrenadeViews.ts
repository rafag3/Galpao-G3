// Granadas na tela: o projétil voando, o clarão da explosiva e da de luz, e a
// nuvem de fumaça (planos virados para a câmera com textura de nuvem gerada
// aqui, que crescem, se movem devagar e somem no fim).

import { Constants } from '@babylonjs/core/Engines/constants';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { CreatePlane } from '@babylonjs/core/Meshes/Builders/planeBuilder';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import type { Scene } from '@babylonjs/core/scene';
import { GRENADE, type FlyingGrenade, type Smoke } from '../sim/Grenades';
import type { Vec3 } from '../sim/math';
import type { GrenadeType } from '../sim/weapons';

const COLORS: Record<GrenadeType, string> = { he: '#3f5130', flash: '#9aa3ab', smoke: '#5b6470' };
const PUFFS = 14;

interface Cloud {
  id: number;
  puffs: { mesh: Mesh; offset: [number, number, number]; size: number; phase: number }[];
}

interface Burst {
  mesh: Mesh;
  mat: StandardMaterial;
  life: number;
  max: number;
  size: number;
}

export class GrenadeViews {
  private readonly balls = new Map<number, Mesh>();
  private readonly ballMats = new Map<GrenadeType, StandardMaterial>();
  private readonly clouds = new Map<number, Cloud>();
  private readonly smokeMat: StandardMaterial;
  private readonly bursts: Burst[] = [];
  private time = 0;

  constructor(private readonly scene: Scene) {
    for (const [t, c] of Object.entries(COLORS) as [GrenadeType, string][]) {
      const m = new StandardMaterial(`gren-${t}`, scene);
      m.diffuseColor = Color3.FromHexString(c);
      m.emissiveColor = Color3.FromHexString(c).scale(0.4);
      this.ballMats.set(t, m);
    }
    // Textura de nuvem: manchas sobrepostas com borda macia
    const tex = new DynamicTexture('smoke-tex', { width: 128, height: 128 }, scene, true);
    const ctx = tex.getContext() as CanvasRenderingContext2D;
    ctx.clearRect(0, 0, 128, 128);
    for (let i = 0; i < 18; i++) {
      const x = 64 + (Math.random() - 0.5) * 50;
      const y = 64 + (Math.random() - 0.5) * 50;
      const r = 22 + Math.random() * 26;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      const v = 190 + Math.floor(Math.random() * 40);
      g.addColorStop(0, `rgba(${v},${v},${v + 5},0.5)`);
      g.addColorStop(1, `rgba(${v},${v},${v},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 128, 128);
    }
    tex.hasAlpha = true;
    tex.update();
    const sm = (this.smokeMat = new StandardMaterial('smoke', scene));
    sm.diffuseTexture = tex;
    sm.opacityTexture = tex;
    sm.emissiveColor = new Color3(0.55, 0.56, 0.58);
    sm.disableLighting = true;
    sm.backFaceCulling = false;
    sm.alphaMode = Constants.ALPHA_COMBINE;
  }

  /** Clarão da explosiva (fogo) ou da de luz (branco). */
  burst(type: GrenadeType, at: Vec3): void {
    if (type === 'smoke') return;
    const mat = new StandardMaterial('gren-burst', this.scene);
    mat.emissiveColor = type === 'he' ? Color3.FromHexString('#ffb347') : new Color3(1, 1, 1);
    mat.disableLighting = true;
    const mesh = CreateSphere('gren-burst', { diameter: 1, segments: 10 }, this.scene);
    mesh.material = mat;
    mesh.isPickable = false;
    mesh.position.set(at.x, at.y + 0.2, at.z);
    const max = type === 'he' ? 0.45 : 0.18;
    this.bursts.push({ mesh, mat, life: max, max, size: type === 'he' ? GRENADE.he.radius * 0.9 : 1.2 });
  }

  update(dt: number, flying: readonly FlyingGrenade[], smokes: readonly Smoke[], now: number): void {
    this.time += dt;
    // Projéteis
    const live = new Set<number>();
    for (const g of flying) {
      live.add(g.id);
      let m = this.balls.get(g.id);
      if (!m) {
        m = CreateSphere('gren', { diameter: 0.11, segments: 6 }, this.scene);
        m.material = this.ballMats.get(g.type)!;
        m.isPickable = false;
        this.balls.set(g.id, m);
      }
      m.position.set(g.position.x, g.position.y, g.position.z);
    }
    for (const [id, m] of this.balls)
      if (!live.has(id)) {
        m.dispose();
        this.balls.delete(id);
      }

    // Fumaça
    const open = new Set<number>();
    for (const s of smokes) {
      open.add(s.id);
      let c = this.clouds.get(s.id);
      if (!c) c = this.makeCloud(s);
      const grow = Math.min(1, (now - s.startedAt) / GRENADE.smoke.bloom);
      const fade = Math.min(1, (s.until - now) / 2.5);
      for (const p of c.puffs) {
        const drift = Math.sin(this.time * 0.3 + p.phase) * 0.25;
        p.mesh.position.set(
          s.position.x + p.offset[0] * grow + drift,
          s.position.y + 0.3 + p.offset[1] * grow,
          s.position.z + p.offset[2] * grow - drift,
        );
        p.mesh.scaling.setAll(p.size * (0.4 + 0.6 * grow));
        p.mesh.visibility = Math.max(0, fade);
      }
    }
    for (const [id, c] of this.clouds)
      if (!open.has(id)) {
        for (const p of c.puffs) p.mesh.dispose();
        this.clouds.delete(id);
      }

    // Clarões
    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const b = this.bursts[i];
      b.life -= dt;
      const t = 1 - b.life / b.max;
      b.mesh.scaling.setAll(0.5 + t * b.size * 2);
      b.mat.alpha = Math.max(0, b.life / b.max);
      if (b.life <= 0) {
        b.mesh.dispose();
        b.mat.dispose();
        this.bursts.splice(i, 1);
      }
    }
  }

  private makeCloud(s: Smoke): Cloud {
    const r = GRENADE.smoke.radius;
    const puffs: Cloud['puffs'] = [];
    for (let i = 0; i < PUFFS; i++) {
      const mesh = CreatePlane('puff', { size: 1 }, this.scene);
      mesh.billboardMode = Mesh.BILLBOARDMODE_ALL;
      mesh.material = this.smokeMat;
      mesh.isPickable = false;
      const a = (i / PUFFS) * Math.PI * 2 * 2.3;
      const rr = r * (0.15 + 0.6 * ((i * 37) % 10) / 10);
      puffs.push({
        mesh,
        offset: [Math.cos(a) * rr, ((i * 13) % 7) / 7 * 2.4, Math.sin(a) * rr],
        size: r * (1.1 + ((i * 7) % 5) * 0.12),
        phase: i,
      });
    }
    const c = { id: s.id, puffs };
    this.clouds.set(s.id, c);
    return c;
  }
}
