"""Colours: palette.json turns a look into one colour per slot, and each slot is one material."""
import json
import os

import bpy
from mathutils import Vector

with open(os.path.join(os.path.dirname(__file__), "palette.json"), encoding="utf8") as f:
    PALETTE = {k: v for k, v in json.load(f).items() if not k.startswith("_")}

# The finish: no lights. A surface is brighter or darker only by where it points as seen from the
# camera (x right, y up, z into the screen), so nothing casts a shadow and every angle has the same tones.
LIGHT_DIR = Vector((-0.45, 0.64, -0.62)).normalized()
SHADE = (-0.5, 1.0, 0.42, 1.12)  # dot range, then what the colour is multiplied by


def channels(h):
    return [int(h[i:i + 2], 16) for i in (1, 3, 5)]


def slot_color(slot, look):
    rule = PALETTE[slot]
    r, g, b = channels(look["skin"])
    if "dark" in rule and (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.38:
        rule = rule["dark"]
    elif "m" in rule and look.get("look") == "m":
        rule = rule["m"]
    pick = lambda v: channels(v if v.startswith("#") else look[v])
    out = pick(rule["from"])
    if "mix" in rule:
        out = [a * (1 - rule["t"]) + b * rule["t"] for a, b in zip(out, pick(rule["mix"]))]
    return "#%02x%02x%02x" % tuple(round(c) for c in out)


def linear(h):
    return [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in (v / 255 for v in channels(h))]


def material(slot):
    """The material of a slot. Renders use the shadeless nodes; the Principled node is only for the .glb."""
    m = bpy.data.materials.get(slot)
    if m:
        return m
    m = bpy.data.materials.new(slot)
    m.use_nodes = True
    m["rule"] = json.dumps(PALETTE[slot])
    t = m.node_tree
    bsdf = next(n for n in t.nodes if n.type == "BSDF_PRINCIPLED")
    out = next(n for n in t.nodes if n.type == "OUTPUT_MATERIAL")
    bsdf.inputs["Roughness"].default_value = 0.6
    geo = t.nodes.new("ShaderNodeNewGeometry")
    view = t.nodes.new("ShaderNodeVectorTransform")
    view.vector_type, view.convert_from, view.convert_to = "NORMAL", "WORLD", "CAMERA"
    dot = t.nodes.new("ShaderNodeVectorMath")
    dot.operation = "DOT_PRODUCT"
    dot.inputs[1].default_value = LIGHT_DIR
    ramp = t.nodes.new("ShaderNodeMapRange")
    ramp.interpolation_type = "SMOOTHSTEP"
    for name, v in zip(("From Min", "From Max", "To Min", "To Max"), SHADE):
        ramp.inputs[name].default_value = v
    emit = t.nodes.new("ShaderNodeEmission")
    emit.name = "Shadeless"
    # By name: the order of the sockets changes between Blender versions.
    t.links.new(geo.outputs["Normal"], view.inputs["Vector"])
    t.links.new(view.outputs["Vector"], dot.inputs[0])
    t.links.new(dot.outputs["Value"], ramp.inputs["Value"])
    t.links.new(ramp.outputs["Result"], emit.inputs["Strength"])
    t.links.new(emit.outputs["Emission"], out.inputs["Surface"])
    for i, n in enumerate((geo, view, dot, ramp, emit)):
        n.location = (-900 + 220 * i, -450)
    return m


def paint(look):
    for m in bpy.data.materials:
        if m.name in PALETTE:
            c = (*linear(slot_color(m.name, look)), 1)
            m.diffuse_color = c
            for n in m.node_tree.nodes:
                if n.type == "BSDF_PRINCIPLED":
                    n.inputs["Base Color"].default_value = c
                elif n.name == "Shadeless":
                    n.inputs["Color"].default_value = c


def for_export(on):
    """glTF only understands the Principled node: plug it in while exporting."""
    for m in bpy.data.materials:
        if m.name in PALETTE:
            t = m.node_tree
            kind = "BSDF_PRINCIPLED" if on else "EMISSION"
            src = next(n for n in t.nodes if n.type == kind)
            out = next(n for n in t.nodes if n.type == "OUTPUT_MATERIAL")
            t.links.new(src.outputs[0], out.inputs["Surface"])
