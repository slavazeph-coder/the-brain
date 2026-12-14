"""Bounded native MuJoCo grip screening, independent of arm-path planning.

Only the compliant two-finger fixture in robotics.embodied is exercised here.
No hardware commands are issued. Policy state lives for exactly one trial.
"""
from __future__ import annotations

from hashlib import sha256
from math import isclose
from pathlib import Path

from robotics.embodied import contracts, controllers, physics
from robotics.embodied.contracts import compute_metrics, content_hash, normalize_config


POLICIES = ("feedback", "snn", "fixed", "adaptive")


class _Preload:
    """Compare fixed preload and causal adaptation at 50 Hz in this fixture."""

    PRELOAD_N = 4.8
    CEILING_N = 6.0

    def __init__(self, adaptive: bool):
        self.adaptive = adaptive
        self.grip = 0.
        self.shear = 0.
        self.reserve = 1.5
        self.engaged = self.loaded = False

    def update(self, *, normal_n, shear_n, slip_mps, time_s):
        # Seek contact gently. When touch is ablated, use a timed close.
        if normal_n is None:
            self.engaged = time_s >= .28
        elif normal_n > .01:
            self.engaged = True
        if not self.engaged:
            self.grip = .15
            return self.grip

        target = self.PRELOAD_N
        if self.adaptive:
            # Shear rises when the jaws begin carrying the load. After that
            # reduce command gradually, retaining a reserve for observed slip.
            self.shear = .65 * self.shear + .35 * shear_n
            if self.grip >= self.PRELOAD_N - .05 and self.shear > .14:
                self.loaded = True
            if slip_mps > .005:
                self.reserve = max(self.reserve, self.grip + min(.4, 10 * (slip_mps - .005)))
            target = min(self.CEILING_N, max(self.reserve, 4.5 * self.shear,
                                             0. if self.loaded else self.PRELOAD_N))
        # Rise at most 20 N/s, release at most 2.75 N/s.
        self.grip += controllers.clip(target - self.grip, -.055, .4)
        return self.grip


def _evaluate(kind: str, config: dict, ablation: str = "none") -> dict:
    task = normalize_config(config)
    dt = task["controlDtS"]
    if kind not in POLICIES or ablation not in contracts.ABLATIONS:
        raise ValueError("Unsupported controller or ablation")
    if dt != .02 or task["maxGripN"] != 8. or task["durationS"] != 4.:
        raise ValueError("This grip screen requires the original sampling, effort limit and duration")
    baseline = kind in ("feedback", "snn")
    policy = (controllers.create_controller(kind, {"maxGripN": task["maxGripN"]}, ablation)
              if baseline else _Preload(kind == "adaptive"))
    env = physics.MujocoEnvironment(task)
    try:
        obs = contracts.validate_observation(env.reset(task["seed"]))
        frames = [{"tS": 0., "observation": obs, "action": {"gripN": 0.},
                   "neural": {"spikes": [], "observedAtS": 0.}}]
        for i in range(round(task["durationS"] / dt)):
            if baseline:
                action = policy.step(obs, dt)
                grip, neural = action["gripN"], action["neural"]
            else:
                features = controllers.sensory_features(obs, ablation)
                touch = features["forceAvailable"]
                grip = policy.update(normal_n=features["normalN"] if touch else None,
                                     shear_n=sum(obs["shearForceN"]) / 2 if touch else 0.,
                                     slip_mps=features["slipMps"], time_s=obs["tS"])
                neural = {"spikes": [], "observedAtS": obs["tS"]}
            obs = contracts.validate_observation(env.step(grip, dt))
            if not isclose(obs["tS"], (i + 1) * dt, abs_tol=1e-7):
                raise RuntimeError("Grasp simulation clock drift")
            frames.append({"tS": obs["tS"], "observation": obs,
                           "action": {"gripN": grip}, "neural": neural})
        runtime = env.metadata()
        metrics = compute_metrics(frames, task, runtime, completed=True)
    finally:
        env.close()
    source = {Path(p).name: sha256(Path(p).read_bytes()).hexdigest()
              for p in (__file__, controllers.__file__, contracts.__file__, physics.__file__)}
    held, violations = metrics["heldAfterRelease"], metrics["forceLimitViolations"]
    return {
        "schema": "brainsnn-grasp-screen/v1", "origin": "simulated",
        "fixture": task["id"], "controller": kind, "ablation": ablation,
        "engine": runtime["engine"], "version": runtime["version"],
        "physical_robot": False, "duration_s": metrics["durationS"],
        "sample_dt_s": dt, "samples": metrics["frameCount"],
        "mass_kg": task["massKg"], "friction_before": task["frictionBefore"],
        "friction_after": task["frictionAfter"], "held": held,
        "dropped": metrics["dropped"], "force_limit_violations": violations,
        "force_limit_n": task["forceLimitN"], "min_height_m": task["minObjectHeightM"],
        "passed": held and violations == 0, "peak_force_n": metrics["peakNormalForceN"],
        "peak_command_n": metrics["peakGripN"], "slip_mm": 1000 * metrics["slipDistanceM"],
        "normal_impulse_ns": metrics["normalImpulseNs"], "spikes": metrics["neuralSpikeCount"],
        "source_sha256": content_hash(source), "model_sha256": runtime["modelSha256"],
        "task_sha256": content_hash(task), "trace_sha256": content_hash(frames),
    }


def simulate_grasp(controller: str, mass_kg: float, friction: float) -> dict:
    """Screen static friction on a 36 × 36 × 50 mm virtual block, seed 7.

    Valid inputs are 0.03–0.30 kg and 0.05–1.5 friction. Native runtime
    errors propagate so an unavailable simulation can never look like a pass.
    """
    if controller not in POLICIES:
        raise ValueError("Use feedback, snn, fixed or adaptive")
    # Bound even very large integers before converting to binary floating point.
    for name, value, low, high in (("mass_kg", mass_kg, .03, .3), ("friction", friction, .05, 1.5)):
        if type(value) not in (int, float) or not low <= value <= high:
            raise ValueError(f"{name} must be finite in [{low}, {high}]")
    return _evaluate(controller, {"massKg": mass_kg, "frictionBefore": friction,
                                  "frictionAfter": friction})
