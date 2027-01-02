# The founder's dive torch: a small canister light in a clamp on the mask's strap, one fitted to each
# avatar animal (the bald eagle and the peacock butterfly), with a lens that lights
# (src/ui/world/avatars/torch*.ts).
#
#   /opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/torch.py -- \
#       [--out src/ui/world/models/torch.glb] [--render DIR]
#
# Headless only and deterministic, as divegear.py, whose tools it uses (the builder, the lathe, the
# fitting to the animal's skin). Everything is in its animal's model frame and carried by the head
# bone together with the mask. It sits on the right of the head, its barrel along the head's own
# axis, so it points where the head points.
#
#   <animal>_torch        the barrel: knurled aluminium grip, cooling fins, a flared head with a
#                         yellow bezel, switch ring, tail cap with a lanyard eye, the clamp and its
#                         screw (material torch_body, on a palette), and the reflector and window
#                         (material torch_light, which the runtime makes glow).
#   empties               <animal>_torch_lens (the window's middle, where the light starts),
#                         <animal>_torch_aim (a point ahead of it, which way it points).
import math
import os
import sys

import bpy
import numpy as np

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import divegear as gear
from divegear import Builder, B, lathe, lerp, norm, rounded_rect, sweep, v3  # noqa: E402

ROOT = gear.ROOT
ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = os.path.join(ROOT, "src/ui/world/models/torch.glb")
RENDER = None
for i, a in enumerate(ARGS):
    if a == "--out":
        OUT = os.path.abspath(ARGS[i + 1])
    if a == "--render":
        RENDER = os.path.abspath(ARGS[i + 1])

LIGHT, BODY = 0, 1

FITS = {
    # `seat`: where on the head the clamp stands; `aim`: the barrel's axis; `k`: the animal's size against the eagle's.
    "eagle": {"model": "eagle.glb", "keep": {"eagle_feathers", "eagle_eyes"}, "k": 1.0, "seat": v3(0.05, 0.245, -0.415), "aim": v3(0.0, -0.05, -1.0), "gap": 0.021},
    "butterfly": {"model": "butterfly.glb", "keep": {"butterfly_body"}, "k": 0.5, "seat": v3(0.034, 0.055, -0.135), "aim": v3(0.0, -0.05, -1.0), "gap": 0.022},
}


def build_torch(b, skin, fit):
    k, aim = fit["k"], norm(fit["aim"])
    foot, n = skin.on(fit["seat"], 0.0)
    # The barrel stands clear of the head by its own radius and the clamp.
    middle = foot + n * fit["gap"] * k
    at = lambda z: middle + aim * z * k  # z: metres at the eagle's size, ahead positive
    hint = norm(n - aim * np.dot(n, aim))
    s = lambda profile: [(r * k, y * k) for r, y in profile]
    # Tail cap, with a hard edge where each part meets the next.
    lathe(b, s([(0.0, -0.052), (0.0085, -0.052), (0.0105, -0.0495), (0.0105, -0.0495), (0.0105, -0.041), (0.0098, -0.040)]), "plastic", 20, middle, aim, hint, 0.0008 * k)
    # The grip: fine rings cut in aluminium.
    grip = [(0.0098, -0.040)]
    for i in range(9):
        z = -0.039 + i * 0.0031
        grip += [(0.0112, z), (0.0112, z + 0.0016), (0.0102, z + 0.0021), (0.0102, z + 0.0029)]
    lathe(b, s(grip), "aluminium", 20, middle, aim, hint, 0.0008 * k)
    # The switch ring, and the cooling fins behind the head.
    lathe(b, s([(0.0102, -0.0105), (0.0124, -0.0105), (0.0124, -0.0105), (0.0124, -0.0055), (0.0124, -0.0055), (0.0105, -0.0055)]), "accent", 20, middle, aim, hint, 0.0008 * k)
    fins = [(0.0105, -0.0055)]
    for i in range(4):
        z = -0.0045 + i * 0.0036
        r = 0.0128 + i * 0.0013
        fins += [(0.0108, z), (0.0108, z), (r, z + 0.0006), (r, z + 0.0016), (0.0112, z + 0.0022)]
    lathe(b, s(fins), "aluminium", 24, middle, aim, hint, 0.0008 * k)
    # The flared head, then the yellow bezel, its crenels and its lip turned in over the window.
    lathe(b, s([(0.0112, 0.0095), (0.0152, 0.0125), (0.0172, 0.0165), (0.0176, 0.021), (0.0176, 0.021)]), "aluminium", 28, middle, aim, hint, 0.0008 * k)
    lathe(b, s([(0.0176, 0.021), (0.0188, 0.0212), (0.0188, 0.0212), (0.0188, 0.0272), (0.0188, 0.0272), (0.0180, 0.0284), (0.0160, 0.0284), (0.0160, 0.0284), (0.0156, 0.0262)]), "frame", 28, middle, aim, hint, 0.0008 * k)
    for j in range(6):
        a = 2 * math.pi * j / 6
        u, w = gear.frame_basis(aim, hint)
        d = u * math.cos(a) + w * math.sin(a)
        sweep(b, [at(0.0222) + d * 0.0186 * k, at(0.0268) + d * 0.0186 * k], [(x * k, y * k) for x, y in rounded_rect(0.0052, 0.0022, 0.0008, 1)], "rubber", up=[d, d], lift=0.0008 * k)
    # The reflector behind the window and the window itself, a shallow dome: these glow.
    start = len(b.faces)
    lathe(b, s([(0.0, 0.0277), (0.006, 0.0275), (0.011, 0.0270), (0.0157, 0.0261)]), "label", 28, middle, aim, hint)
    for f in range(start, len(b.faces)):
        b.mats[f] = LIGHT
        p = [b.verts[i] for i in b.faces[f]]
        if np.dot(np.cross(p[1] - p[0], p[2] - p[0]), aim) < 0:
            b.faces[f] = tuple(reversed(b.faces[f]))
    # The switch: a slider on the side away from the head.
    sweep(b, [at(-0.0098) + hint * 0.0126 * k, at(-0.0062) + hint * 0.0126 * k], [(x * k, y * k) for x, y in rounded_rect(0.005, 0.0026, 0.0009, 2)], "rubber", up=[hint, hint])
    # The clamp: two rings round the barrel on a saddle that lies on the head, over the strap.
    for z in (-0.031, -0.0175):
        lathe(b, s([(0.0108, z - 0.0026), (0.0134, z - 0.0026), (0.0134, z - 0.0026), (0.0134, z + 0.0026), (0.0134, z + 0.0026), (0.0108, z + 0.0026)]), "plastic", 20, middle, aim, hint, 0.0008 * k)
    saddle = []
    for t in np.linspace(-0.036, -0.0125, 5):
        q, qn = skin.on(at(t) - hint * fit["gap"] * k, 0.0026 * k)
        saddle.append((q, qn))
    sweep(b, [q for q, _ in saddle], [(x * k, y * k) for x, y in rounded_rect(0.017, 0.004, 0.0014, 2)], "silicone", up=[u for _, u in saddle], lift=0.0008 * k)
    for z in (-0.031, -0.0175):
        q, qn = skin.on(at(z) - hint * fit["gap"] * k, 0.003 * k)
        top = at(z) - hint * 0.0125 * k
        sweep(b, [q, lerp(q, top, 0.5), top], [(x * k, y * k) for x, y in rounded_rect(0.0075, 0.0048, 0.0014, 2)], "plastic", up=[aim] * 3, lift=0.0008 * k)
    # Its thumb screw.
    u, w = gear.frame_basis(aim, hint)
    lathe(b, s([(0.0, 0.0), (0.0034, 0.0), (0.0034, 0.0), (0.0034, 0.004), (0.0030, 0.0046), (0.0, 0.0046)]), "chrome", 12, at(-0.0243) + w * 0.0125 * k, w, aim, 0.0008 * k)
    skin.push_out(b, 0, 0.0006 * k)
    return at(0.0277), aim


def materials():
    base, orm = gear.palette_images()
    base.name, orm.name = "torch_palette", "torch_orm"
    _, body = gear_materials(base, orm)
    light = bpy.data.materials.new("torch_light")
    light.use_nodes = True
    g = light.node_tree.nodes["Principled BSDF"]
    g.inputs["Base Color"].default_value = (0.86, 0.9, 0.92, 1)
    g.inputs["Roughness"].default_value = 0.08
    g.inputs["Emission Color"].default_value = (1.0, 0.9, 0.74, 1)
    g.inputs["Emission Strength"].default_value = 1.0
    return light, body


def gear_materials(base, orm):
    """The palette's material, as divegear.py's, under the torch's own name."""
    m = bpy.data.materials.new("torch_body")
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out, bsdf = nt.nodes.new("ShaderNodeOutputMaterial"), nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    tex, otex, sep = nt.nodes.new("ShaderNodeTexImage"), nt.nodes.new("ShaderNodeTexImage"), nt.nodes.new("ShaderNodeSeparateColor")
    tex.image, otex.image = base, orm
    tex.interpolation = otex.interpolation = "Closest"
    nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    nt.links.new(otex.outputs["Color"], sep.inputs["Color"])
    nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
    nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])
    return None, m


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    mats = materials()
    for name, fit in FITS.items():
        skin = gear.Skin(os.path.join(gear.MODELS, fit["model"]), fit["keep"])
        b = Builder()
        lens, aim = build_torch(b, skin, fit)
        gear.make_object(f"{name}_torch", b, mats)
        gear.empty(f"{name}_torch_lens", lens)
        gear.empty(f"{name}_torch_aim", lens + aim * 0.1)
        print(f"torch: {name}: {b.tris()} triangles")
    bpy.ops.export_scene.gltf(
        filepath=OUT, export_format="GLB", export_image_format="AUTO",
        export_animations=False, export_skins=False, export_yup=True, export_apply=False,
        export_texcoords=True, export_normals=True, export_tangents=False, export_materials="EXPORT",
        export_extras=True, export_cameras=False, export_lights=False)
    print(f"torch: wrote {OUT} ({os.path.getsize(OUT)} bytes)")
    if RENDER:
        # On the animal with the rest of its gear: both files' pieces in one, for the picture only.
        import divegear_render
        bpy.ops.import_scene.gltf(filepath=os.path.join(gear.MODELS, "divegear.glb"))
        both = os.path.join(RENDER, "both.glb")
        os.makedirs(RENDER, exist_ok=True)
        bpy.ops.export_scene.gltf(filepath=both, export_format="GLB", export_yup=True)
        divegear_render.render(both, RENDER)
        os.remove(both)


main()
