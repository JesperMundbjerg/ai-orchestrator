# Renders of the dive gear on each avatar at rest (scripts/blender/divegear.py --render DIR): the
# avatar's own model with the gear's pieces at their rest places, under a soft studio light, in
# EEVEE (DIVEGEAR_ENGINE=CYCLES for Cycles). For checking the fit; never shipped.
import math
import os

import bpy
from mathutils import Vector

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
VIEWS = {
    # animal: name: (target in game coords, direction from the target to the camera, distance)
    "eagle": {
        "side": ((0.0, 0.1, -0.12), (1.0, 0.15, 0.0), 1.25),
        "three": ((0.0, 0.12, -0.18), (0.8, 0.45, -0.7), 1.2),
        "front": ((0.0, 0.16, -0.4), (0.15, 0.1, -1.0), 0.65),
        "head": ((0.04, 0.17, -0.47), (0.9, 0.25, -0.55), 0.34),
        "back": ((0.0, 0.15, 0.0), (0.35, 1.0, 0.6), 1.2),
    },
    "butterfly": {
        "side": ((0.0, 0.03, -0.04), (1.0, 0.2, 0.0), 0.62),
        "three": ((0.0, 0.03, -0.06), (0.8, 0.5, -0.7), 0.6),
        "front": ((0.0, 0.02, -0.15), (0.15, 0.15, -1.0), 0.36),
        "head": ((0.02, 0.01, -0.16), (0.9, 0.3, -0.6), 0.2),
        "back": ((0.0, 0.06, 0.0), (0.35, 1.0, 0.6), 0.55),
    },
}


def B(x, y, z):
    return Vector((x, -z, y))


def studio():
    scene = bpy.context.scene
    world = bpy.data.worlds.new("studio")
    world.use_nodes = True
    bg = world.node_tree.nodes["Background"]
    bg.inputs["Color"].default_value = (0.5, 0.55, 0.56, 1)
    bg.inputs["Strength"].default_value = 0.6
    scene.world = world
    for name, at, energy, size in (("key", (1.6, -1.8, 2.2), 300, 1.6), ("fill", (-2.0, -1.2, 1.0), 120, 2.4), ("rim", (0.4, 2.2, 1.6), 220, 1.2)):
        data = bpy.data.lights.new(name, "AREA")
        data.energy = energy
        data.size = size
        obj = bpy.data.objects.new(name, data)
        obj.location = at
        obj.rotation_euler = (Vector((0, 0, 0)) - Vector(at)).to_track_quat("-Z", "Y").to_euler()
        scene.collection.objects.link(obj)
    engine = os.environ.get("DIVEGEAR_ENGINE", "BLENDER_EEVEE")
    scene.render.engine = engine
    if engine == "CYCLES":
        scene.cycles.device = "CPU"
        scene.cycles.samples = int(os.environ.get("DIVEGEAR_SAMPLES", "64"))
        scene.cycles.use_denoising = True
    scene.render.resolution_x = 1200
    scene.render.resolution_y = 900
    scene.render.film_transparent = False
    scene.view_settings.view_transform = "Standard"


def render(gear_path, out_dir):
    os.makedirs(out_dir, exist_ok=True)
    for animal in ("eagle", "butterfly"):
        for o in list(bpy.data.objects):
            bpy.data.objects.remove(o, do_unlink=True)
        studio()
        bpy.ops.import_scene.gltf(filepath=os.path.join(ROOT, f"src/ui/world/models/{animal}.glb"))
        before = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=gear_path)
        for o in set(bpy.data.objects) - before:
            if not o.name.startswith(animal):
                bpy.data.objects.remove(o, do_unlink=True)
        for o in list(bpy.data.objects):
            if o.type == "MESH" and o.name.startswith("Icosphere"):
                bpy.data.objects.remove(o, do_unlink=True)
        cam_data = bpy.data.cameras.new("cam")
        cam_data.lens = 50
        cam_data.clip_start = 0.01
        cam = bpy.data.objects.new("cam", cam_data)
        bpy.context.scene.collection.objects.link(cam)
        bpy.context.scene.camera = cam
        for view, (target, d, dist) in VIEWS[animal].items():
            t = B(*target)
            cam.location = t + B(*d).normalized() * dist
            cam.rotation_euler = (t - cam.location).to_track_quat("-Z", "Y").to_euler()
            bpy.context.scene.render.filepath = os.path.join(out_dir, f"{animal}_{view}.png")
            bpy.ops.render.render(write_still=True)
