"""Render the laptop and the phone of the home page around pictures of the app.

Both devices are models of our own, without any maker's logo, lit and path
traced like a product photo. The pictures of the app are laid into the
finished render, so their words stay as sharp as in the app, and the glass
keeps its reflections.

Blender comes as a Python package and is no dependency of this project. It
needs Python 3.13 and an environment of its own:

    uv venv --python 3.13 /tmp/devices
    uv pip install --python /tmp/devices/bin/python bpy==5.3.1 pillow
    /tmp/devices/bin/python scripts/render_devices.py

It reads docs/landing-devices/plan{,-phone}-<lang>-<scheme>.webp and writes
static/landing/app/<lang>/plan{,-phone}-<scheme>.webp as well as
static/landing/devices/phone-<scheme>.webp, the phone around the film with a
hole where the film plays. landing-chat.css has the place of that hole, which
this script prints.
`--draft DIR` renders small and noisy into DIR. One run takes about 13 GB of
memory: never start two at once.
"""
from __future__ import annotations

import argparse
import math
import tempfile
from pathlib import Path

import bpy
import numpy as np
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Matrix, Vector
from PIL import Image, ImageChops, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
LANDING = ROOT / "static" / "landing"
SOURCES = ROOT / "docs" / "landing-devices"
FONT = ROOT / "static" / "fonts" / "Inter-Variable.ttf"
GROUND = {"light": (255, 255, 255), "dark": (5, 5, 5)}

# Centimetres. The laptop's screen has the shape of the picture in it (3:2),
# the phone's that of a current phone (390 x 844 points).
LID_W, LID_H, LID_T = 31.2, 21.7, .42
SCREEN_W, SCREEN_H = 30.1, 30.1 * 984 / 1480
DEPTH = 21.8
PHONE_W, PHONE_H, PHONE_T = 7.76, 16.3, .84
GLASS_W, GLASS_H = 7.34, 7.34 * 844 / 390
POINT = GLASS_W / 390
CORNER = 55  # points


# --- Shapes -----------------------------------------------------------------

def outline(w: float, h: float, r: float, steps: int = 20) -> list[tuple[float, float]]:
    """A rectangle whose corners run into the sides without a visible start."""
    r = max(r, 1e-4)
    points = []
    for cx, cy, start in ((w / 2, h / 2, 0), (-w / 2, h / 2, 90), (-w / 2, -h / 2, 180), (w / 2, -h / 2, 270)):
        for n in range(steps + 1):
            a = math.radians(start + 90 * n / steps)
            x, y = math.cos(a), math.sin(a)
            e = 2 / 2.3
            sx, sy = math.copysign(abs(x) ** e, x), math.copysign(abs(y) ** e, y)
            points.append((cx - math.copysign(r, cx) + r * sx, cy - math.copysign(r, cy) + r * sy))
    return points


def slab(name, w, h, t, r, edge, material, parent=None, at=(0, 0, 0), rounds=8):
    """A plate in the XY plane from z=0 to z=t with rounded corners and edges."""
    rings = []
    for side in (0, 1):
        for n in range(rounds + 1):
            a = math.pi / 2 * (n / rounds if side == 0 else 1 - n / rounds)
            inset = edge * (1 - math.sin(a))
            z = edge * (1 - math.cos(a)) if side == 0 else t - edge * (1 - math.cos(a))
            rings.append([(x, y, z) for x, y in outline(w - 2 * inset, h - 2 * inset, r - inset)])
    size = len(rings[0])
    faces = [list(reversed(range(size))), [size * (len(rings) - 1) + n for n in range(size)]]
    for k in range(len(rings) - 1):
        for n in range(size):
            m = (n + 1) % size
            faces.append([k * size + n, k * size + m, (k + 1) * size + m, (k + 1) * size + n])
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata([p for ring in rings for p in ring], [], faces)
    mesh.polygons.foreach_set("use_smooth", [False, False] + [True] * (len(faces) - 2))
    mesh.materials.append(material)
    return put(bpy.data.objects.new(name, mesh), parent, at)


def put(obj, parent, at):
    bpy.context.scene.collection.objects.link(obj)
    obj.parent = parent
    obj.location = at
    return obj


def pane(name, w, h, r, material, parent, at):
    """A flat plate with texture coordinates: a screen."""
    points = outline(w, h, r)
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata([(x, y, 0) for x, y in points], [], [list(range(len(points)))])
    uv = mesh.uv_layers.new()
    for loop in mesh.loops:
        x, y = points[loop.vertex_index]
        uv.data[loop.index].uv = (x / w + .5, y / h + .5)
    mesh.materials.append(material)
    return put(bpy.data.objects.new(name, mesh), parent, at)


# --- Materials --------------------------------------------------------------

def principled(name, color, metallic=0., roughness=.4, specular=.5, grain=0.):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    tree = mat.node_tree
    bsdf = tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*color, 1)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Specular IOR Level"].default_value = specular
    if grain:
        # Blasted metal: too fine to see, but it breaks up the highlights.
        noise, bump = tree.nodes.new("ShaderNodeTexNoise"), tree.nodes.new("ShaderNodeBump")
        coords = tree.nodes.new("ShaderNodeTexCoord")
        noise.inputs["Scale"].default_value = 90
        bump.inputs["Strength"].default_value = grain
        bump.inputs["Distance"].default_value = .01
        tree.links.new(coords.outputs["Object"], noise.inputs["Vector"])
        tree.links.new(noise.outputs["Fac"], bump.inputs["Height"])
        tree.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def screen_material(name, picture: Image.Image, strength):
    """Lit for everything around it, black glass for the camera."""
    path = Path(tempfile.mkdtemp()) / f"{name}.png"
    picture.save(path)
    mat = principled(name, (.002, .002, .002), roughness=.04)
    tree = mat.node_tree
    out, bsdf = tree.nodes["Material Output"], tree.nodes["Principled BSDF"]
    image, light = tree.nodes.new("ShaderNodeTexImage"), tree.nodes.new("ShaderNodeEmission")
    ray, mix = tree.nodes.new("ShaderNodeLightPath"), tree.nodes.new("ShaderNodeMixShader")
    image.image = bpy.data.images.load(str(path))
    light.inputs["Strength"].default_value = strength
    tree.links.new(image.outputs["Color"], light.inputs["Color"])
    tree.links.new(ray.outputs["Is Camera Ray"], mix.inputs[0])
    tree.links.new(light.outputs[0], mix.inputs[1])
    tree.links.new(bsdf.outputs[0], mix.inputs[2])
    tree.links.new(mix.outputs[0], out.inputs["Surface"])
    return mat


# --- Devices ----------------------------------------------------------------

ROWS = {
    "en": ["`1234567890-=", "QWERTYUIOP[]\\", "ASDFGHJKL;'", "ZXCVBNM,./"],
    "de": ["^1234567890ß´", "QWERTZUIOPÜ+#", "ASDFGHJKLÖÄ", "YXCVBNM,.-"],
}


def keyboard(base, top, lang, key, legend, well):
    pitch, gap = 1.9, .24
    left, back = -14.5 * pitch / 2, -1.55
    slab("well", 14.5 * pitch + .3, 5 * pitch + 1.35, .03, .35, .01, well, base, (0, back - (5 * pitch + 1.05) / 2, top - .012))
    font = bpy.data.fonts.load(str(FONT))

    def cap(x, y, w, h, text=""):
        slab("key", w - gap, h - gap, .13, .2, .05, key, base, (x + w / 2, y - h / 2, top + .01), rounds=3)
        if text:
            curve = bpy.data.curves.new("legend", "FONT")
            curve.body, curve.font, curve.size = text, font, .5 if len(text) == 1 else .3
            curve.align_x, curve.align_y = "CENTER", "CENTER"
            curve.materials.append(legend)
            put(bpy.data.objects.new("legend", curve), base, (x + w / 2, y - h / 2, top + .142))

    x = left
    for n in range(14):
        w = 1.5 * pitch if n == 0 else pitch
        cap(x, back, w, 1.05, "esc" if n == 0 else f"F{n}" if n < 13 else "")
        x += w
    r1, r2, r3, r4 = (list(row) for row in ROWS[lang])
    rows = [
        [(1, c) for c in r1] + [(1.5, "delete" if lang == "en" else "⌫")],
        [(1.5, "tab")] + [(1, c) for c in r2],
        [(1.75, "caps")] + [(1, c) for c in r3] + [(1.75, "return")],
        [(2.25, "shift")] + [(1, c) for c in r4] + [(2.25, "shift")],
        [(1, "fn"), (1, "ctrl"), (1, "alt"), (1.25, ""), (5, ""), (1.25, ""), (1, "alt")],
    ]
    for n, row in enumerate(rows):
        x, y = left, back - 1.05 - n * pitch
        for units, text in row:
            cap(x, y, units * pitch, pitch, "" if text == "⌫" else text)
            x += units * pitch
        if n == 4:
            for m in range(3):
                cap(x + m * pitch, y - pitch / 2, pitch, pitch / 2)
            cap(x + pitch, y, pitch, pitch / 2)


def laptop(scheme, lang, picture):
    silver = scheme == "light"
    tone = (.82, .825, .835) if silver else (.40, .403, .415)
    metal = principled("aluminium", tone, 1, .36, grain=.12)
    rim = principled("rim", tuple(min(1, c * 1.15) for c in tone), 1, .2)
    black = principled("glass", (.002, .002, .0025), roughness=.05, specular=.22)
    rubber = principled("rubber", (.012, .012, .012), roughness=.7)
    key = principled("key", (.008, .008, .009), roughness=.62, specular=.25)
    legend = principled("legend", (.75, .75, .75), roughness=.6)
    well = principled("well", (.006, .006, .006), roughness=.6)

    root = put(bpy.data.objects.new("laptop", None), None, (0, 0, 0))
    bottom, thick = .16, 1.02
    top = bottom + thick
    body = slab("base", LID_W, DEPTH, thick, 1.15, .11, metal, root, (0, -DEPTH / 2, bottom))
    # The scoop under the lid's edge where a finger opens it.
    scoop = slab("scoop", 4.3, 1.1, 1, .5, .3, metal, root, (0, -DEPTH - .18, top - .24))
    scoop.hide_render = True
    cut = body.modifiers.new("scoop", "BOOLEAN")
    cut.object, cut.operation, cut.solver = scoop, "DIFFERENCE", "EXACT"
    # The cut leaves long thin faces. Without this their shading smears.
    flat = body.modifiers.new("flat sides", "WEIGHTED_NORMAL")
    flat.weight, flat.keep_sharp = 100, True
    for x in (-12.5, 12.5):
        for y in (-2, -DEPTH + 2):
            slab("foot", 2.2, 1, .2, .45, .05, rubber, root, (x, y, 0))
    keyboard(root, top, lang, key, legend, well)
    slab("pad gap", 13.06, 7.66, .01, .5, .002, well, root, (0, -17.0, top - .006))
    slab("pad", 13, 7.6, .014, .47, .005, metal, root, (0, -17.0, top - .006))

    hinge = put(bpy.data.objects.new("hinge", None), root, (0, -.05, top + .1))
    hinge.rotation_euler = (math.radians(90 - 9), 0, 0)
    bpy.ops.mesh.primitive_cylinder_add(radius=.24, depth=27, vertices=48, location=(0, .05, top - .02), rotation=(0, math.pi / 2, 0))
    bar = bpy.context.object
    bar.data.materials.append(rubber)
    bar.data.polygons.foreach_set("use_smooth", [True] * len(bar.data.polygons))
    slab("lid", LID_W, LID_H, LID_T, 1.15, .1, metal, hinge, (0, LID_H / 2 + .08, -LID_T))
    slab("lid rim", LID_W - .1, LID_H - .1, .03, 1.1, .012, rim, hinge, (0, LID_H / 2 + .08, -.012))
    slab("bezel", LID_W - .2, LID_H - .2, .03, 1.05, .012, black, hinge, (0, LID_H / 2 + .08, -.005))
    middle = .08 + LID_H - .58 - SCREEN_H / 2
    return root, pane("screen-laptop", SCREEN_W, SCREEN_H, .42, screen_material("laptop-screen", picture, .9), hinge, (0, middle, .0262))


def phone(scheme, picture, at=(0, 0, 0), turn=0.):
    tone = (.56, .555, .545) if scheme == "light" else (.42, .417, .41)
    metal = principled("titanium", tone, 1, .24, grain=.05)
    black = principled("phone glass", (.002, .002, .0025), roughness=.03, specular=.22)
    foot = put(bpy.data.objects.new("phone", None), None, (at[0], at[1], at[2] + .03))
    foot.rotation_euler = (0, 0, turn)
    root = put(bpy.data.objects.new("phone front", None), foot, (0, 0, PHONE_H / 2))
    root.rotation_euler = (math.pi / 2, 0, 0)
    slab("frame", PHONE_W, PHONE_H, PHONE_T, 1.27, .2, metal, root, (0, 0, -PHONE_T), rounds=14)
    slab("front", PHONE_W - .17, PHONE_H - .17, .05, 1.19, .045, black, root, (0, 0, -.02), rounds=8)
    if scheme == "dark":
        # From below, or the phone would have no lower edge in front of black.
        lamp("foot", (at[0], at[1] - 18, -30), (at[0], at[1], 1), (18, 10), 12000, shadow=False)
    for side, y, size in ((1, 2.9, 1.9), (-1, 4.9, .62), (-1, 3.45, 1.15), (-1, 1.95, 1.15)):
        slab("button", .09, size, .34, .04, .03, metal, root, (side * (PHONE_W / 2 + .012), y, -PHONE_T / 2 - .17))
    return foot, pane("screen-phone", GLASS_W, GLASS_H, CORNER * POINT, screen_material("phone-screen", picture, .9), root, (0, 0, .0302))


# --- Pictures in the screens ------------------------------------------------

def phone_screen(app: Image.Image, scheme: str) -> Image.Image:
    """The whole screen: status bar and camera on top, the app below."""
    k = app.width / 390
    screen = Image.new("RGB", (app.width, round(844 * k)), GROUND[scheme])
    bar = screen.height - app.height
    screen.paste(app, (0, bar))
    ink = (17, 17, 17) if scheme == "light" else (245, 245, 245)
    # Drawn larger and scaled down, for smooth edges.
    s = 4
    layer = Image.new("L", (screen.width * s, bar * s), 0)
    draw, p = ImageDraw.Draw(layer), k * s
    middle = min(bar / k / 2 + 2, 33)
    font = ImageFont.truetype(str(FONT), round(16.5 * p))
    font.set_variation_by_axes([600] if len(font.get_variation_axes()) == 1 else [16.5, 600][:len(font.get_variation_axes())])
    draw.text((62 * p, middle * p), "10:24", font=font, fill=255, anchor="mm")

    def box(x, y, w, h, r, **kw):
        draw.rounded_rectangle((x * p, y * p, (x + w) * p, (y + h) * p), r * p, **kw)
    for n in range(4):
        height = 4.2 + 2.6 * n
        box(296 + n * 4.9, middle + 6 - height, 3.1, height, .9, fill=255)
    for radius in (11.4, 7.6, 3.8):
        draw.pieslice(((328.5 - radius) * p, (middle + 6 - radius) * p, (328.5 + radius) * p, (middle + 6 + radius) * p), 225, 315, fill=255)
        inner = radius - 2.3
        if radius > 4:
            draw.pieslice(((328.5 - inner) * p, (middle + 6 - inner) * p, (328.5 + inner) * p, (middle + 6 + inner) * p), 215, 325, fill=0)
    box(343, middle - 6, 24, 12, 3.8, outline=130, width=round(1.1 * p))
    box(345, middle - 4, 17, 8, 2.2, fill=255)
    box(368.2, middle - 2, 1.6, 4, .8, fill=130)
    layer = layer.resize((screen.width, bar), Image.LANCZOS)
    screen.paste(Image.new("RGB", layer.size, ink), (0, 0), layer)

    hole = Image.new("L", (round(130 * p), round(40 * p)), 0)
    ImageDraw.Draw(hole).rounded_rectangle((2 * p, 2 * p, 126 * p, 37 * p), 17.5 * p, fill=255)
    hole = hole.resize((round(130 * k), round(40 * k)), Image.LANCZOS)
    camera = Image.new("RGB", hole.size, (0, 0, 0))
    lens = ImageDraw.Draw(camera)
    cx, cy = 108 * k, 19.5 * k
    for radius, color in ((6.4, (9, 10, 14)), (4.6, (13, 16, 27)), (2.4, (20, 27, 48)), (1.1, (38, 50, 82))):
        lens.ellipse((cx - radius * k, cy - radius * k, cx + radius * k, cy + radius * k), fill=color)
    screen.paste(camera, (round(131 * k), round((middle - 19.5) * k)), hole)
    return screen


def lay_in(render: Image.Image, mask: Image.Image, picture: Image.Image, corners, glare=.2) -> Image.Image:
    """Put a picture into a screen. The glass over it keeps its reflection."""
    s = 3
    w, h = picture.size
    rows, goal = [], []
    for (x, y), (u, v) in zip(corners, ((0, 0), (w, 0), (w, h), (0, h))):
        x, y = x * s, y * s
        rows += [[x, y, 1, 0, 0, 0, -u * x, -u * y], [0, 0, 0, x, y, 1, -v * x, -v * y]]
        goal += [u, v]
    plane = np.linalg.solve(np.array(rows, float), np.array(goal, float))
    laid = picture.transform((render.width * s, render.height * s), Image.PERSPECTIVE, plane, Image.BICUBIC)
    laid = laid.resize(render.size, Image.LANCZOS)
    glow = render.convert("RGB").point(lambda v: round(v * glare))
    return Image.composite(ImageChops.screen(laid, glow), render.convert("RGB"), mask)


# --- Studio -----------------------------------------------------------------

def lamp(name, at, target, size, power, shadow=True):
    light = bpy.data.lights.new(name, "AREA")
    light.shape, light.size, light.size_y, light.energy = "RECTANGLE", *size, power
    light.use_shadow = shadow
    obj = put(bpy.data.objects.new(name, light), None, at)
    obj.rotation_euler = (Vector(target) - Vector(at)).to_track_quat("-Z", "Y").to_euler()
    return obj


def studio(scheme, floor=True):
    scene = bpy.context.scene
    world = bpy.data.worlds.new("world")
    scene.world = world
    world.use_nodes = True
    back = world.node_tree.nodes["Background"]
    back.inputs[0].default_value = (1, 1, 1, 1)
    if scheme == "light":
        back.inputs[1].default_value = .5
        lamp("top", (-10, -5, 95), (0, -8, 0), (120, 80), 80000)
        lamp("key", (-52, -38, 46), (-4, -10, 4), (26, 46), 24000)
        lamp("right", (95, -25, 40), (0, -5, 8), (18, 80), 12000, shadow=False)
        lamp("front lamp", (-30, -150, 60), (0, -15, 4), (120, 30), 26000, shadow=False)
    else:
        back.inputs[1].default_value = 0
        lamp("top", (0, 12, 90), (0, -10, 2), (130, 40), 52000)
        lamp("key", (-52, -34, 46), (-4, -10, 4), (22, 46), 15000)
        lamp("left", (-95, -6, 30), (0, -6, 9), (12, 90), 34000)
        lamp("right", (95, -6, 30), (0, -6, 9), (12, 90), 34000)
        lamp("front lamp", (0, -130, 125), (0, -15, 2), (150, 26), 30000)
        lamp("low", (-20, -140, 16), (0, -20, 3), (150, 10), 9000, shadow=False)
        lamp("rim", (4, -50, -50), (4, -20, 0), (130, 34), 20000, shadow=False)
    if not floor:
        return
    bpy.ops.mesh.primitive_plane_add(size=1200, location=(0, 0, 0))
    ground = bpy.context.object
    ground.name = "floor"
    if scheme == "light":
        ground.is_shadow_catcher = True
        ground.data.materials.append(principled("floor", (.9, .9, .9), roughness=.9))
    else:
        ground.data.materials.append(principled("floor", (0, 0, 0), roughness=.24))


def keep_lamps_off(*names):
    """Black glass and the dark floor mirror the devices, never a lamp: it
    would stand there as a grey bar, and the page's ground stays black."""
    dry = bpy.data.collections.new("no lamps")
    for obj in bpy.context.scene.objects:
        if obj.name.split(".")[0] in names:
            dry.objects.link(obj)
    for link in dry.collection_objects:
        link.light_linking.link_state = "EXCLUDE"
    for obj in bpy.context.scene.objects:
        if obj.type == "LIGHT":
            obj.light_linking.receiver_collection = dry


def settle(scheme, width, height, samples, lens, shift_y, at, ortho=None):
    scene = bpy.context.scene
    camera = bpy.data.cameras.new("camera")
    obj = put(bpy.data.objects.new("camera", camera), None, at)
    # Level, as product photos are: shifted instead of tilted keeps uprights upright.
    obj.rotation_euler = (math.pi / 2, 0, 0)
    if scheme == "dark":
        keep_lamps_off("floor", "bezel", "front", "screen-laptop", "screen-phone")
    camera.sensor_fit, camera.sensor_width, camera.lens, camera.shift_y = "HORIZONTAL", 36, lens, shift_y
    camera.clip_end = 5000
    if ortho:
        camera.type, camera.ortho_scale = "ORTHO", ortho
    scene.camera = obj
    render = scene.render
    render.engine, render.film_transparent = "CYCLES", True
    render.resolution_x, render.resolution_y, render.resolution_percentage = width, height, 100
    render.image_settings.file_format, render.image_settings.color_mode = "PNG", "RGBA"
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    for kind in ("METAL", "OPTIX", "CUDA"):
        try:
            prefs.compute_device_type = kind
        except TypeError:
            continue
        prefs.get_devices()
        for device in prefs.devices:
            device.use = device.type == kind
        scene.cycles.device = "GPU"
        break
    scene.cycles.samples, scene.cycles.use_denoising = samples, True
    scene.cycles.use_adaptive_sampling = True
    return obj


def shoot() -> Image.Image:
    path = Path(tempfile.mkdtemp()) / "shot.png"
    bpy.context.scene.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)
    return Image.open(path).convert("RGBA")


def corners_of(pane_object, w, h, width, height):
    scene = bpy.context.scene
    bpy.context.view_layer.update()
    spots = []
    for x, y in ((-w / 2, h / 2), (w / 2, h / 2), (w / 2, -h / 2), (-w / 2, -h / 2)):
        p = world_to_camera_view(scene, scene.camera, pane_object.matrix_world @ Vector((x, y, 0)))
        spots.append((p.x * width, (1 - p.y) * height))
    return spots


def masks(screens) -> list[Image.Image]:
    """What the camera really sees of each screen and, last, of the devices
    as a whole, with smooth edges."""
    scene = bpy.context.scene
    scene.world.node_tree.nodes["Background"].inputs[1].default_value = 0
    for obj in scene.objects:
        if obj.type == "LIGHT":
            obj.hide_render = True

    def glowing(color):
        mat = bpy.data.materials.new("mark")
        mat.use_nodes = True
        light = mat.node_tree.nodes.new("ShaderNodeEmission")
        light.inputs["Color"].default_value = color
        mat.node_tree.links.new(light.outputs[0], mat.node_tree.nodes["Material Output"].inputs["Surface"])
        return mat

    body = glowing((0, 0, 1, 1))
    for obj in scene.objects:
        if getattr(obj.data, "materials", None):
            obj.data.materials[0] = body
        if obj.name == "floor":
            obj.hide_render = True
    for screen, color in zip(screens, ((1, 0, 1, 1), (0, 1, 1, 1))):
        screen.data.materials[0] = glowing(color)
    scene.view_settings.view_transform, scene.view_settings.look = "Raw", "None"
    scene.cycles.use_denoising, scene.cycles.samples, scene.cycles.max_bounces = False, 64, 0
    scene.cycles.use_adaptive_sampling = False
    shot = shoot()
    return [*(shot.getchannel(n) for n in range(len(screens))), shot.getchannel(2)]


def on_ground(shot: Image.Image, body: Image.Image, scheme: str) -> Image.Image:
    """The page's own colour around the devices, to the last pixel."""
    if scheme == "light":
        base = Image.new("RGBA", shot.size, (*GROUND[scheme], 255))
        base.alpha_composite(shot)
        picture = base.convert("RGB")
    else:
        picture = Image.new("RGB", shot.size, 0)
        picture.paste(shot, (0, 0), shot.getchannel("A"))
        picture = ImageChops.lighter(picture, Image.new("RGB", shot.size, GROUND[scheme]))
    w, h = shot.size
    y, x = np.mgrid[0:h, 0:w]
    near = np.clip(np.minimum.reduce([x, w - 1 - x, y, h - 1 - y]) / (w * .09), 0, 1)
    fade = Image.fromarray((near * near * (3 - 2 * near) * 255).astype("uint8"))
    return Image.composite(picture, Image.new("RGB", shot.size, GROUND[scheme]), ImageChops.lighter(fade, body))


def empty():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def source(name, lang, scheme):
    return Image.open(SOURCES / f"{name}-{lang}-{scheme}.webp").convert("RGB")


def pair(lang, scheme, scale, samples):
    """Laptop and phone beside each other."""
    empty()
    width, height = round(2240 * scale), round(1420 * scale)
    desk, hand = source("plan", lang, scheme), phone_screen(source("plan-phone", lang, scheme), scheme)
    studio(scheme)
    laptop_root, big = laptop(scheme, lang, desk)
    laptop_root.location.x = -4.6
    bpy.context.view_layer.update()
    bar = bpy.data.objects["Cylinder"]
    bar.location.x = -4.6
    _, small = phone(scheme, hand, at=(13.3, -27, 0), turn=math.radians(-7))
    settle(scheme, width, height, samples, 78, -.186, (-1.1, -112, 18))
    spots = [corners_of(big, SCREEN_W, SCREEN_H, width, height), corners_of(small, GLASS_W, GLASS_H, width, height)]
    shot = shoot()
    *glass, body = masks([big, small])
    shot = on_ground(shot, body, scheme)
    for mask, picture, corners in zip(glass, (desk, hand), spots):
        shot = lay_in(shot, mask, picture, corners)
    return shot


def alone(lang, scheme, scale, samples):
    """The phone by itself, for narrow windows."""
    empty()
    width, height = round(1020 * scale), round(1860 * scale)
    hand = phone_screen(source("plan-phone", lang, scheme), scheme)
    studio(scheme)
    # Its shadow to the side would end at the picture's narrow margin.
    bpy.data.objects["key"].data.use_shadow = False
    _, small = phone(scheme, hand, turn=math.radians(-9))
    settle(scheme, width, height, samples, 318, -.142, (0, -84, 9.4))
    spots = corners_of(small, GLASS_W, GLASS_H, width, height)
    shot = shoot()
    glass, body = masks([small])
    return lay_in(on_ground(shot, body, scheme), glass, hand, spots)


def frame(scheme, scale, samples):
    """The phone from the front with nothing on its screen, for the film."""
    empty()
    width = round(800 * scale)
    height = round(width * (PHONE_H + .04) / (PHONE_W + .12))
    app = Image.new("RGB", (1080, 2140), GROUND[scheme])
    hand = phone_screen(app, scheme)
    studio(scheme, floor=False)
    _, small = phone(scheme, hand)
    settle(scheme, width, height, samples, 50, 0, (0, -100, PHONE_H / 2), ortho=PHONE_W + .12 if width > height else PHONE_H + .04)
    bpy.context.scene.camera.data.sensor_fit = "VERTICAL"
    spots = corners_of(small, GLASS_W, GLASS_H, width, height)
    shot = shoot()
    glass, _ = masks([small])
    body = lay_in(shot, glass, hand, spots, glare=0)
    # The film shows through where the app begins, below the status bar.
    (left, top), _, (right, bottom), _ = spots
    top += (bottom - top) * (1 - app.height / hand.height)
    hole = Image.new("L", body.size, 0)
    hole.paste(glass.crop((0, round(top), width, height)), (0, round(top)))
    alpha = ImageChops.subtract(shot.getchannel("A"), hole)
    # Clean ends: stray values cost more than the whole picture.
    alpha = alpha.point(lambda v: 0 if v < 8 else 255 if v > 247 else v)
    body = Image.composite(body, Image.new("RGB", body.size), alpha.point(lambda v: 255 if v else 0))
    body.putalpha(alpha)
    print(f"film sits at left {left / width:.4%}, top {round(top) / height:.4%}, "
          f"width {(right - left) / width:.4%}, height {(bottom - round(top)) / height:.4%} of {width} x {height}")
    return body


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--draft", type=Path)
    parser.add_argument("--only", choices=("pair", "alone", "frame"))
    parser.add_argument("--scheme", choices=("light", "dark"))
    parser.add_argument("--samples", type=int)
    parser.add_argument("--lang", choices=("en", "de"))
    args = parser.parse_args()
    scale, samples = (.5, 48) if args.draft else (1, args.samples or 256)
    for scheme in [args.scheme] if args.scheme else ("light", "dark"):
        if args.only in (None, "frame"):
            save(frame(scheme, scale, samples), args.draft, LANDING / "devices" / f"phone-{scheme}.webp")
        for lang in [args.lang] if args.lang else ("en", "de"):
            for name, view in (("plan", pair), ("plan-phone", alone)):
                if args.only in (None, view.__name__):
                    save(view(lang, scheme, scale, samples), args.draft, LANDING / "app" / lang / f"{name}-{scheme}.webp")


def save(picture, draft, target):
    if draft:
        draft.mkdir(parents=True, exist_ok=True)
        picture.save(draft / f"{target.parent.name}-{target.stem}.png")
    else:
        target.parent.mkdir(parents=True, exist_ok=True)
        picture.save(target, quality=86, alpha_quality=100, method=6)


if __name__ == "__main__":
    main()
