from ..geometry import lathe
from ..rig import rigid
from . import piece


@piece("prop", "mug")
def mug():
    """Coffee mug in the right hand. Shown only by the clips that hold it."""
    x, y, z = -0.40, -0.06, 0.70
    hold = rigid("hold.R")
    lathe("mug", [(z, 0.075, 0.075, y), (z + 0.01, 0.088, 0.088, y), (z + 0.17, 0.092, 0.092, y), (z + 0.18, 0.085, 0.085, y),
                  (z + 0.165, 0.076, 0.076, y), (z + 0.14, 0.074, 0.074, y)], "mug", hold, 320, n=24, x=x, cap=True)
    lathe("coffee", [(z + 0.143, 0.074, 0.074, y), (z + 0.148, 0.072, 0.072, y)], "coffee", hold, 60, n=24, x=x)
