# Studio renders of a bird model (scripts/blender/avian.py --render DIR): Cycles, a neutral grey
# sweep, a soft key, fill and rim light, each variant (and its female plumage) from a few sides, in
# the rest pose (wings spread, as in a glide): the runtime's own poses are seen in the browser
# evidence. For the handoff's evidence only; nothing here is shipped.
#   AVIAN_SAMPLES=64  AVIAN_VIEWS=side,three,front,head,top,spread
import math
import os

import bpy
from mathutils import Euler, Vector


def B(p):
    return (p[0], -p[2], p[1])


def look(obj, at, frm):
    obj.location = B(frm)
    obj.rotation_euler = (Vector(B(at)) - Vector(B(frm))).to_track_quat("-Z", "Y").to_euler()


def area(name, at, power, size, target):
    light = bpy.data.objects.new(name, bpy.data.lights.new(name, "AREA"))
    light.data.energy = power
    light.data.size = size
    bpy.context.scene.collection.objects.link(light)
    look(light, target, at)
    return light


def pose(rig, angles):
    """Turns pose bones by Euler angles (radians) about the bones' own axes, {name: (x, y, z)};
    None folds a bone away to nothing (a hen's curl)."""
    for pb in rig.pose.bones:
        pb.rotation_mode = "XYZ"
        a = angles.get(pb.name, (0, 0, 0))
        pb.rotation_euler = Euler(a or (0, 0, 0), "XYZ")
        pb.scale = (0.0, 0.0, 0.0) if a is None else (1.0, 1.0, 1.0)
        pb.location = (0, 0, 0)
    bpy.context.view_layer.update()


def render(model, birds, rig, near, far, folder):
    os.makedirs(folder, exist_ok=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = int(os.environ.get("AVIAN_SAMPLES", "64"))
    scene.cycles.use_denoising = True
    scene.cycles.seed = 1
    scene.render.resolution_x, scene.render.resolution_y = 1400, 1000
    scene.view_settings.view_transform = "Standard"
    world = bpy.data.worlds.new("studio")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.32, 0.33, 0.35, 1)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.5
    scene.world = world
    s = model.STUDIO_SCALE
    bpy.ops.mesh.primitive_plane_add(size=40 * s, location=(0, 0, model.STUDIO_FLOOR))
    floor = bpy.context.active_object
    mat = bpy.data.materials.new("sweep")
    mat.use_nodes = True
    mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = model.STUDIO_FLOOR_COLOUR
    mat.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.35 if model.NAME == "duck" else 0.9
    floor.data.materials.append(mat)
    far.hide_render = True
    h = model.STUDIO_H
    area("key", (3.2 * s, 3.6 * s, 2.5 * s), 300 * s * s, 2.5 * s, (0, h, 0))
    area("fill", (-3.5 * s, 2.0 * s, 1.5 * s), 110 * s * s, 4 * s, (0, h, 0))
    area("rim", (-1.5 * s, 3.0 * s, -3.5 * s), 260 * s * s, 2 * s, (0, h, 0))
    cam = bpy.data.objects.new("camera", bpy.data.cameras.new("camera"))
    scene.collection.objects.link(cam)
    scene.camera = cam
    want = os.environ.get("AVIAN_VIEWS", "side,three,front,head,top,spread").split(",")
    mesh_mat = near.data.materials[0]
    uv_nodes = [n for n in mesh_mat.node_tree.nodes if n.type == "TEX_IMAGE"]
    mapping = mesh_mat.node_tree.nodes.new("ShaderNodeMapping")
    coord = mesh_mat.node_tree.nodes.new("ShaderNodeTexCoord")
    mesh_mat.node_tree.links.new(coord.outputs["UV"], mapping.inputs["Vector"])
    for n in uv_nodes:
        mesh_mat.node_tree.links.new(mapping.outputs["Vector"], n.inputs["Vector"])
    variant = near.data.attributes["_VARIANT"].data
    vals = [v.value for v in variant]
    for vi, bird in enumerate(birds):
        # Hide the other variants: move their vertices far below the floor in a shape key would
        # change the mesh; instead mask them with a vertex-group-driven Mask modifier.
        group = near.vertex_groups.get("__variant") or near.vertex_groups.new(name="__variant")
        group.remove(list(range(len(vals))))
        group.add([i for i, v in enumerate(vals) if int(round(v)) == vi], 1.0, "REPLACE")
        mask = near.modifiers.get("__mask") or near.modifiers.new("__mask", "MASK")
        mask.vertex_group = "__variant"
        for female in model.STUDIO_SEXES[vi]:
            mapping.inputs["Location"].default_value = (0.5 if female else 0.0, 0, 0)
            tag = f"{bird.name}{'-female' if female else ''}"
            for view in want:
                frm, at, lens, posed = model.studio_view(view, bird)
                pose(rig, model.studio_pose(bird, female, posed))
                cam.data.lens = lens
                look(cam, at, frm)
                scene.render.filepath = os.path.join(folder, f"{tag}-studio-{view}.png")
                bpy.ops.render.render(write_still=True)
    pose(rig, {})
