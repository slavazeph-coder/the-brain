"""Render an authored hotel crossing in Blender 4.3. See docs/world-human-render.md."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import subprocess
import sys

import bpy
from mathutils import Matrix, Vector
from bpy_extras.object_utils import world_to_camera_view

ARGS = argparse.ArgumentParser()
ARGS.add_argument("--motion", type=Path, required=True)
ARGS.add_argument("--out", type=Path, required=True)
ARGS.add_argument("--samples", type=int, default=8, choices=range(1, 65))
ARGS.add_argument("--still", type=int)
args = ARGS.parse_args(sys.argv[sys.argv.index("--") + 1:])
out = args.out.resolve()
if not args.motion.is_file() or args.motion.stat().st_size > 12 * 1024**2:
    raise ValueError("Expected a local motion clip under 12 MiB")
blob = args.motion.read_bytes()
motion = json.loads(blob)
names = motion["jointNames"]
tracks = motion["jointsM"]
fps = motion["rateHz"]
sides = ("Left", "Right")
needed = {"Hips", "Head"} | {s + n for s in sides for n in
                             ("Arm", "ForeArm", "Hand", "UpLeg", "Leg", "Foot")}
if not (motion["schema"] == "brainsnn.human-motion.v1" and motion["simulationOnly"] is True
        and type(fps) in (int, float) and 1 <= fps <= 120 and 2 <= len(tracks) <= 300
        and len(names) == len(set(names)) <= 128
        and needed.issubset(names) and all(len(f) == len(names) and all(
            len(j) == 3 and all(type(v) in (float, int) and abs(v) < 10 for v in j)
            for j in f) for f in tracks) and type(motion["heightM"]) in (int, float)
        and .9 <= motion["heightM"] <= 2.2):
    raise ValueError("Expected one short synthetic actor clip with named limb joints")
if args.still is not None and not 0 <= args.still < len(tracks):
    raise ValueError("Still frame outside motion")
if "%" in str(out):
    raise ValueError("Avoid FFmpeg sequence metacharacters in the output folder")
out.mkdir()
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.device = "CPU"
scene.cycles.samples = args.samples
scene.cycles.max_bounces = 2
scene.cycles.use_denoising = False
scene.cycles.use_adaptive_sampling = False
scene.render.use_persistent_data = True
width, height = 640, 360
scene.render.resolution_x = width
scene.render.resolution_y = height
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_mode = "RGB"
scene.render.image_settings.compression = 15
scene.world = bpy.data.worlds.new("Skylight")
scene.world.color = (.28, .32, .4)
scene.view_settings.look = "AgX - Medium High Contrast"


def material(hex_color, metal=0, rough=.52, glow=0):
    mat = bpy.data.materials.new(hex_color)
    mat.use_nodes = True
    col = tuple((v / 255) ** 2.2 for v in bytes.fromhex(hex_color)) + (1.,)
    shader = mat.node_tree.nodes.get("Principled BSDF")
    for key, value in [("Base Color", col), ("Metallic", metal), ("Roughness", rough),
                       ("Emission Color", col), ("Emission Strength", glow)]:
        shader.inputs[key].default_value = value
    return mat


def primitive(obj, name, mat):
    obj.name = name
    obj.data.materials.append(mat)
    return obj


def box(name, pos, size, mat, bevel=.008):
    bpy.ops.mesh.primitive_cube_add(size=1, location=pos)
    obj = primitive(bpy.context.object, name, mat)
    obj.dimensions = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if bevel:
        edge = obj.modifiers.new("Round edges", "BEVEL")
        edge.width = bevel
        edge.segments = 3
        edge.harden_normals = True
    return obj


def ball(name, pos, radii, mat):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=14, radius=1, location=pos)
    obj = primitive(bpy.context.object, name, mat)
    obj.scale = radii
    for face in obj.data.polygons:
        face.use_smooth = True
    return obj


def look(obj, point):
    obj.rotation_euler = (Vector(point) - obj.location).to_track_quat("-Z", "Y").to_euler()


def area(pos, target, size, power, color):
    bpy.ops.object.light_add(type="AREA", location=pos)
    lamp = bpy.context.object
    lamp.data.shape = "DISK"
    lamp.data.size = size
    lamp.data.energy = power
    lamp.data.color = color
    look(lamp, target)


bpy.ops.object.camera_add(location=(2.35, -3.97, 1.3))
camera = bpy.context.object
camera.data.lens = 37
camera.data.sensor_width = 36
camera.data.sensor_fit = "HORIZONTAL"
look(camera, (0, 0, .90))
scene.camera = camera
area((-2.2, -2, 3.6), (0, 0, 1), 3.8, 145, (.76, .86, 1.))
area((2.5, -1.8, 3.3), (0, 0, .97), 2.3, 160, (1., .87, .68))
area((-.4, .95, 2.65), (-.3, 0, .7), 1.8, 90, (1., .83, .62))
brass = material("e5b77b", .62, .28)
trim, door, inset = map(material, ("4b3027", "80513b", "623c2c"))
plaster, warm, ivory = map(material, ("dfd1bb", "b8a586", "fff4dd"))
dark, denim, indigo = map(material, ("192831", "32485b", "234352"))
carpet, stripe, rug = map(material, ("35535b", "9f927c", "456370"))
light = material("ffda98", glow=4)
box("Lobby carpet", (0, -1, -.06), (14, 8, .12), carpet)
box("Runner", (0, -.08, .001), (14, 2.03, .002), rug, 0)
for y in [-1, -.96, .8, .84]:
    box("Woven border", (0, y, .003), (14, .014, .002), stripe, 0)
box("Plaster", (0, 1.59, 1.35), (15, .16, 3.2), plaster)
for z, h, mat in [(.09, .18, trim), (.2, .015, brass), (.82, .04, warm), (.86, .012, brass)]:
    box("Moulding", (0, 1.49, z), (14, .08, h), mat)
for i in range(-2, 3):
    x = 2.4*i - .88
    box("Door surround", (x, 1.405, 1.12), (1.22, .16, 2.25), trim)
    box("Walnut door", (x, 1.308, 1.084), (1.03, .042, 2.168), door)
    for z, h in [(1.52, 1), (.51, .73)]:
        box("Panel trim", (x, 1.28, z), (.81, .04, h), inset, .02)
        box("Panel", (x, 1.258, z), (.77, .02, h-.04), door)
    box("Lock", (x+.412, 1.24, 1.03), (.09, .08, .24), dark, .018)
    box("Latch", (x+.355, 1.182, 1), (.16, .04, .025), brass)
    box("Number plate", (x, 1.22, 1.63), (.33, .04, .15), dark, .018)
    bpy.ops.object.text_add(location=(x, 1.19, 1.63), rotation=(math.pi/2, 0, 0))
    label = primitive(bpy.context.object, "Room", brass)
    label.data.body = str(1208+i)
    label.data.size = .104
    label.data.align_x = label.data.align_y = "CENTER"
    label.data.extrude = .003
    x += 1.2
    box("Sconce", (x, 1.434, 1.74), (.167, .13, .63), brass, .03)
    box("Diffuser", (x, 1.35, 1.74), (.124, .09, .53), light, .04)
    if -3 < x < 3:
        area((x, 1.16, 1.74), (x, 1.55, 1.74), .42, 18, (1., .65, .35))

# Service cart in front of the worker.
cx, cy = .43, -.68
for dx in [-.26, .26]:
    for dy in [-.18, .18]:
        ball("Castor", (cx+dx, cy+dy, .076), (.071, .038, .075), dark)
        box("Upright", (cx+dx, cy+dy, .557), (.029, .029, .93), brass)
box("Base", (cx, cy, .176), (.65, .445, .073), dark, .03)
box("Canvas bag", (cx, cy, .51), (.562, .39, .586), indigo, .038)
box("Canvas hem", (cx, cy, .757), (.576, .401, .082), denim, .016)
for z in [.823, 1.03]:
    box("Tray", (cx, cy, z), (.659, .456, .038), brass, .014)
for z in [.909, 1.094, 1.177]:
    for dx in [-.142, .142]:
        box("Folded linen", (cx+dx, cy, z), (.272, .399, .102 if z < 1 else .079), ivory, .038)
for i in range(3):
    tile = box("Gold thread", (cx+(i-1)*.055, cy-.198, .50), (.03, .008, .095), brass, .003)
    tile.rotation_euler.y = .41

# Construct a fully clothed stylized articulated worker. Every frame is driven
# by joint locations. Torso details move with the hips. Head features follow
# the head marker, and each sleeve and trouser leg joins its own two markers.
skin, hair, boot = map(material, ("ac6846", "251719", "1c2029"))
profile = motion.get("profile", {})
shirt = material("b45b3f" if "hoodie" in profile.get("garments", []) else "13847d")
scale = motion["heightM"] / 1.74
pieces = []
limbs = []
for key, offset, radii, mat in [
        ("Hips", (0, 0, -.034), (.14, .184, .142), denim),
        ("Hips", (0, 0, .223), (.153, .217, .303), shirt),
        ("Hips", (0, 0, .475), (.084, .095, .059), ivory),
        ("Head", (0, 0, -.15), (.064, .065, .106), skin),
        ("Head", (.016, 0, -.033), (.125, .115, .15), skin),
        ("Head", (.137, 0, -.034), (.029, .024, .026), skin),
        ("Head", (-.02, 0, .029), (.139, .129, .118), hair),
        ("Head", (-.085, 0, -.018), (.061, .113, .092), hair),
        ("Head", (-.158, 0, .033), (.079, .075, .081), hair)]:
    pieces.append((ball(key, (0, 0, 0), Vector(radii)*scale, mat), key, Vector(offset)))
pieces.append((box("Staff pin", (0, 0, 0), Vector((.011, .087, .04))*scale, brass),
               "Hips", Vector((.134, -.085, .286))))
for s, sign in zip(sides, [1, -1]):
    for offset, radii, mat in [((.119, sign*.058, -.007), (.01, .011, .015), hair),
                               ((-.003, sign*.114, -.032), (.028, .024, .039), skin)]:
        pieces.append((ball("Face", (0, 0, 0), Vector(radii)*scale, mat), "Head", Vector(offset)))
    for a, b, radius, mat in [("Arm", "ForeArm", .071, shirt), ("ForeArm", "Hand", .056, shirt),
                               ("UpLeg", "Leg", .09, denim), ("Leg", "Foot", .069, denim)]:
        limb = ball(s+a, (0, 0, 0), (1, 1, 1), mat)
        limbs.append((limb, s+a, s+b, radius))
    hand = ball(s+"Hand", (0, 0, 0), Vector((.049, .041, .065))*scale, skin)
    hand["hand"] = s+"Hand"
    pieces.append((hand, s+"Hand", Vector((.007, 0, -.024))))
    pieces.append((ball("Shoe", (0, 0, 0), Vector((.131, .077, .064))*scale, boot),
                   s+"Foot", Vector((.053, 0, -.004))))

# Native clip is Y-up, +Z forward. Convert to Blender X-forward, Z-up.
axis = Matrix(((0, 0, 1, -.6), (1, 0, 0, 0), (0, 1, 0, 0), (0, 0, 0, 1)))
bpy.context.view_layer.update()
f = camera.data.lens * width / camera.data.sensor_width
pixel = Matrix(((f, 0, -width/2, 0), (0, -f, -height/2, 0), (0, 0, -1, 0)))
world_projection = pixel @ camera.matrix_world.inverted()
projection = world_projection @ axis


def project(point):
    x, y, depth = world_projection @ Vector((*point, 1))
    if depth <= 0:
        raise ValueError("The authored camera requires all joints in front")
    return x/depth, y/depth


def animate(i):
    pose = {name: axis @ Vector(xyz) for name, xyz in zip(names, tracks[i])}
    for obj, name, offset in pieces:
        obj.location = pose[name] + scale * offset
    for obj, a, b, radius in limbs:
        delta = pose[b] - pose[a]
        obj.location = pose[a] + .5 * delta
        obj.scale = (radius*scale, radius*scale, delta.length*.5+.039*scale)
        obj.rotation_euler = delta.to_track_quat("Z", "Y").to_euler()
    bpy.context.view_layer.update()
    graph = bpy.context.evaluated_depsgraph_get()
    states = {}
    for side in sides:
        name = side + "Hand"
        px, py = project(pose[name])
        # Check both the camera and the serialized native-to-pixel transform.
        u, v, _ = world_to_camera_view(scene, camera, pose[name])
        a, b, d = projection @ Vector((*tracks[i][names.index(name)], 1))
        if max(abs(a/d-u*width), abs(b/d-(1-v)*height)) > .001:
            raise ValueError(f"Camera projection drift in frame {i}")
        if not (0 <= px < width and 0 <= py < height):
            states[name] = "outside"
            continue
        ray = pose[name] - camera.location
        hit, _, _, _, obj, _ = scene.ray_cast(graph, camera.location, ray.normalized(), distance=ray.length+.01)
        if not hit:
            raise ValueError(f"Hand marker missed its mesh in frame {i}")
        states[name] = "visible" if obj.get("hand") == name else "occluded"
    lo, hi = pose["Hips"].copy(), pose["Hips"].copy()
    lo.z, hi.z = 0, motion["heightM"]
    return {"index": i, "videoTimeS": i/fps, "personScalePx": abs(project(hi)[1] - project(lo)[1]),
            "joints": states}


rows = []
for index in (range(len(tracks)) if args.still is None else [args.still]):
    rows.append(animate(index))
    scene.render.filepath = str(out / f"{index:04d}.png")
    bpy.ops.render.render(write_still=True)
if args.still is None:
    video = out / "clip.mp4"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-nostdin", "-framerate", str(fps),
                    "-i", str(out / "%04d.png"),
                    "-vf", "median=radius=1,hqdn3d=5:4:3:2,unsharp=5:5:0.65:3:3:0.25", "-c:v", "libx264",
                    "-crf", "14", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(video)], check=True)
    info = {"schema": "brainsnn.human-projection.v1", "singleSubject": True, "simulationOnly": True,
            "motionSha256": hashlib.sha256(blob).hexdigest(), "motionStartFrame": 0,
            "sourceSha256": hashlib.sha256(video.read_bytes()).hexdigest(),
            "projectionPx": [list(row) for row in projection], "width": width, "height": height,
            "rateHz": fps, "frames": rows}
    (out / "projection.json").write_text(json.dumps(info, allow_nan=False, indent=2) + "\n")
