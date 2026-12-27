# Pose de fuzil: IK nos braços, torção do tronco, dedos fechados.
import sys, os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import *

RIFLES={
  # unidades do modelo: x = cano (+), z = cima. bore_z medido na boca do cano
  'ar': dict(file='AssaultRifle2_1.glb', scale=0.165, grip=(-0.05,-0.55), hand=(1.45,-0.18), butt=-1.52),
  'ak': dict(file='AssaultRifle_1.glb', scale=0.18, grip=(-0.02,-0.55), hand=(1.55,-0.15), butt=-0.9),
}
P=dict(butt=(-0.13,-0.10,1.42), twist=-24.0, pole_r=(-0.65,0.25,0.9), pole_l=(0.45,-0.25,0.85), pa_r=-90.0, pa_l=-90.0,
       r_x=(-1,0,0.2), r_y=(0,-0.65,-0.75), l_x=(0.3,0,1), l_y=(-0.6,-0.8,0.1), wr=0.075, wl=0.07, curl_r=55, curl_l=45, thumb=20)

def empty(name, parent=None, loc=(0,0,0)):
    e=bpy.data.objects.new(name,None); bpy.context.scene.collection.objects.link(e)
    e.empty_display_size=0.05; e.parent=parent; e.location=Vector(loc); return e

def orient(xv, yv):
    x=Vector(xv).normalized(); y=Vector(yv); y=(y-x*x.dot(y)).normalized(); z=x.cross(y)
    m=Matrix((x,y,z)).transposed(); return m.to_4x4()

def import_rifle(kind):
    r=RIFLES[kind]; before=set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=f'{DL}/{r["file"]}')
    obj=[o for o in set(bpy.data.objects)-before if o.type=='MESH'][0]
    # zera a origem: bore z na boca do cano
    vs=[obj.matrix_world@v.co for v in obj.data.vertices]
    mx=max(v.x for v in vs); tip=[v for v in vs if v.x>mx-0.06]; bore=sum(v.z for v in tip)/len(tip)
    yc=sum(v.y for v in vs)/len(vs)
    bpy.ops.object.select_all(action='DESELECT'); obj.select_set(True); bpy.context.view_layer.objects.active=obj
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    for v in obj.data.vertices: v.co.z-=bore; v.co.y-=yc
    obj.data.update()
    return obj, r, mx

def build_pose(arm, kind='ar', p=P):
    rifle, r, mx = import_rifle(kind)
    s=r['scale']
    # quadro do fuzil no espaço do personagem (frente = -Y): fuzil +X -> -Y, +Z -> +Z, +Y -> +X
    basis=Matrix(((0,1,0),(-1,0,0),(0,0,1))).to_4x4()
    ctrl=empty('rifle_ctrl')
    c=ctrl.constraints.new('COPY_LOCATION'); c.target=arm; c.subtarget='spine_03'; c.head_tail=1.0; c.use_offset=True
    sp=arm.matrix_world@arm.data.bones['spine_03'].tail_local
    butt=Vector(p['butt'])
    # origem do fuzil tal que o ponto da coronha caia em `butt`
    origin=butt - (basis.to_3x3()@Vector((r['butt']*s,0,0)))
    ctrl.location=origin-sp
    rifle.parent=ctrl; rifle.matrix_parent_inverse=Matrix.Identity(4)
    rifle.matrix_basis=basis@Matrix.Diagonal((s,s,s,1))
    def local(pt): return basis.to_3x3()@(Vector(pt)*s)
    gr=local((r['grip'][0],0,r['grip'][1])); hg=local((r['hand'][0],0,r['hand'][1]))
    Rr=orient(p['r_x'],p['r_y']); Rl=orient(p['l_x'],p['l_y'])
    # punho = centro da mão recuado ao longo da direção dos dedos
    tr=empty('t_r',ctrl); tr.matrix_basis=Matrix.Translation(gr - Rr.to_3x3()@Vector((0,p['wr'],0)) - Rr.to_3x3()@Vector((0.02,0,0)))@Rr
    tl=empty('t_l',ctrl); tl.matrix_basis=Matrix.Translation(hg - Rl.to_3x3()@Vector((0,p['wl'],0)) - Rl.to_3x3()@Vector((0.03,0,0)))@Rl
    pr=empty('pole_r',ctrl,Vector(p['pole_r'])-origin+sp*0); pl=empty('pole_l',ctrl,Vector(p['pole_l'])-origin)
    pr.location=Vector(p['pole_r'])-ctrl.location-sp; pl.location=Vector(p['pole_l'])-ctrl.location-sp
    pb=arm.pose.bones
    for side,t,pole,pa in (('r',tr,pr,p['pa_r']),('l',tl,pl,p['pa_l'])):
        ik=pb[f'lowerarm_{side}'].constraints.new('IK'); ik.target=t; ik.pole_target=pole; ik.pole_angle=math.radians(pa); ik.chain_count=2
        cr=pb[f'hand_{side}'].constraints.new('COPY_ROTATION'); cr.target=t
    # torção do tronco (ombro esquerdo à frente) e contra-torção do pescoço/cabeça
    tw=empty('twist'); tw.rotation_euler=(0,math.radians(p['twist']/3),0)
    ctw=empty('ctwist'); ctw.rotation_euler=(0,math.radians(-p['twist']/2),0)
    for n,e in (('spine_01',tw),('spine_02',tw),('spine_03',tw),('neck_01',ctw),('Head',ctw)):
        cc=pb[n].constraints.new('COPY_ROTATION'); cc.target=e; cc.mix_mode='AFTER'; cc.owner_space='LOCAL'; cc.target_space='LOCAL'
    # dedos fechados
    for side,curl in (('r',p['curl_r']),('l',p['curl_l'])):
        ce=empty(f'curl_{side}'); ce.rotation_euler=(math.radians(curl),0,0)
        te=empty(f'curlt_{side}'); te.rotation_euler=(math.radians(p['thumb']),0,0)
        for f in ('index','middle','ring','pinky'):
            for i in (1,2,3):
                cc=pb[f'{f}_0{i}_{side}'].constraints.new('COPY_ROTATION'); cc.target=ce; cc.mix_mode='AFTER'; cc.owner_space='LOCAL'; cc.target_space='LOCAL'
        for i in (2,3):
            cc=pb[f'thumb_0{i}_{side}'].constraints.new('COPY_ROTATION'); cc.target=te; cc.mix_mode='AFTER'; cc.owner_space='LOCAL'; cc.target_space='LOCAL'
    return rifle, ctrl
