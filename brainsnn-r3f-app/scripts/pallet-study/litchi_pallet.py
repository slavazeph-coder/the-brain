"""Run Grace's fork/load sensitivity offline or on the dedicated RTX 4090."""
import argparse
import json
import math
import tempfile
from pathlib import Path

LIVE_DEVICE = "cuda:0"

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


def _gpu_name(wp):
    if not wp.is_cuda_available():
        raise RuntimeError("LitchiSim requires CUDA for live runs")
    gpu = wp.get_device(LIVE_DEVICE)
    if not gpu.is_cuda or gpu.ordinal != 0 or gpu.name != "NVIDIA GeForce RTX 4090":
        raise RuntimeError("LitchiSim requires an RTX 4090 on cuda:0")
    return gpu.name


def probe_live():
    """Check runtime availability. A successful probe is not a completed trial."""
    import litchisim
    import newton
    import scipy.spatial  # convex hull dependency
    import trimesh
    import warp as wp
    from litchisim.engine.backend.newton_rigid import NewtonRigidSolver

    if (litchisim.__version__, newton.__version__, wp.__version__) != ("0.2.0", "1.9.0", "1.20.1"):
        raise RuntimeError("Use the pinned LitchiSim, Newton and Warp versions")
    return _gpu_name(wp)


def run_live(data):
    """Accept only the numeric browser contract. Never dispatch to CPU on failure."""
    params = validate(data)
    if data.keys() != {"schema", "parameters"}:
        raise ValueError("Unexpected fork test fields")
    probe_live()
    with tempfile.TemporaryDirectory(prefix="grace-contact-") as tmp:
        return trial(params, Path(tmp), LIVE_DEVICE)


def _check_placement(sim, target):
    # Newton finalizes the model inside its constructor and swaps states on step.
    if any(device != target for device in (
        sim.model.device, sim.state_0.body_q.device, sim.state_1.body_q.device
    )):
        raise RuntimeError("LitchiSim solver buffers are on the wrong device")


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
    target = wp.get_device(device)
    with wp.ScopedDevice(target):
        sim = NewtonRigidSolver(bodies, dt=dt, substeps=3, solver_kind="newton_xpbd",
                                contact=RigidContactConfig(is_hydroelastic=False, gap=.001,
                                                           mu=p["forkFriction"]),
                                use_capture=False, rigid_contact_max=128, broad_phase="explicit")
        _check_placement(sim, target)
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
        if target.is_cuda:
            wp.synchronize_device(target)
    return dict(schema="grace.fork-result.v1", parameters=p, solver="LitchiSim/Newton XPBD",
                device=str(target), samples=samples)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--device", choices=["cpu", "cuda:0"], default="cpu")
    parser.add_argument("--require-4090", action="store_true",
                        help="Require the live RTX 4090 runtime and the strict input schema")
    opt = parser.parse_args()
    if opt.require_4090 and opt.device != LIVE_DEVICE:
        parser.error("--require-4090 needs --device cuda:0")
    if opt.input.stat().st_size > 4096:
        parser.error("Input larger than 4 KB")
    data = json.loads(opt.input.read_text(encoding="utf-8"))
    if opt.require_4090:
        report = run_live(data)
    else:
        params = validate(data)
        with tempfile.TemporaryDirectory() as tmp:
            report = trial(params, Path(tmp), opt.device)
    with opt.output.open("x", encoding="utf-8") as f:
        json.dump(report, f, allow_nan=False)
