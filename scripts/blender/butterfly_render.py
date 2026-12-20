# Studio renders of the founder's peacock butterfly (scripts/blender/butterfly.py --render DIR): a
# neutral grey sweep, a soft key, fill and rim, Cycles on the CPU. Each view poses the wings (open
# flat from above, closed upright from the side, half open three-quarter, and a close-up of the
# forewing's eyespot to see the scales). For looking at the model's full quality; never shipped.
import math
import os

import bpy
from mathutils import Quaternion, Vector

FLOOR = -0.116  # its feet, standing


def B(x, y, z):
    return Vector((x, -z, y))


def light(name, kind, at, energy, size, colour=(1, 1, 1)):
    data = bpy.data.lights.new(name, kind)
    data.energy = energy
    data.color = colour
    if kind == "AREA":
        data.size = size
    obj = bpy.data.objects.new(name, data)
    obj.location = at
    bpy.context.scene.collection.objects.link(obj)
    obj.rotation_euler = (Vector((0, 0, 0)) - at).to_track_quat("-Z", "Y").to_euler()
    return obj


def studio():
    scene = bpy.context.scene
    world = bpy.data.worlds.new("studio")
    world.use_nodes = True
    bg = world.node_tree.nodes["Background"]
    bg.inputs["Color"].default_value = (0.55, 0.56, 0.58, 1)
    bg.inputs["Strength"].default_value = 0.4
    scene.world = world
    bpy.ops.mesh.primitive_plane_add(size=8, location=(0, 0, FLOOR))
    floor = bpy.context.active_object
    mat = bpy.data.materials.new("sweep")
    mat.use_nodes = True
    mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.42, 0.43, 0.45, 1)
    mat.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.9
    floor.data.materials.append(mat)
    light("key", "AREA", Vector((1.6, -1.8, 2.2)), 260, 1.6, (1.0, 0.97, 0.92))
    light("fill", "AREA", Vector((-2.0, -1.2, 1.0)), 90, 2.4, (0.9, 0.95, 1.0))
    light("rim", "AREA", Vector((0.4, 2.2, 1.6)), 200, 1.2)
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = int(os.environ.get("BUTTERFLY_SAMPLES", "96"))
    scene.cycles.use_denoising = True
    scene.render.resolution_x = 1400
    scene.render.resolution_y = 1000
    scene.view_settings.view_transform = "Standard"


def pose(rig, fore, hind, sweep=0.0):
    """Raises each wing about the body's long axis (game +Z, Blender -Y) by `fore` / `hind` radians."""
    for name, angle, s in (("forewing_R", fore, 1), ("forewing_L", fore, -1), ("hindwing_R", hind, 1), ("hindwing_L", hind, -1)):
        pb = rig.pose.bones[name]
        pb.rotation_mode = "QUATERNION"
        rest = rig.data.bones[name].matrix_local.to_quaternion()
        q = Quaternion(Vector((0, -1, 0)), angle * s) @ Quaternion(Vector((0, 0, 1)), sweep * s if name.startswith("fore") else 0)
        pb.rotation_quaternion = rest.inverted() @ q @ rest
    bpy.context.view_layer.update()


def camera(at, target, lens):
    data = bpy.data.cameras.new("cam")
    data.lens = lens
    obj = bpy.data.objects.new("cam", data)
    obj.location = at
    bpy.context.scene.collection.objects.link(obj)
    obj.rotation_euler = (Vector(target) - Vector(at)).to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.camera = obj
    return obj


def shoot(path, at, target, lens):
    cam = camera(at, target, lens)
    if abs((Vector(target) - Vector(at)).normalized().z) > 0.99:
        # Straight down: the head (game -Z, Blender +Y) at the top of the frame.
        cam.rotation_euler = (0, 0, 0)
    bpy.context.scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    bpy.data.objects.remove(cam)


def render(rig, butterfly, out):
    os.makedirs(out, exist_ok=True)
    studio()
    views = os.environ.get("BUTTERFLY_VIEWS", "top,side,three-quarter,scales,head,front").split(",")
    # Game coordinates: it faces -Z; Blender's are (x, -z, y). Each: camera, target, lens, wing pose.
    shots = {
        "top": (B(0.0, 2.3, 0.0601), B(0, 0, 0.06), 50, (0.0, 0.0)),
        "side": (B(1.7, 0.25, 0.0), B(0, 0.2, 0.06), 50, (1.6, 1.6, -0.3)),
        "three-quarter": (B(1.25, 0.9, -1.3), B(0, 0.08, 0.05), 50, (0.55, 0.52)),
        "scales": (B(0.6, 0.5, -0.19), B(0.6, 0.03, -0.19), 85, (0.0, 0.0)),
        "head": (B(0.32, 0.12, -0.55), B(0, 0.01, -0.13), 85, (1.1, 1.08)),
        "front": (B(0, 0.3, -1.9), B(0, 0.12, 0), 50, (0.9, 0.88)),
    }
    for name in views:
        at, target, lens, wings = shots[name]
        pose(rig, *wings)
        shoot(os.path.join(out, f"blender-{name}.png"), at, target, lens)
