# Studio renders of a herd animal (scripts/blender/cervid.py --render DIR): Cycles, a neutral grey sweep,
# a soft key, fill and rim light. For the handoff's evidence only; nothing here is shipped.
#   CERVID_VIEWS=side,three,head,front,far  CERVID_SAMPLES=96
import math
import os

import bpy
import numpy as np
from mathutils import Vector


def B(p):
    return (p[0], -p[2], p[1])


def look(cam, at, frm):
    cam.location = B(frm)
    d = Vector(B(at)) - Vector(B(frm))
    cam.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()


def area(name, at, power, size, target):
    light = bpy.data.objects.new(name, bpy.data.lights.new(name, "AREA"))
    light.data.energy = power
    light.data.size = size
    bpy.context.scene.collection.objects.link(light)
    look(light, target, at)
    return light


def render(species, rig, near, far, folder):
    os.makedirs(folder, exist_ok=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = int(os.environ.get("CERVID_SAMPLES", "96"))
    scene.cycles.use_denoising = True
    scene.cycles.seed = 1
    scene.render.resolution_x, scene.render.resolution_y = 1400, 1000
    scene.view_settings.view_transform = "Standard"
    world = bpy.data.worlds.new("studio")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.32, 0.33, 0.35, 1)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.5
    scene.world = world
    # The set scales with the animal.
    s = {"deer": 1.0, "moose": 1.6, "rabbit": 0.18}[species]
    # Fur shells (the rabbit's) lie on the skin in the file: only the runtime's shader pushes them out and
    # cuts them into hairs. Here they would show through the body in patches, so the studio, rendering
    # after the export, drops them and shows the modelled body and its painted coat.
    if "_SHELL" in near.data.attributes:
        import bmesh
        level = np.zeros(len(near.data.vertices), dtype=np.float32)
        near.data.attributes["_SHELL"].data.foreach_get("value", level)
        bm = bmesh.new()
        bm.from_mesh(near.data)
        bm.verts.ensure_lookup_table()
        bmesh.ops.delete(bm, geom=[v for v in bm.verts if level[v.index] > 0], context="VERTS")
        bm.to_mesh(near.data)
        bm.free()
    # A curved sweep under and behind the animal.
    bpy.ops.mesh.primitive_plane_add(size=30 * s, location=(0, 0, 0))
    floor = bpy.context.active_object
    mat = bpy.data.materials.new("sweep")
    mat.use_nodes = True
    mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.25, 0.25, 0.25, 1)
    mat.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.9
    floor.data.materials.append(mat)
    far.hide_render = True
    h = 1.0 * s
    area("key", (3.2 * s, 3.6 * s, 2.5 * s), 300 * s * s, 2.5 * s, (0, h, 0))
    area("fill", (-3.5 * s, 2.0 * s, 1.5 * s), 110 * s * s, 4 * s, (0, h, 0))
    area("rim", (-1.5 * s, 3.0 * s, -3.5 * s), 260 * s * s, 2 * s, (0, h, 0))
    cam = bpy.data.objects.new("camera", bpy.data.cameras.new("camera"))
    scene.collection.objects.link(cam)
    scene.camera = cam
    cam.data.lens = 70
    head = [p for p in rig.data.bones if p.name == "head"][0]
    hp = head.head_local
    hg = (hp.x, hp.z, -hp.y)
    views = {
        "side": ((6.2 * s, 1.0 * s, 0.25 * s), (0, 1.05 * s, 0.1 * s), 70),
        "three": ((4.3 * s, 1.7 * s, 4.6 * s), (0, 1.05 * s, 0.1 * s), 70),
        "front": ((0.6 * s, 1.4 * s, 6.0 * s), (0, 1.1 * s, 0), 70),
        "head": ((hg[0] + 0.9 * s, hg[1] + 0.05 * s, hg[2] + 0.9 * s), (0, hg[1] - 0.05 * s, hg[2] + 0.12 * s), 85),
        "back": ((-3.2 * s, 1.6 * s, -4.8 * s), (0, 0.95 * s, -0.1 * s), 70),
    }
    want = os.environ.get("CERVID_VIEWS", "side,three,head,front").split(",")
    for name in want:
        if name == "far":
            near.hide_render, far.hide_render = True, False
            frm, at, lens = views["three"]
        else:
            near.hide_render, far.hide_render = False, True
            frm, at, lens = views[name]
        cam.data.lens = lens
        look(cam, at, frm)
        scene.render.filepath = os.path.join(folder, f"{species}-studio-{name}.png")
        bpy.ops.render.render(write_still=True)
    near.hide_render, far.hide_render = False, True
