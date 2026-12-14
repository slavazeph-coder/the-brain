"""Self-contained Y-up design GLBs. A material change is local to a component face."""
from collections import defaultdict
import json
import math
import struct
import zlib

from .opening_geometry import door_parts, wall_parts
from .component_graph import derive_id


# Match public/world/object-finishes.mjs: sRGB, roughness and repeat period in metres.
MATERIALS = {"paint-sage": ("91a894", .87, 1), "paint-clay": ("c78265", .84, 1),
             "paint-chalk": ("e9e1cf", .91, 1), "paint-ink": ("455964", .65, 1),
             "oak-natural": ("dcb788", .54, 1.44), "walnut-smoked": ("95654c", .47, 1.44),
             "stone-linen": ("d1ccc0", .72, 1.2), "tile-porcelain": ("eeeae2", .23, 1.2),
             "carpet-grey": ("979895", .99, .48), "concrete": ("a2a19c", .89, 1.2),
             "epoxy": ("728790", .2, .6)}
FURNITURE = {"compact-table": ([1.04, .42, .48], "b58455"),
             "small-sofa": ([1.8, .85, .9], "8ca4a1"),
             "lounge-chair": ([.8, .78, .78], "ad795b")}
BASE = {"wall": "e8e8df", "object": "aa8263", "floor": "c4b8a7", "door": "8d654a",
        "replacement": "638480", "unknown": "ed9241"}
# Corners are ordered by the sign of z, then y, then x. Counterclockwise outside.
FACES = {"+z": (4, 5, 7, 6), "-z": (1, 0, 2, 3), "+x": (5, 1, 3, 7),
         "-x": (0, 4, 6, 2), "top": (6, 7, 3, 2), "bottom": (0, 1, 5, 4)}


def _texture(name):
    """A deterministic repeating pattern, independent of source photographs."""
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    pixels = bytearray()
    rgb = (232, 232, 232)
    for y in range(128):
        pixels.append(0)
        for x in range(128):
            noise = ((x * 67 + y * 97 + x*y * 17) % 23) - 11
            if name in ("walnut-smoked", "oak-natural"):
                wave = math.sin(.049 * x + y // 16)
                grain = math.sin(y * 2.3 + wave)
                shade = -38 if y % 16 == 0 or (x + 48*(y//16)) % 128 == 0 else int(
                    6 * grain + 3 * wave + noise / 3 + 3 * (y // 16 - 3))
            elif name in ("stone-linen", "tile-porcelain"):
                shade = -45 if x % 64 == 0 or y % 64 == 0 else int(noise / 4)
            else:
                shade = int(noise / (1 if name == "carpet-grey" else 3))
            pixels.extend(min(255, max(0, v + shade)) for v in rgb)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 128, 128, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(bytes(pixels))) + chunk(b"IEND", b""))


def _linear(hex_rgb):
    def convert(v):
        return v / 12.92 if v <= .04045 else ((v + .055) / 1.055)**2.4
    return [convert(v / 255) for v in bytes.fromhex(hex_rgb)]


def _faces(item):
    """Local +X follows the host's increasing opening offsets in world XZ."""
    a, b, c = [v / 2 for v in item["size"]]
    angle = math.radians(item.get("yaw_degrees", 0))
    co, si = math.cos(angle), math.sin(angle)
    u, v, w = item["centre"]
    corners = [(u + x * co - z * si, v + y, w + x * si + z * co)
               for z in (-c, c) for y in (-b, b) for x in (-a, a)]
    for side, order in FACES.items():
        yield side, [corners[i] for i in order]


def _uv(point, host, finish, floor_y):
    # Studio's projectFinish adds the inverse-rotated room position to each local
    # vertex. Apply that same rotation to the world point, with Y relative to
    # the floor, so split faces and the browser share a single pattern origin.
    wx, wy, wz = point
    yaw = math.radians(host.get("yaw_degrees", 0))
    x = wx * math.cos(yaw) + wz * math.sin(yaw)
    y = wz * math.cos(yaw) - wx * math.sin(yaw) if finish["face"] == "top" else wy - floor_y
    theta = math.radians(finish["angle"])
    period = finish["scale"] * MATERIALS[finish["materialId"]][2]
    c, s = math.cos(theta) / period, math.sin(theta) / period
    return x * c - y * s, y * c + x * s


class _Glb:
    def __init__(self, proposal, floor_y):
        self.floor_y = floor_y
        self.raw = bytearray()
        self.ids = {}
        self.count = 0
        self.doc = {"asset": {"version": "2.0", "generator": "BrainSNN Room Design"},
                    "scene": 0, "scenes": [{"nodes": []}], "nodes": [], "meshes": [],
                    "materials": [], "accessors": [], "bufferViews": [],
                    "extras": {k: proposal[k] for k in (
                        "sourceSha256", "sceneSha256", "revision", "draftSha256", "metricVerified",
                        "physicalRobotValidated", "visualPreviewOnly", "requiresReplanning")}}

    def view(self, raw):
        self.raw.extend(b"\0" * (-len(self.raw) % 4))
        self.doc["bufferViews"].append({"buffer": 0, "byteOffset": len(self.raw), "byteLength": len(raw)})
        self.raw.extend(raw)
        return len(self.doc["bufferViews"]) - 1

    def material(self, name):
        if name in self.ids:
            return self.ids[name]
        if name in MATERIALS:
            rgb, roughness, _ = MATERIALS[name]
        elif name in FURNITURE:
            rgb, roughness = FURNITURE[name][1], .55 if name == "compact-table" else .93
        else:
            rgb, roughness = BASE[name], .82
        pbr = {"metallicFactor": 0, "roughnessFactor": roughness, "baseColorFactor": _linear(rgb) + [1]}
        m = {"name": name, "pbrMetallicRoughness": pbr}
        if name in MATERIALS and not name.startswith("paint-"):
            images = self.doc.setdefault("images", [])
            textures = self.doc.setdefault("textures", [])
            pbr["baseColorTexture"] = {"index": len(textures)}
            textures.append({"source": len(images)})
            images.append({"bufferView": self.view(_texture(name)), "mimeType": "image/png"})
        if name == "unknown":
            m.update(alphaMode="BLEND", doubleSided=True)
            pbr["baseColorFactor"][3] = .72
        self.ids[name] = len(self.doc["materials"])
        self.doc["materials"].append(m)
        return self.ids[name]

    def attribute(self, rows, width):
        blob = b"".join(struct.pack(f"<{width}f", *row) for row in rows)
        attr = {"bufferView": self.view(blob), "componentType": 5126, "count": len(rows),
                "type": "VEC" + str(width)}
        if width == 3:
            points = struct.iter_unpack("<3f", blob)
            axes = list(zip(*points))
            attr.update(min=list(map(min, axes)), max=list(map(max, axes)))
        self.doc["accessors"].append(attr)
        return len(self.doc["accessors"]) - 1

    def mesh(self, item, kind, side, quads, finish=None):
        self.count += 2 * len(quads)
        if self.count > 200_000:
            raise ValueError("Room exceeds the visual triangle limit.")
        material = finish["materialId"] if finish else kind
        if kind == "object" and "assetId" in item:
            material = item["assetId"] if _catalogue(item) else "replacement"
        points = [quad[i] for quad in quads for i in (0, 1, 2, 0, 2, 3)]
        if max(abs(v) for point in points for v in point) > 1e7:
            raise ValueError("Rebase the room closer to the origin before export.")
        attrs = {"POSITION": self.attribute(points, 3)}
        if finish and not material.startswith("paint-"):
            attrs["TEXCOORD_0"] = self.attribute([_uv(v, item, finish, self.floor_y) for v in points], 2)
        primitive = {"mode": 4, "attributes": attrs, "material": self.material(material)}
        key = item["componentId"]
        name = f"{key}/{side}"
        extras = {"componentId": key, "face": side, "componentKind": kind,
                  "cloudPointsSha256": self.doc["extras"]["sourceSha256"],
                  "provenance": "unknown" if kind == "unknown" else "design-preview"}
        if "assetId" in item:
            extras["assetId"] = item["assetId"]
        if finish:
            extras.update(finish)
        self.doc["scenes"][0]["nodes"].append(len(self.doc["nodes"]))
        self.doc["nodes"].append({"name": name, "extras": extras, "mesh": len(self.doc["meshes"])})
        self.doc["meshes"].append({"name": name, "primitives": [primitive]})

    def binary(self):
        if not self.count:
            raise ValueError("The proposal has no renderable surfaces.")
        self.raw.extend(b"\0" * (-len(self.raw) % 4))
        self.doc["buffers"] = [{"byteLength": len(self.raw)}]
        head = json.dumps(self.doc, allow_nan=False, separators=(",", ":"), sort_keys=True).encode("ascii")
        head += b" " * (-len(head) % 4)
        size = 28 + len(head) + len(self.raw)
        if size > 50 * 1024**2:
            raise ValueError("GLB exceeds the viewer's size limit.")
        return (struct.pack("<4sIII4s", b"glTF", 2, size, len(head), b"JSON") + head
                + struct.pack("<I4s", len(self.raw), b"BIN\0") + bytes(self.raw))


def _catalogue(item):
    key = item.get("assetId")
    return key in FURNITURE and item["size"] == FURNITURE[key][0]


def _parts(item):
    """Author the three Studio catalogue models only at matching dimensions."""
    if not _catalogue(item):
        yield item
        return
    w, h, d = item["size"]
    a = math.radians(item.get("yaw_degrees", 0))
    cx, cy, cz = item["centre"]

    def part(x, y, z, width, height, depth):
        return {"centre": [cx + x*math.cos(a) - z*math.sin(a), cy + y - h/2,
                           cz + x*math.sin(a) + z*math.cos(a)],
                "size": [width, height, depth], "yaw_degrees": item.get("yaw_degrees", 0)}

    table = item["assetId"] == "compact-table"
    leg = h - .045 if table else .11
    for side in (-1, 1):
        for end in (-1, 1):
            yield part(side*(w/2-.07), leg/2, end*(d/2-.07), .052, leg, .052)
    if table:
        yield part(0, h-.0225, 0, w, .045, d)
        return
    yield part(0, .185, 0, w, .15, d)
    seats = 1 if item["assetId"] == "lounge-chair" else 2
    pitch = (w - .22)/seats
    for index in range(seats):
        x = (index - (seats-1)/2)*pitch
        yield part(x, .34, .08, pitch-.008, .16, d-.16)
        yield part(x, (h+.26)/2, .08-d/2, pitch-.008, h-.26, .16)
    for side in (-1, 1):
        yield part(side*(w/2-.055), .435, 0, .11, .35, d)


def render(scene, proposal):
    glb = _Glb(proposal, scene["floor_y"])
    finishes = {(f["componentId"], f["face"]): f for f in proposal["finishes"]}
    overrides = {o["componentId"]: o for o in proposal["objectOverrides"]}
    openings = scene.get("openings", [])
    walls = scene.get("walls", [])

    def add(item, kind, parts):
        faces = defaultdict(list)
        for part in parts:
            for side, quad in _faces(part):
                faces[side].append(quad)
        for side, quads in faces.items():
            glb.mesh(item, kind, side, quads, finishes.get((item["componentId"], side)))

    for wall in walls:
        add(wall, "wall", wall_parts(wall, openings))
    for door in door_parts(walls, openings):
        add(door, "door", [door])
    for obj in scene.get("objects", []):
        override = overrides.get(obj["componentId"], {})
        if override.get("visible", True) and "centre" in obj:
            kind = "floor" if obj["name"] == "floor_observed" else "object"
            # Never interpret application-specific extra fields on a capture as a catalogue substitution.
            item = {k: obj[k] for k in ("centre", "size", "yaw_degrees", "componentId") if k in obj}
            item.update(override)
            add(item, kind, _parts(item))
    if scene["unknown"]:
        # A visible overlay even after removal. No synthetic occupied/free classification.
        y = scene["floor_y"] + .006
        cells = [[(x, y, z+d), (x+d, y, z+d), (x+d, y, z), (x, y, z)]
                 for x, z, d in scene["unknown"]]
        key = derive_id(proposal["sourceSha256"], "unknown", "0")
        glb.mesh({"componentId": key}, "unknown", "surface", cells)
    return glb.binary()
