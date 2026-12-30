"""Run the exported fork/load sensitivity offline with LitchiSim 0.2.0."""
import argparse
import json
import math
import tempfile
from pathlib import Path

BOUNDS = dict(loadKg=(1, 10000), speedMps=(.1, 2.5), depthM=(.05, 3),
              loadCenterM=(.05, 3), cgHeightM=(.05, 8), offsetMm=(-500, 500),
              yawDeg=(-45, 45), forkFriction=(.01, 1.5), lengthM=(.1, 5), widthM=(.1, 5))


def validate(data):
    if not isinstance(data, dict) or data.get("schema") != "grace.fork-test.v1":
        raise ValueError("Choose a Grace fork test")
    args = data.get("parameters")
    if not isinstance(args, dict) or args.keys() != BOUNDS.keys():
        raise ValueError("Incomplete test")
    for key, (lo, hi) in BOUNDS.items():
        if type(args[key]) not in (float, int) or not lo <= args[key] <= hi:
            raise ValueError("Check " + key)
    return args


def trial(p, directory, device):
    import numpy as np
    import trimesh
    import warp as wp
    from litchisim.engine.backend.newton_rigid import (
        NewtonRigidSolver, RigidBodySpec, RigidContactConfig,
    )

    def box(name, pos, dims, fixed, angle=0):
        mesh = directory / (name + ".obj")
        trimesh.creation.box(extents=dims).export(mesh)
        return RigidBodySpec(name=name, mesh_path=mesh, init_pos=pos,
                             init_quat_xyzw=(0., 0., math.sin(angle/2), math.cos(angle/2)),
                             kinematic=fixed, collision_geometry_kinds=("convex_hull",),
                             mass_kg=None if fixed else p["loadKg"],
                             friction=(p["forkFriction"], 0., 0.))

    # Truck-fixed frame, z up. Two 100 mm tines, outside support width 700 mm.
    # Represent the loaded pallet by a single uniform block at the chosen COM.
    yaw = math.radians(p["yawDeg"])
    centre = p["loadCenterM"]
    initial = (centre*math.cos(yaw), p["offsetMm"]/1000+centre*math.sin(yaw),
               p["cgHeightM"]+.002)
    depth = p["depthM"]
    bodies = [
        box("left", (depth/2, .30, -.03), (depth, .10, .06), True),
        box("right", (depth/2, -.30, -.03), (depth, .10, .06), True),
        box("load", initial, (p["lengthM"], p["widthM"], 2*p["cgHeightM"]), False, yaw),
    ]
    dt = 1/120
    with wp.ScopedDevice(device):
        sim = NewtonRigidSolver(bodies, dt=dt, substeps=3, solver_kind="newton_xpbd",
                                contact=RigidContactConfig(is_hydroelastic=False, gap=.001,
                                                           mu=p["forkFriction"]),
                                use_capture=False, rigid_contact_max=128, broad_phase="explicit")
        # Settle, apply a bounded inertial pulse for a 1.5 m/s² linear stop,
        # then observe for another half second. No vehicle controller.
        speed = p["speedMps"]
        samples = []
        for i in range(90 + math.ceil(speed / 1.5 / dt)):
            accel = min(1.5, max(0., speed/dt - 1.5*(i-30))) if i >= 30 else 0.
            sim.set_body_force(2, (p["loadKg"]*accel, 0., 0.))
            sim.step()
            pos, quat = sim.body_pose(2)
            if not np.isfinite(pos).all() or not np.isfinite(quat).all():
                raise RuntimeError("Non-finite solver state")
            tilt = math.degrees(math.acos(float(np.clip(1-2*(quat[0]**2+quat[1]**2), -1, 1))))
            samples.append([round((i+1)*dt, 5), *[round(float(x), 6) for x in pos-initial],
                            round(tilt, 4)])
            if samples[-1][3] < -.25:
                break
    return dict(schema="grace.fork-result.v1", parameters=p, solver="LitchiSim/Newton XPBD",
                device=device, samples=samples)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--device", choices=["cpu", "cuda:0"], default="cpu")
    opt = parser.parse_args()
    if opt.input.stat().st_size > 4096:
        parser.error("Input larger than 4 KB")
    params = validate(json.loads(opt.input.read_text(encoding="utf-8")))
    with tempfile.TemporaryDirectory() as tmp:
        report = trial(params, Path(tmp), opt.device)
    with opt.output.open("x", encoding="utf-8") as f:
        json.dump(report, f, allow_nan=False)
