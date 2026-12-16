import math

from ..geometry import TORSO, blob, lathe, loop_tube, on_torso, torso_radii, torso_y, tube, wrap
from ..rig import limb, rigid, smoothstep, torso
from . import piece

SIDES = ((1, "L"), (-1, "R"))
CHEST = rigid("chest")


def trunk(slot="top", grow=0.0):
    lathe("trunk", [(z, x + grow, y + grow) for z, x, y in TORSO], slot, torso, 900, power=2.5)


def ring(name, z0, z1, out, slot, tris=420):
    """Band around the trunk: hems and stripes."""
    (x0, y0), (x1, y1) = torso_radii(max(z0, 0.68)), torso_radii(z1)
    lathe(name, [(z0, x0 - 0.03, y0 - 0.03), (z0 + 0.004, x0 + out, y0 + out), (z1 - 0.004, x1 + out, y1 + out), (z1, x1 - 0.03, y1 - 0.03)],
          slot, torso, tris, power=2.5, cap=False)


def neckline(slot="topDark"):
    lathe("collar", [(1.30, 0.20, 0.175), (1.295, 0.245, 0.215), (1.33, 0.245, 0.21), (1.365, 0.205, 0.18),
                     (1.35, 0.17, 0.15)], slot, CHEST, 240, cap=False)


def bare_arms():
    for s, side in SIDES:
        tube(f"arm.{side}", [(s * 0.36, 0, 1.17, 0.10), (s * 0.49, -0.01, 0.98, 0.10), (s * 0.545, -0.03, 0.82, 0.095)],
             "skin", limb("arm", side), 380)


def short_sleeves():
    bare_arms()
    for s, side in SIDES:
        tube(f"sleeve.{side}", [(s * 0.31, 0, 1.19, 0.13), (s * 0.40, 0, 1.12, 0.148), (s * 0.455, 0, 1.045, 0.152)],
             "top", rigid(f"arm.{side}"), 360)


def long_sleeves(r=0.135, cuff="topDark"):
    """Down to the wrist, with a cuff. No arm underneath: it would poke through when the elbow bends."""
    for s, side in SIDES:
        tube(f"sleeve.{side}", [(s * 0.31, 0, 1.19, 0.13), (s * 0.41, 0, 1.11, r + 0.012), (s * 0.49, -0.01, 0.98, r),
                                (s * 0.535, -0.025, 0.865, r - 0.012)], "top", limb("arm", side), 620)
        tube(f"cuff.{side}", [(s * 0.532, -0.023, 0.872, r - 0.012), (s * 0.543, -0.028, 0.838, r - 0.014)], cuff,
             rigid(f"hand.{side}"), 240)  # not the forearm: it stretches


def shirt_collar(slot, drop=1.19, gap=7, point=10):
    """Two flaps folded over the neckline, open at the front."""
    prof = [(drop, 0.405, 0.302), (1.25, 0.375, 0.277), (1.30, 0.315, 0.245), (1.35, 0.23, 0.205)]
    start = lambda z: gap + point * smoothstep(drop + 0.11, drop, z)
    wrap("collar", prof, start, lambda z: 360 - start(z), slot, CHEST, 620, 0.028)


def button(name, z, slot, x=0.0, lift=0.012, size=0.024):
    blob(name, (x, torso_y(x, z) - lift, z), (size, 0.014, size), slot, torso, 60)


@piece("topStyle", "tshirt")
def tshirt():
    """Short sleeves and a small patch on the chest, on the avatar's right."""
    trunk()
    neckline()
    blob("patch", (-0.16, -0.292, 1.03), (0.075, 0.018, 0.075), "topAccent", torso, 180, 5,
         (math.radians(-5), 0, math.radians(-7)))
    short_sleeves()


@piece("topStyle", "polo")
def polo():
    trunk()
    shirt_collar("topAccent")
    on_torso("placket", [(1.02, -0.045, 0.045), (1.27, -0.045, 0.045)], 0.010, "topDark", torso, 120)
    button("button.1", 1.16, "topAccent", lift=0.018)
    button("button.2", 1.07, "topAccent", lift=0.018)
    short_sleeves()


@piece("topStyle", "blouse")
def blouse():
    """Round collar, fuller sleeves and a flared hem."""
    lathe("trunk", [(0.645, 0.43, 0.32), (0.65, 0.475, 0.365), (0.68, 0.47, 0.36), (0.78, 0.435, 0.33), *TORSO[3:]], "top", torso, 1100,
          n=120, power=2.5, wave=lambda a, z: 0.022 * smoothstep(0.86, 0.66, z) * math.cos(12 * a))
    shirt_collar("topAccent", 1.16, 3, 16)
    button("button.1", 1.06, "topAccent")
    button("button.2", 0.94, "topAccent")
    bare_arms()
    for s, side in SIDES:
        tube(f"sleeve.{side}", [(s * 0.31, 0, 1.19, 0.135), (s * 0.41, 0, 1.11, 0.165), (s * 0.485, -0.01, 0.99, 0.168), (s * 0.505, -0.012, 0.95, 0.145)],
             "top", limb("arm", side), 520)


@piece("topStyle", "shirt_tie")
def shirt_tie():
    trunk()
    on_torso("tie", [(0.76, -0.004, 0.004), (0.83, -0.075, 0.075), (1.17, -0.042, 0.042)], 0.018, "topAccent", torso, 260)
    blob("knot", (0, torso_y(0, 1.2) - 0.022, 1.205), (0.058, 0.032, 0.045), "topAccent", CHEST, 140, 2.6)
    shirt_collar("topLight", 1.19, 8, 12)
    long_sleeves(0.13, "topLight")


@piece("topStyle", "sweater")
def sweater():
    """One stripe around the chest, ribbed hem and neck."""
    trunk()
    neckline()
    ring("stripe", 0.965, 1.055, 0.010, "topAccent", 520)
    ring("hem", 0.655, 0.73, 0.014, "topDark")
    long_sleeves(0.142)


@piece("topStyle", "hoodie")
def hoodie():
    """Hood down on the back, two cords and a front pocket."""
    trunk(grow=0.012)
    ring("hem", 0.65, 0.73, 0.022, "topDark")
    on_torso("pocket", [(0.76, -0.21, 0.21), (0.86, -0.21, 0.21), (0.95, -0.13, 0.13)], 0.034, "topDark", torso, 260, 0.04)
    # The hood: a thick roll around the neck and a soft bag behind.
    wrap("hood", [(1.18, 0.40, 0.30), (1.24, 0.43, 0.34), (1.30, 0.40, 0.33), (1.35, 0.31, 0.27)], lambda z: 14 + 60 * (1.35 - z),
         lambda z: 346 - 60 * (1.35 - z), "top", CHEST, 620, 0.07)
    blob("bag", (0, 0.31, 1.16), (0.33, 0.15, 0.20), "top", CHEST, 420, 2.4, (math.radians(12), 0, 0))
    for s, side in SIDES:
        x = s * 0.085
        loop_tube(f"cord.{side}", [(x, torso_y(x, z) - 0.032, z) for z in (1.22, 1.17, 1.12, 1.07, 1.02)], 0.016, "topAccent", torso, 110, closed=False)
        blob(f"cordEnd.{side}", (x, torso_y(x, 1.0) - 0.032, 1.005), (0.024, 0.022, 0.030), "topAccent", torso, 60)
    long_sleeves(0.148)


@piece("topStyle", "jacket")
def jacket():
    """Open at the front over a shirt in the accent colour, with lapels."""
    trunk("topAccent")
    prof = [(0.64, 0.452, 0.342), (0.70, 0.460, 0.350), (0.82, 0.455, 0.348), (1.00, 0.436, 0.332), (1.16, 0.418, 0.312),
            (1.27, 0.360, 0.270), (1.33, 0.260, 0.222)]
    start = lambda z: 22 + 6 * smoothstep(1.0, 1.3, z)
    wrap("jacket", prof, start, lambda z: 360 - start(z), "top", torso, 1200, 0.045)
    for s, side in SIDES:
        out = [(z, x + 0.016, y + 0.016) for z, x, y in prof if z >= 0.99]
        wide = lambda z: 4 + 20 * smoothstep(0.99, 1.18, z)
        if s > 0:
            wrap("lapel.L", out, start, lambda z: start(z) + wide(z), "topLight", torso, 220, 0.03)
        else:
            wrap("lapel.R", out, lambda z: -start(z) - wide(z), lambda z: -start(z), "topLight", torso, 220, 0.03)
    long_sleeves(0.145)
