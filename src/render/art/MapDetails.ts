// Acabamento do mapa feito por código, só visual (não colide):
//  - sombra de contato: faixa escura no pé de cada parede/objeto e no chão
//    em volta, o "ambient occlusion" que dá peso aos blocos;
//  - manchas de óleo e sujeira no chão, em posições fixas (mesma semente).
// Tudo vira duas malhas (duas draw calls), com textura de degradê/mancha
// gerada em canvas.

import { Color3 } from '@babylonjs/core/Maths/math.color';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import type { Scene } from '@babylonjs/core/scene';
import type { Block, LevelData } from '../../level/LevelData';
import { Rng } from '../../sim/rng';

/** Altura da faixa escura na parede e largura no chão (m). */
const WALL_AO = 0.9;
const FLOOR_AO = 0.75;
const LIFT = 0.006;

type Quad = [number, number, number][];

class Builder {
  readonly pos: number[] = [];
  readonly uv: number[] = [];
  readonly idx: number[] = [];
  /** Quad com UV (0,0)-(1,1); v = 0 no lado escuro. */
  quad(q: Quad, uvs: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]]): void {
    const b = this.pos.length / 3;
    for (let i = 0; i < 4; i++) {
      this.pos.push(...q[i]);
      this.uv.push(...uvs[i]);
    }
    // Duas faces (o lado de fora depende da orientação de cada face do bloco)
    this.idx.push(b, b + 1, b + 2, b, b + 2, b + 3, b, b + 2, b + 1, b, b + 3, b + 2);
  }
  build(name: string, scene: Scene): Mesh | null {
    if (!this.idx.length) return null;
    const m = new Mesh(name, scene);
    const vd = new VertexData();
    vd.positions = this.pos;
    vd.indices = this.idx;
    vd.uvs = this.uv;
    vd.applyToMesh(m);
    m.isPickable = false;
    m.freezeWorldMatrix();
    return m;
  }
}

function shadeMaterial(scene: Scene, name: string, tex: DynamicTexture, alpha: number): StandardMaterial {
  const m = new StandardMaterial(name, scene);
  m.diffuseColor = Color3.Black();
  m.specularColor = Color3.Black();
  m.emissiveColor = Color3.Black();
  m.disableLighting = true;
  m.opacityTexture = tex;
  m.alpha = alpha;
  m.backFaceCulling = false;
  m.zOffset = -1;
  m.disableDepthWrite = true;
  return m;
}

/** Degradê: opaco em v = 0, some até v = 1 (curva suave). */
function gradientTexture(scene: Scene): DynamicTexture {
  const t = new DynamicTexture('ao-grad', { width: 4, height: 64 }, scene, false);
  const ctx = t.getContext() as CanvasRenderingContext2D;
  const img = ctx.createImageData(4, 64);
  for (let y = 0; y < 64; y++) {
    const v = y / 63;
    const a = Math.round(255 * Math.pow(1 - v, 2.2));
    for (let x = 0; x < 4; x++) img.data.set([a, a, a, a], (y * 4 + x) * 4);
  }
  ctx.putImageData(img, 0, 0);
  t.update(false);
  t.hasAlpha = true;
  t.getAlphaFromRGB = true;
  t.wrapU = t.wrapV = Texture.CLAMP_ADDRESSMODE;
  return t;
}

/** Atlas 2x2 de manchas (óleo, poeira) com bordas irregulares. */
function stainTexture(scene: Scene): DynamicTexture {
  const S = 256;
  const t = new DynamicTexture('stains', { width: S, height: S }, scene, true);
  const ctx = t.getContext() as CanvasRenderingContext2D;
  ctx.clearRect(0, 0, S, S);
  const rng = new Rng(77);
  for (let cell = 0; cell < 4; cell++) {
    const cx = (cell % 2) * (S / 2) + S / 4;
    const cy = Math.floor(cell / 2) * (S / 2) + S / 4;
    const blobs = 9 + Math.floor(rng.next() * 6);
    for (let i = 0; i < blobs; i++) {
      const r = (S / 4) * (0.25 + rng.next() * 0.45);
      const ox = (rng.next() - 0.5) * S * 0.22;
      const oy = (rng.next() - 0.5) * S * 0.22;
      const g = ctx.createRadialGradient(cx + ox, cy + oy, 0, cx + ox, cy + oy, r);
      const a = cell === 0 ? 0.26 : 0.14;
      g.addColorStop(0, `rgba(255,255,255,${a})`);
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(cx + ox, cy + oy, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  t.update(true);
  t.hasAlpha = true;
  t.getAlphaFromRGB = false;
  return t;
}

/** Cantos do retângulo da base do bloco, girado pelo yaw (sentido anti-horário visto de cima). */
function footprint(b: Block): [number, number][] {
  const [x, , z] = b.position;
  const [w, , d] = b.size;
  const yaw = b.rotation?.[1] ?? 0;
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const local: [number, number][] = [
    [-w / 2, -d / 2],
    [w / 2, -d / 2],
    [w / 2, d / 2],
    [-w / 2, d / 2],
  ];
  // Mesma convenção do Babylon para rotação em Y
  return local.map(([lx, lz]) => [x + lx * c + lz * s, z - lx * s + lz * c]);
}

export function buildMapDetails(scene: Scene, level: LevelData): Mesh[] {
  const floor = level.blocks.find((b) => b.kind === 'floor');
  const groundY = floor ? floor.position[1] + floor.size[1] / 2 : 0;
  const ao = new Builder();
  const casts = level.blocks.filter(
    (b) =>
      b.kind !== 'floor' &&
      b.kind !== 'siteMarking' &&
      b.kind !== 'roof' &&
      b.kind !== 'ceiling' &&
      b.collide !== false &&
      !(b.rotation && (b.rotation[0] || b.rotation[2])) &&
      Math.abs(b.position[1] - b.size[1] / 2 - groundY) < 0.08,
  );
  for (const b of casts) {
    const pts = footprint(b);
    const cx = b.position[0];
    const cz = b.position[2];
    const wallH = Math.min(WALL_AO, b.size[1]);
    const floorW = Math.min(FLOOR_AO, 0.35 + b.size[1] * 0.12);
    for (let i = 0; i < 4; i++) {
      const [ax, az] = pts[i];
      const [bx, bz] = pts[(i + 1) % 4];
      // Normal da face para fora do bloco
      let nx = bz - az;
      let nz = -(bx - ax);
      const len = Math.hypot(nx, nz) || 1;
      nx /= len;
      nz /= len;
      if (nx * ((ax + bx) / 2 - cx) + nz * ((az + bz) / 2 - cz) < 0) {
        nx = -nx;
        nz = -nz;
      }
      const o = LIFT;
      // Faixa na parede: do chão até wallH
      ao.quad([
        [ax + nx * o, groundY, az + nz * o],
        [bx + nx * o, groundY, bz + nz * o],
        [bx + nx * o, groundY + wallH, bz + nz * o],
        [ax + nx * o, groundY + wallH, az + nz * o],
      ]);
      // Faixa no chão: do pé da parede para fora
      ao.quad([
        [ax, groundY + o, az],
        [bx, groundY + o, bz],
        [bx + nx * floorW, groundY + o, bz + nz * floorW],
        [ax + nx * floorW, groundY + o, az + nz * floorW],
      ]);
    }
  }
  const out: Mesh[] = [];
  const aoMesh = ao.build('map-ao', scene);
  if (aoMesh) {
    aoMesh.material = shadeMaterial(scene, 'map-ao-mat', gradientTexture(scene), 0.5);
    aoMesh.alphaIndex = 1;
    out.push(aoMesh);
  }

  // Manchas no chão, longe das paredes (evita atravessar bloco)
  if (floor) {
    const st = new Builder();
    const rng = new Rng(2027);
    const [fw, , fd] = floor.size;
    const inside = (x: number, z: number, r: number) =>
      !casts.some((b) => {
        const [bx, , bz] = b.position;
        const ext = Math.max(b.size[0], b.size[2]) / 2 + r;
        return Math.abs(x - bx) < ext && Math.abs(z - bz) < ext;
      });
    let placed = 0;
    for (let tries = 0; tries < 400 && placed < 46; tries++) {
      const x = floor.position[0] + (rng.next() - 0.5) * fw * 0.92;
      const z = floor.position[2] + (rng.next() - 0.5) * fd * 0.92;
      const r = 0.6 + rng.next() * 1.6;
      if (!inside(x, z, r)) continue;
      const cell = Math.floor(rng.next() * 4);
      const u0 = (cell % 2) * 0.5;
      const v0 = 0.5 - Math.floor(cell / 2) * 0.5;
      const a = rng.next() * Math.PI;
      const c = Math.cos(a) * r;
      const s = Math.sin(a) * r;
      const y = groundY + 0.004 + placed * 0.00002;
      st.quad(
        [
          [x - c + s, y, z - s - c],
          [x + c + s, y, z + s - c],
          [x + c - s, y, z + s + c],
          [x - c - s, y, z - s + c],
        ],
        [
          [u0, v0],
          [u0 + 0.5, v0],
          [u0 + 0.5, v0 + 0.5],
          [u0, v0 + 0.5],
        ],
      );
      placed++;
    }
    const stains = st.build('map-stains', scene);
    if (stains) {
      const m = shadeMaterial(scene, 'map-stains-mat', stainTexture(scene), 1);
      m.diffuseColor = new Color3(0.05, 0.045, 0.04);
      m.emissiveColor = new Color3(0.03, 0.027, 0.022);
      stains.material = m;
      stains.alphaIndex = 0;
      out.push(stains);
    }
  }
  return out;
}
