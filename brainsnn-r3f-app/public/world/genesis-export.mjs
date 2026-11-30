/**
 * "Test it in Genesis World": the reviewed room, the robot and its planned route as one Python file that runs in
 * Genesis World, an open-source robot physics simulator (github.com/Genesis-Embodied-AI/genesis-world, Apache 2.0).
 *
 * BrainSNN's planner is geometric: a circle the size of the robot's corners, in-place turns and no dynamics (see the
 * limitations in core.mjs). The exported file adds what the planner leaves out: the robot has mass and holds its
 * speed like a wheeled base, every wall and object is solid, and the file reports whether the robot finished, how far
 * it strayed from the route and what it touched. It runs on the customer's machine (GPU or CPU). Nothing runs on
 * BrainSNN's servers, and the Workspace page loads nothing extra for it.
 *
 * The same gate as every other export applies: a generated or unreviewed map is refused (planningGate).
 */
import { normalizeWorld, planningGate, planWorld } from './core.mjs';

export const GENESIS_SCHEMA = 'brainsnn.genesis-scene.v1';
export const GENESIS_REPORT_SCHEMA = 'brainsnn.genesis-run.v1';

const mm = v => Math.round(v * 1000) / 1000;

/** The map, robot and route the Python file embeds, in BrainSNN's own coordinates (metres, y up, floor in x and z). */
export function genesisMap(worldInput, robotInput, result = null, { now = new Date() } = {}) {
  const world = normalizeWorld(worldInput), gate = planningGate(world);
  if (gate) throw new Error(gate);
  const planned = result?.route?.length > 1 ? result : planWorld(world, robotInput);
  const robot = planned.robot || robotInput;
  return {
    schema: GENESIS_SCHEMA, exportedAt: now.toISOString(), source: 'BrainSNN Workspace',
    name: world.name, provenance: world.provenance, scaleReviewed: world.scaleReviewed, mapReviewed: world.mapReviewed,
    width: world.width, depth: world.depth, floor: world.floor || [[0, 0], [world.width, 0], [world.width, world.depth], [0, world.depth]],
    start: { x: mm(world.start.x), z: mm(world.start.z) },
    objects: world.objects.map(o => ({ id: o.id, name: o.name, kind: o.kind, x: mm(o.x), z: mm(o.z), w: mm(o.w), d: mm(o.d), h: mm(o.h) })),
    robot: { name: String(robotInput?.name || robot.name || 'Robot').slice(0, 80), width: robot.width, depth: robot.depth, speed: robot.speed, margin: robot.margin ?? 0.1 },
    route: planned.route.map(p => ({ x: mm(p.x), z: mm(p.z) })),
    plan: { algorithm: planned.algorithm, distance: mm(planned.distance), seconds: Math.round(planned.travelSeconds * 10) / 10, goal: planned.goal ? { x: mm(planned.goal.x), z: mm(planned.goal.z) } : null },
  };
}

export function genesisFileName(worldInput) {
  const slug = String(worldInput?.name || 'room').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'room';
  return `brainsnn-${slug}-genesis.py`;
}

/** Text that is safe inside a Python docstring and a single line. */
const docText = value => String(value).replace(/[\\"\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').slice(0, 120);

/** The runnable Python file. The JSON sits in a raw string; quotes are escaped as ' so no name can end it. */
export function genesisScript(worldInput, robotInput, result = null, options = {}) {
  const map = genesisMap(worldInput, robotInput, result, options);
  const json = JSON.stringify(map).replace(/'/g, '\\u0027');
  const header = `"""BrainSNN room for Genesis World: ${docText(map.name)}

Made by the BrainSNN Workspace on ${map.exportedAt.slice(0, 10)} from ${/^[aeiou]/.test(map.provenance) ? 'an' : 'a'} ${map.provenance}, reviewed map,
${map.width} m x ${map.depth} m with ${map.objects.length} objects. Robot: ${docText(map.robot.name)}, ${map.robot.width} x ${map.robot.depth} m at ${map.robot.speed} m/s.
Route: ${map.plan.distance.toFixed(1)} m, planned by BrainSNN (${docText(map.plan.algorithm)}).`;
  const body = PY_BODY.replaceAll('THIS_FILE.py', genesisFileName(worldInput)).replace('__MAP_JSON__', () => json);
  return `#!/usr/bin/env python3\n${header}\n${body}`;
}

// The Python side. Kept as plain text: no template placeholders other than __MAP_JSON__.
const PY_BODY = String.raw`
What this does: it rebuilds the room in Genesis World, an open-source robot physics simulator, and drives the robot
along BrainSNN's route with real contacts. Then it prints a report: did the robot finish, how far did it stray from
the route, and what did it touch.

Run it:
    pip install torch            # first; with no NVIDIA GPU, the CPU build is far smaller:
                                 #   pip install torch --index-url https://download.pytorch.org/whl/cpu
    pip install genesis-world    # Genesis World 1.5 or later, Python 3.12 to 3.14
    python THIS_FILE.py                     # uses the GPU if there is one, otherwise the CPU
    python THIS_FILE.py --video run.mp4     # also films it; on a headless Linux server set PYOPENGL_PLATFORM=egl
    python THIS_FILE.py --viewer            # watch it in the Genesis window
    python THIS_FILE.py --strict            # exit code 3 if the robot touched anything or did not finish
    python THIS_FILE.py --help

What it is not:
- The room is BrainSNN's planning map: boxes with the measured footprint and height, not the captured surfaces.
- The robot is a cylinder as wide as the robot's corners (the footprint BrainSNN plans with). It holds its speed the
  way driven wheels do and follows the route with a simple look-ahead. It is not your robot's model or controller:
  to test yours, replace build_robot() and drive_step() below.
- Unknown areas are solid, as in the planner. No-go zones are not solid; the report says if the robot entered one.
- Physics settings are Genesis defaults with a low-friction base. Nothing here certifies safety.
"""
import argparse
import json
import math
import sys
import time

MAP = json.loads(r'''__MAP_JSON__''')

DT = 0.02  # seconds per physics step
W, D = MAP['width'], MAP['depth']
ROBOT = MAP['robot']
RADIUS = math.hypot(ROBOT['width'], ROBOT['depth']) / 2  # the planner's footprint: a circle through the corners
HEIGHT = 0.3
WALL_THICKNESS, WALL_HEIGHT = 0.1, 1.0
COLOURS = [(0.66, 0.33, 0.97), (0.2, 0.74, 0.6), (0.85, 0.65, 0.33), (0.58, 0.49, 1.0), (0.41, 0.92, 1.0), (0.95, 0.55, 0.65)]


def to_genesis(x, z, up=0.0):
    """BrainSNN maps are y-up with the floor in x and z; Genesis is z-up. A quarter turn about x and a shift by the
    depth keeps the room's handedness (it is not mirrored) and puts the floor at x >= 0, y >= 0."""
    return (float(x), float(D - z), float(up))


def from_genesis(gx, gy):
    return float(gx), float(D - gy)


def parse_args(argv=None):
    p = argparse.ArgumentParser(description='Drive a robot through the BrainSNN room "%s" in Genesis World.' % MAP['name'])
    p.add_argument('--cpu', action='store_true', help='use the CPU even when a GPU is available')
    p.add_argument('--viewer', action='store_true', help='open the Genesis viewer window')
    p.add_argument('--video', metavar='FILE.mp4', help='film the run from above, as a time-lapse of about a minute')
    p.add_argument('--speed', type=float, default=ROBOT['speed'], help='robot speed in m/s (default %(default)s, from BrainSNN)')
    p.add_argument('--max-seconds', type=float, default=None, help='stop after this much simulated time')
    p.add_argument('--report', metavar='FILE.json', help='also write the report as JSON')
    p.add_argument('--strict', action='store_true', help='exit with code 3 if the robot touched anything or did not finish')
    return p.parse_args(argv)


def outline():
    return [tuple(p) for p in MAP['floor']]


def walls():
    """One solid wall per floor edge, just outside the floor, so the floor area stays exactly the map's."""
    pts = outline()
    area = sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(pts, pts[1:] + pts[:1])) / 2
    out = []
    for a, b in zip(pts, pts[1:] + pts[:1]):
        dx, dz = b[0] - a[0], b[1] - a[1]
        length = math.hypot(dx, dz)
        if length < 0.05:
            continue
        nx, nz = (dz / length, -dx / length) if area > 0 else (-dz / length, dx / length)  # outward normal
        cx, cz = (a[0] + b[0]) / 2 + nx * WALL_THICKNESS / 2, (a[1] + b[1]) / 2 + nz * WALL_THICKNESS / 2
        yaw = math.degrees(math.atan2(-dz, dx))  # the edge direction in Genesis coordinates
        out.append((cx, cz, length + 2 * WALL_THICKNESS, yaw))
    return out


def build_scene(gs, args):
    tx, tz, dist = W / 2, D / 2, 1.15 * math.hypot(W, D)
    pitch, yaw = 0.78, -0.55  # the same angle as the BrainSNN 3D room
    eye = (tx + math.cos(pitch) * math.sin(-yaw) * dist, math.sin(pitch) * dist, tz + math.cos(pitch) * math.cos(-yaw) * dist)
    cam_pos, cam_lookat = to_genesis(eye[0], eye[2], eye[1]), to_genesis(tx, tz, 0.0)
    scene = gs.Scene(
        sim_options=gs.options.SimOptions(dt=DT),
        viewer_options=gs.options.ViewerOptions(camera_pos=cam_pos, camera_lookat=cam_lookat, camera_fov=40),
        show_viewer=args.viewer,
    )
    scene.add_entity(gs.morphs.Plane())
    solids = {}
    for i, o in enumerate(MAP['objects']):
        if o['kind'] == 'no-go':
            continue
        h = max(o['h'], 0.05) if o['kind'] == 'obstacle' else max(o['h'], 1.0)  # unknown space stays blocked
        colour = (0.45, 0.47, 0.52) if o['kind'] == 'unknown' else COLOURS[i % len(COLOURS)]
        entity = scene.add_entity(
            gs.morphs.Box(pos=to_genesis(o['x'] + o['w'] / 2, o['z'] + o['d'] / 2, h / 2), size=(o['w'], o['d'], h), fixed=True),
            surface=gs.surfaces.Default(color=colour),
        )
        solids[entity.base_link_idx] = o['name']
    for cx, cz, length, yaw_deg in walls():
        entity = scene.add_entity(
            gs.morphs.Box(pos=to_genesis(cx, cz, WALL_HEIGHT / 2), size=(length, WALL_THICKNESS, WALL_HEIGHT), euler=(0.0, 0.0, yaw_deg), fixed=True),
            surface=gs.surfaces.Default(color=(0.23, 0.29, 0.38)),
        )
        solids[entity.base_link_idx] = 'Wall'
    if args.video or args.viewer:
        add_route_line(gs, scene)
    robot = build_robot(gs, scene)
    # The default far plane (20 m) would cut a large room off; this one reaches past the far corner.
    camera = scene.add_camera(res=(1280, 720), pos=cam_pos, lookat=cam_lookat, fov=40, near=0.1, far=dist * 3, GUI=False) if args.video else None
    scene.build()
    return scene, robot, camera, solids


def corners(points):
    """The route without points that sit on a straight line between their neighbours: fewer lines to draw."""
    out = [points[0]]
    for prev, here, nxt in zip(points, points[1:], points[2:]):
        if abs((here[0] - prev[0]) * (nxt[1] - here[1]) - (here[1] - prev[1]) * (nxt[0] - here[0])) > 1e-9:
            out.append(here)
    out.append(points[-1])
    return out


def add_route_line(gs, scene):
    """The planned route as a thin flat ribbon on the floor, for the viewer and the video. It is one mesh with no
    collision, so it takes no part in the physics, and objects hide it as they should."""
    import os
    import tempfile
    import numpy as np
    import trimesh
    pts = corners([(p['x'], p['z']) for p in MAP['route']])
    half, verts, faces = 0.03, [], []
    for a, b in zip(pts, pts[1:]):
        dx, dz = b[0] - a[0], b[1] - a[1]
        length = math.hypot(dx, dz)
        if length < 1e-9:
            continue
        ux, uz = dx / length * half, dz / length * half
        quad = [(a[0] - ux - uz, a[1] - uz + ux), (b[0] + ux - uz, b[1] + uz + ux), (b[0] + ux + uz, b[1] + uz - ux), (a[0] - ux + uz, a[1] - uz - ux)]
        base = len(verts)
        verts += [to_genesis(x, z, 0.004) for x, z in quad]
        faces += [(base, base + 1, base + 2), (base, base + 2, base + 3), (base, base + 2, base + 1), (base, base + 3, base + 2)]  # both sides
    if not faces:
        return
    path = os.path.join(tempfile.mkdtemp(prefix='brainsnn-route-'), 'route.obj')
    trimesh.Trimesh(vertices=np.array(verts), faces=np.array(faces), process=False).export(path)
    scene.add_entity(gs.morphs.Mesh(file=path, fixed=True, collision=False), surface=gs.surfaces.Default(color=(0.41, 0.92, 1.0)))


def build_robot(gs, scene):
    start = MAP['route'][0]
    return scene.add_entity(
        gs.morphs.Cylinder(radius=RADIUS, height=HEIGHT, pos=to_genesis(start['x'], start['z'], HEIGHT / 2 + 0.002)),
        material=gs.materials.Rigid(friction=0.05),
        surface=gs.surfaces.Default(color=(0.41, 0.92, 1.0)),
    )


class Follower:
    """Look-ahead route following with speed feedback: the base holds the commanded speed, as driven wheels do, up to
    twice that when something resists it."""

    def __init__(self, route, speed):
        self.pts = [(p['x'], p['z']) for p in route]
        self.speed = speed
        self.look = max(0.15, min(0.5, RADIUS * 0.6))
        self.j = 1
        self.cmd = (0.0, 0.0)
        self.along = [0.0]  # distance along the route at each point
        for a, b in zip(self.pts, self.pts[1:]):
            self.along.append(self.along[-1] + math.hypot(b[0] - a[0], b[1] - a[1]))
        self.reached = 0.0  # the furthest distance along the route the robot has been beside

    def done(self, x, z):
        end = self.pts[-1]
        return self.j >= len(self.pts) - 1 and math.hypot(end[0] - x, end[1] - z) < max(0.05, RADIUS * 0.25)

    def deviation(self, x, z):
        """Distance from the nearest nearby stretch of route; also records how far along the route that is."""
        best, at = math.inf, self.reached
        for k in range(max(1, self.j - 3), min(len(self.pts), self.j + 1)):
            (ax, az), (bx, bz) = self.pts[k - 1], self.pts[k]
            dx, dz = bx - ax, bz - az
            t = 0.0 if dx == dz == 0 else max(0.0, min(1.0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)))
            d = math.hypot(ax + t * dx - x, az + t * dz - z)
            if d < best:
                best, at = d, self.along[k - 1] + t * (self.along[k] - self.along[k - 1])
        self.reached = max(self.reached, at)
        return best

    def progress(self):
        return self.reached / self.along[-1] if self.along[-1] > 0 else 1.0

    def step(self, x, z, vx, vz):
        while self.j < len(self.pts) - 1 and math.hypot(self.pts[self.j][0] - x, self.pts[self.j][1] - z) < self.look:
            self.j += 1
        tx, tz = self.pts[self.j]
        dx, dz = tx - x, tz - z
        dist = math.hypot(dx, dz)
        remaining = dist if self.j == len(self.pts) - 1 else math.inf
        v = min(self.speed, remaining * 2.0)
        want = (dx / dist * v, dz / dist * v) if dist > 1e-6 else (0.0, 0.0)
        limit = 2 * self.speed + 0.01
        cmd = (self.cmd[0] + want[0] - vx, self.cmd[1] + want[1] - vz)
        norm = math.hypot(*cmd)
        self.cmd = (cmd[0] * limit / norm, cmd[1] * limit / norm) if norm > limit else cmd
        # Feedback only adds to what the route asks for: start each corner from the new direction.
        if want[0] * self.cmd[0] + want[1] * self.cmd[1] < 0:
            self.cmd = want
        return self.cmd


def drive_step(robot, follower):
    """One control step. Returns the robot's position in BrainSNN coordinates."""
    pos = robot.get_pos()
    vel = robot.get_dofs_velocity()
    x, z = from_genesis(pos[0], pos[1])
    vx, vz = float(vel[0]), -float(vel[1])
    cx, cz = follower.step(x, z, vx, vz)
    robot.set_dofs_velocity([cx, -cz], dofs_idx_local=[0, 1])
    return x, z


def inside(o, x, z):
    return o['x'] <= x <= o['x'] + o['w'] and o['z'] <= z <= o['z'] + o['d']


def open_video(path, width, height, fps):
    import av
    container = av.open(path, 'w')
    for codec in ('libx264', 'h264', 'mpeg4'):
        try:
            stream = container.add_stream(codec, rate=fps)
            break
        except Exception:
            continue
    else:
        raise RuntimeError('No video encoder available in PyAV.')
    stream.width, stream.height, stream.pix_fmt = width, height, 'yuv420p'
    return container, stream


def run(args):
    import genesis as gs
    import numpy as np

    gs.init(backend=gs.cpu if args.cpu else gs.gpu, logging_level='warning')  # gs.gpu falls back to the CPU by itself
    started = time.time()
    scene, robot, camera, solids = build_scene(gs, args)
    follower = Follower(MAP['route'], args.speed)
    route_length = sum(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(follower.pts, follower.pts[1:]))
    limit = args.max_seconds if args.max_seconds else route_length / max(args.speed, 1e-3) * 2 + 30
    expected_steps = max(1, int(route_length / max(args.speed, 1e-3) / DT))
    video = None
    if camera is not None:
        fps = 30
        every = max(1, round(expected_steps / (fps * 60)))
        video = open_video(args.video, 1280, 720, fps)
    touched, no_go = {}, {}
    no_go_zones = [o for o in MAP['objects'] if o['kind'] == 'no-go']
    deviations, steps, finished, tipped = [], 0, False, False
    robot_link = robot.base_link_idx
    while steps * DT < limit:
        x, z = drive_step(robot, follower)
        scene.step()
        steps += 1
        t = steps * DT
        deviations.append(follower.deviation(x, z))
        if steps % 5 == 0:
            contacts = robot.get_contacts()
            if contacts is not None and len(contacts['link_a']):
                for a, b in zip(contacts['link_a'].tolist(), contacts['link_b'].tolist()):
                    other = b if a == robot_link else a
                    name = solids.get(other)
                    if name:
                        entry = touched.setdefault(name, {'first_seconds': round(t, 2), 'checks': 0})
                        entry['checks'] += 1
            for o in no_go_zones:
                if inside(o, x, z):
                    no_go.setdefault(o['name'], round(t, 2))
            quat = robot.get_quat()
            if abs(float(quat[1])) > 0.38 or abs(float(quat[2])) > 0.38:  # more than about 45 degrees off upright
                tipped = True
                break
        if video is not None and steps % every == 0:
            frame = camera.render(rgb=True)[0]
            container, stream = video
            for packet in stream.encode(gs_frame(np.asarray(frame))):
                container.mux(packet)
        if follower.done(x, z):
            finished = True
            break
    if video is not None:
        container, stream = video
        for packet in stream.encode():
            container.mux(packet)
        container.close()
    sim_seconds = round(steps * DT, 2)
    report = {
        'schema': 'brainsnn.genesis-run.v1',
        'map': MAP['name'], 'exportedAt': MAP['exportedAt'], 'robot': ROBOT['name'], 'footprintRadius': round(RADIUS, 3),
        'speed': args.speed, 'routeLength': round(route_length, 2), 'plannedSeconds': round(route_length / max(args.speed, 1e-3), 1),
        'finished': finished, 'tipped': tipped, 'simulatedSeconds': sim_seconds,
        'routeProgress': round(1.0 if finished else follower.progress(), 4),
        'maxDeviation': round(max(deviations) if deviations else 0.0, 3),
        'meanDeviation': round(sum(deviations) / len(deviations), 3) if deviations else 0.0,
        'touched': [{'name': k, **v} for k, v in sorted(touched.items(), key=lambda kv: kv[1]['first_seconds'])],
        'noGoEntered': [{'name': k, 'first_seconds': v} for k, v in no_go.items()],
        'engine': {'name': 'Genesis World', 'version': getattr(gs, '__version__', 'unknown'), 'backend': getattr(gs.backend, 'name', str(gs.backend))},
        'wallSeconds': round(time.time() - started, 1),
        'video': args.video or None,
        'limits': 'Planning-map boxes, a cylinder robot with a look-ahead follower and Genesis default physics. Not a safety test.',
    }
    return report


def gs_frame(rgb):
    import av
    import numpy as np
    return av.VideoFrame.from_ndarray(np.ascontiguousarray(rgb[..., :3]).astype(np.uint8), format='rgb24')


def print_report(r):
    print()
    print('BrainSNN room in Genesis World: %s' % r['map'])
    print('Robot: %s as a %.2f m-radius cylinder at %.2f m/s' % (r['robot'], r['footprintRadius'], r['speed']))
    if r['finished']:
        print('Result: finished the %.1f m route in %.1f s of simulated time (planned %.1f s).' % (r['routeLength'], r['simulatedSeconds'], r['plannedSeconds']))
    else:
        why = 'tipped over' if r['tipped'] else 'ran out of time'
        print('Result: did not finish; it %s after %.1f s, %.0f%% of the way along the route.' % (why, r['simulatedSeconds'], r['routeProgress'] * 100))
    print('Strayed from the route: at most %.3f m, %.3f m on average.' % (r['maxDeviation'], r['meanDeviation']))
    if r['touched']:
        for t in r['touched']:
            print('Touched: %s (first at %.1f s)' % (t['name'], t['first_seconds']))
    else:
        print('Touched: nothing.')
    if r['noGoEntered']:
        for n in r['noGoEntered']:
            print('Entered no-go zone: %s (first at %.1f s)' % (n['name'], n['first_seconds']))
    print('Ran on: %s %s (%s), in %.0f s.' % (r['engine']['name'], r['engine']['version'], r['engine']['backend'], r['wallSeconds']))
    if r['video']:
        print('Video: %s' % r['video'])


def main(argv=None):
    args = parse_args(argv)
    report = run(args)
    print_report(report)
    if args.report:
        with open(args.report, 'w', encoding='utf-8') as f:
            json.dump(report, f, indent=2)
    if args.strict and (report['touched'] or not report['finished']):
        return 3
    return 0


if __name__ == '__main__':
    sys.exit(main())
`;
