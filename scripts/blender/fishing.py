# The fishing spot's things: a jetty and what stands on it, a rowing boat, rods, floats, a landing net,
# fish and reeds (fishing_things.py), for src/ui/world/regions/fishing/. The people are the world's own.
#
#   /opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/fishing.py -- [--out src/ui/world/models/fishing.glb]
#
# Headless, from nothing, the same every run (fixed seeds); the GLB is never edited by hand. It holds
# `still` (what stands), `movers` (one skinned mesh of everything that moves, a loose bone for each
# thing or joint, placed by the runtime), `reeds` (one clump) and their one material.
import os
import sys

import bpy
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fishing_pack  # noqa: E402
import fishing_things  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []


def arg(name, default=None):
    return ARGS[ARGS.index(name) + 1] if name in ARGS else default


OUT = os.path.abspath(arg("--out", os.path.join(ROOT, "src/ui/world/models/fishing.glb")))


def B(p):
    return (float(p[0]), float(-p[2]), float(p[1]))


def select(*objs):
    for o in bpy.context.scene.objects:
        o.select_set(o in objs)
    bpy.context.view_layer.objects.active = objs[0]


def to_object(name, verts, faces):
    me = bpy.data.meshes.new(name)
    me.from_pydata([B(p) for p in verts], [], faces)
    me.update()
    obj = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def image(name, pixels, space):
    h, w = pixels.shape[:2]
    img = bpy.data.images.new(name, w, h, alpha=pixels.shape[2] == 4)
    img.colorspace_settings.name = space
    rgba = np.ones((h, w, 4), dtype=np.float32)
    rgba[..., :pixels.shape[2]] = pixels
    img.pixels.foreach_set(rgba.ravel())
    img.pack()
    return img


def material(name, base, normal=None, orm=None, rough=0.8, vertex=False, alpha=False):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    s = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(s.outputs[0], out.inputs[0])
    t = nt.nodes.new("ShaderNodeTexImage")
    t.image = base
    nt.links.new(t.outputs["Color"], s.inputs["Base Color"])
    s.inputs["Roughness"].default_value = rough
    if normal:
        n, q = nt.nodes.new("ShaderNodeTexImage"), nt.nodes.new("ShaderNodeNormalMap")
        n.image = normal
        nt.links.new(n.outputs["Color"], q.inputs["Color"])
        nt.links.new(q.outputs["Normal"], s.inputs["Normal"])
    if orm:
        o, c = nt.nodes.new("ShaderNodeTexImage"), nt.nodes.new("ShaderNodeSeparateColor")
        o.image = orm
        nt.links.new(o.outputs["Color"], c.inputs["Color"])
        nt.links.new(c.outputs["Green"], s.inputs["Roughness"])
        nt.links.new(c.outputs["Blue"], s.inputs["Metallic"])
    m.use_backface_culling = True
    return m


def skin(obj, rig, names, idx, w4):
    groups = [obj.vertex_groups.new(name=n) for n in names]
    by = {}
    for v in range(len(idx)):
        for k in range(idx.shape[1]):
            if w4[v, k] > 0:
                by.setdefault((int(idx[v, k]), round(float(w4[v, k]), 3)), []).append(v)
    for (b, w), vs in sorted(by.items()):
        groups[b].add(vs, w, "REPLACE")
    obj.parent = rig
    obj.modifiers.new("Armature", "ARMATURE").object = rig


def armature(name, names, where):
    """Loose bones, one per name, standing at their joints: the runtime places every one itself."""
    data = bpy.data.armatures.new(name)
    rig = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(rig)
    select(rig)
    bpy.ops.object.mode_set(mode="EDIT")
    for n in names:
        b = data.edit_bones.new(n)
        b.head = B(where[n])
        b.tail = B(where[n] + np.array((0, 0.05, 0)))
    bpy.ops.object.mode_set(mode="OBJECT")
    return rig


def export():
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    for o in bpy.context.scene.objects:
        o.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=OUT, export_format="GLB", export_image_format="WEBP", export_image_quality=80,
        export_animations=False, export_skins=True, export_influence_nb=4, export_def_bones=False,
        export_yup=True, export_apply=False, export_texcoords=True, export_normals=True, export_tangents=False,
        export_materials="EXPORT", export_rest_position_armature=True, export_leaf_bone=False, export_attributes=True,
        export_vertex_color="ACTIVE", export_all_vertex_colors=False)
    fishing_pack.pack(OUT, ROOT)
    print("wrote", OUT, os.path.getsize(OUT), "bytes")


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    fishing_things.build(sys.modules[__name__], ROOT)
    export()


if __name__ == "__main__":
    main()
