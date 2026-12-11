"""Finite native experiment runner; failures and every control interval are retained."""
from __future__ import annotations

import argparse
import copy
import json
from pathlib import Path

from .contracts import (
    ABLATIONS, CONTROLLERS, EPISODE_SCHEMA, STUDY_SCHEMA, FRAME_ID, MAX_EPISODES,
    normalize_config, validate_observation, initial_neural, compute_metrics,
    compare_episodes, validate_episode, validate_study, canonical_bytes,
)
from .controllers import create_controller, controller_metadata


def run_episode(backend="mujoco", controller="snn", config=None, *, ablation="none",
                site_binding=None, cortical_settings=None, recording_dir=None,
                environment_factory=None):
    task = normalize_config(config)
    if backend not in ("mujoco", "sorosimpp") or controller not in CONTROLLERS or ablation not in ABLATIONS:
        raise ValueError("Unsupported engine, controller, or ablation")
    if site_binding is not None:
        from .site_frames import validate_binding
        site_binding = validate_binding(site_binding)
    if controller == "cl-sdk" and (cortical_settings is None or recording_dir is None):
        raise ValueError("cl-sdk needs an explicit CL configuration and recording directory")
    result = {"schema": EPISODE_SCHEMA, "origin": "simulated", "task": task,
              "runtime": {"engine": backend, "version": "unavailable", "frameId": FRAME_ID,
                          "units": "metres", "physicsExecuted": False, "policyExecuted": False},
              "controller": controller_metadata(controller, ablation), "frames": [],
              "status": "failed", "failure": None, "metrics": {}, "evidence": {}}
    if site_binding is not None:
        result["siteBinding"] = copy.deepcopy(site_binding)
    def bind_frame(frame):
        if site_binding is not None:
            from .site_frames import bind_points
            frame["spatial"] = bind_points(frame["observation"]["taxelPositionsM"],
                observation_frame=result["runtime"]["frameId"],
                observation_timestamp_ns=round(frame["tS"] * 1e9),
                observation_clock_id="embodied-sim-" + str(task["seed"]), site_binding=site_binding)
        return frame
    environment = policy = None
    stage = "setup"
    try:
        if environment_factory is None:
            from .physics import create_environment
            environment_factory = create_environment
        environment = environment_factory(backend, task)
        observation = copy.deepcopy(validate_observation(environment.reset(task["seed"])))
        result["runtime"] = {**environment.metadata(), "physicsExecuted": False, "policyExecuted": False}
        if result["runtime"]["engine"] != backend or result["runtime"].get("taskId", task["id"]) != task["id"]:
            raise RuntimeError("Backend returned a different engine or task")
        if abs(observation["tS"]) > 1e-9:
            raise RuntimeError("Environment reset did not reset its clock")
        if controller == "cl-sdk":
            from .cortical import CorticalController
            policy = CorticalController(task, cortical_settings, recording_dir, mode="sdk", ablation=ablation)
            policy.__enter__()
        else:
            policy = create_controller(controller, task, ablation)
        result["controller"] = policy.metadata()
        result["frames"].append(bind_frame({"seq": 0, "tS": 0., "observation": observation,
                                 "neural": initial_neural(controller), "action": {"gripN": 0.}}))
        dt = task["controlDtS"]
        for index in range(round(task["durationS"] / dt)):
            stage = "controller"
            # Policy receives a detached observation, never the engine/config.
            action = policy.step(copy.deepcopy(observation), dt)
            result["runtime"]["policyExecuted"] = True
            stage = "physics"
            observation = copy.deepcopy(validate_observation(environment.step(action["gripN"], dt)))
            result["runtime"]["physicsExecuted"] = True
            if abs(observation["tS"] - (index + 1) * dt) > 1e-7:
                raise RuntimeError("Native physics time diverged from the control clock")
            frame = {"seq": index + 1, "tS": observation["tS"], "observation": observation,
                     "neural": action["neural"], "action": {"gripN": action["gripN"]}}
            result["frames"].append(bind_frame(frame))
        result["status"] = "completed"
    except Exception as error:
        result["failure"] = {"stage": stage, "type": type(error).__name__,
                             "message": str(error).replace("\x00", "")[:500] or "Execution failed"}
    finally:
        for resource in (policy, environment):
            if resource is not None and hasattr(resource, "close"):
                try:
                    resource.close()
                except Exception as error:
                    result["status"] = "failed"
                    result["failure"] = {"stage": "close", "type": type(error).__name__,
                                         "message": str(error).replace("\x00", "")[:500] or "Resource close failed"}
    result["evidence"] = {"physics": "native-simulation" if result["runtime"]["physicsExecuted"] else "not-executed",
                          "biological": False, "physicalRobot": False,
                          "controllerLearning": "sdk-control-only" if controller == "cl-sdk" else "fixed-rule-adaptation"}
    result["metrics"] = compute_metrics(result["frames"], task, result["runtime"], completed=result["status"] == "completed")
    return validate_episode(result)


def run_study(backend="mujoco", cases=None, *, ablations=("none",), site_binding=None,
              environment_factory=None):
    # Three declared conditions. The first can be used for development; the
    # remaining two are tagged held-out. No fitting or result selection happens
    # in this runner. All requested episodes, including failures, are retained.
    if cases is None:
        cases = [{"seed": 7},
                 {"seed": 31, "massKg": .12, "frictionBefore": .7, "frictionAfter": .25, "visionEnabled": False, "split": "held-out"},
                 {"seed": 47, "massKg": .06, "frictionBefore": .55, "frictionAfter": .18, "split": "held-out"}]
    if not isinstance(cases, list) or not cases or not ablations or len(cases) * len(ablations) * 2 > MAX_EPISODES:
        raise ValueError("Study needs a bounded nonempty set of trials")
    normalized = [normalize_config(case) for case in cases]
    if len({canonical_bytes(c) for c in normalized}) != len(normalized) or len(set(ablations)) != len(ablations):
        raise ValueError("Duplicate study cases or ablations")
    if any(a not in ABLATIONS for a in ablations):
        raise ValueError("Unknown study ablation")
    episodes = []
    for task in normalized:
        for ablation in ablations:
            for kind in ("feedback", "snn"):
                episodes.append(run_episode(backend, kind, task, ablation=ablation,
                    site_binding=site_binding, environment_factory=environment_factory))
    result = {"schema": STUDY_SCHEMA, "origin": "simulated",
              "protocol": {"id": "matched-compliant-grasp/v1", "controllersFrozen": True,
                           "selection": "All requested conditions retained; no fitting in runner",
                           "taskCount": len(normalized), "ablations": list(ablations)},
              "episodes": episodes, "pairs": compare_episodes(episodes)}
    return validate_study(result)


def _read_json(path):
    path = Path(path)
    if path.stat().st_size > 2_000_000:
        raise ValueError("Configuration file is too large")
    def bad_constant(value):
        raise ValueError("Nonfinite JSON constant " + value)
    return json.loads(path.read_text(), parse_constant=bad_constant)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--backend", choices=("mujoco", "sorosimpp"), default="mujoco")
    parser.add_argument("--controller", choices=CONTROLLERS, default="snn")
    parser.add_argument("--config", type=Path, help="Task JSON for one episode; list of task JSON objects for --study")
    parser.add_argument("--ablation", choices=ABLATIONS, default="none")
    parser.add_argument("--study", action="store_true")
    parser.add_argument("--all-ablations", action="store_true", help="With --study, run every declared modality ablation")
    parser.add_argument("--site-binding", type=Path)
    parser.add_argument("--cl-config", type=Path)
    parser.add_argument("--recording-dir", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args(argv)
    if args.all_ablations and (not args.study or args.ablation != "none"):
        parser.error("--all-ablations requires --study and cannot be combined with --ablation")
    # Fail before starting physics or opening an SDK recording when the output
    # cannot replace an existing path. The final exclusive open also protects
    # against a different process creating the file while this run executes.
    if args.output.exists() or args.output.is_symlink():
        raise FileExistsError(f"Output already exists: {args.output}")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    config = _read_json(args.config) if args.config else None
    binding = _read_json(args.site_binding) if args.site_binding else None
    if args.study:
        result = run_study(args.backend, config, ablations=ABLATIONS if args.all_ablations else (args.ablation,), site_binding=binding)
        failed = any(e["status"] == "failed" for e in result["episodes"])
    else:
        result = run_episode(args.backend, args.controller, config, ablation=args.ablation,
            site_binding=binding, cortical_settings=_read_json(args.cl_config) if args.cl_config else None,
            recording_dir=args.recording_dir)
        failed = result["status"] == "failed"
    # Exclusive creation protects a previously recorded experiment.
    with args.output.open("xb") as stream:
        stream.write(canonical_bytes(result) + b"\n")
    print(json.dumps({"output": str(args.output), "schema": result["schema"],
                      "failed": failed, "episodes": len(result.get("episodes", [result]))}))
    return 1 if failed else 0
