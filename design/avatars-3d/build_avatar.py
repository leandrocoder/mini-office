"""Builds one avatar from <avatar>/look.json: an animated .blend and .glb, and the renders.

    blender --background --python-exit-code 1 --python design/avatars-3d/build_avatar.py -- larissa

The app does not need these files (it uses dist/kit.glb); they are for looking at and for use elsewhere.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402
from kit import animations, colors, fit, scene  # noqa: E402
from kit.pieces import wanted  # noqa: E402

avatar = sys.argv[sys.argv.index("--") + 1]
look = scene.read_look(avatar)
out = os.path.join(scene.HERE, avatar)
names = wanted(look)

rig = scene.start()
parts = scene.make(names, rig)
fit.apply(look, parts)
objects = [o for p in parts.values() for o in p]
colors.paint(look)
for view, camera in scene.studio().items():
    bpy.context.scene.camera = camera
    bpy.context.scene.render.filepath = os.path.join(out, f"{view}.png")
    bpy.ops.render.render(write_still=True)
bpy.context.scene.camera = bpy.data.objects["Studio front"]
bpy.context.scene.render.filepath = "//front.png"

animations.build(rig)
scene.export(os.path.join(out, f"{avatar}.glb"), rig, objects)
scene.save(os.path.join(out, f"{avatar}.blend"), rig, "walk")
print(f"built {look['name']}: {scene.triangles(objects)} triangles, {len(animations.CLIPS)} clips")
