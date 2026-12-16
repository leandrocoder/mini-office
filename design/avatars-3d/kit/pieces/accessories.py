import math

import bpy
from mathutils import Matrix, Vector

from ..geometry import add, blob, face_y, lathe, loop_tube, on_face, scalp, solid
from ..rig import rigid, smoothstep
from . import piece

HEAD = rigid("head")
SIDES = ((1, "L"), (-1, "R"))


def dome(tris=1100, ribs=0.010):
    prof = [(2.14, 0.80, 0.76)]
    for i in range(1, 12):
        t = math.radians(i * 8)
        prof.append((2.16 + 0.53 * math.sin(t), 0.805 * math.cos(t) ** 0.9, 0.765 * math.cos(t) ** 0.9))
    lathe("dome", [(z, x, y, 0.02) for z, x, y in prof], "accessory", HEAD, tris, n=96,
          wave=(lambda a, z: ribs * math.cos(24 * a) * smoothstep(2.69, 2.45, z)) if ribs else None)


@piece("accessory", "beanie")
def beanie():
    """Ribbed band and pompom."""
    dome()
    lathe("band", [(z, x, y, 0.02) for z, x, y in (
        (2.075, 0.76, 0.72), (2.07, 0.815, 0.775), (2.10, 0.85, 0.81), (2.16, 0.86, 0.82),
        (2.22, 0.85, 0.81), (2.25, 0.81, 0.77), (2.245, 0.76, 0.72))], "accessoryDark", HEAD, 1900, n=240,
          wave=lambda a, z: 0.018 * math.cos(40 * a), cap=False)
    o = blob("pompom", (0, 0.02, 2.76), (0.15, 0.15, 0.14), "pompom", HEAD, 600)
    tex = bpy.data.textures.get("fluff") or bpy.data.textures.new("fluff", "CLOUDS")
    tex.noise_scale = 0.045
    m = o.modifiers.new("Fluff", "DISPLACE")
    m.texture, m.strength, m.mid_level = tex, 0.06, 0.5


@piece("accessory", "cap")
def cap():
    """Baseball cap: brim to the front, badge and button."""
    dome(900, 0)
    lathe("rim", [(z, x, y, 0.02) for z, x, y in ((2.075, 0.75, 0.71), (2.07, 0.80, 0.76), (2.10, 0.815, 0.775), (2.15, 0.812, 0.772), (2.17, 0.78, 0.74))],
          "accessory", HEAD, 500, cap=False)
    verts, n, m = [], 40, 10
    for i in range(n + 1):
        a = -66 + 132 * i / n
        reach = 0.44 * max(0.0, math.cos(math.radians(a * 90 / 66))) ** 0.55
        s, c = math.sin(math.radians(a)), math.cos(math.radians(a))
        for j in range(m + 1):
            t = j / m
            verts.append((0.79 * s, -0.75 * c + 0.02 - reach * t, 2.135 - 0.05 * t * t - 0.09 * s * s * (0.3 + t)))
    w = m + 1
    faces = [(i * w + j, i * w + j + 1, (i + 1) * w + j + 1, (i + 1) * w + j) for i in range(n) for j in range(m)]
    add("brim", *solid(verts, faces, 0.05), "accessoryDark", HEAD, 600)
    blob("badge", (0, -0.725, 2.32), (0.11, 0.03, 0.08), "pompom", HEAD, 160, 2.6, (math.radians(-24), 0, 0))
    blob("button", (0, 0.02, 2.69), (0.05, 0.05, 0.028), "accessoryDark", HEAD, 100)


def temples(slot, z=1.765, r=0.017):
    """From the frame to behind the ear, around the head."""
    for s, side in SIDES:
        pts = [(s * 0.41, face_y(0.41, z) - 0.035, z), (s * 0.55, face_y(0.55, z) - 0.035, z), (s * 0.655, -0.33, z),
               (s * 0.71, -0.18, z), (s * 0.715, 0.0, z), (s * 0.70, 0.14, z - 0.02)]
        loop_tube(f"temple.{side}", pts, r, slot, HEAD, 130, closed=False)


@piece("accessory", "glasses")
def glasses():
    """Round-cornered wire frames around the eyes."""
    for s, side in SIDES:
        pts = []
        for i in range(36):
            a = 2 * math.pi * i / 36
            c, n = math.cos(a), math.sin(a)
            k = (abs(c) ** 3 + abs(n) ** 3) ** (-1 / 3)
            x, z = s * 0.25 + 0.165 * c * k, 1.715 + 0.150 * n * k
            pts.append((x, face_y(x, z) - 0.04, z))
        loop_tube(f"frame.{side}", pts, 0.021, "accessory", HEAD, 520)
    loop_tube("bridge", [(x, face_y(x, 1.765) - 0.045, 1.765 + 0.012 * (1 - abs(x) / 0.09)) for x in (-0.09, -0.04, 0.04, 0.09)], 0.018, "accessory",
              HEAD, 90, closed=False)
    temples("accessory")


@piece("accessory", "sunglasses")
def sunglasses():
    for s, side in SIDES:
        on_face(f"lens.{side}", s * 0.245, 1.72, (0.185, 0.035, 0.135), "lens", HEAD, 320, lift=0.028, power=3)
        on_face(f"shine.{side}", s * 0.245 - 0.075, 1.765, (0.05, 0.010, 0.022), "lensShine", HEAD, 60, lift=0.062, power=2.4)
    on_face("bridge", 0, 1.785, (0.10, 0.025, 0.028), "lens", HEAD, 80, lift=0.03, power=3)
    temples("lens", 1.785, 0.022)


@piece("accessory", "headphones")
def headphones():
    """The band presses into the hair (see fit.json)."""
    n = 30
    arc = [(0.795 * math.cos(math.radians(a)), 0.02, 1.90 + 0.685 * math.sin(math.radians(a))) for a in (180 * i / n for i in range(n + 1))]
    arc = [(0.79, 0.02, 1.76), *arc, (-0.79, 0.02, 1.76)]
    loop_tube("arc", arc, 0.042, "accessory", HEAD, 640, closed=False)
    for s, side in SIDES:
        blob(f"cushion.{side}", (s * 0.745, 0.02, 1.70), (0.075, 0.165, 0.185), "accessoryDark", HEAD, 260, 2.6)
        blob(f"cup.{side}", (s * 0.835, 0.02, 1.70), (0.075, 0.145, 0.165), "accessory", HEAD, 280, 2.6)


@piece("accessory", "earrings")
def earrings():
    for s, side in SIDES:
        blob(f"earring.{side}", (s * 0.70, -0.02, 1.565), (0.048, 0.048, 0.048), "accessory", HEAD, 160)


@piece("accessory", "bow")
def bow():
    """On top, towards the avatar's left."""
    c = scalp(38, 54, 0.02)
    up = (c - scalp(38, 54, -1)).normalized()
    side = up.cross(Vector((0, 1, 0))).normalized() * -1
    if side.x < 0:
        side = -side
    back = up.cross(side)
    frame = Matrix((side, back, up)).transposed()
    at = lambda x, y, z: c + frame @ Vector((x, y, z))
    turned = lambda deg: (frame @ Matrix.Rotation(math.radians(deg), 3, "Y")).to_euler()
    for s in (1, -1):
        blob("bow", at(s * 0.145, 0, 0.115), (0.125, 0.07, 0.10), "accessory", HEAD, 260, 2.3, turned(-s * 20))
        blob("bow", at(s * 0.10, 0, 0.02), (0.048, 0.04, 0.085), "accessoryDark", HEAD, 110, 2.6, turned(-s * 48))
    blob("bow", at(0, -0.01, 0.08), (0.058, 0.08, 0.06), "accessoryDark", HEAD, 130, 2.4, turned(0))
