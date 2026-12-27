import sys, os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import *
from PIL import Image
reset()
team=os.environ.get('TEAM','ct')
bpy.ops.import_scene.gltf(filepath=os.environ.get('GLB',f'{OUT}/models/operator_{team}.glb'))
arm=[o for o in bpy.data.objects if o.type=='ARMATURE'][0]
print('actions',[a.name for a in bpy.data.actions])
co=setup_render(400,520,10)
sc=bpy.context.scene
shots=[('Idle',10,(0,-3.0,1.3),(0,0,1.0)),('Idle',10,(2.2,1.9,1.4),(0,0,1.0)),('Idle',10,(1.4,-0.9,1.75),(0,-0.1,1.45)),
       ('Run',6,(2.6,-1.6,1.2),(0,0,0.95)),('CrouchWalk',10,(2.4,-1.8,1.0),(0,0,0.7)),('Death',56,(2.2,-2.4,1.6),(0,0.3,0.3))]
ims=[]
for i,(clip,fr,pos,tgt) in enumerate(shots):
    a=bpy.data.actions[clip]; assign(arm,a); sc.frame_set(fr)
    co.data.lens=50 if i!=2 else 85
    look(co,pos,tgt); render(f'{OUT}/p{i}.png'); ims.append(Image.open(f'{OUT}/p{i}.png').convert('RGB'))
c=Image.new('RGB',(1200,1040)); [c.paste(im,(400*(i%3),520*(i//3))) for i,im in enumerate(ims)]; c.save(f'{OUT}/preview_{team}.jpg',quality=88)
