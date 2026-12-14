"""BrainSNN mission parsing, swept-footprint checks and on-site review policy."""
from dataclasses import dataclass
import hashlib
import json
import math
import os
import re
import stat


class Refusal(Exception):
    """No dispatch or continuation is permitted."""


def require(ok, message):
    if not ok:
        raise Refusal(message)


def number(value, name, low=-1e6, high=1e6):
    require(type(value) in (int, float) and low <= value <= high, f"Invalid {name}")
    return float(value)


def obj(value, name):
    require(isinstance(value, dict), f"Invalid {name}")
    return value


def array(value, name, least, most):
    require(isinstance(value, list) and least <= len(value) <= most, f"Invalid {name}")
    return value


def strict_json(data):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            require(key not in result, f"Duplicate JSON field {key!r}")
            result[key] = value
        return result

    def finite(raw):
        n = float(raw)
        require(math.isfinite(n), "Nonfinite number")
        return n

    try:
        return obj(json.loads(data, object_pairs_hook=unique, parse_float=finite,
                              parse_constant=finite), "JSON object")
    except (ValueError, UnicodeError, RecursionError) as exc:
        raise Refusal("Malformed JSON") from exc


def read_file(path, limit, private=False):
    flags = os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW
    with os.fdopen(os.open(path, flags), "rb") as file:
        info = os.fstat(file.fileno())
        require(stat.S_ISREG(info.st_mode), "Expected a regular file")
        if private:
            require(info.st_uid in {0, os.geteuid()} and not (info.st_mode & 0o077),
                    "Review must be a private file owned by root or this user")
        data = file.read(limit + 1)
        require(len(data) <= limit, "File too large")
        return data


def touches(a, b, box):
    """Slab clipping. A closed segment touching a closed expanded box is blocked."""
    start, end = 0., 1.
    for axis in range(2):
        delta = b[axis] - a[axis]
        lo, hi = box[axis], box[axis + 2]
        if delta == 0:
            if a[axis] < lo or a[axis] > hi:
                return False
            continue
        u, v = (lo - a[axis]) / delta, (hi - a[axis]) / delta
        start, end = max(start, min(u, v)), min(end, max(u, v))
        if start > end:
            return False
    return True


def signed_side(a, b, p):
    return (b[0]-a[0])*(p[1]-a[1]) - (b[1]-a[1])*(p[0]-a[0])


def edge_distance(a, b, p):
    dx, dz = b[0]-a[0], b[1]-a[1]
    u = ((p[0]-a[0])*dx + (p[1]-a[1])*dz) / (dx*dx + dz*dz or 1)
    t = min(1., max(0., u))
    return math.hypot(p[0]-a[0]-dx*t, p[1]-a[1]-dz*t)


def check_polygon(a, b, vertices, radius):
    inside = False
    for u, v in zip(vertices, (*vertices[1:], vertices[0])):
        if (v[1] > a[1]) != (u[1] > a[1]):
            if a[0] < (v[0]-u[0])*(a[1]-u[1])/(v[1]-u[1]) + u[0]:
                inside = not inside
        if signed_side(u, v, a)*signed_side(u, v, b) < 0 and (
                signed_side(a, b, u)*signed_side(a, b, v) < 0):
            raise Refusal("Segment crosses floor boundary")
        gap = min(edge_distance(u, v, a), edge_distance(u, v, b),
                  edge_distance(a, b, u), edge_distance(a, b, v))
        require(gap > radius, "Insufficient floor clearance")
    require(inside, "Outside floor polygon")


@dataclass(frozen=True)
class Mission:
    digest: str
    observed: bool
    model: str
    width: float
    depth: float
    body_width: float
    body_depth: float
    margin: float
    speed: float
    radius: float
    obstacles: tuple
    floor: tuple
    route: tuple
    indices: tuple

    def clear(self, a, b):
        for x, z in (a, b):
            require(self.radius <= x <= self.width-self.radius and
                    self.radius <= z <= self.depth-self.radius, "Outside usable map bounds")
        require(not any(touches(a, b, box) for box in self.obstacles),
                "Route or pose intersects an obstacle or restricted space")
        if self.floor:
            check_polygon(a, b, self.floor, self.radius)


def parse_mission(data):
    doc = strict_json(data)
    require(doc.get("schema") == "brainsnn.mission.v1" and
            doc.get("motionAuthorized") is False, "Expected a motion-disabled mission v1")
    world = obj(doc.get("world"), "world")
    require(world.get("schema") == "brainsnn.world.v1", "Unsupported world")
    require(world.get("mapReviewed") is True and world.get("scaleReviewed") is True,
            "Unreviewed map or scale")
    source = doc.get("source")
    provenance = world.get("provenance")
    require(source in ("game", "survey") and provenance in ("authored", "observed", "generated"),
            "Unknown source")
    require(source != "survey" or provenance == "observed", "Inconsistent survey provenance")
    width = number(world.get("width"), "map width", 1, 80)
    depth = number(world.get("depth"), "map depth", 1, 80)
    bot = obj(doc.get("robot"), "robot")
    model = bot.get("id")
    require(isinstance(model, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,64}", model), "Invalid robot id")
    w = number(bot.get("width"), "width", .1, 5)
    d = number(bot.get("depth"), "depth", .1, 5)
    margin = number(bot.get("margin"), "margin", 0, 2)
    speed = number(bot.get("speed"), "speed", .01, 3)
    radius = math.hypot(w, d)/2 + margin
    obstacles = []
    for item in array(world.get("objects"), "objects", 0, 128):
        o = obj(item, "object")
        x = number(o.get("x"), "x", 0, width)
        z = number(o.get("z"), "z", 0, depth)
        ow = number(o.get("w"), "obstacle width", .02, width-x+1e-8)
        od = number(o.get("d"), "obstacle depth", .02, depth-z+1e-8)
        obstacles.append((x-radius, z-radius, x+ow+radius, z+od+radius))

    def point(item):
        p = obj(item, "position")
        return number(p.get("x"), "x", 0, width), number(p.get("z"), "z", 0, depth)

    floor = []
    if "floor" in world:
        for vertex in array(world["floor"], "floor", 3, 256):
            x, z = array(vertex, "vertex", 2, 2)
            floor.append((number(x, "x", 0, width), number(z, "z", 0, depth)))
        # A literal rectangle is representable by the existing map bounds.
        ring = floor[:-1] if floor[0] == floor[-1] else floor
        if (len(ring) == 4 and set(ring) == {(0, 0), (width, 0), (width, depth), (0, depth)}
                and all(a[0] == b[0] or a[1] == b[1] for a, b in zip(ring, ring[1:]+ring[:1]))):
            floor = []
    route = tuple(map(point, array(doc.get("route"), "route", 2, 20000)))
    require(math.dist(route[0], point(world.get("start"))) < 1e-7, "Start mismatch")
    goals = [point(p) for p in array(doc.get("goals"), "goals", 1, 128)]
    require(math.dist(goals[-1], route[-1]) < 1e-7, "Final goal mismatch")
    indices = []
    i = 0
    for goal in goals[:-1]:
        i += 1
        while i < len(route)-1 and math.dist(route[i], goal) >= 1e-7:
            i += 1
        require(i < len(route)-1, "Missing or unordered goal")
        indices.append(i)
    indices.append(len(route)-1)
    m = Mission(hashlib.sha256(data).hexdigest(), source == "survey", model, width, depth, w, d,
                margin, speed, radius, tuple(obstacles), tuple(floor), route, tuple(indices))
    require(len(route)*(len(floor)+len(obstacles)) <= 1_000_000, "Mission exceeds preview budget")
    for a, b in zip(route, route[1:]):
        m.clear(a, b)
    return m


@dataclass(frozen=True)
class Review:
    site: str
    robot: str
    map_hash: str
    ox: float
    oy: float
    yaw: float
    start_yaw: float
    goal_yaws: tuple
    zone: tuple
    expires: float
    pose_tolerance: float
    max_xy_sd: float
    max_yaw_sd: float

    def to_map(self, p):
        c, s = math.cos(self.yaw), math.sin(self.yaw)
        return self.ox + c*p[0] + s*p[1], self.oy + s*p[0] - c*p[1]

    def from_map(self, xy):
        dx, dy = xy[0]-self.ox, xy[1]-self.oy
        c, s = math.cos(self.yaw), math.sin(self.yaw)
        return c*dx + s*dy, s*dx - c*dy

    def in_zone(self, p, radius):
        x0, y0, x1, y1 = self.zone
        require(x0+radius <= p[0] <= x1-radius and y0+radius <= p[1] <= y1-radius,
                "Outside approved operating area")


def parse_review(data, mission, robot, site, now):
    require(mission.observed and not mission.floor, "Live requires a reviewed rectangular survey")
    doc = strict_json(data)
    require(doc.get("schema") == "brainsnn.local-review.v1" and doc.get("approved") is True,
            "Missing local approval")
    require(doc.get("mission_sha256") == mission.digest, "Mission file digest mismatch")
    for key, value in (("robot_id", robot), ("site_id", site)):
        require(isinstance(value, str) and re.fullmatch("[A-Za-z][A-Za-z0-9_]{0,62}", value)
                and doc.get(key) == value, f"Unapproved {key}")
    map_hash = doc.get("map_sha256")
    require(isinstance(map_hash, str) and re.fullmatch("[0-9a-f]{64}", map_hash)
            and len(set(map_hash)) > 1, "Missing map binding")
    require(doc.get("frame") == "map", "Expected map frame")
    profile = obj(doc.get("profile"), "physical follower profile")
    require(profile.get("schema") == "brainsnn.follower-profile.v1" and
            profile.get("reviewed") is True and profile.get("robot_id") == robot and
            profile.get("model_id") == mission.model, "Wrong follower profile")
    for field, expected in (("width_m", mission.body_width), ("depth_m", mission.body_depth)):
        require(abs(number(profile.get(field), field) - expected) < 1e-6, "Robot dimension mismatch")
    actual_radius = number(profile.get("footprint_radius_m"), "footprint radius", .01, 5)
    require(math.isclose(actual_radius, mission.radius-mission.margin, abs_tol=1e-6),
            "Physical footprint mismatch")
    require(number(profile.get("safety_margin_m"), "safety margin", .001, 2) <= mission.margin,
            "Insufficient planned safety margin")
    require(number(profile.get("max_speed_m_s"), "maximum speed", .01, 3) >= mission.speed,
            "Mission exceeds profile speed")
    expiry = number(doc.get("expires_unix"), "expiry", 0, 1e10)
    require(0 < expiry - now <= 3600, "Approval expired or exceeds one hour")
    zone = tuple(number(n, "zone") for n in array(doc.get("bounds_xy"), "zone", 4, 4))
    yaw_values = array(doc.get("goal_yaws_rad"), "goal headings", len(mission.indices), len(mission.indices))
    headings = tuple(number(v, "goal heading", -math.pi, math.pi) for v in yaw_values)
    review = Review(site, robot, map_hash, number(doc.get("top_left_x"), "origin x"),
                    number(doc.get("top_left_y"), "origin y"),
                    number(doc.get("yaw_rad"), "map yaw", -math.pi, math.pi),
                    number(doc.get("start_yaw_rad"), "start yaw", -math.pi, math.pi),
                    headings, zone, expiry, number(doc.get("tolerance_m"), "pose tolerance", .01, .25),
                    number(doc.get("max_xy_sd_m"), "XY uncertainty", .001, .10),
                    number(doc.get("max_yaw_sd_rad"), "yaw uncertainty", .001, .15))
    for pt in mission.route:
        review.in_zone(review.to_map(pt), mission.radius)
    return review
