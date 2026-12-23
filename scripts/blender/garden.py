# The office garden's own things, built from nothing in Blender: the atlas everything in it is
# painted from (garden_paint.py, garden_leaves.py), the pond's cobble, the stone fountain and the
# low plants (garden_plants.py). src/ui/world/garden/
# lays them out; docs/GARDEN.md describes them.
#
#   /opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/garden.py -- \
#       [--out src/ui/world/models/garden.glb] [--atlas DIR]
#
# Headless only. Deterministic: the same Blender build gives the same GLB.
# Coordinates in this file are the game's (three.js): Y up, metres. `B()` turns them into Blender's.
import math
import os
import sys

import bpy
import numpy as np

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import garden_leaves as leaves  # noqa: E402
import garden_paint as paint  # noqa: E402
import garden_plants as plants  # noqa: E402
import garden_indoor  # noqa: E402,F401  adds what grows outside the garden

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = os.path.join(ROOT, "src/ui/world/models/garden.glb")
ATLAS = None
for i, a in enumerate(ARGS):
    if a == "--out":
        OUT = os.path.abspath(ARGS[i + 1])
    if a == "--atlas":
        ATLAS = os.path.abspath(ARGS[i + 1])


def B(p):
    return (p[0], -p[2], p[1])


def image(name, px, colourspace):
    """A packed image from an array whose row 0 is the picture's top."""
    h, w, ch = px.shape
    img = bpy.data.images.new(name, w, h, alpha=ch == 4)
    img.colorspace_settings.name = colourspace
    if ch == 4:
        # The colour under a transparent pixel is kept: it is a height here, or a leaf's bleed.
        img.alpha_mode = "CHANNEL_PACKED"
    full = np.ones((h, w, 4), dtype=np.float32)
    full[..., :ch] = px
    img.pixels.foreach_set(np.round(full[::-1] * 255).astype(np.float32).ravel() / 255)
    img.update()
    img.pack()
    if ATLAS:
        os.makedirs(ATLAS, exist_ok=True)
        with open(os.path.join(ATLAS, f"{name}.png"), "wb") as f:
            f.write(img.packed_file.data)
    return img


def material(colour, normal):
    m = bpy.data.materials.new("Garden")
    m.use_nodes = True
    m.use_backface_culling = True
    nodes, links = m.node_tree.nodes, m.node_tree.links
    bsdf = nodes["Principled BSDF"]
    bsdf.inputs["Roughness"].default_value = 0.9
    tex = nodes.new("ShaderNodeTexImage")
    tex.image = colour
    links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    # Through a threshold, so the exporter keeps the alpha channel and marks it a cut-out.
    cut = nodes.new("ShaderNodeMath")
    cut.operation = "GREATER_THAN"
    cut.inputs[1].default_value = 0.5
    links.new(tex.outputs["Alpha"], cut.inputs[0])
    links.new(cut.outputs[0], bsdf.inputs["Alpha"])
    ntex = nodes.new("ShaderNodeTexImage")
    ntex.image = normal
    nmap = nodes.new("ShaderNodeNormalMap")
    links.new(ntex.outputs["Color"], nmap.inputs["Color"])
    links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    return m


def mesh(name, verts, uvs, faces, mat, smooth=True):
    """An object from game coordinates; uvs per vertex, v down the picture as in glTF."""
    me = bpy.data.meshes.new(name)
    me.from_pydata([B(p) for p in verts], [], faces)
    me.materials.append(mat)
    layer = me.uv_layers.new(name="UVMap")
    for loop in me.loops:
        u, v = uvs[loop.vertex_index]
        layer.data[loop.index].uv = (u, 1 - v)
    me.polygons.foreach_set("use_smooth", [smooth] * len(me.polygons))
    me.update()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def lathe(profile, sides, flutes=0.0, tile=0.5):
    """A turned shape from its (radius, height) profile, bottom to top; uvs in stone tiles, not atlas places."""
    verts, uvs, faces = [], [], []
    run = 0.0
    for i, (r, y, *deep) in enumerate(profile):
        if i:
            run += math.hypot(r - profile[i - 1][0], y - profile[i - 1][1])
        for k in range(sides + 1):
            a = k / sides * 2 * math.pi
            rr = r - (flutes * (deep[0] if deep else 0) * (0.5 + 0.5 * math.cos(a * sides / 2)))
            verts.append((math.sin(a) * rr, y, math.cos(a) * rr))
            uvs.append((k / sides * 3, run / tile))
    for i in range(len(profile) - 1):
        for k in range(sides):
            a, b = i * (sides + 1) + k, (i + 1) * (sides + 1) + k
            faces.append((a, a + 1, b + 1, b))
    return verts, uvs, faces


def fountain(mat):
    """A stone bowl on a turned foot: its lip at 0.635 (a bird lands there), standing on the pond's floor."""
    profile = [
        (0.30, 0.0), (0.30, 0.10), (0.215, 0.13), (0.165, 0.18),
        (0.12, 0.23), (0.105, 0.30), (0.145, 0.405), (0.125, 0.45),
        (0.17, 0.465, 1), (0.31, 0.505, 1), (0.40, 0.56, 1), (0.43, 0.60, 0.3), (0.455, 0.615), (0.46, 0.635),
        (0.445, 0.648), (0.415, 0.646), (0.395, 0.628), (0.38, 0.60),
    ]
    mesh("fountain", *lathe(profile, 20, 0.022), mat)


def cobble(mat):
    """A water-worn stone a unit across, only its upper half: the rest is always in the ground."""
    rng = np.random.default_rng(0xC0BB)
    verts, faces, n = [(0.02, 0.33, -0.01)], [], 7
    for r, y in ((0.33, 0.25), (0.5, -0.06)):
        for k in range(n):
            a = k / n * 2 * math.pi
            rr = r * (1 + rng.uniform(-0.1, 0.1))
            verts.append((math.sin(a) * rr, y + rng.uniform(-0.02, 0.02), math.cos(a) * rr * 0.84))
    for k in range(n):
        q = (k + 1) % n
        faces += [(0, 1 + k, 1 + q), (1 + k, 1 + n + k, 1 + n + q, 1 + q)]
    mesh("cobble", verts, [(x, z) for x, _, z in verts], faces, mat)


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    colour, normal = paint.paint_atlas()
    leaves.paint_leaves(colour, normal)
    mat = material(image("garden-colour", colour, "sRGB"), image("garden-normal", normal, "Non-Color"))
    fountain(mat)
    cobble(mat)
    plants.build(mesh, mat)
    bpy.ops.export_scene.gltf(
        filepath=OUT, export_format="GLB", export_image_format="AUTO",
        export_animations=False, export_skins=False, export_yup=True, export_apply=False,
        export_texcoords=True, export_normals=True, export_tangents=False, export_materials="EXPORT",
        export_extras=False, export_cameras=False, export_lights=False)
    print(f"garden: wrote {OUT} ({os.path.getsize(OUT)} bytes)")


main()
