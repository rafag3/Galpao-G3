// Armas caídas no chão: silhueta simples de cada tipo, deitada, com um leve
// brilho para dar para ver no celular. Um modelo por tipo, instâncias por arma
// (geometria compartilhada; no máximo 16 armas no chão).

import { Color3 } from '@babylonjs/core/Maths/math.color';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import type { Scene } from '@babylonjs/core/scene';
import type { GroundWeapon } from '../sim/GameSim';
import type { WeaponKind } from '../sim/weapons';

/** Caixas [largura, altura, comprimento, x, y, z] no espaço da arma deitada (cano para +Z). */
const SHAPES: Record<WeaponKind, [number, number, number, number, number, number][]> = {
  rifle: [
    [0.055, 0.06, 0.62, 0, 0, 0.05],
    [0.04, 0.05, 0.22, 0, -0.005, -0.37],
    [0.03, 0.03, 0.1, 0, 0, 0.41],
    [0.03, 0.04, 0.12, 0, 0, 0.08], // carregador (deitado)
  ],
  smg: [
    [0.05, 0.06, 0.34, 0, 0, 0.02],
    [0.02, 0.03, 0.2, 0, 0, -0.25],
    [0.03, 0.04, 0.12, 0.06, 0, 0.06],
  ],
  shotgun: [
    [0.05, 0.06, 0.7, 0, 0, 0.12],
    [0.045, 0.06, 0.24, 0, -0.005, -0.33],
  ],
  sniper: [
    [0.05, 0.06, 0.95, 0, 0, 0.12],
    [0.045, 0.06, 0.26, 0, -0.005, -0.45],
    [0.045, 0.045, 0.3, 0, 0.05, 0.0], // luneta
  ],
  pistol: [
    [0.03, 0.035, 0.2, 0, 0, 0.02],
    [0.03, 0.03, 0.1, 0, 0, -0.1],
  ],
  knife: [[0.02, 0.01, 0.3, 0, 0, 0]],
  grenade: [[0.07, 0.07, 0.1, 0, 0, 0]],
};

export class GroundWeaponViews {
  private readonly templates = new Map<WeaponKind, Mesh>();
  private readonly views = new Map<number, Mesh>();

  constructor(scene: Scene) {
    const mat = new StandardMaterial('ground-weapon', scene);
    mat.diffuseColor = Color3.FromHexString('#2c2f34');
    mat.specularColor = new Color3(0.45, 0.45, 0.45);
    mat.specularPower = 40;
    // Brilho fraco: no chão escuro do galpão a arma some sem isso
    mat.emissiveColor = new Color3(0.34, 0.32, 0.26);
    for (const [kind, parts] of Object.entries(SHAPES) as [WeaponKind, (typeof SHAPES)['rifle']][]) {
      const boxes = parts.map(([w, h, d, x, y, z]) => {
        const b = CreateBox('gw', { width: w, height: h, depth: d }, scene);
        b.position.set(x, y, z);
        return b;
      });
      const m = Mesh.MergeMeshes(boxes, true)!;
      m.name = `ground-${kind}`;
      m.material = mat;
      m.isPickable = false;
      m.setEnabled(false);
      this.templates.set(kind, m);
    }
  }

  update(list: readonly GroundWeapon[]): void {
    const alive = new Set<number>();
    for (const g of list) {
      alive.add(g.id);
      let v = this.views.get(g.id);
      if (!v) {
        const t = this.templates.get(g.def.kind)!;
        // Clone com a geometria do modelo (no máximo 16 no chão)
        v = t.clone(`gw-${g.id}`, null, true, false)!;
        v.setEnabled(true);
        v.isPickable = false;
        // Deitada de lado no chão
        v.rotation.set(0, g.yaw, Math.PI / 2);
        v.scaling.setAll(1.25); // um pouco maior que o real: no celular a arma no chão vira poucos pixels
        v.position.set(g.position.x, g.position.y + 0.03, g.position.z);
        this.views.set(g.id, v);
      }
    }
    for (const [id, v] of this.views) {
      if (alive.has(id)) continue;
      v.dispose();
      this.views.delete(id);
    }
  }
}
