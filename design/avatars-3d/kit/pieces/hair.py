import math
import random

from mathutils import Vector

from ..geometry import HAIR_RX, HAIR_RY, ball, blob, clay, hair_shell, head_band, horn, scalp
from ..rig import rigid, smoothstep
from . import piece

HEAD = rigid("head")
TOP = lambda a: 9.0


def hanging(co):
    """Long hair: the ends rest on the back instead of swinging with the head."""
    chest = 0.75 * smoothstep(1.38, 1.0, co.z)
    return {"head": 1 - chest, "chest": chest}


def ears_out(front, side=1.88, nape=1.52, burn=0.05):
    """Hem of the short styles: front(a) over the face, sideburn, over the ear, nape."""
    def edge(a):
        b = abs(a)
        z = front(a)
        z += (side - burn - z) * smoothstep(44, 58, b)
        z += (side - z) * smoothstep(64, 76, b)
        return z + (nape - z) * smoothstep(94, 136, b)
    return edge


def tucked(z, a, zb):
    """Closes in on the neck at the back."""
    return 1 - 0.07 * smoothstep(zb + 0.22, zb, z) * smoothstep(70, 130, abs(a))


def face_frame(fringe, hem, start=42, end=60):
    """Hem of the styles that fall beside the face."""
    return lambda a: fringe(a) + (hem(a) - fringe(a)) * smoothstep(start, end, abs(a))


def spike(a, elevation, length, width, lift=0.35, lean=(0, 0, 0)):
    """Pointed lock growing out of the hair. lift: how much it turns upwards."""
    base = scalp(a, elevation, -0.10)
    out = (scalp(a, elevation, 1) - scalp(a, elevation)).normalized()
    tip_dir = (out + Vector((0, 0, lift)) + Vector(lean)).normalized()
    return horn([base, base + out * length * 0.55, base + out * length * 0.5 + tip_dir * length * 0.6],
                [width, width * 0.85, 0.012])


@piece("hairStyle", "bob")
def bob():
    """Straight down to the chin all around, with a slanted fringe."""
    edge = face_frame(lambda a: 1.985 - 0.09 * smoothstep(12, -40, a) - 0.03 * smoothstep(20, 45, a), lambda a: 1.34)

    def radius(z, a, _):
        return 1 + 0.035 * smoothstep(1.95, 1.55, z) - (0.04 + 0.11 * smoothstep(60, 120, abs(a))) * smoothstep(1.52, 1.30, z)
    hair_shell("bob", edge, HEAD, 2600, radius)


@piece("hairStyle", "short")
def short():
    """Slanted fringe, ears out, down to the nape at the back."""
    hair_shell("short", ears_out(lambda a: 2.06 - 0.13 * smoothstep(20, -42, a)), HEAD, 2200, tucked)


@piece("hairStyle", "buzz")
def buzz():
    """A thin layer, the colour between skin and hair."""
    head_band("buzz", ears_out(lambda a: 2.07, 1.90, 1.55), TOP, 0.04, "buzz", HEAD, 1500, soft=8)


@piece("hairStyle", "spiky")
def spiky():
    def fringe(a):
        saw = abs(((a + 60) / 17) % 1 - 0.5) * 2
        return 2.00 + 0.09 * saw
    locks = [spike(a, e, n, 0.17, 0.9) for a, e, n in (
        (-38, 52, 0.42), (2, 56, 0.48), (40, 52, 0.42), (-80, 50, 0.36), (80, 50, 0.36),
        (-135, 56, 0.40), (135, 56, 0.40), (180, 48, 0.36), (-20, 80, 0.42), (150, 80, 0.46))]
    hair_shell("spiky", ears_out(fringe), HEAD, 3200, tucked, extra=locks, soft=9)


@piece("hairStyle", "side_part")
def side_part():
    """Parted on the avatar's right and combed across."""
    part = -0.34

    def front(a):
        return 2.14 - 0.15 * smoothstep(-26, 34, a) - 0.20 * smoothstep(-28, -46, a)

    def radius(z, a, zb):
        r = math.sqrt(max(0, 1 - ((z - 1.95) / 0.61) ** 2)) if z > 1.95 else 1
        x = HAIR_RX * r * math.sin(math.radians(a))
        y = -HAIR_RY * r * math.cos(math.radians(a))
        there = smoothstep(0.35, 0.1, y) * smoothstep(1.98, 2.1, z)
        groove = 0.13 * math.exp(-((x - part) / 0.045) ** 2)
        swell = 0.045 * smoothstep(part, part + 0.16, x)
        return tucked(z, a, zb) + there * (swell - groove)
    hair_shell("side_part", ears_out(front), HEAD, 2800, radius, soft=8)


def scatter(n, above, seed=3):
    """Even points over the hair, above the hem."""
    rnd = random.Random(seed)
    for i in range(n):
        e = math.degrees(math.asin(1 - 1.5 * (i + 0.5) / n))
        a = (i * 137.508 + rnd.uniform(-6, 6) + 180) % 360 - 180
        p = scalp(a, e)
        if p.z > above(a) + 0.05:
            yield a, e, rnd


@piece("hairStyle", "curly")
def curly():
    edge = ears_out(lambda a: 2.07, 1.92, 1.55)
    curls = [ball(scalp(a, e, 0.0), rnd.uniform(0.10, 0.135)) for a, e, rnd in scatter(105, edge)]
    hair_shell("curly", edge, HEAD, 3500, lambda z, a, zb: 0.95 * tucked(z, a, zb), extra=curls, soft=5)


@piece("hairStyle", "afro")
def afro():
    edge = face_frame(lambda a: 2.08, lambda a: 1.66 - 0.12 * smoothstep(90, 150, abs(a)), 40, 66)
    hair_shell("afro", edge, HEAD, 3500, lambda z, a, zb: 1 - 0.16 * smoothstep(zb + 0.34, zb, z), thickness=0.34,
               top=2.86, mid=2.14, rx=0.92, ry=0.87, voxel=0.018, soft=12, grain=(0.075, 0.07))


@piece("hairStyle", "long")
def long():
    """Parted in the middle, over the shoulders and down the back."""
    edge = face_frame(lambda a: 2.13 - 0.13 * smoothstep(3, 40, abs(a)), lambda a: 1.06 - 0.12 * smoothstep(80, 130, abs(a)), 40, 57)

    def radius(z, a, _):
        return 1 + 0.05 * smoothstep(1.95, 1.4, z) - 0.07 * smoothstep(1.3, 0.95, z) - 0.10 * math.exp(-(a / 5) ** 2) * smoothstep(2.0, 2.2, z)
    hair_shell("long", edge, hanging, 3200, radius, soft=15)


@piece("hairStyle", "wavy")
def wavy():
    """Loose waves down to the shoulders."""
    edge = face_frame(lambda a: 2.05 - 0.11 * smoothstep(15, -40, a), lambda a: 1.20 + 0.045 * math.cos(math.radians(a * 9)), 42, 60)

    def radius(z, a, _):
        low = smoothstep(2.0, 1.75, z)
        return (1 + 0.07 * low + 0.045 * low * math.sin(z * 21 + math.sin(math.radians(a * 5)) * 1.3)
                + 0.03 * low * math.cos(math.radians(a * 9)) - 0.10 * smoothstep(1.36, 1.16, z))
    hair_shell("wavy", edge, hanging, 3400, radius, thickness=0.14, soft=8)


def pulled_back(name):
    """Combed tight to the back: base of the ponytail and the bun."""
    hair_shell(name, ears_out(lambda a: 2.10, 1.93, 1.55, 0.03), HEAD, 1900, lambda z, a, zb: 0.97 * tucked(z, a, zb))


@piece("hairStyle", "ponytail")
def ponytail():
    pulled_back("ponytail")
    clay("tail", [horn([(0.04, 0.60, 2.18), (0.14, 1.06, 2.28), (0.30, 1.04, 1.62), (0.22, 0.86, 1.20)], [0.10, 0.24, 0.22, 0.02], 18, 18)],
         "hair", HEAD, 800, soft=6)
    blob("tie", (0.055, 0.695, 2.195), (0.135, 0.06, 0.135), "top", HEAD, 200, rot=(math.radians(-8), 0, 0))


@piece("hairStyle", "bun")
def bun():
    pulled_back("bun")
    blob("knot", (0, 0.27, 2.66), (0.26, 0.25, 0.20), "hair", HEAD, 600, rot=(math.radians(-22), 0, 0))
    blob("tie", (0, 0.21, 2.52), (0.205, 0.20, 0.05), "top", HEAD, 260, rot=(math.radians(-22), 0, 0))


@piece("hairStyle", "pigtails")
def pigtails():
    def radius(z, a, zb):
        r = math.sqrt(max(0, 1 - ((z - 1.95) / 0.61) ** 2)) if z > 1.95 else 1
        x = HAIR_RX * r * math.sin(math.radians(a))
        return 0.98 * tucked(z, a, zb) - 0.10 * math.exp(-(x / 0.045) ** 2) * smoothstep(1.6, 1.8, z)
    hair_shell("pigtails", ears_out(lambda a: 2.12 - 0.06 * smoothstep(4, 36, abs(a)), 1.92, 1.56, 0.03), HEAD, 2400, radius, soft=8)
    for s, side in ((1, "L"), (-1, "R")):
        clay(f"tail.{side}", [horn([(s * 0.70, 0.12, 1.96), (s * 1.06, 0.12, 2.04), (s * 1.06, 0.10, 1.52), (s * 0.90, 0.06, 1.28)],
                                  [0.08, 0.21, 0.19, 0.02], 18, 18)], "hair", HEAD, 520, soft=6)
        blob(f"tie.{side}", (s * 0.775, 0.12, 1.975), (0.05, 0.115, 0.115), "top", HEAD, 180)


@piece("hairStyle", "mohawk")
def mohawk():
    head_band("shaved", ears_out(lambda a: 2.05, 1.88, 1.55), TOP, 0.012, "shaved", HEAD, 1000)
    crest = []
    for i in range(10):
        # From the forehead over the top to the nape.
        t = i / 9
        e = 38 + t * 168
        y, z = -0.60 * math.cos(math.radians(e)), 1.80 + 0.50 * math.sin(math.radians(e))
        out = Vector((0, -math.cos(math.radians(e)) * 0.8, math.sin(math.radians(e)))).normalized()
        n = 0.50 - 0.30 * smoothstep(0.35, 1.0, t)
        base = Vector((0, y, z)) - out * 0.10
        crest.append(horn([base, base + out * n * 0.7, base + out * n + Vector((0, 0.09, 0.07))], [0.19, 0.165, 0.02]))
    clay("crest", crest, "hair", HEAD, 1500, soft=7)


@piece("hairStyle", "bald")
def bald():
    """Only the shadow of shaved hair around the back."""
    head_band("shaved", lambda a: 1.60 + 0.24 * smoothstep(112, 84, 180 - abs(a - 180)), lambda a: 2.02 - 0.13 * smoothstep(100, 70, 180 - abs(a - 180)),
              0.006, "shaved", HEAD, 700, span=(72, 288))


@piece("hairStyle", "saiyan")
def saiyan():
    """Big spikes up and to the sides."""
    locks = [spike(a, e, n, w, up, lean) for a, e, n, w, up, lean in (
        (-8, 70, 0.80, 0.24, 0.8, (0, 0, 0)), (48, 58, 0.78, 0.24, 0.7, (0.1, 0, 0)), (-55, 58, 0.78, 0.24, 0.7, (-0.1, 0, 0)),
        (82, 30, 0.62, 0.22, 0.6, (0, 0, 0)), (-82, 30, 0.62, 0.22, 0.6, (0, 0, 0)), (96, 2, 0.46, 0.19, 0.3, (0, 0, 0)),
        (-96, 2, 0.46, 0.19, 0.3, (0, 0, 0)), (135, 42, 0.70, 0.24, 0.5, (0, 0, 0)), (-135, 42, 0.70, 0.24, 0.5, (0, 0, 0)),
        (180, 62, 0.80, 0.26, 0.7, (0, 0, 0)), (165, 12, 0.52, 0.22, 0.1, (0, 0, 0)), (-155, 8, 0.50, 0.22, 0.0, (0, 0, 0)))]
    # Two locks over the forehead.
    for x, tip in ((-0.16, 1.93), (0.20, 1.96)):
        locks.append(horn([(x, -0.58, 2.25), (x * 1.1, -0.80, 2.12), (x * 1.5, -0.68, tip)], [0.13, 0.10, 0.012]))
    hair_shell("saiyan", ears_out(lambda a: 2.10, 1.90, 1.50), HEAD, 3500, tucked, extra=locks, soft=7)
