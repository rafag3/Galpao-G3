// Operadores animados a partir de .glb (ver public/models/LICENSES.md).
// Corpo humano e animações CC0 do Quaternius (Universal Base Characters e
// Universal Animation Library); roupa, equipamento e pegada do fuzil feitos
// para o Galpão G3 por `tools/build_operator.py`.
//
// Animações (todas com o fuzil na mão), escolhidas pelo estado do combatente:
//   morto → Death (uma vez) · agachado → CrouchIdle / CrouchWalk
//   andando devagar → Walk · andando → Run · correndo → Sprint · parado → Idle
// Para trás, o mesmo clipe roda ao contrário. Troca com mistura de 0,15 s.
//
// Por código, depois das animações: o tronco inclina com a mira (pitch) e
// recua um pouco a cada tiro.

import type { AssetContainer } from '@babylonjs/core/assetContainer';
import type { AnimationGroup } from '@babylonjs/core/Animations/animationGroup';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import { FresnelParameters } from '@babylonjs/core/Materials/fresnelParameters';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import type { Scene } from '@babylonjs/core/scene';
import type { Skeleton } from '@babylonjs/core/Bones/skeleton';
import type { CombatantView, Team } from '../sim/Combatant';
import { BODY } from '../sim/config';
import type { EntityId } from '../sim/events';
import { approach, type Vec3 } from '../sim/math';
import { loadModel } from './art/Models';

const MODELS: Record<Team, { url: string }> = {
  attack: { url: 'models/operator_tr.glb' },
  defense: { url: 'models/operator_ct.glb' },
};
/** Altura do corpo no arquivo (sem capacete), para escalar até a cápsula da simulação. */
const MODEL_HEIGHT = 1.82;
const BLEND_SECONDS = 0.15;
/** Velocidade natural de cada clipe (m/s), para a passada acompanhar o deslocamento. */
const CLIP_SPEED = { Walk: 1.4, Run: 3.3, Sprint: 5.6, CrouchWalk: 1.1 } as const;
/** Parcela do pitch da mira em cada osso do tronco. */
const PITCH_SHARE: [string, number][] = [
  ['spine_02', 0.35],
  ['spine_03', 0.45],
];
const MAX_PITCH = 1.0;
const RECOIL_KICK = 0.07;

interface Soldier {
  team: Team;
  root: TransformNode;
  groups: Map<string, AnimationGroup>;
  current: AnimationGroup | null;
  currentName: string;
  previous: AnimationGroup | null;
  blend: number;
  spine: { node: TransformNode; share: number }[];
  muzzle: TransformNode | null;
  materials: StandardMaterial[];
  baseEmissive: Color3[];
  skeletons: Skeleton[];
  flash: Mesh;
  lastFeet: Vector3 | null;
  speed: number;
  /** Componente da velocidade na direção em que o soldado olha (negativa = andando de costas). */
  forward: number;
  pitch: number;
  alive: boolean;
  recoil: number;
  hitFlash: number;
  muzzleTime: number;
}

/**
 * Brilho por tipo de superfície (o glTF chega convertido para StandardMaterial):
 * pele com reflexo suave, equipamento de náilon/polímero um pouco mais
 * brilhante, olhos úmidos. Uma borda de luz (fresnel) destaca a silhueta
 * contra o cenário, como a luz de recorte dos jogos.
 */
function tuneMaterial(m: StandardMaterial): void {
  const n = m.name.toLowerCase();
  const set = (s: number, p: number) => {
    m.specularColor.set(s, s, s);
    m.specularPower = p;
  };
  if (n.includes('body')) set(0.16, 18);
  else if (n.includes('gear')) set(0.22, 36);
  else if (n.includes('eye')) set(0.7, 96);
  else set(0.08, 16);
  if (n.includes('body') || n.includes('gear')) {
    const rim = new FresnelParameters();
    rim.bias = 0.05;
    rim.power = 3.5;
    rim.leftColor = new Color3(0.3, 0.31, 0.34);
    rim.rightColor = Color3.Black();
    m.emissiveFresnelParameters = rim;
  }
}

const tmpRight = new Vector3();
const tmpInv = new Matrix();
const tmpRot = new Matrix();
const tmpW = new Matrix();
const tmpM = new Matrix();

export class GlbSoldiers {
  private readonly containers = new Map<Team, AssetContainer>();
  private readonly soldiers = new Map<EntityId, Soldier>();

  /** @param relief normal map no corpo (desligado no modo Leve) */
  constructor(
    private readonly scene: Scene,
    private readonly makeFlash: (id: EntityId) => Mesh,
    private readonly makeBlob: (id: EntityId, parent: TransformNode) => void,
    private readonly relief = true,
    private readonly shadowCaster?: (m: AbstractMesh) => void,
  ) {
    scene.onAfterAnimationsObservable.add(() => this.bendSpines());
  }

  /** Carrega os dois modelos; rejeita se algum faltar (quem chama mantém os soldados de código). */
  async load(): Promise<void> {
    for (const team of ['attack', 'defense'] as const) {
      const c = await loadModel(this.scene, MODELS[team].url, {}, 0.05, this.relief);
      this.containers.set(team, c);
    }
  }

  get ready(): boolean {
    return this.containers.size === 2;
  }

  private create(c: CombatantView): Soldier {
    const container = this.containers.get(c.team)!;
    const prefix = `${c.id}|`;
    const inst = container.instantiateModelsToScene((n) => prefix + n, true, { doNotInstantiate: true });

    const root = new TransformNode(`glb-${c.id}`, this.scene);
    const body = new TransformNode(`glb-body-${c.id}`, this.scene);
    body.parent = root;
    body.scaling.setAll(BODY.standHeight / MODEL_HEIGHT);
    for (const r of inst.rootNodes) r.parent = body;
    this.makeBlob(c.id, root);

    const meshes = root.getChildMeshes(false);
    for (const m of meshes) {
      m.isPickable = false;
      // Os soldados mudam de pose todo quadro; a caixa da pose de repouso não serve para recorte
      m.alwaysSelectAsActiveMesh = true;
      if (m.getTotalVertices() > 400) this.shadowCaster?.(m);
    }
    const nodes = root.getDescendants(false);
    const byName = (n: string) => nodes.find((d) => d.name === prefix + n) as TransformNode | undefined;
    const skeleton = inst.skeletons[0];
    const boneNode = (n: string) => skeleton?.bones.find((b) => b.name === n)?.getTransformNode() ?? null;
    const spine = PITCH_SHARE.map(([n, share]) => ({ node: boneNode(n), share })).filter(
      (s): s is { node: TransformNode; share: number } => !!s.node,
    );

    const materials = [...new Set(meshes.map((m) => m.material).filter((m): m is StandardMaterial => !!m && 'emissiveColor' in m))];
    for (const m of materials) tuneMaterial(m);
    const groups = new Map<string, AnimationGroup>();
    for (const g of inst.animationGroups) {
      g.stop();
      groups.set(g.name.slice(prefix.length), g);
    }

    const s: Soldier = {
      team: c.team,
      root,
      groups,
      current: null,
      currentName: '',
      previous: null,
      blend: 1,
      spine,
      muzzle: byName('muzzle') ?? null,
      materials,
      baseEmissive: materials.map((m) => m.emissiveColor.clone()),
      skeletons: inst.skeletons,
      flash: this.makeFlash(c.id),
      lastFeet: null,
      speed: 0,
      forward: 0,
      pitch: 0,
      alive: true,
      recoil: 0,
      hitFlash: 0,
      muzzleTime: 0,
    };
    this.soldiers.set(c.id, s);
    return s;
  }

  private dispose(s: Soldier): void {
    for (const g of s.groups.values()) g.dispose();
    for (const k of s.skeletons) k.dispose();
    for (const m of s.materials) m.dispose();
    s.flash.dispose();
    s.root.dispose(false, false);
  }

  onShot(id: EntityId): void {
    const s = this.soldiers.get(id);
    if (!s) return;
    s.muzzleTime = 0.06;
    s.recoil = Math.min(1.5, s.recoil + 1);
  }

  onHit(id: EntityId): void {
    const s = this.soldiers.get(id);
    if (s) s.hitFlash = 1;
  }

  update(dt: number, list: readonly CombatantView[], feetOf: (id: EntityId) => Vec3): void {
    for (const c of list) {
      let s = this.soldiers.get(c.id);
      // Trocou de lado (intervalo): outro modelo
      if (s && s.team !== c.team) {
        this.dispose(s);
        this.soldiers.delete(c.id);
        s = undefined;
      }
      s ??= this.create(c);

      const f = feetOf(c.id);
      s.root.position.set(f.x, f.y, f.z);
      s.root.rotation.y = c.yaw;
      if (s.lastFeet && dt > 0) {
        const dx = f.x - s.lastFeet.x;
        const dz = f.z - s.lastFeet.z;
        const d = Math.hypot(dx, dz);
        const ok = c.alive && d < 2;
        s.speed = approach(s.speed, ok ? d / dt : 0, dt * 30);
        // Frente do soldado: +Z girado pelo yaw
        const fwd = ok ? (dx * Math.sin(c.yaw) + dz * Math.cos(c.yaw)) / dt : 0;
        s.forward = approach(s.forward, fwd, dt * 30);
      }
      (s.lastFeet ??= new Vector3()).set(f.x, f.y, f.z);
      s.pitch = c.pitch;
      s.alive = c.alive;

      this.animate(s, c, dt);

      s.recoil = Math.max(0, s.recoil - dt * 9);
      s.hitFlash = Math.max(0, s.hitFlash - dt * 8);
      s.materials.forEach((m, i) => {
        const b = s.baseEmissive[i];
        m.emissiveColor.set(b.r + s.hitFlash, b.g + s.hitFlash * 0.4, b.b + s.hitFlash * 0.4);
      });

      s.muzzleTime -= dt;
      const showFlash = c.alive && s.muzzleTime > 0 && !!s.muzzle;
      s.flash.isVisible = showFlash;
      if (showFlash) s.flash.position.copyFrom(s.muzzle!.getAbsolutePosition());
    }
  }

  private animate(s: Soldier, c: CombatantView, dt: number): void {
    let want: string;
    let ratio = 1;
    const backwards = s.forward < -0.3 && s.forward < -0.5 * s.speed;
    const pace = (clip: keyof typeof CLIP_SPEED, min: number, max: number) =>
      Math.min(max, Math.max(min, s.speed / CLIP_SPEED[clip])) * (backwards ? -1 : 1);
    if (!c.alive) want = 'Death';
    else if (c.crouching) {
      if (s.speed > 0.3) {
        want = 'CrouchWalk';
        ratio = pace('CrouchWalk', 0.6, 2);
      } else want = 'CrouchIdle';
    } else if (s.speed > 5.2) {
      want = 'Sprint';
      ratio = pace('Sprint', 0.8, 1.3);
    } else if (s.speed > 2.0) {
      want = 'Run';
      ratio = pace('Run', 0.7, 1.5);
    } else if (s.speed > 0.3) {
      want = 'Walk';
      ratio = pace('Walk', 0.6, 1.6);
    } else want = 'Idle';

    if (want !== s.currentName) {
      const next = s.groups.get(want);
      if (next) {
        s.previous?.stop();
        // Renascer: sem mistura com a pose de morte
        const instant = s.currentName === 'Death' || !s.current;
        s.previous = instant ? null : s.current;
        if (instant) s.current?.stop();
        s.current = next;
        s.currentName = want;
        next.start(want !== 'Death', 1, next.from, next.to);
        s.blend = instant ? 1 : 0;
      }
    }
    if (s.current) s.current.speedRatio = ratio;

    if (s.blend < 1) {
      s.blend = Math.min(1, s.blend + dt / BLEND_SECONDS);
      s.current?.setWeightForAllAnimatables(s.blend);
      s.previous?.setWeightForAllAnimatables(1 - s.blend);
      if (s.blend >= 1) {
        s.previous?.stop();
        s.previous = null;
      }
    } else s.current?.setWeightForAllAnimatables(1);
  }

  /**
   * Inclina o tronco com a mira e aplica o recuo, depois que as animações
   * escrevem a pose. A rotação é pedida no mundo (em torno do eixo "direita"
   * do soldado) e convertida para o espaço do pai de cada osso; o glTF chega
   * com um nó espelhado no topo, por isso a conversão por matriz.
   */
  private bendSpines(): void {
    for (const s of this.soldiers.values()) {
      if (!s.alive || !s.spine.length) continue;
      const pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, s.pitch)) - s.recoil * RECOIL_KICK;
      if (Math.abs(pitch) < 1e-3) continue;
      s.root.computeWorldMatrix(true);
      Vector3.TransformNormalToRef(Vector3.RightReadOnly, s.root.getWorldMatrix(), tmpRight);
      tmpRight.normalize();
      for (const { node, share } of s.spine) {
        const parent = node.parent as TransformNode | null;
        if (!parent || !node.rotationQuaternion) continue;
        const P = parent.computeWorldMatrix(true);
        P.getRotationMatrixToRef(tmpRot);
        tmpRot.invertToRef(tmpInv);
        // O espelho do glTF inverte o sentido: pitch positivo (olhando para baixo) abaixa o cano
        Matrix.RotationAxisToRef(tmpRight, -pitch * share, tmpW);
        // M = P · W · P⁻¹ (só rotação), local novo = local · M
        tmpRot.multiplyToRef(tmpW, tmpM);
        tmpM.multiplyToRef(tmpInv, tmpM);
        Matrix.FromQuaternionToRef(node.rotationQuaternion, tmpW);
        tmpW.multiplyToRef(tmpM, tmpW);
        Quaternion.FromRotationMatrixToRef(tmpW, node.rotationQuaternion);
      }
    }
  }
}
