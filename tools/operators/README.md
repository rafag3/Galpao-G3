# Operadores (TR e CT)

Gera `public/models/operator_tr.glb` e `operator_ct.glb` com o Blender como módulo Python (`pip install bpy==5.3.1 pillow numpy`).

Bases (todas CC0, Quaternius), numa pasta apontada por `GALPAO_ASSETS` (padrão `~/galpao-assets`):

| Arquivo | Pacote |
|---|---|
| `ubc/Superhero_Male_FullBody.gltf` + `.bin` + texturas `T_Superhero_Male_*`, `T_Eye_Brown`, `T_Hair_1_BaseColor` | Universal Base Characters |
| `UAL1_Standard.glb`, `UAL2_Standard.glb` | Universal Animation Library 1 e 2 |
| `AssaultRifle_1.glb` (TR), `AssaultRifle2_1.glb` (CT) | Ultimate Guns |

```bash
TEAM=ct python build_operator.py   # ou TEAM=tr
TEAM=ct python preview.py          # renderiza poses em out/preview_ct.jpg
```

O script faz: textura de roupa por região do corpo (camisa, calça, luva, bota, balaclava) com padrão em ruído 3D
(sem costura no UV), suaviza a musculatura sob o tecido, monta o equipamento (porta-placas, capacete, colete de peito,
mochila, joelheiras, botas) por shrinkwrap no corpo com pesos copiados dele, pega o fuzil com IK nos dois braços,
torce o tronco (ombro esquerdo à frente), fecha os dedos e grava as animações Idle, Walk, Run, Sprint, CrouchIdle,
CrouchWalk e Death. O equipamento e o fuzil viram uma malha com uma textura de paleta (1 draw call).
