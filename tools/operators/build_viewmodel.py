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
    for p in o.data.polygons: p.use_smooth = True
    o.data.set_sharp_from_angle(angle=math.radians(32))
    for m in o.data.materials:
        b = [n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'][0]
        n = m.name.lower()
        if 'metal' in n:
            b.inputs['Metallic'].default_value = 0.8; b.inputs['Roughness'].default_value = 0.35
        elif 'wood' in n:
            b.inputs['Roughness'].default_value = 0.55
        else:
            b.inputs['Roughness'].default_value = 0.6
    o.name = name
    mz = bpy.data.objects.new('Muzzle', None); bpy.context.scene.collection.objects.link(mz)
    mz.location = (0, MUZZLE_Y, BORE_H)
    out = f'{DEST}/{name}.glb'
    bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', export_yup=True, export_animations=False, export_extras=False)
    print('OUT', out, os.path.getsize(out), sum(len(p.vertices) - 2 for p in o.data.polygons))
