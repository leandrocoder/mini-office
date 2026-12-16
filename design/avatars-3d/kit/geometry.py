"""Shapes the pieces are made of. They are modelled smooth and dense, then `finish` brings each one
down to a triangle budget and copies the dense normals back, so it stays light and still looks round."""
import math

import bpy
from mathutils import Matrix, Vector

from .colors import material
from .rig import smoothstep

made = []  # objects created since the last take()


def take():
    out = made[:]
    made.clear()
    return out


def add(name, verts, faces, slot, weights, tris, sub=0):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.validate()
    me.polygons.foreach_set("use_smooth", [True] * len(me.polygons))
    me.materials.append(material(slot))
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    if sub:
        m = o.modifiers.new("Subdivision", "SUBSURF")
        m.levels = m.render_levels = sub
    o["tris"] = tris
    made.append(o)
    WEIGHTS[o.name] = weights
    return o


WEIGHTS = {}

# The pieces are modelled on a head 1.34 wide; everything on it is then narrowed to this share of the
# width, in one place (the hat sizes in fit.json are in the final width). Small parts of the face only move closer, so eyes and mouth keep their shape.
HEAD_WIDTH = 0.88
FACE_PARTS = {"nose", "mouth", "eye", "eyeShine", "cheek", "ear", "earring"}


def narrow_head(o, mesh, weights):
    """Hair, hats, beards and face follow the head; clothes and the neck stay as they are."""
    name = o.name.split(".")[0]
    if name == "neck" or not any({"head", "eyes", "mouth"} & weights(v.co).keys() for v in mesh.vertices):
        return
    if name in FACE_PARTS:
        xs = [v.co.x for v in mesh.vertices]
        mesh.transform(Matrix.Translation(((min(xs) + max(xs)) / 2 * (HEAD_WIDTH - 1), 0, 0)))
    else:
        mesh.transform(Matrix.Diagonal((HEAD_WIDTH, 1, 1, 1)))


def finish(o, rig):
    """Dense shape -> light mesh with the same normals, bound to the skeleton."""
    weights, tris = WEIGHTS.pop(o.name), o["tris"]
    del o["tris"]
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    dense = bpy.data.meshes.new_from_object(o.evaluated_get(dg), depsgraph=dg)
    dense.transform(o.matrix_world)
    narrow_head(o, dense, weights)
    o.modifiers.clear()
    o.matrix_world.identity()
    old, o.data = o.data, dense
    bpy.data.meshes.remove(old)
    count = sum(len(p.vertices) - 2 for p in dense.polygons)
    if count > tris:
        source = bpy.data.objects.new("dense", dense.copy())
        bpy.context.scene.collection.objects.link(source)
        m = o.modifiers.new("Light", "DECIMATE")
        m.ratio = tris / count
        m.use_collapse_triangulate = True
        m = o.modifiers.new("Round", "DATA_TRANSFER")
        m.object = source
        m.use_loop_data = True
        m.data_types_loops = {"CUSTOM_NORMAL"}
        m.loop_mapping = "POLYINTERP_NEAREST"
        bpy.context.view_layer.update()
        dg = bpy.context.evaluated_depsgraph_get()
        light = bpy.data.meshes.new_from_object(o.evaluated_get(dg), preserve_all_data_layers=True, depsgraph=dg)
        o.modifiers.clear()
        o.data = light
        bpy.data.meshes.remove(dense)
        mesh = source.data
        bpy.data.objects.remove(source)
        bpy.data.meshes.remove(mesh)
    o.data.validate()  # collapsing can leave a doubled face
    o.data.name = o.name
    for v in o.data.vertices:
        for bone, w in weights(v.co).items():
            if w > 0.004:
                (o.vertex_groups.get(bone) or o.vertex_groups.new(name=bone)).add([v.index], w, "REPLACE")
    o.parent = rig
    o.modifiers.new("Rig", "ARMATURE").object = rig


# ---------------------------------------------------------------- shapes
def rings(name, loops, slot, weights, tris, sub=1, cap=True):
    """Skins a list of closed loops (same number of points)."""
    n = len(loops[0])
    verts = [p for l in loops for p in l]
    faces = [(i * n + j, i * n + (j + 1) % n, (i + 1) * n + (j + 1) % n, (i + 1) * n + j)
             for i in range(len(loops) - 1) for j in range(n)]
    if cap:
        faces += [tuple(reversed(range(n))), tuple(range((len(loops) - 1) * n, len(loops) * n))]
    return add(name, verts, faces, slot, weights, tris, sub)


def lathe(name, prof, slot, weights, tris, n=48, power=2.0, wave=None, x=0.0, cap=True):
    """Around the body. prof: (z, rx, ry[, y]) bottom to top. power > 2 makes the section boxier."""
    loops = []
    for p in prof:
        z, rx, ry = p[:3]
        oy = p[3] if len(p) > 3 else 0
        loop = []
        for j in range(n):
            a = 2 * math.pi * j / n
            c, s = math.cos(a), math.sin(a)
            k = (abs(c) ** power + abs(s) ** power) ** (-1 / power)
            if wave:
                k *= 1 + wave(a, z)
            loop.append((x + rx * c * k, oy + ry * s * k, z))
        loops.append(loop)
    return rings(name, loops, slot, weights, tris, 1, cap)


def tube(name, pts, slot, weights, tris, n=20, sub=2):
    """Limb with round ends. pts: (x, y, z, radius)."""
    path = [(Vector(p[:3]), p[3]) for p in pts]
    # Extra rings along the way, so the joints bend smoothly.
    path = [(path[i][0].lerp(path[i + 1][0], k / 3), path[i][1] + (path[i + 1][1] - path[i][1]) * k / 3)
            for i in range(len(path) - 1) for k in range(3)] + [path[-1]]
    d0 = (path[0][0] - path[1][0]).normalized()
    d1 = (path[-1][0] - path[-2][0]).normalized()
    angs = [math.radians(a) for a in (85, 60, 30)]
    start = [(path[0][0] + d0 * path[0][1] * math.sin(a), path[0][1] * math.cos(a)) for a in angs]
    end = [(path[-1][0] + d1 * path[-1][1] * math.sin(a), path[-1][1] * math.cos(a)) for a in reversed(angs)]
    full = start + path + end
    loops = []
    for i, (c, r) in enumerate(full):
        d = (full[min(i + 1, len(full) - 1)][0] - full[max(i - 1, 0)][0]).normalized()
        u = d.cross(Vector((0, 1, 0))).normalized()
        v = d.cross(u)
        loops.append([tuple(c + (u * math.cos(t) + v * math.sin(t)) * r)
                      for t in (2 * math.pi * j / n for j in range(n))])
    return rings(name, loops, slot, weights, tris, sub)


def blob(name, center, size, slot, weights, tris, power=2.0, rot=(0, 0, 0)):
    """Superellipsoid: a ball (power 2) that gets boxier as power grows."""
    n, m = 48, 28
    loops = []
    for i in range(1, m):
        t = math.pi * i / m - math.pi / 2
        loop = []
        for j in range(n):
            a = 2 * math.pi * j / n
            d = (math.cos(t) * math.cos(a), math.cos(t) * math.sin(a), math.sin(t))
            k = sum(abs(x) ** power for x in d) ** (-1 / power)
            loop.append(tuple(x * k * s for x, s in zip(d, size)))
        loops.append(loop)
    o = rings(name, loops, slot, weights, tris)
    o.location = center
    o.rotation_euler = rot
    return o


HEAD_C, HEAD_S, HEAD_P = Vector((0, 0, 1.80)), (0.67, 0.60, 0.50), 2.4


def face_y(x, z):
    k = 1 - abs(x / HEAD_S[0]) ** HEAD_P - abs((z - HEAD_C.z) / HEAD_S[2]) ** HEAD_P
    return -HEAD_S[1] * max(k, 0) ** (1 / HEAD_P)


def on_face(name, x, z, size, slot, weights, tris, lift=0.0, power=2.0):
    """Puts a flat shape on the face, turned along its curve."""
    e = 0.01
    nx = (face_y(x + e, z) - face_y(x - e, z)) / (2 * e)
    nz = (face_y(x, z + e) - face_y(x, z - e)) / (2 * e)
    return blob(name, (x, face_y(x, z) - lift, z), size, slot, weights, tris, power, (-math.atan(nz), 0, math.atan(nx)))


# ---------------------------------------------------------------- soft shapes, fused together
def solid(verts, faces, thickness):
    """Gives a surface thickness, inwards. Returns a closed (verts, faces)."""
    me = bpy.data.meshes.new("surface")
    me.from_pydata(verts, [], faces)
    me.validate()
    o = bpy.data.objects.new("surface", me)
    bpy.context.scene.collection.objects.link(o)
    s = o.modifiers.new("Thickness", "SOLIDIFY")
    s.thickness, s.offset = thickness, -1
    bpy.context.view_layer.update()
    got = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
    out = [tuple(v.co) for v in got.vertices], [tuple(p.vertices) for p in got.polygons]
    bpy.data.objects.remove(o)
    bpy.data.meshes.remove(me)
    return out


def clay(name, shapes, slot, weights, tris, voxel=0.014, soft=25, grain=None):
    """Fuses closed shapes into one soft surface. grain: (size, depth) of a bumpy texture."""
    verts, faces = [], []
    for v, f in shapes:
        n = len(verts)
        verts += v
        faces += [tuple(i + n for i in p) for p in f]
    o = add(name, verts, faces, slot, weights, tris)
    m = o.modifiers.new("Clay", "REMESH")
    m.mode, m.voxel_size, m.use_smooth_shade = "VOXEL", voxel, True
    m = o.modifiers.new("Soften", "SMOOTH")
    m.factor, m.iterations = 0.5, soft
    if grain:
        key = f"grain {grain[0]}"
        tex = bpy.data.textures.get(key) or bpy.data.textures.new(key, "CLOUDS")
        tex.noise_scale = grain[0]
        m = o.modifiers.new("Grain", "DISPLACE")
        m.texture, m.strength, m.mid_level = tex, grain[1], 0.5
    return o


def horn(points, radii, n=14, steps=12):
    """Tapered lock along a smooth curve through 3 or more points. A closed shape for `clay`."""
    pts = [Vector(p) for p in points]

    def at(values, t):
        # de Casteljau
        v = list(values)
        while len(v) > 1:
            v = [a * (1 - t) + b * t for a, b in zip(v, v[1:])]
        return v[0]
    path = [(at(pts, i / steps), max(0.004, at(list(radii), i / steps))) for i in range(steps + 1)]
    verts, faces = [], []
    for i, (c, r) in enumerate(path):
        d = (path[min(i + 1, steps)][0] - path[max(i - 1, 0)][0]).normalized()
        u = d.cross(Vector((0.31, 0.17, 0.93)) if abs(d.z) < 0.9 else Vector((0, 1, 0))).normalized()
        w = d.cross(u)
        verts += [tuple(c + (u * math.cos(2 * math.pi * j / n) + w * math.sin(2 * math.pi * j / n)) * r) for j in range(n)]
        if i:
            a = (i - 1) * n
            faces += [(a + j, a + (j + 1) % n, a + n + (j + 1) % n, a + n + j) for j in range(n)]
    faces += [tuple(reversed(range(n))), tuple(range(steps * n, (steps + 1) * n))]
    return verts, faces


def ball(center, size, n=16, m=10):
    """Closed ellipsoid for `clay`."""
    size = (size,) * 3 if isinstance(size, (int, float)) else size
    verts, faces = [], []
    for i in range(1, m):
        t = math.pi * i / m - math.pi / 2
        verts += [(center[0] + size[0] * math.cos(t) * math.cos(2 * math.pi * j / n),
                   center[1] + size[1] * math.cos(t) * math.sin(2 * math.pi * j / n), center[2] + size[2] * math.sin(t)) for j in range(n)]
    for i in range(m - 2):
        faces += [(i * n + j, i * n + (j + 1) % n, (i + 1) * n + (j + 1) % n, (i + 1) * n + j) for j in range(n)]
    faces += [tuple(reversed(range(n))), tuple(range((m - 2) * n, (m - 1) * n))]
    return verts, faces


def loop_tube(name, points, radius, slot, weights, tris, closed=True, n=12):
    """Wire along points (closed: a frame, open: an arc or a temple)."""
    pts = [Vector(p) for p in points]
    k = len(pts)
    verts, faces = [], []
    for i, c in enumerate(pts):
        before, after = (pts[i - 1], pts[(i + 1) % k]) if closed else (pts[max(i - 1, 0)], pts[min(i + 1, k - 1)])
        d = (after - before).normalized()
        u = d.cross(Vector((0, 1, 0.01))).normalized()
        w = d.cross(u)
        verts += [tuple(c + (u * math.cos(2 * math.pi * j / n) + w * math.sin(2 * math.pi * j / n)) * radius) for j in range(n)]
    for i in range(k if closed else k - 1):
        a, b = i * n, (i + 1) % k * n
        faces += [(a + j, a + (j + 1) % n, b + (j + 1) % n, b + j) for j in range(n)]
    if not closed:
        faces += [tuple(reversed(range(n))), tuple(range((k - 1) * n, k * n))]
    return add(name, verts, faces, slot, weights, tris)


# ---------------------------------------------------------------- head: hair and beards
HAIR_TOP, HAIR_MID, HAIR_RX, HAIR_RY = 2.56, 1.95, 0.765, 0.72


def scalp(a, elevation, out=0.0):
    """Point on the standard hair volume. a: 0 = front, + = towards .L; elevation: 90 = top. Degrees."""
    a, e = math.radians(a), math.radians(elevation)
    d = Vector((math.cos(e) * math.sin(a), -math.cos(e) * math.cos(a), math.sin(e)))
    p = Vector((HAIR_RX * d.x, HAIR_RY * d.y + 0.02, HAIR_MID + (HAIR_TOP - HAIR_MID) * d.z))
    return p + d * out


def hair_shell(name, edge, weights, tris, radius=lambda z, a, edge: 1.0, thickness=0.12, extra=(), top=HAIR_TOP, mid=HAIR_MID,
               rx=HAIR_RX, ry=HAIR_RY, voxel=0.014, soft=25, grain=None, slot="hair"):
    """Hair as a shell around the head. edge(a): height of the hem at angle a (degrees, 0 = front,
    + = towards .L). radius(z, a, edge): how far out, 1 = the standard volume that fits under hats.
    extra: closed shapes (horn, ball) that melt into it."""
    n, m = 360, 48
    verts = []
    for j in range(n):
        th = 2 * math.pi * j / n
        a = math.degrees(math.atan2(math.sin(th), math.cos(th)))
        zb = edge(a)
        for i in range(m + 1):
            z = top - 0.0003 + (zb - top + 0.0003) * (i / m) ** 2
            r = math.sqrt(max(0, 1 - ((z - mid) / (top - mid)) ** 2)) if z > mid else 1
            r *= radius(z, a, zb)
            verts.append((rx * r * math.sin(th), -ry * r * math.cos(th) + 0.02, z))
    w = m + 1
    faces = [(j * w + i, j * w + i + 1, (j + 1) % n * w + i + 1, (j + 1) % n * w + i) for j in range(n) for i in range(m)]
    return clay(name, [solid(verts, faces, thickness), *extra], slot, weights, tris, voxel, soft, grain)


def head_point(a, z, lift):
    """Point on the head at angle a and height z, lifted off the skin."""
    a = math.radians(a)
    sx, sy, sz = (s + lift for s in HEAD_S)
    k = max(0.0, 1 - abs((z - HEAD_C.z) / sz) ** HEAD_P) ** (1 / HEAD_P)
    r = k * (abs(math.sin(a) / sx) ** HEAD_P + abs(math.cos(a) / sy) ** HEAD_P) ** (-1 / HEAD_P)
    return Vector((r * math.sin(a), -r * math.cos(a), z))


def head_band(name, low, high, lift, slot, weights, tris, span=(-180, 180), soft=0):
    """A layer on the skin between two heights, low(a) and high(a): shaved hair, stubble, a beard.
    soft > 0 rounds the edges (for thick layers)."""
    n, m = 240, 24
    lowest, highest = HEAD_C.z - HEAD_S[2] - lift, HEAD_C.z + HEAD_S[2] + lift
    full = span == (-180, 180)
    verts = []
    cols = n if full else n + 1
    for j in range(cols):
        a = span[0] + (span[1] - span[0]) * j / n
        z0, z1 = max(low(a), lowest + 0.0004), min(high(a), highest - 0.0004)
        z1 = max(z1, z0 + 0.002)
        # Even steps along the curve, so the poles stay round.
        t0, t1 = (math.asin(max(-1, min(1, (z - HEAD_C.z) / (HEAD_S[2] + lift)))) for z in (z0, z1))
        for i in range(m + 1):
            t = t0 + (t1 - t0) * i / m
            verts.append(tuple(head_point(a, HEAD_C.z + (HEAD_S[2] + lift) * math.sin(t), lift)))
    w = m + 1
    faces = [(j * w + i, (j + 1) % cols * w + i, (j + 1) % cols * w + i + 1, j * w + i + 1)
             for j in range(n) for i in range(m)]
    shape = solid(verts, faces, max(0.05, lift + 0.03))
    if soft:
        return clay(name, [shape], slot, weights, tris, 0.012, soft)
    return add(name, *shape, slot, weights, tris)


# ---------------------------------------------------------------- body: clothes
TORSO = [(0.66, 0.40, 0.29), (0.68, 0.425, 0.315), (0.80, 0.42, 0.315), (1.00, 0.40, 0.30),
         (1.16, 0.385, 0.28), (1.27, 0.33, 0.24), (1.33, 0.22, 0.19), (1.34, 0.17, 0.16)]
TORSO_P = 2.5


def torso_radii(z, prof=None):
    prof = prof or TORSO
    if z <= prof[0][0]:
        return prof[0][1:3]
    for (z0, x0, y0), (z1, x1, y1) in zip(prof, prof[1:]):
        if z <= z1:
            t = (z - z0) / (z1 - z0)
            return x0 + (x1 - x0) * t, y0 + (y1 - y0) * t
    return prof[-1][1:3]


def torso_y(x, z):
    rx, ry = torso_radii(z)
    return -ry * max(0.0, 1 - abs(x / rx) ** TORSO_P) ** (1 / TORSO_P)


def on_torso(name, rows, lift, slot, weights, tris, thickness=0.03):
    """Cloth lying on the chest. rows: (z, x0, x1) from bottom to top."""
    cols, fine = 10, []
    for (z0, a0, b0), (z1, a1, b1) in zip(rows, rows[1:]):
        fine += [(z0 + (z1 - z0) * k / 5, a0 + (a1 - a0) * k / 5, b0 + (b1 - b0) * k / 5) for k in range(5)]
    fine.append(rows[-1])
    verts = []
    for z, x0, x1 in fine:
        for i in range(cols + 1):
            x = x0 + (x1 - x0) * i / cols
            verts.append((x, torso_y(x, z) - lift, z))
    w = cols + 1
    faces = [(r * w + i, r * w + i + 1, (r + 1) * w + i + 1, (r + 1) * w + i) for r in range(len(fine) - 1) for i in range(cols)]
    return add(name, *solid(verts, faces, thickness), slot, weights, tris)


def wrap(name, prof, start, end, slot, weights, tris, thickness=0.03, power=TORSO_P):
    """Cloth around the body, open in part: prof like `lathe`, from angle start(z) to end(z)
    (degrees, 0 = front, + = towards .L, going round the back up to 360)."""
    fine = []
    for p, q in zip(prof, prof[1:]):
        fine += [tuple(a + (b - a) * k / 3 for a, b in zip(p, q)) for k in range(3)]
    fine.append(prof[-1])
    n = 72
    verts = []
    for z, rx, ry in fine:
        for j in range(n + 1):
            a = math.radians(start(z) + (end(z) - start(z)) * j / n)
            s, c = math.sin(a), math.cos(a)
            k = (abs(s) ** power + abs(c) ** power) ** (-1 / power)
            verts.append((rx * s * k, -ry * c * k, z))
    w = n + 1
    faces = [(r * w + j, r * w + j + 1, (r + 1) * w + j + 1, (r + 1) * w + j) for r in range(len(fine) - 1) for j in range(n)]
    return add(name, *solid(verts, faces, thickness), slot, weights, tris)
