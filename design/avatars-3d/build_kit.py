"""Builds dist/kit.glb: the skeleton, every piece and every clip, in one file the app can dress any avatar from.

    blender --background --python-exit-code 1 --python design/avatars-3d/build_kit.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from kit import animations, colors, scene  # noqa: E402
from kit.pieces import REGISTRY  # noqa: E402

rig = scene.start()
parts = scene.make(REGISTRY, rig)
colors.paint(scene.read_look("larissa"))
animations.build(rig)
scene.export(os.path.join(scene.HERE, "dist", "kit.glb"), rig, [o for p in parts.values() for o in p])
for name, objects in parts.items():
    print(f"piece {name}: {scene.triangles(objects)} triangles")
print("clips:", ", ".join(animations.CLIPS))
