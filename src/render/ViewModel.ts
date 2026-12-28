// Arma em primeira pessoa: fuzil original montado em partes arredondadas, mãos
// com dedos e mangas
// do uniforme, recarga animada por etapas, cápsulas ejetadas e clarão.
//
// Fica no grupo de render 1 (desenhado por cima do cenário): não atravessa
// paredes ao encostar. As peças estáticas são fundidas por material:
// ~8 draw calls para arma + mãos.

import type { FreeCamera } from '@babylonjs/core/Cameras/freeCamera';
import { Constants } from '@babylonjs/core/Engines/constants';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder';
import { CreatePlane } from '@babylonjs/core/Meshes/Builders/planeBuilder';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import { PointLight } from '@babylonjs/core/Lights/pointLight';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import type { Scene } from '@babylonjs/core/scene';
import type { Team } from '../sim/Combatant';
import type { WeaponState } from '../sim/WeaponController';
import type { TexturePair } from './art/ProceduralTextures';
import { loadModel } from './art/Models';
import { roundedBox } from './art/Shapes';
import * as W from './art/WeaponTextures';

/** Camada exclusiva da arma: desenhada só pela câmera da arma. */
export const VIEWMODEL_LAYER = 0x10000000;

/** Posição da arma em relação à câmera (direita, abaixo, à frente). */
const BASE = new Vector3(0.16, -0.12, 0.24);
/** Leve giro para dentro e para cima: o cano aponta para perto da mira. */
const BASE_YAW = -0.09;
const BASE_PITCH = 0.01;
const MAG_POS = new Vector3(0, -0.085, 0.075);
const LEFT_HAND_POS = new Vector3(-0.005, -0.045, 0.3);
/**
 * Onde fica a origem dos modelos .glb (ponto da empunhadura, convenção do
 * Tiny Strike) no espaço da arma: o cano fica ~2 cm abaixo da linha de base
 * e a empunhadura onde a mão direita já está.
 */
const GLB_ORIGIN = new Vector3(0, -0.043, -0.09);
/** Mão esquerda sob o guarda-mão dos modelos .glb (guarda-mão 15 cm acima da empunhadura). */
const GLB_LEFT_HAND = new Vector3(-0.002, 0.085, 0.27);
/**
 * Posição da arma .glb em relação à câmera: mais baixa e mais longe que o
 * fuzil de código, porque o modelo tem o cano bem acima da empunhadura.
 */
const GLB_BASE = new Vector3(0.15, -0.235, 0.5);
const MUZZLE_Z = 0.66;

const smooth = (a: number, b: number, t: number) => {
  const x = Math.min(1, Math.max(0, (t - a) / (b - a)));
  return x * x * (3 - 2 * x);
};

/** Um modelo de arma em primeira pessoa e onde ficam suas peças. */
interface GunModel {
  node: TransformNode;
  /** Ponta do cano no espaço da arma (clarão). */
  muzzle: Vector3;
  /** Posição de descanso em relação à câmera. */
  base: Vector3;
  /** Mão esquerda; null = só a direita (faca). */
  left: Vector3 | null;
  /** Carregador animado na recarga (null: o do modelo não se separa). */
  mag: Mesh | null;
  magPos: Vector3;
  /** Janela de ejeção (null: sem cápsula, como a escopeta de bomba e a faca). */
  shell: Vector3 | null;
  flashScale: number;
}

interface Shell {
  mesh: Mesh;
  vel: Vector3;
  life: number;
}

type Part = [w: number, h: number, d: number, x: number, y: number, z: number, rx?: number, ry?: number, rz?: number];

export class ViewModel {
  private readonly root: TransformNode;
  private readonly gun: TransformNode;
  private readonly mag: Mesh;
  /** Modelos por id de arma (ver `weapons.ts`). */
  private readonly guns = new Map<string, GunModel>();
  private current!: GunModel;
  private weaponId = '';
  /** Posição de descanso da mão esquerda (muda com o modelo da arma). */
  private leftBase = LEFT_HAND_POS.clone();
  /** Posição de descanso da arma em relação à câmera. */
  private base = BASE.clone();
  /** De onde saem as cápsulas (janela de ejeção, à direita da culatra). */
  private shellOrigin: Vector3 | null = new Vector3(0.035, 0.02, 0.06);
  /** Golpe de faca em andamento (1 → 0) e se é o forte. */
  private swing = 0;
  private swingHeavy = false;
  private swingSide = 1;
  private mats!: Record<'polymer' | 'metal' | 'rail' | 'wood' | 'steel' | 'tan' | 'olive' | 'edge', StandardMaterial>;
  private readonly leftHand: TransformNode;
  private readonly flash: Mesh;
  /** Luz do disparo: acende só a arma e as mãos (luz restrita, barata). */
  private readonly flashLight: PointLight;
  private readonly shells: Shell[] = [];
  private nextShell = 0;
  private kick = 0;
  private flashTimer = 0;
  private sleeve!: StandardMaterial;
  private team: Team;
  private bobPhase = 0;
  private time = 0;

  constructor(private readonly scene: Scene, camera: FreeCamera, team: Team = 'attack') {
    this.root = new TransformNode('vm-root', scene);
    this.root.parent = camera;
    this.root.position.copyFrom(this.base);
    this.gun = new TransformNode('vm-gun', scene);
    this.gun.parent = this.root;

    const polymer = this.material('vm-polymer', W.polymer(), 0.08);
    const metal = this.material('vm-metal', W.parkerized(), 0.35);
    const rail = this.material('vm-rail', W.rail(), 0.3);
    const glove = this.material('vm-glove', W.glove(), 0.05);
    const sleeve = this.material('vm-sleeve', team === 'attack' ? W.sleeveAttack() : W.sleeveDefense(), 0.03);
    this.sleeve = sleeve;
    this.team = team;
    this.mats = {
      polymer,
      metal,
      rail,
      wood: this.material('vm-wood', W.wood(), 0.25),
      steel: this.material('vm-steel', W.steel(), 0.7),
      tan: this.material('vm-tan', W.polymerTan(), 0.08),
      olive: this.material('vm-olive', W.polymerTan(), 0.1),
      edge: this.material('vm-edge', W.steel(), 1),
    };
    // Verde-oliva: a mesma textura de polímero tingida (coronha do fuzil de precisão)
    this.mats.olive.diffuseColor = new Color3(0.62, 0.78, 0.5);
    // Fio da lâmina: aço polido mais claro, com brilho forte
    this.mats.edge.specularPower = 120;
    this.mats.edge.emissiveColor = new Color3(0.18, 0.19, 0.2);
    this.mats.edge.backFaceCulling = false; // a faixa do fio é aberta

    // ---- Fuzil (eixo +Z = cano). Medidas em metros. Peças com quinas
    // arredondadas: o reflexo corre pelas bordas como em peça moldada/usinada.
    // Fuzil feito por código: reserva caso o modelo .glb não carregue
    const proc = new TransformNode('vm-proc', scene);
    proc.parent = this.gun;
    this.group(proc, polymer, [
      [0.054, 0.064, 0.25, 0, -0.012, 0.31], // guarda-mão
      [0.042, 0.064, 0.15, 0, -0.016, -0.25], // coronha
      [0.048, 0.092, 0.032, 0, -0.022, -0.335], // soleira
      [0.03, 0.03, 0.08, 0, -0.045, -0.15, 0.25], // ligação coronha
    ]);
    // Empunhadura inclinada, num quadro próprio (a mão direita se fecha nela)
    const grip = new TransformNode('vm-grip', scene);
    grip.parent = this.gun;
    grip.position.set(0, -0.085, -0.075);
    grip.rotation.x = -0.35;
    const procGrip = new TransformNode('vm-proc-grip', scene);
    procGrip.parent = proc;
    procGrip.position.copyFrom(grip.position);
    procGrip.rotation.copyFrom(grip.rotation);
    this.group(procGrip, polymer, [
      [0.038, 0.1, 0.048, 0, 0, 0], // empunhadura
      [0.042, 0.012, 0.054, 0, -0.051, 0.002], // base
    ]);
    this.group(proc, metal, [
      [0.056, 0.064, 0.24, 0, 0, 0.02], // caixa da culatra
      [0.05, 0.03, 0.1, 0, -0.045, 0.06], // poço do carregador
      [0.012, 0.012, 0.03, 0.03, 0.02, -0.05], // alavanca de manejo
      [0.006, 0.03, 0.05, 0, -0.06, -0.02], // guarda-mato
      [0.02, 0.016, 0.034, 0, 0.044, 0.045], // base da mira
      [0.005, 0.026, 0.07, -0.03, 0.008, 0.05], // tampa da janela de ejeção (lado visível)
      [0.005, 0.014, 0.018, -0.03, -0.022, -0.04], // seletor de tiro
      [0.008, 0.026, 0.01, 0, 0.032, 0.44], // massa de mira
    ]);
    // Encaixes M-LOK nas laterais do guarda-mão
    const slots: Part[] = [];
    for (const z of [0.23, 0.29, 0.35]) for (const x of [-0.028, 0.028]) slots.push([0.004, 0.012, 0.035, x, -0.014, z]);
    // Trilho superior com os dentes (picatinny)
    const rails: Part[] = [[0.026, 0.01, 0.42, 0, 0.036, 0.18], ...slots];
    for (let z = -0.02; z <= 0.39; z += 0.021) rails.push([0.029, 0.004, 0.008, 0, 0.042, z]);
    this.group(proc, rail, rails);
    this.cylinders(proc, metal, [
      [0.017, 0.2, 0, 0, 0.53], // cano
      [0.028, 0.055, 0, 0, MUZZLE_Z - 0.03], // quebra-chamas
      [0.026, 0.03, 0, 0, 0.43], // bloco de gases
      [0.03, 0.12, 0, -0.008, -0.17], // tubo da coronha
      [0.036, 0.052, 0, 0.062, 0.046], // tubo da mira de ponto vermelho
    ]);

    // Lente da mira: vidro escuro com ponto vermelho
    const lens = CreatePlane('vm-lens', { size: 0.03 }, scene);
    lens.position.set(0, 0.062, 0.0195);
    lens.rotation.y = Math.PI;
    lens.material = this.lensMaterial();
    this.attach(lens, proc);

    // Carregador curvo em três gomos (animado na recarga como peça única)
    const segs = [0, 1, 2].map((i) => {
      const b = roundedBox('mg', { width: 0.03, height: 0.05, depth: 0.064, radius: 0.007, uvScale: 8 }, scene);
      b.position.set(0, 0.04 - i * 0.045, i * i * 0.006 + i * 0.004);
      b.rotation.x = -i * 0.13;
      return b;
    });
    const plate = roundedBox('mp', { width: 0.034, height: 0.012, depth: 0.07, radius: 0.004, uvScale: 8 }, scene);
    plate.position.set(0, -0.066, 0.03);
    plate.rotation.x = -0.32;
    this.mag = Mesh.MergeMeshes([...segs, plate], true)!;
    this.mag.name = 'vm-mag';
    this.mag.material = metal;
    this.attach(this.mag, proc);

    // ---- Mão direita fechada na empunhadura + antebraço (move com a arma)
    this.group(grip, glove, [
      [0.024, 0.088, 0.078, 0.031, 0.004, -0.004], // dorso da mão (lado de fora)
      [0.07, 0.019, 0.024, 0.006, 0.016, 0.036], // dedo médio
      [0.07, 0.018, 0.023, 0.006, -0.005, 0.035], // anelar
      [0.064, 0.016, 0.021, 0.008, -0.025, 0.032], // mínimo
      [0.02, 0.022, 0.06, -0.027, 0.04, 0.0, 0.2], // polegar
      [0.018, 0.018, 0.055, 0.004, 0.05, 0.05, -0.5], // indicador no gatilho
    ]);
    this.limb(this.gun, sleeve, new Vector3(0.02, -0.12, -0.11), new Vector3(0.09, -0.26, -0.42), 0.072, 0.09);
    this.limb(this.gun, glove, new Vector3(0.017, -0.115, -0.1), new Vector3(0.024, -0.13, -0.13), 0.078, 0.078); // punho da luva

    // ---- Mão esquerda segurando o guarda-mão por baixo (vai buscar o carregador)
    this.leftHand = new TransformNode('vm-left', scene);
    this.leftHand.parent = this.gun;
    this.leftHand.position.copyFrom(this.leftBase);
    const fingers: Part[] = [[0.062, 0.024, 0.095, 0, -0.012, 0]]; // palma por baixo
    for (const z of [-0.03, -0.01, 0.01, 0.03]) fingers.push([0.017, 0.05, 0.017, 0.032, 0.016, z, 0, 0, -0.15]); // dedos subindo pela lateral
    fingers.push([0.018, 0.04, 0.055, -0.032, 0.012, 0.005, 0, 0, 0.2]); // polegar do outro lado
    this.group(this.leftHand, glove, fingers);
    this.limb(this.leftHand, sleeve, new Vector3(-0.02, -0.035, -0.04), new Vector3(-0.22, -0.2, -0.3), 0.068, 0.085);

    // ---- Clarão: três planos cruzados com textura em estrela, aditivos
    this.flash = this.buildFlash();
    this.attach(this.flash, this.gun);
    this.flash.position.set(0, 0, MUZZLE_Z + 0.06);
    this.flash.setEnabled(false);
    this.flashLight = new PointLight('vm-flash-light', Vector3.Zero(), scene);
    this.flashLight.parent = this.flash;
    this.flashLight.diffuse = new Color3(1, 0.72, 0.38);
    this.flashLight.specular = new Color3(1, 0.8, 0.5);
    this.flashLight.range = 1.4;
    this.flashLight.intensity = 0; // sempre ligada com 0: ligar/desligar recompilaria os shaders

    // ---- Cápsulas (pool reaproveitado)
    const brass = new StandardMaterial('vm-brass', scene);
    brass.diffuseColor = Color3.FromHexString('#c79a3c');
    brass.specularColor = new Color3(0.6, 0.5, 0.3);
    brass.emissiveColor = new Color3(0.15, 0.1, 0.03);
    for (let i = 0; i < 6; i++) {
      const m = CreateCylinder('vm-shell', { diameter: 0.008, height: 0.028, tessellation: 6 }, scene);
      m.material = brass;
      this.attach(m, this.root);
      m.setEnabled(false);
      this.shells.push({ mesh: m, vel: Vector3.Zero(), life: 0 });
    }

    // ---- Modelos de cada arma (o fuzil de código vale para o Fuzil Leve e de reserva)
    const procModel: GunModel = {
      node: proc,
      muzzle: new Vector3(0, 0, MUZZLE_Z),
      base: BASE.clone(),
      left: LEFT_HAND_POS.clone(),
      mag: this.mag,
      magPos: MAG_POS.clone(),
      shell: new Vector3(0.035, 0.02, 0.06),
      flashScale: 1,
    };
    for (const id of ['rifleLight', 'rifle762', 'rifle556']) this.guns.set(id, procModel);
    this.guns.set('pistol', this.buildPistol(false));
    this.guns.set('heavyPistol', this.buildPistol(true));
    this.guns.set('smg', this.buildSmg());
    this.guns.set('smgCompact', this.buildSmgCompact());
    this.guns.set('rifleBullpup', this.buildBullpup());
    this.guns.set('shotgun', this.buildShotgun());
    this.guns.set('sniper', this.buildSniper());
    this.guns.set('knife', this.buildKnife());
    this.guns.set('heGrenade', this.buildGrenade('he'));
    this.guns.set('flashbang', this.buildGrenade('flash'));
    this.guns.set('smokeGrenade', this.buildGrenade('smoke'));
    this.setWeapon('rifleLight');
  }

  // ------------------------------------------------------- armas de código
  // Todas com a empunhadura no mesmo ponto (onde a mão direita fecha), para a
  // mão e o antebraço servirem a qualquer arma. Eixo +Z = cano.

  /** Nó da arma + nó no quadro da empunhadura (para a coronha da pistola, cabo da faca). */
  private gunNode(name: string): { node: TransformNode; grip: TransformNode } {
    const node = new TransformNode(`vm-${name}`, this.scene);
    node.parent = this.gun;
    node.setEnabled(false);
    const grip = new TransformNode(`vm-${name}-grip`, this.scene);
    grip.parent = node;
    grip.position.set(0, -0.085, -0.075);
    grip.rotation.x = -0.35;
    return { node, grip };
  }

  private buildPistol(heavy: boolean): GunModel {
    const { node, grip } = this.gunNode(heavy ? 'heavy' : 'pistol');
    const k = heavy ? 1.18 : 1;
    const slide = heavy ? this.mats.steel : this.mats.metal;
    const len = 0.19 * k;
    this.group(node, slide, [
      [0.03 * k, 0.034 * k, len, 0, -0.006, len / 2 - 0.08], // ferrolho
      [0.006, 0.008, 0.008, 0, 0.014 * k, len - 0.085], // massa de mira
      [0.022, 0.008, 0.01, 0, 0.014 * k, -0.07], // alça de mira
    ]);
    this.group(node, this.mats.polymer, [
      [0.028 * k, 0.02, 0.15 * k, 0, -0.033, 0.0], // armação
      [0.006, 0.026, 0.04, 0, -0.055, -0.01], // guarda-mato
    ]);
    this.group(grip, this.mats.polymer, [[0.032 * k, 0.1, 0.05, 0, 0, 0]]); // empunhadura
    this.cylinders(node, this.mats.metal, [[0.012 * k, 0.03, 0, -0.006, len - 0.075]]);
    const mag = roundedBox('pmag', { width: 0.026, height: 0.03, depth: 0.04, radius: 0.004, uvScale: 8 }, this.scene);
    mag.material = this.mats.metal;
    this.attach(mag, grip);
    mag.position.set(0, -0.055, 0);
    return {
      node,
      muzzle: new Vector3(0, -0.006, len - 0.055),
      base: new Vector3(0.085, -0.075, 0.3),
      left: new Vector3(-0.04, -0.105, -0.06),
      mag,
      magPos: new Vector3(0, -0.055, 0),
      shell: new Vector3(0.025, 0.01, 0.0),
      flashScale: heavy ? 0.9 : 0.6,
    };
  }

  private buildSmg(): GunModel {
    const { node } = this.gunNode('smg');
    this.group(node, this.mats.tan, [
      [0.05, 0.062, 0.26, 0, -0.004, 0.03], // caixa
      [0.045, 0.05, 0.11, 0, -0.01, 0.2], // guarda-mão curto
    ]);
    this.group(node, this.mats.metal, [
      [0.012, 0.012, 0.22, 0.018, -0.02, -0.2], // coronha retrátil (haste)
      [0.012, 0.012, 0.22, -0.018, -0.02, -0.2],
      [0.05, 0.07, 0.014, 0, -0.03, -0.31], // soleira
      [0.03, 0.12, 0.042, 0, -0.1, 0.07, 0.1], // carregador reto
      [0.006, 0.026, 0.045, 0, -0.055, -0.02], // guarda-mato
    ]);
    this.group(node, this.mats.rail, [[0.024, 0.01, 0.24, 0, 0.033, 0.05]]);
    this.cylinders(node, this.mats.metal, [
      [0.016, 0.08, 0, 0, 0.29], // cano
      [0.03, 0.03, 0, 0.055, 0.02], // mira holográfica (tubo curto)
    ]);
    this.group(node, this.mats.polymer, [[0.038, 0.1, 0.048, 0, -0.085, -0.075, -0.35]]); // empunhadura
    return {
      node,
      muzzle: new Vector3(0, 0, 0.34),
      base: new Vector3(0.15, -0.125, 0.27),
      left: new Vector3(-0.005, -0.045, 0.2),
      mag: null,
      magPos: MAG_POS.clone(),
      shell: new Vector3(0.03, 0.02, 0.06),
      flashScale: 0.75,
    };
  }

  private buildShotgun(): GunModel {
    const { node } = this.gunNode('shotgun');
    this.group(node, this.mats.metal, [[0.05, 0.062, 0.2, 0, 0, 0.03]]); // caixa
    this.group(node, this.mats.wood, [
      [0.046, 0.05, 0.15, 0, -0.03, 0.31], // telha (bomba)
      [0.042, 0.07, 0.22, 0, -0.03, -0.2, 0.12], // coronha
      [0.046, 0.1, 0.03, 0, -0.05, -0.32], // soleira
    ]);
    this.group(node, this.mats.polymer, [[0.038, 0.1, 0.048, 0, -0.085, -0.075, -0.35]]);
    this.cylinders(node, this.mats.metal, [
      [0.024, 0.52, 0, 0.012, 0.4], // cano
      [0.022, 0.36, 0, -0.022, 0.33], // tubo do carregador
    ]);
    return {
      node,
      muzzle: new Vector3(0, 0.012, 0.67),
      base: new Vector3(0.15, -0.12, 0.22),
      left: new Vector3(-0.005, -0.06, 0.31),
      mag: null,
      magPos: MAG_POS.clone(),
      shell: null,
      flashScale: 1.4,
    };
  }

  /**
   * Fuzil de precisão de ferrolho: coronha verde com buraco para o polegar,
   * cano longo e fino com freio de boca, luneta grande com torres e bipé
   * dobrado sob o guarda-mão.
   */
  private buildSniper(): GunModel {
    const { node } = this.gunNode('sniper');
    const o = this.mats.olive;
    this.group(node, o, [
      [0.054, 0.06, 0.44, 0, -0.022, 0.16], // guarda-mão longo
      [0.05, 0.07, 0.12, 0, -0.025, -0.1], // corpo atrás da empunhadura
      [0.044, 0.026, 0.24, 0, 0.012, -0.27], // apoio da face (topo da coronha)
      [0.044, 0.03, 0.2, 0, -0.105, -0.3], // base da coronha (embaixo do buraco)
      [0.046, 0.13, 0.04, 0, -0.045, -0.41], // soleira
      [0.04, 0.09, 0.03, 0, -0.06, -0.17, 0.35], // ligação do buraco com a empunhadura
    ]);
    this.group(node, this.mats.polymer, [
      [0.05, 0.12, 0.02, 0, -0.05, -0.43], // almofada da soleira
      [0.038, 0.1, 0.048, 0, -0.085, -0.075, -0.35], // empunhadura
    ]);
    this.group(node, this.mats.metal, [
      [0.03, 0.055, 0.2, 0, 0.012, 0.0], // caixa da culatra
      [0.028, 0.06, 0.05, 0, -0.07, 0.07], // carregador
      [0.012, 0.012, 0.045, 0.036, 0.018, -0.045, 0, 0.5], // alavanca do ferrolho
      [0.016, 0.03, 0.014, 0, 0.045, -0.05], // anéis da luneta
      [0.016, 0.03, 0.014, 0, 0.045, 0.09],
      [0.006, 0.006, 0.2, 0.018, -0.06, 0.24, 0.05], // pernas do bipé dobradas
      [0.006, 0.006, 0.2, -0.018, -0.06, 0.24, 0.05],
    ]);
    this.cylinders(node, this.mats.metal, [
      [0.02, 0.6, 0, 0.012, 0.6], // cano
      [0.032, 0.06, 0, 0.012, 0.92], // freio de boca
      [0.04, 0.32, 0, 0.078, 0.02], // tubo da luneta
      [0.058, 0.08, 0, 0.078, 0.22], // objetiva
      [0.05, 0.05, 0, 0.078, -0.15], // ocular
      [0.012, 0.014, 0.025, 0.078, 0.06], // torre lateral
    ]);
    // Torre de elevação: cilindro em pé sobre a luneta
    const turret = CreateCylinder('t', { diameter: 0.024, height: 0.022, tessellation: 12 }, this.scene);
    turret.position.set(0, 0.105, 0.02);
    turret.material = this.mats.metal;
    this.attach(turret, node);
    return {
      node,
      muzzle: new Vector3(0, 0.012, 0.96),
      base: new Vector3(0.14, -0.095, 0.23),
      left: new Vector3(-0.005, -0.065, 0.28),
      mag: null,
      magPos: MAG_POS.clone(),
      shell: new Vector3(0.035, 0.02, 0.0),
      flashScale: 1.3,
    };
  }

  /** Submetralhadora compacta: carregador dentro da empunhadura, cano curto e punho dianteiro. */
  private buildSmgCompact(): GunModel {
    const { node, grip } = this.gunNode('smgc');
    this.group(node, this.mats.polymer, [
      [0.046, 0.06, 0.24, 0, -0.004, 0.04], // caixa
      [0.03, 0.07, 0.03, 0, -0.06, 0.16, -0.15], // punho dianteiro
      [0.02, 0.016, 0.16, 0, -0.01, -0.18], // coronha dobrável (haste)
      [0.04, 0.06, 0.014, 0, -0.02, -0.26], // soleira
    ]);
    this.group(node, this.mats.rail, [[0.022, 0.01, 0.2, 0, 0.032, 0.05]]);
    this.group(grip, this.mats.polymer, [[0.034, 0.1, 0.046, 0, 0, 0]]);
    this.group(grip, this.mats.metal, [[0.026, 0.07, 0.034, 0, -0.08, 0.004]]); // carregador saindo da empunhadura
    this.cylinders(node, this.mats.metal, [
      [0.015, 0.07, 0, 0, 0.2], // cano
      [0.022, 0.03, 0, 0, 0.24], // ponta roscada
      [0.026, 0.026, 0, 0.052, 0.03], // mira de ponto vermelho
    ]);
    return {
      node,
      muzzle: new Vector3(0, 0, 0.26),
      base: new Vector3(0.13, -0.115, 0.3),
      left: new Vector3(-0.005, -0.075, 0.16),
      mag: null,
      magPos: MAG_POS.clone(),
      shell: new Vector3(0.025, 0.02, 0.06),
      flashScale: 0.6,
    };
  }

  /** Fuzil bullpup: carregador atrás da empunhadura, corpo liso e luneta de aumento no topo. */
  private buildBullpup(): GunModel {
    const { node } = this.gunNode('bullpup');
    const o = this.mats.olive;
    this.group(node, o, [
      [0.056, 0.075, 0.42, 0, -0.02, -0.06], // corpo (engloba a culatra, atrás do gatilho)
      [0.05, 0.09, 0.04, 0, -0.03, -0.29], // soleira
      [0.05, 0.03, 0.12, 0, -0.07, 0.03], // guarda-mato largo
      [0.03, 0.09, 0.035, 0, -0.08, 0.2, -0.2], // punho dianteiro
    ]);
    this.group(node, this.mats.polymer, [
      [0.03, 0.11, 0.045, 0, -0.1, -0.16, 0.12], // carregador atrás da empunhadura
      [0.038, 0.1, 0.048, 0, -0.085, -0.075, -0.35], // empunhadura
    ]);
    this.cylinders(node, this.mats.metal, [
      [0.02, 0.32, 0, 0.0, 0.32], // cano
      [0.028, 0.05, 0, 0.0, 0.5], // quebra-chamas
      [0.034, 0.22, 0, 0.075, -0.03], // luneta de aumento
      [0.044, 0.05, 0, 0.075, 0.08], // objetiva
    ]);
    this.group(node, this.mats.metal, [[0.016, 0.03, 0.12, 0, 0.045, -0.03]]); // base da luneta
    return {
      node,
      muzzle: new Vector3(0, 0, 0.53),
      base: new Vector3(0.15, -0.13, 0.27),
      left: new Vector3(-0.005, -0.08, 0.2),
      mag: null,
      magPos: MAG_POS.clone(),
      shell: new Vector3(0.035, 0.0, -0.1),
      flashScale: 1,
    };
  }

  /**
   * Faca tática: lâmina de ponta recurvada (malha própria, com o fio
   * afiado e a linha do desbaste), guarda, cabo com sulcos para os dedos e
   * pomo.
   */
  private buildKnife(): GunModel {
    const { node, grip } = this.gunNode('knife');
    const k = new TransformNode('vm-knife-blade', this.scene);
    k.parent = grip;
    k.position.set(0, 0.055, 0);
    k.rotation.x = 0.35;
    // Cabo em gomos (sulcos dos dedos) e pomo
    const rings: Part[] = [];
    for (let i = 0; i < 4; i++) rings.push([0.026, 0.022, 0.032, 0, -0.04 + i * 0.026, 0.002 * (i % 2)]);
    this.group(grip, this.mats.polymer, rings);
    this.group(grip, this.mats.rail, [[0.022, 0.11, 0.026, 0, -0.002, 0]]); // núcleo do cabo (textura com fendas)
    this.cylinders(grip, this.mats.metal, [[0.03, 0.018, 0, -0.06, 0]]);
    this.group(k, this.mats.metal, [
      [0.014, 0.012, 0.075, 0, 0, 0.0], // guarda
      [0.012, 0.03, 0.016, 0, 0.0, 0.028], // ricasso
    ]);
    const blade = this.bladeMesh(0.15);
    blade.material = this.mats.steel;
    blade.position.set(0, 0.0, 0.03);
    this.attach(blade, k);
    // Fio polido: tira fina rente à borda de baixo
    const edge = this.bladeMesh(0.15, true);
    edge.material = this.mats.edge;
    edge.position.set(0, 0.0, 0.03);
    this.attach(edge, k);
    return {
      node,
      muzzle: new Vector3(0, 0, 0.3),
      base: new Vector3(0.15, 0.0, 0.34),
      left: null,
      mag: null,
      magPos: MAG_POS.clone(),
      shell: null,
      flashScale: 0,
    };
  }

  /**
   * Lâmina em malha própria ao longo de +Z: dorso grosso, desbaste afinando
   * até o fio, barriga que sobe até a ponta e ponta recurvada no dorso.
   * `edgeOnly`: só a faixa do fio (para o material polido).
   */
  private bladeMesh(length: number, edgeOnly = false): Mesh {
    const N = 16;
    const pos: number[] = [];
    const idx: number[] = [];
    const ring = edgeOnly ? 3 : 5;
    for (let i = 0; i <= N; i++) {
      const t = i / N;
      const z = t * length;
      // Dorso reto e cai na ponta (recurvo); fio com barriga que sobe
      const spine = 0.013 - 0.016 * Math.max(0, (t - 0.62) / 0.38) ** 1.6;
      const edgeY = -0.015 * (1 - t ** 2.6) + 0.0005;
      const tip = Math.max(0, 1 - t * 1.02);
      const half = 0.0028 * (0.35 + 0.65 * tip);
      const grindY = edgeY + (spine - edgeY) * 0.45;
      const sharp = edgeY + (spine - edgeY) * 0.12;
      if (edgeOnly) {
        // faixa: desbaste → fio → desbaste, um pouco para fora da lâmina
        pos.push(-half * 0.35 - 0.0002, sharp, z, 0, edgeY - 0.0003, z, half * 0.35 + 0.0002, sharp, z);
      } else {
        pos.push(-half, spine, z, -half * 0.9, grindY, z, 0, edgeY, z, half * 0.9, grindY, z, half, spine, z);
      }
    }
    for (let i = 0; i < N; i++)
      for (let j = 0; j < ring - (edgeOnly ? 1 : 0); j++) {
        const a = i * ring + j;
        const b = i * ring + ((j + 1) % ring);
        const c = (i + 1) * ring + j;
        const d = (i + 1) * ring + ((j + 1) % ring);
        idx.push(a, c, b, b, c, d);
      }
    const m = new Mesh(edgeOnly ? 'vm-blade-edge' : 'vm-blade', this.scene);
    const vd = new VertexData();
    vd.positions = pos;
    vd.indices = idx;
    const normals: number[] = [];
    VertexData.ComputeNormals(pos, idx, normals);
    vd.normals = normals;
    // UV simples ao longo do comprimento (textura de aço escovado)
    vd.uvs = Array.from({ length: pos.length / 3 }, (_, v) => [pos[v * 3 + 2] * 6, pos[v * 3 + 1] * 20]).flat();
    vd.applyToMesh(m);
    return m;
  }

  /** Granada na mão direita: corpo, alavanca e o pino (cores por tipo). */
  private buildGrenade(type: 'he' | 'flash' | 'smoke'): GunModel {
    const { node, grip } = this.gunNode(`gren-${type}`);
    const body = new StandardMaterial(`vm-gren-${type}`, this.scene);
    body.diffuseColor = Color3.FromHexString(type === 'he' ? '#45583a' : type === 'flash' ? '#a7adb3' : '#58606b');
    body.specularColor = new Color3(0.3, 0.3, 0.3);
    body.emissiveColor = new Color3(0.07, 0.07, 0.07);
    this.cylinders(grip, body, [[type === 'he' ? 0.062 : 0.05, type === 'he' ? 0.07 : 0.1, 0, 0.06, 0]]);
    this.group(grip, this.mats.metal, [
      [0.03, 0.02, 0.03, 0, 0.11, 0], // espoleta
      [0.012, 0.07, 0.02, -0.022, 0.09, 0.0, 0, 0, 0.2], // alavanca
    ]);
    this.cylinders(grip, this.mats.steel, [[0.022, 0.004, 0.02, 0.125, 0.0]]); // argola do pino
    return {
      node,
      muzzle: new Vector3(0, 0, 0.1),
      base: new Vector3(0.17, -0.05, 0.46),
      left: null,
      mag: null,
      magPos: MAG_POS.clone(),
      shell: null,
      flashScale: 0,
    };
  }

  /** Arremesso da granada (animação: o braço vai para trás e solta). */
  onThrow(): void {
    this.swing = 1;
    this.swingHeavy = true;
  }

  /** Mostra a arma `id` (troca, compra, pegar do chão). */
  setWeapon(id: string): void {
    if (id === this.weaponId) return;
    const g = this.guns.get(id) ?? this.guns.get('rifleLight')!;
    this.weaponId = id;
    for (const m of new Set(this.guns.values())) m.node.setEnabled(m === g);
    this.current = g;
    this.base = g.base.clone();
    this.shellOrigin = g.shell;
    this.leftHand.setEnabled(!!g.left);
    if (g.left) {
      this.leftBase = g.left.clone();
      this.leftHand.position.copyFrom(this.leftBase);
    }
    this.flash.position.set(g.muzzle.x, g.muzzle.y, g.muzzle.z + 0.05);
    this.swing = 0;
  }

  /** Golpe de faca (animação). */
  onMelee(heavy: boolean): void {
    this.swing = 1;
    this.swingHeavy = heavy;
    this.swingSide = -this.swingSide;
  }

  // ------------------------------------------------------------ construção

  /**
   * Carrega os fuzis em primeira pessoa (Quaternius Ultimate Guns, CC0: AK para o TR, AR para o CT; ver tools/operators/build_viewmodel.py). Se falhar (sem rede, arquivo
   * ausente), fica o fuzil feito por código: o jogo não depende dos arquivos.
   */
  async loadModels(): Promise<void> {
    const files: [string, string][] = [
      ['rifle762', 'models/vm_ak.glb'],
      ['rifle556', 'models/vm_ar.glb'],
    ];
    try {
      for (const [id, url] of files) {
        const c = await loadModel(this.scene, url, {}, 0.06, true);
        const slot = new TransformNode(`vm-glb-${id}`, this.scene);
        slot.parent = this.gun;
        slot.position.copyFrom(GLB_ORIGIN);
        slot.rotation.y = Math.PI; // glTF aponta o cano para -Z; aqui o cano vai para +Z
        const inst = c.instantiateModelsToScene((n) => `vm-${id}-${n}`, false, { doNotInstantiate: true });
        for (const r of inst.rootNodes) r.parent = slot;
        for (const m of slot.getChildMeshes()) this.attach(m as Mesh, m.parent as TransformNode);
        // Ponta do cano: nó "Muzzle" do arquivo (coordenadas glTF → espaço da arma)
        const muzzle = slot.getDescendants(false).find((n) => n.name.endsWith('Muzzle')) as TransformNode | undefined;
        const m = muzzle?.position ?? new Vector3(0, 0.19, -0.6);
        slot.setEnabled(false);
        this.guns.set(id, {
          node: slot,
          muzzle: GLB_ORIGIN.add(new Vector3(m.x, m.y, -m.z)),
          base: GLB_BASE.clone(),
          left: GLB_LEFT_HAND.clone(),
          mag: null,
          magPos: MAG_POS.clone(),
          // Janela de ejeção dos modelos: lado direito da culatra, na altura do cano
          shell: GLB_ORIGIN.add(new Vector3(0.035, 0.13, 0.06)),
          flashScale: 1,
        });
      }
      const id = this.weaponId;
      this.weaponId = '';
      this.setWeapon(id);
    } catch (err) {
      console.warn('Modelos de arma indisponíveis; usando o fuzil feito por código.', err);
    }
  }

  /** Troca a manga do uniforme (intervalo ou lado escolhido no menu). */
  setTeam(team: Team): void {
    if (team === this.team) return;
    this.team = team;
    const old = this.sleeve;
    this.sleeve = this.material('vm-sleeve', team === 'attack' ? W.sleeveAttack() : W.sleeveDefense(), 0.03);
    for (const m of this.scene.meshes) if (m.material === old) m.material = this.sleeve;
    old.dispose(true, true);
  }

  private material(name: string, pair: TexturePair, specular: number): StandardMaterial {
    const tex = (n: string, c: HTMLCanvasElement) => {
      const t = new DynamicTexture(n, c, this.scene, true, Texture.TRILINEAR_SAMPLINGMODE);
      // UV em metros (caixas arredondadas): a textura se repete pela peça
      t.wrapU = t.wrapV = Texture.WRAP_ADDRESSMODE;
      t.update();
      return t;
    };
    const m = new StandardMaterial(name, this.scene);
    m.diffuseTexture = tex(`${name}-c`, pair.color);
    m.bumpTexture = tex(`${name}-n`, pair.normal);
    m.specularColor = new Color3(specular, specular, specular);
    m.specularPower = 48;
    // A arma não recebe sombra do cenário: um pouco de luz própria evita que fique preta
    m.emissiveColor = new Color3(0.06, 0.06, 0.07);
    return m;
  }

  private attach(m: Mesh, parent: TransformNode) {
    m.parent = parent;
    this.flashLight?.includedOnlyMeshes.push(m);
    m.layerMask = VIEWMODEL_LAYER;
    m.renderingGroupId = 1;
    m.isPickable = false;
  }

  /** Funde várias caixas arredondadas numa malha só (1 draw call) presa a `parent`. */
  private group(parent: TransformNode, mat: StandardMaterial, parts: Part[]): void {
    const meshes = parts.map(([w, h, d, x, y, z, rx = 0, ry = 0, rz = 0]) => {
      const b = roundedBox('p', { width: w, height: h, depth: d, radius: Math.min(w, h, d) * 0.3, uvScale: 8 }, this.scene);
      b.position.set(x, y, z);
      b.rotation.set(rx, ry, rz);
      return b;
    });
    const merged = Mesh.MergeMeshes(meshes, true)!;
    merged.material = mat;
    this.attach(merged, parent);
  }

  /** Cilindros ao longo de +Z: [diâmetro, comprimento, x, y, z]. */
  private cylinders(parent: TransformNode, mat: StandardMaterial, parts: [number, number, number, number, number][]) {
    const meshes = parts.map(([dia, len, x, y, z]) => {
      const c = CreateCylinder('c', { diameter: dia, height: len, tessellation: 16 }, this.scene);
      c.rotation.x = Math.PI / 2;
      c.position.set(x, y, z);
      return c;
    });
    const merged = Mesh.MergeMeshes(meshes, true)!;
    merged.material = mat;
    this.attach(merged, parent);
  }

  /** Antebraço: cilindro afunilado entre dois pontos (punho mais fino que o cotovelo). */
  private limb(parent: TransformNode, mat: StandardMaterial, from: Vector3, to: Vector3, dFrom: number, dTo: number): void {
    const d = to.subtract(from);
    const c = CreateCylinder('l', { height: d.length(), diameterTop: dTo, diameterBottom: dFrom, tessellation: 14 }, this.scene);
    c.position.copyFrom(from.add(d.scale(0.5)));
    c.rotationQuaternion = Quaternion.FromUnitVectorsToRef(Vector3.Up(), d.normalize(), new Quaternion());
    c.material = mat;
    this.attach(c, parent);
  }

  private lensMaterial(): StandardMaterial {
    const t = new DynamicTexture('vm-lens-tex', { width: 64, height: 64 }, this.scene, false);
    const ctx = t.getContext() as CanvasRenderingContext2D;
    ctx.fillStyle = '#10161a';
    ctx.fillRect(0, 0, 64, 64);
    const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 6);
    g.addColorStop(0, '#ff5a4a');
    g.addColorStop(1, 'rgba(255,40,30,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    t.update();
    const m = new StandardMaterial('vm-lens', this.scene);
    m.emissiveTexture = t;
    m.diffuseColor = Color3.Black();
    m.specularColor = new Color3(0.5, 0.5, 0.5);
    m.disableLighting = true;
    return m;
  }

  private buildFlash(): Mesh {
    const t = new DynamicTexture('vm-flash-tex', { width: 128, height: 128 }, this.scene, true);
    const ctx = t.getContext() as CanvasRenderingContext2D;
    ctx.clearRect(0, 0, 128, 128);
    const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 60);
    g.addColorStop(0, 'rgba(255,255,230,1)');
    g.addColorStop(0.25, 'rgba(255,200,90,0.9)');
    g.addColorStop(1, 'rgba(255,120,30,0)');
    ctx.fillStyle = g;
    // Estrela de 4 pontas: dois losangos cruzados
    ctx.beginPath();
    for (const [a, r] of [[0, 62], [Math.PI / 4, 18], [Math.PI / 2, 46], [(3 * Math.PI) / 4, 18], [Math.PI, 62], [(5 * Math.PI) / 4, 18], [(3 * Math.PI) / 2, 46], [(7 * Math.PI) / 4, 18]] as const)
      ctx.lineTo(64 + Math.cos(a) * r, 64 + Math.sin(a) * r);
    ctx.closePath();
    ctx.fill();
    t.hasAlpha = true;
    t.update();

    const m = new StandardMaterial('vm-flash', this.scene);
    m.emissiveTexture = t;
    m.opacityTexture = t;
    m.diffuseColor = Color3.Black();
    m.disableLighting = true;
    m.backFaceCulling = false;
    m.alphaMode = Constants.ALPHA_ADD;

    const planes = [0, Math.PI / 2].map((ry) => {
      const p = CreatePlane('f', { width: 0.07, height: 0.16 }, this.scene);
      p.rotation.set(Math.PI / 2, ry, 0); // planos ao longo do cano
      return p;
    });
    const front = CreatePlane('f', { size: 0.12 }, this.scene); // virado para a câmera
    const merged = Mesh.MergeMeshes([...planes, front], true)!;
    merged.material = m;
    return merged;
  }

  // ------------------------------------------------------------------ uso

  private visible = true;

  setVisible(v: boolean): void {
    this.visible = v;
    this.root.setEnabled(v);
  }

  /** Faca: golpe rápido corta de lado; o forte vai para a frente. */
  private animateSwing(dt: number): void {
    if (this.swing <= 0) return;
    this.swing = Math.max(0, this.swing - dt * (this.swingHeavy ? 2.2 : 3.6));
    const t = 1 - this.swing; // 0 → 1
    const arc = Math.sin(t * Math.PI); // vai e volta
    if (this.swingHeavy) {
      this.gun.position.set(-0.03 * arc, 0.02 * arc, 0.16 * smooth(0, 0.35, t) * (1 - smooth(0.5, 1, t)));
      this.gun.rotation.set(-0.5 * arc, -0.15 * arc, 0.2 * arc);
    } else {
      const side = this.swingSide;
      this.gun.position.set(-0.08 * arc * side, 0.03 * arc, 0.05 * arc);
      this.gun.rotation.set(-0.2 * arc, (0.9 * t - 0.45) * side * arc * 2, 0.7 * arc * side);
    }
    if (this.swing <= 0) {
      this.gun.position.setAll(0);
      this.gun.rotation.setAll(0);
    }
  }

  onShot(): void {
    this.kick = 1;
    this.flashTimer = 0.05;
    this.flash.rotation.z = Math.random() * Math.PI;
    this.flash.scaling.setAll((0.75 + Math.random() * 0.5) * this.current.flashScale);
    if (!this.shellOrigin) return;

    // Cápsula sai pela direita, para cima e um pouco para trás
    const s = this.shells[this.nextShell];
    this.nextShell = (this.nextShell + 1) % this.shells.length;
    s.mesh.setEnabled(true);
    s.mesh.position.copyFrom(this.shellOrigin);
    s.mesh.rotation.set(Math.random(), Math.random(), Math.PI / 2);
    s.vel.set(1.1 + Math.random() * 0.4, 0.9 + Math.random() * 0.4, -0.2 - Math.random() * 0.3);
    s.life = 0.7;
  }

  /**
   * @param speedNorm velocidade horizontal / velocidade de corrida (0..1)
   * @param deploy 0 → 1 enquanto saca a arma
   */
  update(dt: number, weapon: WeaponState, speedNorm: number, grounded: boolean, deploy = 1): void {
    this.time += dt;
    this.setWeapon(weapon.def.id);
    // Com a luneta, a arma sai da tela (a tela vira a mira da luneta)
    this.root.setEnabled(this.visible && !weapon.scoped);
    this.kick *= Math.exp(-dt * 16);
    this.flashTimer -= dt;
    this.flash.setEnabled(this.flashTimer > 0);
    this.flashLight.intensity = this.flashTimer > 0 ? 3 * (this.flashTimer / 0.05) : 0;

    // Balanço ao andar + respiração parado
    if (grounded) this.bobPhase += dt * (6 + 6 * speedNorm) * Math.min(1, speedNorm * 3);
    const bob = grounded ? speedNorm : 0;
    const breathe = Math.sin(this.time * 1.6) * 0.0025;
    this.root.position.set(
      this.base.x + Math.sin(this.bobPhase) * 0.012 * bob,
      this.base.y - Math.abs(Math.cos(this.bobPhase)) * 0.01 * bob + breathe,
      this.base.z - 0.04 * this.kick,
    );
    // Sacando: a arma sobe de baixo da tela girando um pouco
    const d = 1 - smooth(0, 1, deploy);
    this.root.position.y -= 0.22 * d;
    this.root.rotation.set(BASE_PITCH - 0.08 * this.kick + 0.6 * d, BASE_YAW + Math.sin(this.bobPhase) * 0.01 * bob, -0.3 * d);
    this.animateSwing(dt);

    if (this.swing <= 0) this.animateReload(weapon.reloading ? weapon.reloadProgress : 0);

    for (const s of this.shells) {
      if (s.life <= 0) continue;
      s.life -= dt;
      s.vel.y -= 4 * dt;
      s.mesh.position.addInPlace(s.vel.scale(dt));
      s.mesh.rotation.x += dt * 20;
      if (s.life <= 0) s.mesh.setEnabled(false);
    }
  }

  /**
   * Recarga em etapas (p de 0 a 1):
   * inclina → solta o pente → mão busca outro → encaixa → volta.
   */
  private animateReload(p: number): void {
    const tilt = smooth(0, 0.14, p) * (1 - smooth(0.82, 1, p));
    const drop = smooth(0.12, 0.3, p);
    const bring = smooth(0.36, 0.6, p);
    const seat = smooth(0.6, 0.7, p);
    const jolt = p > 0.7 && p < 0.78 ? Math.sin(((p - 0.7) / 0.08) * Math.PI) : 0;

    this.gun.rotation.set(0.12 * tilt - 0.04 * jolt, -0.1 * tilt, 0.32 * tilt);
    this.gun.position.set(-0.02 * tilt, 0.01 * tilt, 0);

    // Pente velho cai; o novo sobe de baixo até quase encaixar e então trava
    const off = p === 0 ? 0 : p < 0.33 ? -0.4 * drop : -0.3 * (1 - bring) - 0.035 * (1 - seat);
    const g = this.current;
    const mp = g.magPos;
    if (g.mag) {
      g.mag.position.set(mp.x, mp.y + off, mp.z);
      g.mag.rotation.x = (g.mag === this.mag ? 0.1 : 0) + (p < 0.33 ? 0.5 * drop : 0.3 * (1 - bring));
      g.mag.setEnabled(!(p > 0.3 && p < 0.38)); // troca de pente fora da tela
    }
    if (!g.left) return;

    // Mão esquerda acompanha o pente entre soltar e encaixar
    const reach = smooth(0.1, 0.22, p) * (1 - smooth(0.7, 0.84, p));
    const target = new Vector3(mp.x - 0.01, mp.y + off - 0.05, mp.z - 0.01);
    Vector3.LerpToRef(this.leftBase, target, reach, this.leftHand.position);
    this.leftHand.rotation.set(0.6 * reach, 0, 0.4 * reach);
  }
}
