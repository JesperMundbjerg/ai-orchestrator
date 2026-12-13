# Studio renders of the eagle (scripts/blender/eagle.py --render DIR): a neutral grey sweep, a soft
# key, fill and rim, Cycles on the CPU. For looking at the model's full quality; never shipped.
import math
import os

import bpy
from mathutils import Euler, Vector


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
    direction = Vector((0, 0, 0.0)) - at
    obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    return obj


def studio():
    scene = bpy.context.scene
    world = bpy.data.worlds.new("studio")
    world.use_nodes = True
    bg = world.node_tree.nodes["Background"]
    bg.inputs["Color"].default_value = (0.55, 0.56, 0.58, 1)
    bg.inputs["Strength"].default_value = 0.35
    scene.world = world
    # A sweep: floor curving up into a backdrop.
    bpy.ops.mesh.primitive_plane_add(size=12, location=(0, 0, -0.47))
    floor = bpy.context.active_object
    mat = bpy.data.materials.new("sweep")
    mat.use_nodes = True
    mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.42, 0.43, 0.45, 1)
    mat.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.9
    floor.data.materials.append(mat)
    light("key", "AREA", Vector((2.2, -2.4, 2.6)), 420, 2.2, (1.0, 0.97, 0.92))
    light("fill", "AREA", Vector((-2.8, -1.6, 1.2)), 140, 3.0, (0.9, 0.95, 1.0))
    light("rim", "AREA", Vector((0.5, 2.8, 2.2)), 300, 1.5)
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = int(os.environ.get("EAGLE_SAMPLES", "96"))
    scene.cycles.use_denoising = True
    scene.render.resolution_x = 1400
    scene.render.resolution_y = 1000
    scene.view_settings.view_transform = "AgX"
    scene.render.film_transparent = False


def camera(at, target, lens=50):
    data = bpy.data.cameras.new("cam")
    data.lens = lens
    obj = bpy.data.objects.new("cam", data)
    obj.location = at
    bpy.context.scene.collection.objects.link(obj)
    obj.rotation_euler = (Vector(target) - Vector(at)).to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.camera = obj
    return obj


def shoot(path, at, target, lens=50):
    cam = camera(at, target, lens)
    bpy.context.scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    bpy.data.objects.remove(cam)


def render(rig, eagle, out):
    os.makedirs(out, exist_ok=True)
    studio()
    views = os.environ.get("EAGLE_VIEWS", "three-quarter,head,side,below,above").split(",")
    # Game coordinates: the eagle faces -Z; Blender's are (x, -z, y).
    shots = {
        "three-quarter": (B(1.5, 0.5, -1.9), B(0, 0.02, 0.05), 50),
        "head": (B(0.42, 0.25, -0.95), B(0, 0.165, -0.47), 85),
        "side": (B(2.6, 0.12, 0.0), B(0, 0.0, 0.05), 50),
        "below": (B(0.6, -1.9, -1.0), B(0, 0, 0.05), 40),
        "above": (B(0.0, 2.0, 1.4), B(0, 0, 0.1), 45),
        "front": (B(0, 0.2, -2.4), B(0, 0.05, 0), 50),
    }
    for name in views:
        at, target, lens = shots[name]
        shoot(os.path.join(out, f"blender-{name}.png"), at, target, lens)
