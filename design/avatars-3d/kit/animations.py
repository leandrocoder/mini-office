"""The clips, named after the poses of the office map. Each one is a function of t (0..1, loops) that
fills a Pose: how the body turns and where the hands and feet go. The arms and legs reach by themselves.

Numbers match the map (1 unit = 10 world units): chair seat 0.8, sofa 0.9, desk top 1.3, walking 4.2/s.
"""
import math
from dataclasses import dataclass, field

import bpy
from mathutils import Matrix, Quaternion, Vector

from .rig import BONES, joint, smoothstep

FPS = 20
CLIPS = {}
TAU = 2 * math.pi
SEAT_LIFT = 0.26   # how far sitting raises the hips: thighs sink a little into the seat
WALK_SPEED = 4.2   # units per second; the map walks at 42 world units per second


def clip(name, seconds):
    def mark(fn):
        CLIPS[name] = (seconds, fn)
        return fn
    return mark


def wave(t, n=1, phase=0.0):
    return math.sin(TAU * (n * t + phase))


def bump(t, a, b, c, d):
    """0 -> 1 between a and b, stays, back to 0 between c and d."""
    return smoothstep(a, b, t) * (1 - smoothstep(c, d, t))


def rot(x=0, y=0, z=0):
    """Degrees. x: leans forward, y: tilts to the avatar's left, z: turns to the avatar's left."""
    return (Matrix.Rotation(math.radians(z), 4, "Z") @ Matrix.Rotation(math.radians(y), 4, "Y")
            @ Matrix.Rotation(math.radians(x), 4, "X"))


@dataclass
class Limb:
    target: Vector
    bend: Vector                       # where the elbow or knee points
    follow: bool = True                # moves with the chest (hands) or the hips (feet)
    turn: Matrix | None = None         # rotation of the hand or foot; None: the hand follows the forearm
    middle: Vector | None = None       # exact place of the elbow or knee, instead of bend


@dataclass
class Pose:
    root: Vector = field(default_factory=lambda: Vector((0, 0, 0)))
    hips: Matrix = field(default_factory=Matrix)
    chest: Matrix = field(default_factory=Matrix)
    head: Matrix = field(default_factory=Matrix)
    eyes: float = 1.0                  # height: 0.1 = closed
    mouth: tuple = (1.0, 1.0)          # width, height
    cloth: dict = field(default_factory=lambda: {"L": 0.0, "R": 0.0})  # degrees the front of a skirt lifts
    hands: dict = field(default_factory=lambda: {s: Limb(joint("wrist", s), Vector((0.3 if s == "L" else -0.3, 1, 0))) for s in "LR"})
    feet: dict = field(default_factory=lambda: {s: Limb(joint("ankle", s), Vector((0, -1, 0)), False, Matrix()) for s in "LR"})

    def hand(self, side, x, y, z, follow=True, turn=None, bend=None):
        """x: distance from the middle, towards that hand's own side."""
        s = 1 if side == "L" else -1
        self.hands[side] = Limb(Vector((s * x, y, z)), Vector(bend or (s * 0.6, 0.6, -0.6)), follow, turn)

    def blink(self, t, *moments, width=0.035):
        for m in moments:
            self.eyes = min(self.eyes, 0.1 + 0.9 * smoothstep(width * 0.3, width, abs(t - m)))


# ---------------------------------------------------------------- building blocks
def breathe(p, t, n=1, amount=1.0):
    p.chest = rot(x=0.8 * amount * wave(t, n)) @ p.chest
    p.head = rot(x=-1.2 * amount * wave(t, n, -0.08)) @ p.head
    p.root.z += 0.006 * amount * wave(t, n)


def seated(p, t, swing=1.0):
    """On the edge of a seat, legs hanging. Place the avatar 0.15 to 0.3 behind the front edge of the seat."""
    p.root.z += SEAT_LIFT
    p.cloth = {"L": 66, "R": 66}
    for s, off in (("L", 0.0), ("R", 0.5)):
        x = 0.2 if s == "L" else -0.2
        k = swing * wave(t, 1, off)
        p.feet[s] = Limb(Vector((x, -0.47 - 0.06 * k, 0.50 + 0.012 * k * k)), Vector((0, -1, 0)), False, rot(x=-9 * k),
                         middle=Vector((x, -0.43, 0.79)))


def rest_hands(p):
    for s in "LR":
        p.hand(s, 0.30, -0.36, 0.80, bend=(0.9 if s == "L" else -0.9, 0.5, 0))


def wave_hand(p, t, n):
    k = wave(t, n)
    p.hand("R", 1.0 + 0.07 * k, -0.10, 1.74 - 0.03 * abs(k), bend=(-0.5, 0, -1))
    p.hands["R"].turn = rot(y=-150 + 16 * k)
    p.chest = rot(y=3) @ p.chest
    p.head = rot(y=3 + 1.5 * wave(t, n, 0.25)) @ p.head
    p.mouth = (0.95, 1.9)


def sip(p, t):
    up = bump(t, 0.28, 0.42, 0.62, 0.76)
    low, high = Vector((-0.34, -0.52, 1.10)), Vector((-0.13, -0.71, 1.46))
    at = low.lerp(high, up)
    tip = rot(x=-24 * bump(t, 0.42, 0.48, 0.58, 0.64))
    p.hands["R"] = Limb(at, Vector((-1, 0.3, -0.6)), True, tip)
    p.head = rot(x=-5 * up) @ p.head
    p.mouth = (1 - 0.25 * up, 1.0)
    p.eyes = 1 - 0.55 * up


# ---------------------------------------------------------------- clips
@clip("stand", 3.0)
def stand(p, t):
    breathe(p, t)
    p.hips = rot(y=0.8 * wave(t))
    p.head = rot(z=3 * wave(t)) @ p.head
    p.blink(t, 0.3, 0.82)


@clip("walk", 0.5)
def walk(p, t):
    ground, seconds = 0.40, 0.5                       # share of the cycle each foot is down
    reach = WALK_SPEED * seconds * ground / 2         # so a planted foot does not slide
    for s, off in (("L", 0.0), ("R", 0.5)):
        u = (t + off) % 1
        x = 0.17 if s == "L" else -0.17
        if u < ground:
            k = u / ground
            y, z, tilt = -reach + 2 * reach * k, 0.17, 14 * smoothstep(0.6, 1, k) - 12 * (1 - smoothstep(0, 0.3, k))
            z += 0.05 * smoothstep(0.7, 1, k)
        else:
            k = (u - ground) / (1 - ground)
            y, z, tilt = reach * math.cos(math.pi * k), 0.17 + 0.17 * math.sin(math.pi * k) + 0.05 * (1 - k), 26 * (1 - k) - 12 * k
        p.feet[s] = Limb(Vector((x, y, z)), Vector((0, -1, 0.2)), False, rot(x=tilt))
        p.cloth[s] = 24 * smoothstep(0.05, -reach, y)
        swing = math.cos(TAU * (t + off - 0.2 + 0.25))
        p.hand(s, 0.60, -0.04 + 0.30 * swing, 0.86 + 0.05 * abs(swing))
    p.root.z = 0.035 * (1 - math.cos(2 * TAU * (t - 0.2)))
    turn = math.cos(TAU * t)
    p.hips = rot(z=-7 * turn)
    p.chest = rot(x=5, z=13 * turn)
    p.head = rot(x=-4, y=2.5 * wave(t), z=-6 * turn)


@clip("sit", 3.0)
def sit(p, t):
    seated(p, t)
    rest_hands(p)
    breathe(p, t)
    p.head = rot(z=5 * wave(t), y=2 * wave(t, 1, 0.2)) @ p.head
    p.blink(t, 0.4, 0.9)


@clip("type", 1.6)
def type_(p, t):
    seated(p, t, 0.4)
    p.chest = rot(x=5)
    p.head = rot(x=-1, z=5 * wave(t)) @ rot(x=1.2 * wave(t, 4))
    for s, off in (("L", 0.0), ("R", 0.5)):
        tap = max(0, wave(t, 4, off))
        drift = wave(t, 1, off)
        p.hands[s] = Limb(Vector(((0.17 + 0.03 * drift) * (1 if s == "L" else -1), -0.84, 1.50 + 0.07 * tap)),
                          Vector((0.8 if s == "L" else -0.8, 0, -0.6)), False, rot(x=-62 + 14 * tap))
    p.blink(t, 0.55, width=0.06)


@clip("raise_hand", 1.2)
def raise_hand(p, t):
    breathe(p, t)
    wave_hand(p, t, 2)


@clip("raise_hand_seated", 1.2)
def raise_hand_seated(p, t):
    seated(p, t, 0.6)
    rest_hands(p)
    wave_hand(p, t, 2)


@clip("talk", 2.4)
def talk(p, t):
    breathe(p, t)
    open_ = max(0, wave(t, 5)) * (0.5 + 0.5 * abs(wave(t, 1, 0.1)))
    p.mouth = (1 - 0.15 * open_, 1 + 1.5 * open_)
    a, b = bump(t, 0.02, 0.14, 0.36, 0.48), bump(t, 0.50, 0.62, 0.84, 0.96)
    for s, k in (("R", a), ("L", b)):
        rest = joint("wrist", s)
        x = abs(rest.x) + 0.10 * k
        p.hand(s, x, rest.y - 0.40 * k, rest.z + (0.34 + 0.05 * wave(t, 5)) * k)
    p.head = rot(x=2.5 * wave(t, 2), y=3 * (b - a), z=4 * (a - b)) @ p.head
    p.blink(t, 0.49)


@clip("drink", 3.0)
def drink(p, t):
    breathe(p, t)
    sip(p, t)
    p.blink(t, 0.9)


@clip("drink_seated", 3.0)
def drink_seated(p, t):
    seated(p, t, 0.6)
    rest_hands(p)
    breathe(p, t)
    sip(p, t)
    p.blink(t, 0.9)


@clip("use", 1.6)
def use(p, t):
    """Pressing the buttons of the coffee machine."""
    press = max(bump(t, 0.08, 0.18, 0.22, 0.32), bump(t, 0.50, 0.60, 0.64, 0.74))
    breathe(p, t)
    p.chest = rot(x=3 * press, z=8) @ p.chest
    p.hand("R", 0.26 - 0.08 * bump(t, 0.35, 0.48, 0.8, 0.95), -0.62 - 0.14 * press, 1.46, turn=rot(x=-85), bend=(-1, 0.2, -0.5))
    p.head = rot(x=3, z=-4) @ p.head
    p.blink(t, 0.42, width=0.06)


@clip("stretch", 2.2)
def stretch(p, t):
    k = bump(t, 0.05, 0.35, 0.65, 0.95)
    breathe(p, t, 1, 1 - k)
    for s in "LR":
        rest = joint("wrist", s)
        side = 1 if s == "L" else -1
        a = k * math.pi * 0.86                       # out to the side and up
        centre = Vector((side * 0.40, 0, 1.17))
        r = (rest - centre).length * (1 - k) + 0.78 * k
        start = math.atan2(abs(rest.x) - 0.40, 1.17 - rest.z)
        ang = start * (1 - k) + a * 0.86
        pos = centre + Vector((side * (math.sin(ang) * r + 0.14 * k), -0.04, -math.cos(ang) * r))
        p.hands[s] = Limb(pos, Vector((side, 0, 0)), True)
        p.feet[s] = Limb(joint("ankle", s) + Vector((0, 0, 0.05 * k)), Vector((0, -1, 0)), False, rot(x=12 * k))
    p.root.z += 0.07 * k
    p.chest = rot(x=-7 * k, y=3 * wave(t, 1) * k) @ p.chest
    p.head = rot(x=-9 * k) @ p.head
    p.eyes = 1 - 0.88 * smoothstep(0.3, 0.7, k)
    p.mouth = (1 - 0.1 * k, 1 + 1.3 * k)


# ---------------------------------------------------------------- pose -> bones
def about(point, m):
    return Matrix.Translation(point) @ m @ Matrix.Translation(-point)


def chain(a, target, l1, l2, bend):
    """Two bones from a to target. Stretches when it is too far. Returns the middle joint."""
    line = target - a
    d = max(line.length, 1e-5)
    k = max(1.0, d / ((l1 + l2) * 0.985))
    l1, l2 = l1 * k, l2 * k
    u = line / d
    along = (l1 * l1 - l2 * l2 + d * d) / (2 * d)
    out = bend - u * bend.dot(u)
    out = out.normalized() if out.length > 1e-4 else Vector((0, 0, 0))
    return a + u * along + out * math.sqrt(max(0, l1 * l1 - along * along))


def solve(pose, rest):
    """Matrix of each bone in skeleton space."""
    head = {b: Vector(v[1]) for b, v in BONES.items()}
    tail = {b: Vector(v[2]) for b, v in BONES.items()}
    move = {"root": Matrix.Translation(pose.root)}     # movement of each bone from its rest pose
    move["hips"] = move["root"] @ about(head["hips"], pose.hips)
    move["chest"] = move["hips"] @ about(head["chest"], pose.chest)
    move["head"] = move["chest"] @ about(head["head"], pose.head)
    move["eyes"] = move["head"] @ about(head["eyes"], Matrix.Diagonal((1, 1, pose.eyes, 1)))
    move["mouth"] = move["head"] @ about(head["mouth"], Matrix.Diagonal((pose.mouth[0], 1, pose.mouth[1], 1)))
    for s, angle in pose.cloth.items():
        move[f"cloth.{s}"] = move["hips"] @ about(head[f"cloth.{s}"], rot(x=-angle))
    out = {b: m @ rest[b] for b, m in move.items()}

    def segment(bone, a, b, parent):
        was = parent.to_3x3() @ (tail[bone] - head[bone])
        q = was.rotation_difference(b - a)
        turn = q.to_matrix() @ parent.to_3x3()
        m = (turn @ rest[bone].to_3x3()).to_4x4()
        m.translation = a
        out[bone] = m @ Matrix.Diagonal((1, (b - a).length / was.length, 1, 1))
        return turn

    for limbs, parent, names in ((pose.hands, "chest", ("arm", "forearm", "hand")), (pose.feet, "hips", ("thigh", "shin", "foot"))):
        for s, limb in limbs.items():
            first, second, last = (f"{n}.{s}" for n in names)
            m = move[parent]
            start = m @ head[first]
            target = m @ limb.target if limb.follow else limb.target
            bend = m.to_3x3() @ limb.bend if limb.follow else limb.bend
            mid = limb.middle or chain(start, target, (tail[first] - head[first]).length, (tail[second] - head[second]).length, bend)
            segment(first, start, mid, m)
            turn = segment(second, mid, target, m)
            if limb.turn is not None:
                turn = (m.to_3x3() if limb.follow else Matrix.Identity(3)) @ limb.turn.to_3x3()
            end = (turn @ rest[last].to_3x3()).to_4x4()
            end.translation = target
            out[last] = end
            if names[2] == "hand":
                out[f"hold.{s}"] = end @ rest[last].inverted() @ rest[f"hold.{s}"]
    return out


def build(rig):
    """One action per clip, each on its own muted NLA track (that is what the .glb export reads)."""
    scene = bpy.context.scene
    scene.render.fps = FPS
    rest = {b.name: b.matrix_local.copy() for b in rig.data.bones}
    parent = {b: v[0] for b, v in BONES.items()}
    for b in rig.pose.bones:
        b.rotation_mode = "QUATERNION"
    data = rig.animation_data_create()
    for name, (seconds, fn) in CLIPS.items():
        action = bpy.data.actions.new(name)
        action.use_fake_user = True
        data.action = action
        frames = round(seconds * FPS)
        last = {}
        for f in range(frames + 1):
            pose = Pose()
            fn(pose, (f / frames) % 1)
            out = solve(pose, rest)
            for bone in rig.pose.bones:
                b, up = bone.name, parent[bone.name]
                base = out[up] @ rest[up].inverted() @ rest[b] if up else rest[b]
                loc, q, scale = (base.inverted() @ out[b]).decompose()
                if b in last and last[b].dot(q) < 0:
                    q = Quaternion(-q)
                last[b] = q
                bone.location, bone.rotation_quaternion, bone.scale = loc, q, scale
                for path in ("location", "rotation_quaternion", "scale"):
                    bone.keyframe_insert(path, frame=f, group=b)
        data.action = None
        track = data.nla_tracks.new()
        track.name = name
        track.strips.new(name, 0, action).name = name
        track.mute = True
    for b in rig.pose.bones:
        b.matrix_basis = Matrix()


def show(rig, name):
    """Makes a clip the one that plays in Blender's timeline."""
    scene = bpy.context.scene
    data = rig.animation_data
    data.action = bpy.data.actions[name]
    if hasattr(data, "action_slot") and data.action_slot is None:
        data.action_slot = data.action.slots[0]
    scene.frame_start, scene.frame_end = 0, round(CLIPS[name][0] * FPS) - 1
    scene.frame_set(0)
