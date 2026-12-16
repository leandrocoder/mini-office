import math

from ..geometry import lathe
from ..rig import limb, rigid, skirt, smoothstep
from . import piece


def bare_legs():
    for s, side in ((1, "L"), (-1, "R")):
        lathe(f"leg.{side}", [(0.12, 0.115, 0.115), (0.18, 0.118, 0.118), (0.26, 0.122, 0.122), (0.32, 0.126, 0.126),
                              (0.37, 0.130, 0.130), (0.42, 0.133, 0.133), (0.48, 0.136, 0.136), (0.55, 0.14, 0.14),
                              (0.64, 0.12, 0.12)], "skin", limb("leg", side), 360, n=24, x=s * 0.215)


def waist():
    lathe("waist", [(0.485, 0.12, 0.10), (0.50, 0.24, 0.16), (0.56, 0.36, 0.23), (0.62, 0.388, 0.268), (0.68, 0.39, 0.28), (0.74, 0.37, 0.26)],
          "bottom", rigid("hips"), 420, power=2.5)


@piece("bottomStyle", "skirt")
def pleated_skirt():
    """Pleats open towards the hem; the hem folds in, so the cloth has thickness."""
    bare_legs()
    lathe("skirt", [(0.46, 0.36, 0.28), (0.405, 0.50, 0.41), (0.40, 0.535, 0.445), (0.425, 0.54, 0.45),
                    (0.52, 0.49, 0.39), (0.64, 0.415, 0.305), (0.70, 0.39, 0.28), (0.74, 0.36, 0.25)],
          "bottom", skirt, 1500, n=168, power=2.5, wave=lambda a, z: 0.055 * smoothstep(0.70, 0.42, z) * math.cos(14 * a))


@piece("bottomStyle", "pants")
def pants():
    waist()
    for s, side in ((1, "L"), (-1, "R")):
        # Folded hem, open over the shoe.
        lathe(f"trouser.{side}", [(0.25, 0.12, 0.12), (0.185, 0.145, 0.15), (0.175, 0.168, 0.172), (0.20, 0.175, 0.18),
                                  (0.27, 0.172, 0.178), (0.32, 0.172, 0.18), (0.37, 0.173, 0.183), (0.42, 0.176, 0.197),
                                  (0.48, 0.180, 0.215), (0.55, 0.181, 0.235), (0.62, 0.176, 0.248), (0.67, 0.15, 0.22)],
              "bottom", limb("leg", side), 560, n=32, x=s * 0.205)


@piece("bottomStyle", "shorts")
def shorts():
    bare_legs()
    waist()
    for s, side in ((1, "L"), (-1, "R")):
        lathe(f"short.{side}", [(0.46, 0.14, 0.15), (0.385, 0.165, 0.175), (0.375, 0.186, 0.205), (0.395, 0.192, 0.212),
                                (0.43, 0.191, 0.214), (0.48, 0.189, 0.222), (0.55, 0.184, 0.237), (0.62, 0.177, 0.248), (0.67, 0.15, 0.22)],
              "bottom", limb("leg", side), 480, n=32, x=s * 0.203)
