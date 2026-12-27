import bpy, math, os
from mathutils import Vector, Matrix, Euler, Quaternion
DL=os.environ.get('GALPAO_ASSETS', os.path.expanduser('~/galpao-assets'))
OUT=os.environ.get('GALPAO_OUT', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'out'))
os.makedirs(OUT, exist_ok=True)

def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)

def load_base():
    bpy.ops.import_scene.gltf(filepath=f'{DL}/ubc/Superhero_Male_FullBody.gltf')
    for o in list(bpy.data.objects):
        if o.name.startswith('Icosphere'): bpy.data.objects.remove(o)
    arm=bpy.data.objects['Armature']
    return arm

def load_actions():
    keep={}
    for f in ['UAL1_Standard.glb','UAL2_Standard.glb']:
        before=set(bpy.data.objects); acts_before=set(bpy.data.actions)
        bpy.ops.import_scene.gltf(filepath=f'{DL}/{f}')
        for a in set(bpy.data.actions)-acts_before:
            a.use_fake_user=True
            keep.setdefault(a.name.split('.')[0], a)
        for o in set(bpy.data.objects)-before:
            bpy.data.objects.remove(o)
    return keep

def assign(arm, act):
    arm.animation_data_create()
    arm.animation_data.action=act
    try:
        if act.slots: arm.animation_data.action_slot=act.slots[0]
    except Exception as e: print('slot', e)

def setup_render(w=480,h=640,samples=12):
    sc=bpy.context.scene
    sc.render.engine='CYCLES'; sc.cycles.device='CPU'; sc.cycles.samples=samples
    sc.cycles.use_denoising=False
    sc.render.resolution_x=w; sc.render.resolution_y=h; sc.render.film_transparent=False
    world=bpy.data.worlds.new('w'); sc.world=world; world.use_nodes=True
    world.node_tree.nodes['Background'].inputs[0].default_value=(0.45,0.47,0.5,1); world.node_tree.nodes['Background'].inputs[1].default_value=0.8
    sun=bpy.data.lights.new('sun','SUN'); sun.energy=3.5
    so=bpy.data.objects.new('sun',sun); sc.collection.objects.link(so); so.rotation_euler=(math.radians(50),0,math.radians(-30))
    cam=bpy.data.cameras.new('cam'); cam.lens=50
    co=bpy.data.objects.new('cam',cam); sc.collection.objects.link(co); sc.camera=co
    return co

def look(co, pos, target):
    co.location=Vector(pos)
    d=Vector(target)-Vector(pos)
    co.rotation_euler=d.to_track_quat('-Z','Y').to_euler()

def render(path):
    bpy.context.scene.render.filepath=path
    bpy.ops.render.render(write_still=True)
