"""The pieces. Each one is a function marked with @piece("<look key>", "<value>") that calls the shapes
in geometry.py. A new piece is a new function: nothing else has to know about it.

A piece brings the part of the body it decides how to show: a t-shirt brings the bare arms, a skirt
brings the bare legs, trousers bring none.
"""
REGISTRY = {}
KEYS = ("hairStyle", "topStyle", "bottomStyle", "accessory", "facialHair")


def piece(key, value):
    def mark(fn):
        REGISTRY[f"{key}={value}"] = fn
        return fn
    return mark


from . import accessories, beards, body, bottoms, hair, props, tops  # noqa: E402,F401


def wanted(look):
    """Names of the pieces a look needs. Stops if one was not modelled yet."""
    names = ["body=base"] + [f"{k}={look[k]}" for k in KEYS if look.get(k, "none") != "none"]
    missing = [n for n in names if n not in REGISTRY]
    if missing:
        raise SystemExit(f"{look['name']}: pieces not modelled yet: {', '.join(missing)} (see prompts/02-nova-peca.md)")
    return names
