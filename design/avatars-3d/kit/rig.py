"""One skeleton for every avatar. Same bones, names and rest pose, so any clip plays on any piece.

Units: 1 = 10 sprite pixels = 10 world units of the office map. Feet at z = 0, facing -Y, .L at +X.
Arms and legs are flat chains (each bone is a child of the chest or the hips): the arms are shorter
than the head, so clips stretch them, and a flat chain stretches without skewing the next bone.
"""
import bpy
from mathutils import Vector

HIP_Z = 0.56
JOINTS = {  # for .L; .R is the mirror image
    "shoulder": (0.36, 0.0, 1.17), "elbow": (0.49, -0.01, 0.98), "wrist": (0.548, -0.035, 0.80), "hand": (0.56, -0.05, 0.70),
    "hip": (0.215, 0.0, HIP_Z), "knee": (0.215, 0.0, 0.37), "ankle": (0.215, 0.0, 0.17), "waist": (0.2, -0.25, 0.69), "hem": (0.2, -0.43, 0.41), "toe": (0.215, -0.17, 0.05),
}


def joint(name, side):
    x, y, z = JOINTS[name]
    return Vector((x if side == "L" else -x, y, z))


BONES = {  # name: (parent, head, tail)
    "root": (None, (0, 0, 0), (0, 0, 0.3)),
    "hips": ("root", (0, 0, 0.60), (0, 0, 0.76)),
    "chest": ("hips", (0, 0, 0.76), (0, 0, 1.28)),
    "head": ("chest", (0, 0, 1.32), (0, 0, 2.2)),
    "eyes": ("head", (0, -0.55, 1.72), (0, -0.55, 1.82)),
    "mouth": ("head", (0, -0.58, 1.50), (0, -0.58, 1.58)),
}
for _s in "LR":
    BONES[f"arm.{_s}"] = ("chest", joint("shoulder", _s), joint("elbow", _s))
    BONES[f"forearm.{_s}"] = ("chest", joint("elbow", _s), joint("wrist", _s))
    BONES[f"hand.{_s}"] = ("chest", joint("wrist", _s), joint("hand", _s))
    BONES[f"hold.{_s}"] = (f"hand.{_s}", joint("hand", _s), joint("hand", _s) + Vector((0, 0, 0.1)))
    BONES[f"thigh.{_s}"] = ("hips", joint("hip", _s), joint("knee", _s))
    BONES[f"cloth.{_s}"] = ("hips", joint("waist", _s), joint("hem", _s))  # front of a skirt, folds at the waist
    BONES[f"shin.{_s}"] = ("hips", joint("knee", _s), joint("ankle", _s))
    BONES[f"foot.{_s}"] = ("hips", joint("ankle", _s), joint("toe", _s))


def build(collection):
    data = bpy.data.armatures.new("rig")
    rig = bpy.data.objects.new("rig", data)
    collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    for name, (parent, head, tail) in BONES.items():
        b = data.edit_bones.new(name)
        b.head, b.tail = head, tail
        if parent:
            b.parent = data.edit_bones[parent]
    bpy.ops.object.mode_set(mode="OBJECT")
    data.display_type = "STICK"
    rig.show_in_front = True
    return rig


# ---------------------------------------------------------------- weights: point -> {bone: weight}
def smoothstep(a, b, x):
    t = max(0.0, min(1.0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def rigid(bone):
    return lambda co: {bone: 1.0}


def limb(kind, side, soft=0.06):
    """kind 'arm' or 'leg': blends across the two joints of the limb."""
    names = ("arm", "forearm", "hand") if kind == "arm" else ("thigh", "shin", "foot")
    a, b, c = (joint(j, side) for j in (("shoulder", "elbow", "wrist") if kind == "arm" else ("hip", "knee", "ankle")))

    def weights(co):
        low = smoothstep(-soft, soft, (co - b).dot((c - a).normalized()))
        end = smoothstep(-soft * 0.7, soft * 0.7, (co - c).dot((c - b).normalized()))
        return {f"{names[0]}.{side}": 1 - low, f"{names[1]}.{side}": low * (1 - end), f"{names[2]}.{side}": low * end}
    return weights


def torso(co):
    up = smoothstep(0.66, 0.92, co.z)
    return {"hips": 1 - up, "chest": up}


def skirt(co):
    """The front lifts with the cloth bones (how much is up to each clip); the back stays with the hips."""
    leg = smoothstep(0.72, 0.52, co.z) * smoothstep(0.22, -0.22, co.y) * 0.95
    left = smoothstep(-0.32, 0.32, co.x)
    return {"hips": 1 - leg, "cloth.L": leg * left, "cloth.R": leg * (1 - left)}
