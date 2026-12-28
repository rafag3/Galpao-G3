# Monta um operador (TR ou CT) do Galpão G3 a partir de bases CC0 do Quaternius:
#   corpo: Universal Base Characters (Superhero_Male), animações: Universal Animation Library 1 e 2,
#   fuzis: Ultimate Guns. Roupa e equipamento são originais, feitos aqui.
# Uso: TEAM=ct|tr /home/user/bpyenv/bin/python build_operator.py
import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np
from PIL import Image
from rig import *
import bmesh

TEAM = os.environ.get('TEAM', 'ct')
DEST = os.environ.get('DEST', os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'public', 'models'))
TEX = 1024

LOOK = {
    # CT: azul vivo (cor do time no HUD); TR: areia e laranja. Os dois têm de
    # se separar de longe e na sombra, então diferem em matiz E em claridade.
    'ct': dict(
        rifle='ar',
        shirt=[(0.2, 0.36, 0.68), (0.26, 0.44, 0.78), (0.15, 0.28, 0.56)], camo='digital',
        pants=[(0.18, 0.31, 0.6), (0.24, 0.39, 0.7), (0.13, 0.24, 0.5)],
        gloves=(0.08, 0.09, 0.12), boots=(0.08, 0.09, 0.11), sleeve=0.69,
        vest=(0.2, 0.27, 0.4), pouch=(0.17, 0.23, 0.35), helmet=(0.18, 0.27, 0.45),
        pads=(0.1, 0.12, 0.16), strap=(0.08, 0.09, 0.12), lens=(0.85, 0.55, 0.12), belt=(0.1, 0.11, 0.14),
        patch=(0.15, 0.55, 1.0),
    ),
    'tr': dict(
        rifle='ak',
        shirt=[(0.72, 0.6, 0.42), (0.78, 0.66, 0.47), (0.64, 0.53, 0.37)], camo='solid',
        pants=[(0.66, 0.55, 0.38), (0.52, 0.41, 0.27), (0.76, 0.66, 0.48)],
        gloves=(0.4, 0.27, 0.15), boots=(0.32, 0.22, 0.13), sleeve=0.5,
        vest=(0.6, 0.34, 0.14), pouch=(0.52, 0.3, 0.13), mask=(0.07, 0.07, 0.075), scarf=(0.9, 0.48, 0.15),
        pack=(0.5, 0.36, 0.2), pads=(0.3, 0.2, 0.12), strap=(0.3, 0.2, 0.11), belt=(0.3, 0.2, 0.11),
        patch=(1.0, 0.45, 0.1),
    ),
}[TEAM]

CLIPS = [('Idle', 'Idle_Loop'), ('Walk', 'Walk_Loop'), ('Run', 'Jog_Fwd_Loop'), ('Sprint', 'Sprint_Loop'),
         ('CrouchIdle', 'Crouch_Idle_Loop'), ('CrouchWalk', 'Crouch_Fwd_Loop'), ('Death', 'Death01')]

# ---------------------------------------------------------------- ruído 3D
def hash3(i):
    return np.modf(np.sin(i[..., 0] * 127.1 + i[..., 1] * 311.7 + i[..., 2] * 74.7) * 43758.5453)[0] % 1.0

def vnoise(p, scale):
    q = p * scale
    i = np.floor(q); f = q - i
    f = f * f * (3 - 2 * f)
    out = 0
    for dx in (0, 1):
        for dy in (0, 1):
            for dz in (0, 1):
                w = (f[..., 0] if dx else 1 - f[..., 0]) * (f[..., 1] if dy else 1 - f[..., 1]) * (f[..., 2] if dz else 1 - f[..., 2])
                out = out + w * hash3(i + np.array([dx, dy, dz]))
    return out

def fbm(p, scale, octaves=3):
    s, a, t = scale, 1.0, 0
    for _ in range(octaves):
        t = t + a * vnoise(p, s); s *= 2.03; a *= 0.5
    return t / (2 - 2 ** (1 - octaves))

# ---------------------------------------------------------------- regiões (pose de repouso, metros, frente = -Y)
EYE = None  # (x, y, z) do centro dos olhos

def region(x, y, z):
    """0 pele, 1 camisa, 2 calça, 3 luva, 4 bota, 5 balaclava."""
    ax = np.abs(x)
    r = np.zeros_like(z, dtype=np.int8)
    shirt = (z >= 0.985) & ((z < 1.535) | ((ax > 0.125) & (z < 1.64))) & (ax < LOOK['sleeve'])
    r[shirt] = 1
    r[(z >= 0.15) & (z < 0.985)] = 2
    r[z < 0.15] = 4
    r[(ax >= 0.69) & (z > 1.2)] = 3
    if TEAM == 'tr':
        head = (z >= 1.5) & (ax < 0.115)
        ex, ey, ez = EYE
        eyes = (np.abs(z - ez) < 0.021) & (ax < 0.068) & (y < ey + 0.035)
        r[head & ~eyes] = 5
    return r

def colorize(reg, p, base_rgb):
    """Cor final por pixel/vértice. base_rgb = textura de pele original (N,3)."""
    out = base_rgb.copy()
    n_hi = vnoise(p, 260.0)  # trama do tecido
    def cloth(mask, cols, kind):
        if not mask.any():
            return
        pp = p[mask]
        cols = np.array(cols)
        if kind == 'digital':
            q = np.floor(pp / 0.018) * 0.018
            v = fbm(q, 9.0, 2)
            idx = np.where(v < 0.42, 2, np.where(v > 0.6, 1, 0))
            c = cols[idx]
        elif kind == 'blotch':
            v = fbm(pp, 6.0, 3)
            idx = np.where(v < 0.4, 1, np.where(v > 0.62, 2, 0))
            c = cols[idx]
        else:
            v = fbm(pp, 7.0, 2)
            c = cols[0] * (0.92 + 0.16 * v)[:, None]
        c = c * (0.94 + 0.12 * n_hi[mask])[:, None]
        out[mask] = c
    cloth(reg == 1, LOOK['shirt'], LOOK['camo'])
    cloth(reg == 2, LOOK['pants'], 'blotch' if TEAM == 'tr' else LOOK['camo'])
    cloth(reg == 3, [LOOK['gloves']], 'solid')
    cloth(reg == 4, [LOOK['boots']], 'solid')
    if TEAM == 'tr':
        m = reg == 5
        if m.any():
            pp = p[m]
            rib = 0.9 + 0.1 * np.sin(pp[:, 2] * 900.0) * vnoise(pp, 40)  # malha canelada
            out[m] = np.array(LOOK['mask']) * (rib * (0.92 + 0.16 * n_hi[m]))[:, None]
        # punho da manga dobrada
        ax = np.abs(p[:, 0])
        cuff = (reg == 1) & (ax > LOOK['sleeve'] - 0.045)
        out[cuff] = out[cuff] * 0.82
    return np.clip(out, 0, 1)

# ---------------------------------------------------------------- textura do corpo
def bake_body_textures(body):
    me = body.data
    me.calc_loop_triangles()
    uv = me.uv_layers.active.data
    src = np.asarray(Image.open(f'{DL}/ubc/T_Superhero_Male_Dark.png').convert('RGB').resize((TEX, TEX), Image.LANCZOS), dtype=np.float32) / 255
    nrm = np.asarray(Image.open(f'{DL}/ubc/T_Superhero_Male_Normal.png').convert('RGB').resize((TEX, TEX), Image.LANCZOS), dtype=np.float32) / 255
    pos = np.zeros((TEX, TEX, 3), np.float32)
    filled = np.zeros((TEX, TEX), bool)
    co = np.array([v.co[:] for v in me.vertices], np.float32)
    for t in me.loop_triangles:
        uvs = np.array([uv[l].uv[:] for l in t.loops]) * TEX
        uvs[:, 1] = TEX - uvs[:, 1]  # imagem: y para baixo
        ps = co[list(t.vertices)]
        x0, y0 = np.floor(uvs.min(0)).astype(int); x1, y1 = np.ceil(uvs.max(0)).astype(int)
        x0, y0 = max(x0, 0), max(y0, 0); x1, y1 = min(x1, TEX - 1), min(y1, TEX - 1)
        if x1 < x0 or y1 < y0:
            continue
        gx, gy = np.meshgrid(np.arange(x0, x1 + 1) + 0.5, np.arange(y0, y1 + 1) + 0.5)
        (ax_, ay), (bx, by), (cx, cy) = uvs
        d = (by - cy) * (ax_ - cx) + (cx - bx) * (ay - cy)
        if abs(d) < 1e-9:
            continue
        w0 = ((by - cy) * (gx - cx) + (cx - bx) * (gy - cy)) / d
        w1 = ((cy - ay) * (gx - cx) + (ax_ - cx) * (gy - cy)) / d
        w2 = 1 - w0 - w1
        m = (w0 >= -0.02) & (w1 >= -0.02) & (w2 >= -0.02)
        if not m.any():
            continue
        P = w0[..., None] * ps[0] + w1[..., None] * ps[1] + w2[..., None] * ps[2]
        sl = (slice(y0, y1 + 1), slice(x0, x1 + 1))
        pos[sl][m] = P[m]; filled[sl][m] = True
    # margem para as costuras do UV
    for _ in range(160):
        if filled.all():
            break
        for sh in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            nb = np.roll(filled, sh, (0, 1)); npos = np.roll(pos, sh, (0, 1))
            add = nb & ~filled
            pos[add] = npos[add]; filled |= add
    flat = pos.reshape(-1, 3)
    reg = region(flat[:, 0], flat[:, 1], flat[:, 2])
    col = colorize(reg, flat, src.reshape(-1, 3)).reshape(TEX, TEX, 3)
    nn = nrm.reshape(-1, 3).copy()
    cl = reg != 0
    # tecido: sem a musculatura do normal map, só a trama
    wv = vnoise(flat[cl], 300.0)
    nn[cl] = np.stack([0.5 + 0.04 * (wv - 0.5), 0.5 + 0.04 * (vnoise(flat[cl] + 3.1, 300.0) - 0.5), np.ones_like(wv)], 1)
    nn = nn.reshape(TEX, TEX, 3)
    Image.fromarray((col * 255).astype(np.uint8)).save(f'{OUT}/{TEAM}_body.png')
    Image.fromarray((nn * 255).astype(np.uint8)).save(f'{OUT}/{TEAM}_body_n.png')
    return f'{OUT}/{TEAM}_body.png', f'{OUT}/{TEAM}_body_n.png'

def body_material(body, cpath, npath):
    mat = bpy.data.materials.new(f'op_{TEAM}_body'); mat.use_nodes = True
    nt = mat.node_tree; b = nt.nodes['Principled BSDF']
    ti = nt.nodes.new('ShaderNodeTexImage'); ti.image = bpy.data.images.load(cpath)
    nt.links.new(ti.outputs['Color'], b.inputs['Base Color'])
    tn = nt.nodes.new('ShaderNodeTexImage'); tn.image = bpy.data.images.load(npath); tn.image.colorspace_settings.name = 'Non-Color'
    nm = nt.nodes.new('ShaderNodeNormalMap'); nt.links.new(tn.outputs['Color'], nm.inputs['Color']); nt.links.new(nm.outputs['Normal'], b.inputs['Normal'])
    b.inputs['Roughness'].default_value = 0.8
    b.inputs['Metallic'].default_value = 0.0
    body.data.materials.clear(); body.data.materials.append(mat)

def offset_cloth(body):
    me = body.data
    co0 = np.array([v.co[:] for v in me.vertices])
    reg = region(co0[:, 0], co0[:, 1], co0[:, 2])
    # tira a musculatura sob o tecido (suaviza só vértices de roupa longe da pele)
    bm = bmesh.new(); bm.from_mesh(me)
    bm.verts.ensure_lookup_table()
    cloth = [v for v in bm.verts if reg[v.index] in (1, 2) and all(reg[e.other_vert(v).index] in (1, 2) for e in v.link_edges)]
    for _ in range(5):
        bmesh.ops.smooth_vert(bm, verts=cloth, factor=0.5, use_axis_x=True, use_axis_y=True, use_axis_z=True)
    bm.to_mesh(me); bm.free(); me.update()
    co = np.array([v.co[:] for v in me.vertices]); no = np.array([v.normal[:] for v in me.vertices])
    off = np.select([reg == 1, reg == 2, reg == 3, reg == 4, reg == 5], [0.012, 0.014, 0.003, 0.016, 0.005], 0.0)
    new = co + no * off[:, None]
    for v, c in zip(me.vertices, new):
        v.co = c
    me.update()

# ---------------------------------------------------------------- equipamento
# Cores do equipamento numa paleta (textura sRGB pequena): linha = cor, coluna = variação de tom.
GEAR = []
PALETTE = []
PAL = 16

def pal_index(rgb):
    rgb = tuple(round(c, 4) for c in rgb)
    if rgb not in PALETTE:
        PALETTE.append(rgb)
    return PALETTE.index(rgb)

def palette_image():
    px = 8
    img = np.zeros((PAL * px, PAL * px, 3), np.float32)
    for r, c in enumerate(PALETTE):
        for k in range(PAL):
            f = 0.86 + 0.28 * k / (PAL - 1)
            img[r * px:(r + 1) * px, k * px:(k + 1) * px] = np.clip(np.array(c) * f, 0, 1)
    path = f'{OUT}/{TEAM}_gear.png'
    Image.fromarray((img * 255).astype(np.uint8)).save(path)
    return path

def set_uv(o, rows, noise=0.0):
    """rows: índice da paleta por face (int ou lista)."""
    me = o.data
    while me.uv_layers:
        me.uv_layers.remove(me.uv_layers[0])
    uvl = me.uv_layers.new(name='UVMap')
    for poly in me.polygons:
        row = rows if isinstance(rows, int) else rows[poly.index]
        k = 0.5
        if noise:
            k = 0.5 + (hash3(np.array(poly.center[:]) * 41.0) - 0.5) * noise * 2
        col = min(PAL - 1, max(0, int(k * PAL)))
        u = (col + 0.5) / PAL; v = 1 - (row + 0.5) / PAL
        for li in poly.loop_indices:
            uvl.data[li].uv = (u, v)

def tag(o, rgb, noise=0.0, sharp=35):
    set_uv(o, pal_index(rgb), noise)
    for poly in o.data.polygons:
        poly.use_smooth = True
    try:
        o.data.set_sharp_from_angle(angle=math.radians(sharp))
    except Exception as e:
        print('sharp', e)
    GEAR.append(o)

def link(o):
    bpy.context.scene.collection.objects.link(o)
    return o

def activate(o):
    bpy.ops.object.select_all(action='DESELECT'); o.select_set(True); bpy.context.view_layer.objects.active = o

def apply_all(o, keep=('ARMATURE',)):
    activate(o)
    for m in list(o.modifiers):
        if m.type not in keep:
            bpy.ops.object.modifier_apply(modifier=m.name)

TORSO = ('pelvis', 'spine_01', 'spine_02', 'spine_03')

def skin_from(o, body, arm, allowed=TORSO):
    """Pesos copiados do corpo (face mais próxima, interpolado), só dos ossos permitidos."""
    activate(o)
    dt = o.modifiers.new('DT', 'DATA_TRANSFER'); dt.object = body
    dt.use_vert_data = True; dt.data_types_verts = {'VGROUP_WEIGHTS'}; dt.vert_mapping = 'POLYINTERP_NEAREST'
    dt.layers_vgroup_select_src = 'ALL'; dt.layers_vgroup_select_dst = 'NAME'
    bpy.ops.object.datalayout_transfer(modifier='DT')
    bpy.ops.object.modifier_apply(modifier='DT')
    for g in list(o.vertex_groups):
        if g.name not in allowed:
            o.vertex_groups.remove(g)
    if not o.vertex_groups:
        g = o.vertex_groups.new(name=allowed[0]); g.add(list(range(len(o.data.vertices))), 1.0, 'REPLACE')
    bpy.ops.object.vertex_group_normalize_all(lock_active=False)
    # vértice sem peso nenhum vai para o primeiro osso
    g0 = o.vertex_groups[0]
    for v in o.data.vertices:
        if sum(gw.weight for gw in v.groups) < 1e-4:
            g0.add([v.index], 1.0, 'REPLACE')
    m = o.modifiers.new('Armature', 'ARMATURE'); m.object = arm
    o.parent = arm

def grid(name, x0, x1, z0, z1, y, nx, nz, horizontal=False):
    bm = bmesh.new()
    vs = []
    for j in range(nz + 1):
        row = []
        for i in range(nx + 1):
            u = x0 + (x1 - x0) * i / nx; w = z0 + (z1 - z0) * j / nz
            row.append(bm.verts.new((u, w, y) if horizontal else (u, y, w)))
        vs.append(row)
    for j in range(nz):
        for i in range(nx):
            bm.faces.new((vs[j][i], vs[j][i + 1], vs[j + 1][i + 1], vs[j + 1][i]))
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    return link(bpy.data.objects.new(name, me))

def wrap(o, body, offset, thick, mode='NEAREST_SURFACEPOINT', axis=None, neg=False, smooth=0):
    sw = o.modifiers.new('SW', 'SHRINKWRAP'); sw.target = body; sw.offset = offset; sw.wrap_method = mode
    if mode == 'PROJECT':
        sw.use_project_x = axis == 'X'; sw.use_project_y = axis == 'Y'; sw.use_project_z = axis == 'Z'
        sw.use_negative_direction = True; sw.use_positive_direction = True
    if smooth:
        sm = o.modifiers.new('SM', 'SMOOTH'); sm.iterations = smooth; sm.factor = 0.5
    if thick:
        s = o.modifiers.new('S', 'SOLIDIFY'); s.thickness = thick; s.offset = 1.0; s.use_even_offset = True
    apply_all(o)
    return o

def band(name, z0, z1, radius, cy=0.0, segs=28, rings=3, keep=None):
    bpy.ops.mesh.primitive_cylinder_add(radius=radius, depth=z1 - z0, location=(0, cy, (z0 + z1) / 2), vertices=segs, end_fill_type='NOTHING')
    o = bpy.context.active_object; o.name = name
    bm = bmesh.new(); bm.from_mesh(o.data)
    vert_edges = [e for e in bm.edges if abs(e.verts[0].co.z - e.verts[1].co.z) > 1e-4]
    bmesh.ops.subdivide_edges(bm, edges=vert_edges, cuts=rings, use_grid_fill=False)
    if keep:
        kill = [f for f in bm.faces if not keep(*f.calc_center_median())]
        bmesh.ops.delete(bm, geom=kill, context='FACES')
    # normais para fora
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    bm.to_mesh(o.data); bm.free()
    return o

def apply_scale(o):
    activate(o); bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)

def rigid(o, arm, bone):
    o.vertex_groups.clear()
    g = o.vertex_groups.new(name=bone)
    g.add(list(range(len(o.data.vertices))), 1.0, 'REPLACE')
    m = o.modifiers.new('Armature', 'ARMATURE'); m.object = arm
    o.parent = arm

def box(name, size, loc, bevel=0.3, rot=(0, 0, 0), segs=2):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc, rotation=rot)
    o = bpy.context.active_object; o.name = name
    o.scale = size
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    if bevel:
        b = o.modifiers.new('B', 'BEVEL'); b.width = min(size) * bevel; b.segments = segs; b.limit_method = 'NONE'
        bpy.ops.object.modifier_apply(modifier='B')
    return o

def cyl(name, r, depth, loc, rot=(0, 0, 0), verts=12):
    bpy.ops.mesh.primitive_cylinder_add(radius=r, depth=depth, location=loc, rotation=rot, vertices=verts)
    o = bpy.context.active_object; o.name = name
    return o

def surf_y(body, x, z, front=True):
    """y da superfície do corpo avaliado (com roupa) na frente ou nas costas, por raio."""
    deps = bpy.context.evaluated_depsgraph_get()
    ev = body.evaluated_get(deps)
    mw = ev.matrix_world; inv = mw.inverted()
    o = Vector((x, -1.0 if front else 1.0, z)); d = Vector((0, 1 if front else -1, 0))
    ok, loc, n, i = ev.ray_cast(inv @ o, inv.to_3x3() @ d)
    return (mw @ loc).y if ok else (-0.12 if front else 0.12)

def build_gear(body, arm):
    # cinto e fivela
    o = band('belt', 0.965, 1.03, 0.22, 0.02, 32, 1); o.scale.y = 0.8; apply_scale(o); o = wrap(o, body, 0.012, 0.014); skin_from(o, body, arm, ('pelvis', 'spine_01', 'thigh_l', 'thigh_r')); tag(o, LOOK['belt'], 0.1)
    y = surf_y(body, 0.0, 0.995) - 0.012
    o = box('buckle', (0.05, 0.014, 0.04), (0.0, y, 0.995), 0.2); rigid(o, arm, 'pelvis'); tag(o, LOOK['strap'])
    # joelheiras
    for s in (-1, 1):
        kx = 0.114 * s
        o = wrap(grid(f'knee{s}', kx - 0.05, kx + 0.05, 0.47, 0.6, -0.15, 4, 5), body, 0.012, 0.018)
        skin_from(o, body, arm, ('calf_l', 'thigh_l') if s > 0 else ('calf_r', 'thigh_r')); tag(o, LOOK['pads'], 0.15)
    for s, side in ((-1, 'r'), (1, 'l')):
        fx = 0.114 * s
        o = band(f'bootcuff{side}', 0.1, 0.2, 0.08, 0.03, 16, 2, keep=None); o.location.x = fx
        activate(o); bpy.ops.object.transform_apply(location=True)
        o = wrap(o, body, 0.008, 0.012); skin_from(o, body, arm, (f'calf_{side}', f'foot_{side}')); tag(o, LOOK['boots'], 0.1)
        o = box(f'heel{side}', (0.1, 0.17, 0.026), (fx, 0.005, 0.009), 0.25); rigid(o, arm, f'foot_{side}'); tag(o, LOOK['strap'])
        o = box(f'toe{side}', (0.095, 0.085, 0.022), (fx, -0.12, 0.007), 0.3); rigid(o, arm, f'ball_{side}'); tag(o, LOOK['strap'])
    # braçadeira da cor do time (identifica de longe e de costas)
    for sx, side in ((-1, 'r'), (1, 'l')):
        o = band(f'armband{side}', -0.035, 0.035, 0.075, 0.0, 16, 1)
        o.rotation_euler = (0, math.radians(90), 0); o.location = (sx * 0.33, 0.065, 1.456)
        activate(o); bpy.ops.object.transform_apply(location=True, rotation=True)
        o = wrap(o, body, 0.006, 0.01); skin_from(o, body, arm, (f'upperarm_{side}',)); tag(o, LOOK['patch'], 0.05)
    def straps(width, x, z_top, thick):
        for sx in (-1, 1):
            bm = bmesh.new(); rows = []
            n = 10
            for k in range(n + 1):
                a = math.pi * k / n  # da frente (y-) às costas (y+) passando por cima do ombro
                y = -math.cos(a) * 0.13; z = 1.37 + math.sin(a) * (z_top - 1.37)
                rows.append([bm.verts.new((sx * x - width / 2, y, z)), bm.verts.new((sx * x + width / 2, y, z))])
            for k in range(n):
                bm.faces.new((rows[k][0], rows[k][1], rows[k + 1][1], rows[k + 1][0]))
            me = bpy.data.meshes.new('strap'); bm.to_mesh(me); bm.free()
            o = link(bpy.data.objects.new(f'strap{sx}', me))
            o = wrap(o, body, 0.02, thick)
            skin_from(o, body, arm, ('spine_03', 'spine_02', 'neck_01')); tag(o, LOOK['strap'] if TEAM == 'tr' else LOOK['vest'], 0.1)
    if TEAM == 'ct':
        # porta-placas: placa da frente e das costas, faixa lateral e alças
        for nm, yy, z0, z1 in (('front', -0.25, 1.11, 1.43), ('back', 0.25, 1.1, 1.45)):
            o = grid(nm, -0.155, 0.155, z0, z1, yy, 6, 7)
            for v in o.data.vertices:  # cantos de cima chanfrados
                if v.co.z > z1 - 0.05 and abs(v.co.x) > 0.1:
                    v.co.x *= 0.82
            o = wrap(o, body, 0.034, 0.028, smooth=4)
            skin_from(o, body, arm); tag(o, LOOK['vest'], 0.12)
        o = band('cummer', 1.08, 1.26, 0.22, 0.0, 32, 3); o.scale.y = 0.75; apply_scale(o); o = wrap(o, body, 0.02, 0.016, smooth=2); skin_from(o, body, arm); tag(o, LOOK['vest'], 0.12)
        straps(0.055, 0.1, 1.55, 0.016)
        # bolsos de carregador (3), rádio e antena
        for i, x in enumerate((-0.072, 0.0, 0.072)):
            y = surf_y(body, x, 1.2) - 0.034 - 0.028 - 0.024
            o = box(f'mag{i}', (0.064, 0.048, 0.1), (x, y, 1.19), 0.22); rigid(o, arm, 'spine_02'); tag(o, LOOK['pouch'], 0.1)
            o = box(f'flap{i}', (0.066, 0.05, 0.022), (x, y, 1.245), 0.3); rigid(o, arm, 'spine_02'); tag(o, LOOK['strap'])
        y = surf_y(body, 0.1, 1.36) - 0.034 - 0.028 - 0.018
        o = box('radio', (0.05, 0.036, 0.075), (0.105, y, 1.36), 0.25); rigid(o, arm, 'spine_03'); tag(o, LOOK['strap'])
        o = cyl('ant', 0.005, 0.13, (0.12, y + 0.004, 1.45)); rigid(o, arm, 'spine_03'); tag(o, LOOK['strap'])
        # coldre na coxa direita
        o = box('holster', (0.05, 0.075, 0.15), (-0.19, 0.0, 0.78), 0.25); rigid(o, arm, 'thigh_r'); tag(o, LOOK['strap'])
        o = box('grip', (0.03, 0.03, 0.06), (-0.19, 0.01, 0.875), 0.3); rigid(o, arm, 'thigh_r'); tag(o, LOOK['strap'])
        # capacete
        hv = [v.co for v in body.data.vertices if v.co.z > 1.62]
        cx = sum(v.x for v in hv) / len(hv); cy = sum(v.y for v in hv) / len(hv)
        top = max(v.z for v in hv); rx = max(abs(v.x - cx) for v in hv)
        r = rx * 1.13; cz = top - r * 0.95 + 0.012
        bpy.ops.mesh.primitive_uv_sphere_add(radius=r, location=(cx, cy + 0.006, cz), segments=24, ring_count=14)
        h = bpy.context.active_object; h.name = 'helmet'; h.scale = (1.0, 1.1, 0.96)
        bpy.ops.object.transform_apply(scale=True)
        bm = bmesh.new(); bm.from_mesh(h.data)
        n = Vector((0, 0.32, 1)).normalized()  # testa mais alta, nuca mais baixa
        bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=Vector((cx, cy, cz - 0.01)), plane_no=n, clear_inner=True)
        # recorte das orelhas (helmet "high cut")
        bm.to_mesh(h.data); bm.free()
        s = h.modifiers.new('S', 'SOLIDIFY'); s.thickness = 0.012; s.offset = 1
        apply_all(h); rigid(h, arm, 'Head'); tag(h, LOOK['helmet'], 0.08, 60)
        for sx in (-1, 1):  # trilhos laterais e protetores auriculares
            o = box(f'rail{sx}', (0.012, 0.075, 0.02), (cx + sx * (r + 0.003), cy + 0.012, cz + 0.004), 0.2); rigid(o, arm, 'Head'); tag(o, LOOK['strap'])
            o = cyl(f'ear{sx}', 0.036, 0.032, (cx + sx * (rx + 0.016), cy + 0.012, cz - 0.05), (0, math.pi / 2, 0), 16); rigid(o, arm, 'Head'); tag(o, LOOK['strap'], 0, 40)
        o = box('nvg', (0.045, 0.02, 0.032), (cx, cy - r * 1.1 + 0.002, cz + 0.045), 0.25); rigid(o, arm, 'Head'); tag(o, LOOK['strap'])
        # óculos táticos
        ex, ey, ez = EYE
        o = box('lens', (0.112, 0.012, 0.03), (cx, ey - 0.02, ez + 0.002), 0.45, segs=3); rigid(o, arm, 'Head'); tag(o, LOOK['lens'], 0, 60)
    else:
        # colete de peito (só frente) com 4 bolsos, alças e lenço
        o = grid('rig', -0.16, 0.16, 1.08, 1.3, -0.25, 6, 5)
        o = wrap(o, body, 0.022, 0.018, smooth=3); skin_from(o, body, arm); tag(o, LOOK['vest'], 0.12)
        o = band('rigband', 1.09, 1.15, 0.22, 0.0, 32, 1, keep=lambda x, y, z: y > -0.05); o.scale.y = 0.75; apply_scale(o); o = wrap(o, body, 0.015, 0.01); skin_from(o, body, arm); tag(o, LOOK['strap'], 0.1)
        straps(0.04, 0.09, 1.55, 0.012)
        for i, x in enumerate((-0.105, -0.035, 0.035, 0.105)):
            y = surf_y(body, x, 1.19) - 0.022 - 0.018 - 0.022
            o = box(f'mag{i}', (0.062, 0.044, 0.105), (x, y, 1.17), 0.22); rigid(o, arm, 'spine_02'); tag(o, LOOK['pouch'], 0.1)
        o = band('scarf', 1.495, 1.575, 0.1, 0.015, 24, 2); o = wrap(o, body, 0.012, 0.02, smooth=2); skin_from(o, body, arm, ('neck_01', 'spine_03', 'Head')); tag(o, LOOK['scarf'], 0.25)
        # mochila pequena
        y = surf_y(body, 0.0, 1.3, front=False) + 0.075
        o = box('pack', (0.23, 0.11, 0.27), (0.0, y - 0.01, 1.27), 0.25); rigid(o, arm, 'spine_03'); tag(o, LOOK['pack'], 0.1)
        o = box('packtop', (0.2, 0.09, 0.05), (0.0, y - 0.004, 1.42), 0.35); rigid(o, arm, 'spine_03'); tag(o, LOOK['strap'])
        # bolsa na coxa esquerda
        o = box('dump', (0.06, 0.09, 0.12), (0.19, 0.0, 0.8), 0.3); rigid(o, arm, 'thigh_l'); tag(o, LOOK['strap'], 0.1)

# ---------------------------------------------------------------- fuzil
def rifle_colors(rifle):
    me = rifle.data
    rows = []
    for m in me.materials:
        b = [n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'][0]
        c = b.inputs['Base Color'].default_value
        rows.append(pal_index(tuple(min(1, (x ** (1 / 2.2)) * 0.85) for x in c[:3])))
    set_uv(rifle, [rows[p.material_index] if rows else 0 for p in me.polygons])
    me.materials.clear()

# ---------------------------------------------------------------- montagem
def main():
    global EYE
    reset()
    arm = load_base()
    acts = load_actions()
    body = bpy.data.objects['SuperHero_Male']
    eyes = bpy.data.objects['Eyes']
    brows = bpy.data.objects['Eyebrows']
    ev = [eyes.matrix_world @ v.co for v in eyes.data.vertices]
    EYE = (0.0, min(v.y for v in ev), sum(v.z for v in ev) / len(ev))
    print('EYE', EYE)

    # o glTF separa vértices nas costuras do UV: junta de novo (senão a roupa abre nas costuras)
    bm = bmesh.new(); bm.from_mesh(body.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bm.to_mesh(body.data); bm.free()
    cpath, npath = bake_body_textures(body)
    offset_cloth(body)
    body_material(body, cpath, npath)
    if TEAM == 'tr':
        bpy.data.objects.remove(brows)
        brows = None

    # pose do fuzil e bake das animações
    p = dict(P); p.update(dict(butt=(-0.12, 0.0, 1.45)))
    rifle, ctrl = build_pose(arm, LOOK['rifle'], p)
    rifle_colors(rifle)

    bpy.context.view_layer.objects.active = arm
    arm.select_set(True)
    bpy.ops.object.mode_set(mode='POSE')
    baked = {}
    pbs = arm.pose.bones
    rifle_bones = {pb.name for pb in pbs if any(c.type in ('IK', 'COPY_ROTATION') for c in pb.constraints)}
    for new, src in CLIPS:
        a = acts[src]
        assign(arm, a)
        f0, f1 = int(a.frame_range[0]), int(a.frame_range[1])
        death = new == 'Death'
        for pb in pbs:
            for c in pb.constraints:
                # na morte, só os dedos da mão direita continuam fechados (o fuzil cai com a mão)
                c.mute = death and not (c.type == 'COPY_ROTATION' and pb.name.endswith('_r') and not pb.name.startswith(('hand', 'lowerarm')) and pb.name.split('_')[0] in ('index', 'middle', 'ring', 'pinky', 'thumb'))
        bpy.ops.pose.select_all(action='SELECT')
        bpy.ops.nla.bake(frame_start=f0, frame_end=f1, only_selected=False, visual_keying=True,
                         clear_constraints=False, use_current_action=False, bake_types={'POSE'})
        b = arm.animation_data.action
        b.name = new; b.use_fake_user = True
        baked[new] = (b, f0, f1)
        print('baked', new, f0, f1)
    # quadro de referência para prender o fuzil na mão direita
    for pb in pbs:
        for c in pb.constraints:
            c.mute = False
    assign(arm, acts['Idle_Loop']); bpy.context.scene.frame_set(int(acts['Idle_Loop'].frame_range[0]))
    bpy.context.view_layer.update()
    hand = pbs['hand_r']
    hand_pose = arm.matrix_world @ hand.matrix
    hand_rest = arm.matrix_world @ arm.data.bones['hand_r'].matrix_local
    rw = rifle.matrix_world.copy()
    # boca do cano no mundo
    mxv = max(rifle.data.vertices, key=lambda v: v.co.x).co.x
    tipl = Vector((mxv, 0, 0))
    muzzle_world = rw @ tipl
    bpy.ops.object.mode_set(mode='OBJECT')
    # tira as restrições e os auxiliares
    for pb in pbs:
        for c in list(pb.constraints):
            pb.constraints.remove(c)
    M = hand_rest @ hand_pose.inverted()
    rifle.parent = None
    rifle.matrix_world = M @ rw
    bpy.ops.object.select_all(action='DESELECT'); rifle.select_set(True); bpy.context.view_layer.objects.active = rifle
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    rigid(rifle, arm, 'hand_r')
    GEAR.append(rifle)
    mz = bpy.data.objects.new('muzzle', None); link(mz)
    arm.data.pose_position = 'REST'; bpy.context.view_layer.update()
    mz.parent = arm; mz.parent_type = 'BONE'; mz.parent_bone = 'hand_r'
    mz.matrix_world = Matrix.Translation(M @ muzzle_world)
    bpy.context.view_layer.update()
    arm.data.pose_position = 'POSE'; bpy.context.view_layer.update()
    for o in list(bpy.data.objects):
        if o.type == 'EMPTY' and o.name != 'muzzle':
            bpy.data.objects.remove(o)

    # equipamento montado sobre o corpo em repouso (com roupa)
    arm.data.pose_position = 'REST'
    bpy.context.view_layer.update()
    build_gear(body, arm)
    arm.data.pose_position = 'POSE'

    # some a pele escondida sob o colete (menos triângulos)
    bm = bmesh.new(); bm.from_mesh(body.data)
    def hidden(x, y, z):
        return TEAM == 'ct' and abs(x) < 0.11 and 1.16 < z < 1.39
    kill = [f for f in bm.faces if hidden(*f.calc_center_median())]
    bmesh.ops.delete(bm, geom=kill, context='FACES'); bm.to_mesh(body.data); bm.free()

    # junta o equipamento num objeto só (um draw call), com a paleta
    gm = bpy.data.materials.new(f'op_{TEAM}_gear'); gm.use_nodes = True
    nt = gm.node_tree; bs = nt.nodes['Principled BSDF']
    ti = nt.nodes.new('ShaderNodeTexImage'); ti.image = bpy.data.images.load(palette_image()); ti.interpolation = 'Closest'
    nt.links.new(ti.outputs['Color'], bs.inputs['Base Color']); bs.inputs['Roughness'].default_value = 0.75
    for o in GEAR:
        o.data.materials.clear(); o.data.materials.append(gm)
        for m in list(o.modifiers):
            if m.type != 'ARMATURE':
                activate(o); bpy.ops.object.modifier_apply(modifier=m.name)
        for ca in list(o.data.color_attributes):
            o.data.color_attributes.remove(ca)
    bpy.ops.object.select_all(action='DESELECT')
    for o in GEAR:
        o.select_set(True)
    bpy.context.view_layer.objects.active = GEAR[0]
    bpy.ops.object.join()
    gear = bpy.context.active_object; gear.name = f'op_{TEAM}_gear'
    gear.parent = arm
    if not any(m.type == 'ARMATURE' for m in gear.modifiers):
        m = gear.modifiers.new('Armature', 'ARMATURE'); m.object = arm

    # redução de polígonos
    def decimate(o, target):
        tris = sum(len(p.vertices) - 2 for p in o.data.polygons)
        if tris <= target:
            return tris
        d = o.modifiers.new('D', 'DECIMATE'); d.ratio = target / tris; d.delimit = {'UV', 'SEAM', 'NORMAL'}
        bpy.context.view_layer.objects.active = o
        # o decimate precisa vir antes da armature
        while o.modifiers[0].name != 'D':
            bpy.ops.object.modifier_move_up(modifier='D')
        bpy.ops.object.modifier_apply(modifier='D')
        return sum(len(p.vertices) - 2 for p in o.data.polygons)
    stats = {}
    stats['body'] = decimate(body, 5600)
    print('gear antes', sum(len(p.vertices) - 2 for p in gear.data.polygons)); stats['gear'] = decimate(gear, 5000)
    stats['eyes'] = decimate(eyes, 300)
    if brows:
        stats['brows'] = decimate(brows, 250)
    body.name = f'op_{TEAM}_body'
    for o in (eyes, brows):
        if o:
            for mt in o.data.materials:
                for n in list(mt.node_tree.nodes):
                    if n.type == 'TEX_IMAGE' and n.image:
                        if not os.path.exists(bpy.path.abspath(n.image.filepath)):
                            mt.node_tree.nodes.remove(n); continue
                        n.image.scale(256, 256)
                for n in list(mt.node_tree.nodes):
                    if n.type == 'NORMAL_MAP' and not n.inputs['Color'].is_linked:
                        mt.node_tree.nodes.remove(n)
    print('TRIS', stats, sum(stats.values()))

    # só as animações novas
    for a in list(bpy.data.actions):
        if a.name not in baked:
            bpy.data.actions.remove(a)
    arm.animation_data.action = None
    for new in [c[0] for c in CLIPS]:
        b, f0, f1 = baked[new]
        tr = arm.animation_data.nla_tracks.new(); tr.name = new
        st = tr.strips.new(new, f0, b)
        tr.mute = True
    bpy.context.view_layer.update()

    os.makedirs(DEST, exist_ok=True)
    out = f'{DEST}/operator_{TEAM}.glb'
    bpy.ops.object.select_all(action='DESELECT')
    bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', export_animation_mode='NLA_TRACKS',
                              export_image_format='JPEG', export_jpeg_quality=82, export_yup=True,
                              export_skins=True, export_morph=False, export_force_sampling=True,
                              export_optimize_animation_size=True, export_apply=False, 
                              export_extras=False, export_cameras=False, export_lights=False)
    print('OUT', out, os.path.getsize(out))
    bpy.ops.wm.save_as_mainfile(filepath=f'{OUT}/operator_{TEAM}.blend')
    json.dump(stats, open(f'{OUT}/{TEAM}_stats.json', 'w'))

main()
