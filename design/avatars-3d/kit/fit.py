"""Applies fit.json to the pieces of one avatar (runtime/avatar.js does the same in the app)."""
import json
import os

from .rig import smoothstep

with open(os.path.join(os.path.dirname(__file__), "fit.json"), encoding="utf8") as f:
    FIT = {k: v for k, v in json.load(f).items() if not k.startswith("_")}


def squash(p, rule):
    c, r = rule["center"], rule["radius"]
    d = [(a - b) / s if s else 0 for a, b, s in zip(p, c, r)]
    far = sum(v * v for v in d) ** 0.5
    k = smoothstep(*rule["from"], p[2])
    if "slab" in rule:
        k *= 1 - smoothstep(*rule["slab"], abs(p[1] - c[1]))
    if far <= 1 or not k:
        return p
    to = 1 + (1 / far - 1) * k
    return [b + (a - b) * to if s else a for a, b, s in zip(p, c, r)]


def apply(look, parts):
    rule = FIT["squash"].get(look.get("accessory"))
    for piece, objects in parts.items():
        for o in objects:
            name, _, side = o["part"].partition(".")
            if rule and piece.startswith("hairStyle="):
                for v in o.data.vertices:
                    v.co = squash(list(v.co), rule)
            for s in FIT["shift"]:
                if s["object"] == name and look.get(s["key"]) in s["values"]:
                    x, y, z = s["by"]
                    for v in o.data.vertices:
                        v.co += type(v.co)((-x if side.startswith("R") else x, y, z))
