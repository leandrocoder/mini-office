from ..geometry import HEAD_C, HEAD_P, HEAD_S, blob, lathe, on_face
from ..rig import rigid
from . import piece


@piece("body", "base")
def base():
    """Head, face, hands and shoes: what every avatar has."""
    head = rigid("head")
    blob("head", HEAD_C, HEAD_S, "skin", head, 1400, HEAD_P)
    lathe("neck", [(1.22, 0.16, 0.15), (1.40, 0.16, 0.15)], "skin", head, 60)
    on_face("nose", 0, 1.64, (0.042, 0.04, 0.034), "skin", head, 70)
    on_face("mouth", 0, 1.50, (0.085, 0.016, 0.036), "mouth", rigid("mouth"), 110, power=2.4)
    for s, side in ((1, "L"), (-1, "R")):
        on_face(f"eye.{side}", s * 0.25, 1.72, (0.058, 0.022, 0.115), "eyes", rigid("eyes"), 170, power=2.3)
        on_face(f"eyeShine.{side}", s * 0.25 - 0.018, 1.775, (0.019, 0.010, 0.026), "eyeShine", rigid("eyes"), 50, lift=0.018)
        on_face(f"cheek.{side}", s * 0.385, 1.555, (0.078, 0.008, 0.05), "blush", head, 90)
        blob(f"ear.{side}", (s * 0.665, 0.02, 1.70), (0.055, 0.085, 0.105), "skin", head, 130)
        blob(f"hand.{side}", (s * 0.555, -0.04, 0.765), (0.105, 0.115, 0.12), "skin", rigid(f"hand.{side}"), 260)
        blob(f"thumb.{side}", (s * 0.495, -0.115, 0.795), (0.042, 0.055, 0.052), "skin", rigid(f"hand.{side}"), 60)
        foot = rigid(f"foot.{side}")
        x = s * 0.215
        lathe(f"shoe.{side}", [(0.05, 0.155, 0.215, -0.05), (0.10, 0.165, 0.225, -0.05), (0.17, 0.155, 0.205, -0.04),
                               (0.225, 0.14, 0.155, 0), (0.25, 0.128, 0.132, 0.005), (0.235, 0.10, 0.10, 0.005)],
              "shoes", foot, 340, power=2.3, x=x)
        lathe(f"sole.{side}", [(0.0, 0.16, 0.222, -0.05), (0.012, 0.172, 0.235, -0.05), (0.05, 0.174, 0.237, -0.05),
                               (0.065, 0.16, 0.222, -0.05)], "soles", foot, 150, power=2.3, x=x)
