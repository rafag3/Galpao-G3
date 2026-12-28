# Fuzis em primeira pessoa a partir do Quaternius Ultimate Guns (CC0), no
# formato que o ViewModel espera (convenção do Tiny Strike): cano para -Z no
# glTF, origem na empunhadura, nó "Muzzle" na boca do cano.
import sys, os, math
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import *
DEST = os.environ.get('DEST', os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'public', 'models'))
GUNS = {
    # arquivo, grip (x, z em unidades do modelo, relativo ao cano), boca do cano a 0,61 m da empunhadura
    'vm_ar': ('AssaultRifle2_1.glb', (-0.05, -0.62)),
    'vm_ak': ('AssaultRifle_1.glb', (-0.02, -0.62)),
}
BORE_H = 0.15   # altura do cano acima da origem (m)
MUZZLE_Y = 0.61
for name, (f, (gx, gz)) in GUNS.items():
    reset()
    bpy.ops.import_scene.gltf(filepath=f'{DL}/{f}')
    o = [x for x in bpy.data.objects if x.type == 'MESH'][0]
    bpy.ops.object.select_all(action='DESELECT'); o.select_set(True); bpy.context.view_layer.objects.active = o
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    vs = [v.co for v in o.data.vertices]
    mx = max(v.x for v in vs); tip = [v for v in vs if v.x > mx - 0.06]
    bore = sum(v.z for v in tip) / len(tip); yc = sum(v.y for v in vs) / len(vs)
    s = MUZZLE_Y / (mx - gx)
    for v in o.data.vertices:
        x, y, z = v.co.x - gx, v.co.y - yc, v.co.z - bore
        # cano +X -> +Y do Blender (vira -Z no glTF); cima continua +Z
        v.co = Vector((-y * s, x * s, z * s + BORE_H))
    o.data.update()
    # quinas chanfradas (o reflexo corre pela borda, como peça usinada) e
    # normais "duras" nas faces planas: menos cara de caixa sem pesar
    bpy.ops.object.select_all(action='DESELECT'); o.select_set(True); bpy.context.view_layer.objects.active = o
    bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.mesh.remove_doubles(threshold=0.0002); bpy.ops.object.mode_set(mode='OBJECT')
    bv = o.modifiers.new('B', 'BEVEL'); bv.width = 0.0016; bv.segments = 2; bv.limit_method = 'ANGLE'
    bv.angle_limit = math.radians(35); bv.harden_normals = True
    bpy.ops.object.modifier_apply(modifier='B')
    for p in o.data.polygons: p.use_smooth = True
    o.data.set_sharp_from_angle(angle=math.radians(40))
    # Materiais: metal oxidado com desgaste, polímero fosco, madeira com veio.
    # Texturas pequenas geradas aqui, mapeadas por projeção em caixa.
    bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.cube_project(cube_size=0.35); bpy.ops.object.mode_set(mode='OBJECT')
    import numpy as np
    from PIL import Image
    rng = np.random.default_rng(7)
    def tex(kind, base):
        S = 256
        yy, xx = np.mgrid[0:S, 0:S] / S
        # ruído suave (pequeno ampliado com bicúbica, sem blocos)
        n = np.asarray(Image.fromarray((rng.random((16, 16)) * 255).astype(np.uint8)).resize((S, S), Image.BICUBIC), dtype=np.float32) / 255
        fine = rng.random((S, S))
        if kind == 'wood':
            v = 0.5 + 0.5 * np.sin((yy * 38 + np.sin(xx * 6) * 1.5 + n * 0.8) * math.pi)
            f = 0.78 + 0.22 * v + 0.05 * (fine - 0.5)
        elif kind == 'metal':
            # oxidação em manchas largas e desgaste claro suave nelas (sem pontilhado)
            f = 0.92 + 0.1 * (n - 0.5) + 0.02 * (fine - 0.5)
            f = np.where(n > 0.93, f * 1.08, f)
        else:
            f = 0.95 + 0.06 * (n - 0.5) + 0.02 * (fine - 0.5)
        img = np.clip(np.array(base)[None, None, :] * f[..., None], 0, 1)
        path = f'{OUT}/{name}_{kind}.png'
        Image.fromarray((img * 255).astype(np.uint8)).save(path)
        return path
    for m in o.data.materials:
        b = [nd for nd in m.node_tree.nodes if nd.type == 'BSDF_PRINCIPLED'][0]
        n = m.name.lower()
        c = b.inputs['Base Color'].default_value
        base = tuple(min(1, max(0.3, (x ** (1 / 2.2)) * 1.5)) for x in c[:3])
        if 'wood' in n:
            kind, metal, rough = 'wood', 0.0, 0.5
            base = (0.42, 0.22, 0.1) if 'dark' in n else (0.55, 0.32, 0.15)
        elif 'metal' in n:
            kind, metal, rough = 'metal', 0.85, 0.32
        else:
            kind, metal, rough = 'poly', 0.0, 0.62
        ti = m.node_tree.nodes.new('ShaderNodeTexImage'); ti.image = bpy.data.images.load(tex(kind, base))
        m.node_tree.links.new(ti.outputs['Color'], b.inputs['Base Color'])
        b.inputs['Metallic'].default_value = metal; b.inputs['Roughness'].default_value = rough
    o.name = name
    mz = bpy.data.objects.new('Muzzle', None); bpy.context.scene.collection.objects.link(mz)
    mz.location = (0, MUZZLE_Y, BORE_H)
    out = f'{DEST}/{name}.glb'
    bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', export_yup=True, export_animations=False, export_extras=False, export_image_format='JPEG', export_jpeg_quality=85)
    print('OUT', out, os.path.getsize(out), sum(len(p.vertices) - 2 for p in o.data.polygons))
