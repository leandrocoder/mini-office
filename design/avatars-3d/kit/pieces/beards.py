from ..geometry import clay, face_y, head_band, horn, on_face
from ..rig import rigid, smoothstep
from . import piece

HEAD = rigid("head")
LOW = lambda a: 0.0


def jaw(front):
    """Upper limit of a beard: under the nose, up to the sideburn, then down below the ear."""
    def high(a):
        b = abs(a)
        return front + (1.86 - front) * smoothstep(34, 50, b) - 0.42 * smoothstep(60, 88, b)
    return high


@piece("facialHair", "stubble")
def stubble():
    """Only a shade on the skin."""
    head_band("stubble", LOW, jaw(1.585), 0.012, "stubble", HEAD, 900, span=(-100, 100))


@piece("facialHair", "beard")
def beard():
    """Full, from ear to ear. The mouth moves forward to stay in sight (see fit.json)."""
    head_band("beard", LOW, jaw(1.585), 0.05, "hair", HEAD, 1400, span=(-100, 100), soft=14)


@piece("facialHair", "mustache")
def mustache():
    halves = [horn([(0, face_y(0, 1.573) - 0.022, 1.573), (s * 0.10, face_y(0.10, 1.585) - 0.03, 1.60), (s * 0.19, face_y(0.19, 1.54) - 0.012, 1.535)],
                   [0.034, 0.046, 0.008]) for s in (1, -1)]
    clay("mustache", halves, "hair", HEAD, 420, voxel=0.007, soft=5)


@piece("facialHair", "goatee")
def goatee():
    on_face("goatee", 0, 1.395, (0.125, 0.045, 0.062), "hair", HEAD, 320, power=2.4)
