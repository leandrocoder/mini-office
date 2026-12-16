"""Scene, cameras and files shared by build_kit.py and build_avatar.py."""
import json
import math
import os

import bpy
from mathutils import Vector

from . import animations, colors, fit, geometry, rig as skeleton
from .pieces import REGISTRY

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BACKDROP = (0.62, 0.72, 0.78, 1)


def read_look(avatar):
    with open(os.path.join(HERE, avatar, "look.json"), encoding="utf8") as f:
        return json.load(f)


def start():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    rig = skeleton.build(bpy.context.scene.collection)
    rig["fit"] = json.dumps(fit.FIT)  # travels inside the .glb
    return rig


def make(names, rig):
    """Builds pieces, one collection each. Returns {piece: objects}."""
    scene, out = bpy.context.scene, {}
    for name in names:
        REGISTRY[name]()
        coll = bpy.data.collections.new(name)
        scene.collection.children.link(coll)
        out[name] = geometry.take()
        for o in out[name]:
            geometry.finish(o, rig)
            o["piece"] = name
            o["part"] = o.name
            scene.collection.objects.unlink(o)
            coll.objects.link(o)
    return out


def triangles(objects):
    return sum(len(p.vertices) - 2 for o in objects for p in o.data.polygons)


def studio():
    scene = bpy.context.scene
    coll = bpy.data.collections.new("Studio")
    scene.collection.children.link(coll)
    cams = {}
    for name, angle, height in (("front", 0, 1.45), ("quarter", 30, 2.9), ("side", -90, 1.45), ("back", 180, 1.45)):
        c = bpy.data.cameras.new(f"Studio {name}")
        c.type, c.ortho_scale = "ORTHO", 3.4
        o = bpy.data.objects.new(f"Studio {name}", c)
        a = math.radians(angle)
        o.location = (10 * math.sin(a), -10 * math.cos(a), height)
        o.rotation_euler = (Vector((0, 0, 1.45)) - o.location).to_track_quat("-Z", "Y").to_euler()
        coll.objects.link(o)
        cams[name] = o
    scene.camera = cams["front"]
    scene.world = bpy.data.worlds.new("Backdrop")
    scene.world.use_nodes = True
    bg = next(n for n in scene.world.node_tree.nodes if n.type == "BACKGROUND")
    bg.inputs["Color"].default_value, bg.inputs["Strength"].default_value = BACKDROP, 1
    scene.view_settings.view_transform = "Standard"  # keeps the app's own colours
    scene.render.resolution_x, scene.render.resolution_y = 1000, 1200
    return cams


def export(path, rig, objects):
    for o in bpy.data.objects:
        o.select_set(o is rig or o in objects)
    rig.animation_data.action = None
    colors.for_export(True)
    bpy.ops.export_scene.gltf(filepath=path, use_selection=True, export_extras=True, export_animation_mode="NLA_TRACKS",
                              export_force_sampling=True, export_optimize_animation_size=True, export_texcoords=False,
                              export_def_bones=False, export_rest_position_armature=True, export_yup=True)
    colors.for_export(False)
    for o in bpy.data.objects:
        o.select_set(False)


def save(path, rig, clip):
    animations.show(rig, clip)
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type == "VIEW_3D":
                area.spaces.active.shading.type = "MATERIAL"
                area.spaces.active.region_3d.view_perspective = "CAMERA"
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=path)
