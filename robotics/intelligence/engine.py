"""One request, one body-specific proposal, one explicit evidence boundary."""

from __future__ import annotations

from dataclasses import dataclass
from time import perf_counter

from . import grasp, planner, vision
from .contracts import Mobile, Panda, Piper, Tabletop
from .providers import OpenPI, Peer, fingerprint


def validate_scene(scene):
    if scene.get("kind") == "mobile":
        from .mobile import validate_scene as validate_mobile

        return validate_mobile(scene)
    if scene.get("kind") == "libero":
        if (
            scene.keys() != {"kind", "episode"}
            or not isinstance(scene["episode"], str)
            or not 1 <= len(scene["episode"]) <= 128
        ):
            raise ValueError("A LIBERO scene needs an episode label")
        return scene
    return planner.validate_scene(scene)


def _reuse(prior, scene, req):
    """Accept only an intact, first-generation grip trial from the same revision."""
    from hashlib import sha256
    from pathlib import Path

    from robotics.embodied import contracts, controllers, physics

    from . import grasp

    if (
        not prior
        or not prior["current"]
        or (
            prior["site_id"],
            prior["revision"],
            prior["scene_sha256"],
            prior["robot"],
            prior["plan_id"],
        )
        != (
            req.site_id,
            req.revision,
            fingerprint(scene),
            req.robot,
            req.reuse_grasp_from,
        )
    ):
        raise ValueError("Mismatched grip provenance")
    original = prior["result"]
    sample = original.get("grasp")
    if (
        not sample
        or "grasp_reused_from" in original
        or not original.get("simulation_checked")
    ):
        raise ValueError("An original simulated grasp is required")
    if (
        sample["controller"],
        sample["mass_kg"],
        sample["friction_before"],
        sample["friction_after"],
    ) != (req.controller, req.mass_kg, req.friction, req.friction):
        raise ValueError("Grasp parameters changed")
    source = {
        Path(p).name: sha256(Path(p).read_bytes()).hexdigest()
        for p in (
            grasp.__file__,
            controllers.__file__,
            contracts.__file__,
            physics.__file__,
        )
    }
    task = contracts.normalize_config(
        {
            "massKg": req.mass_kg,
            "frictionBefore": req.friction,
            "frictionAfter": req.friction,
        }
    )
    env = physics.MujocoEnvironment(task)
    try:
        meta = env.metadata()
        if (
            sample["source_sha256"],
            sample["task_sha256"],
            sample["model_sha256"],
            sample["version"],
        ) != (
            contracts.content_hash(source),
            contracts.content_hash(task),
            meta["modelSha256"],
            meta["version"],
        ):
            raise ValueError("Grasp model changed")
    finally:
        env.close()
    return sample


def _piper_route(scene, start, req: Piper, route):
    """Choose the first reachable path in geometric order, before testing grip."""
    from . import piper

    first = piper.check([[*start, 0], *route["actions"]], req.base_m)
    if req.model != "auto":
        return {**route, "reach": first}

    candidates = route["candidates"]
    attempts = [{"policy": route["policy"], "reach": first}]
    # Every strategy starts at the same point with the same solver initialization.
    if not first["passed"] and first["failed_sample"] != 0:
        alternatives = (
            c for c in candidates if c["passed"] and c["policy"] != route["policy"]
        )
        for other in sorted(
            alternatives,
            key=lambda c: (c["duration_s"], c["distance_m"], -c["min_clearance_m"]),
        ):
            trial = planner.plan(scene, start, policy=other["policy"])
            check = piper.check([[*start, 0], *trial["actions"]], req.base_m)
            attempts.append({"policy": trial["policy"], "reach": check})
            if check["passed"]:
                return {
                    **trial,
                    "candidates": candidates,
                    "reach": check,
                    "reach_attempts": attempts,
                }
    return {**route, "reach": first, "reach_attempts": attempts}


def _tabletop(scene, req: Tabletop, peer, prior):
    start = planner.validate_start(scene, req.start)
    markers = vision.check_overhead(req.frame, scene) if req.frame is not None else None
    spec = {
        "start": start,
        "mass_kg": req.mass_kg,
        "friction": req.friction,
        "controller": req.controller,
        "task": "pick_and_place",
        "vision": markers,
        "action_space": "xyz_m_open0_closed1",
        "candidates": [],
        "motion_passed": False,
        "simulation_checked": False,
    }
    if markers and not markers["current"]:
        return {
            **spec,
            "passed": False,
            "reason": "scene_changed",
            "actions": [],
            "dt": planner.DT,
            "distance_m": 0.0,
            "duration_s": 0.0,
            "grasp": None,
            "policy": "abstain",
        }
    sample = None
    if req.reuse_grasp_from:
        sample = _reuse(prior, scene, req)
        spec["grasp_reused_from"] = req.reuse_grasp_from
    if req.model == "hybrid":
        if peer is None:
            raise RuntimeError("Peer not configured")
        route = peer.plan(scene, start)
    elif req.model == "replay":
        route = planner.replay(scene, start, req.actions)
    else:
        policy = req.model
        if policy == "learned":
            from . import learned

            policy = learned.select(scene, start)
            spec["weights_sha256"] = learned.VERSION
        route = planner.plan(scene, start, policy=policy)
    if isinstance(req, Piper) and route["actions"]:
        route = _piper_route(scene, start, req, route)
    # These are separate checks. We do not infer arm dynamics from a tool path.
    sample = sample or grasp.simulate_grasp(req.controller, req.mass_kg, req.friction)
    return {
        **spec,
        **route,
        "grasp": sample,
        "simulation_checked": True,
        "motion_passed": route["passed"],
        "passed": route["passed"] and sample["passed"],
        "reason": "grasp_failed"
        if route["passed"] and not sample["passed"]
        else route["reason"],
    }


@dataclass(frozen=True)
class Engine:
    peer: Peer | None = None
    openpi: OpenPI | None = None

    def models(self):
        from . import learned

        return {
            "simulation_only": True,
            "hardware_dispatch": False,
            "tabletop": {
                "models": [*planner.POLICIES, "auto", "learned", "replay"],
                "weights_sha256": learned.VERSION,
                "controllers": ["adaptive", "feedback", "snn", "fixed"],
                "hybrid_configured": self.peer is not None,
                "dt": planner.DT,
            },
            "piper": {
                "basis": "tabletop",
                "requires": "base_m",
                "check": "position only",
                "physical_validated": False,
            },
            "mobile": {"models": ["astar"], "space": "map_xy_m"},
            "panda-libero": {
                "models": ["pi05"],
                "configured": self.openpi is not None,
                "requires": "attested OpenPI LIBERO server and processed 224x224 paired RGB frames",
                "live_verified": False,
            },
        }

    def compute(self, scene, req, *, prior=None):
        t0 = perf_counter()
        req.check_clock()
        if isinstance(req, Mobile):
            from . import mobile

            if scene.get("kind") != "mobile":
                raise ValueError("Expected a mobile map")
            result = {
                **mobile.plan(scene, req.start, req.goal, req.radius_m),
                "start": req.start,
                "goal": req.goal,
                "radius_m": req.radius_m,
                "task": "navigate",
                "action_space": "map_xy_m",
                "simulation_checked": True,
            }
        elif isinstance(req, Panda):
            if scene.get("kind") != "libero":
                raise ValueError("Expected a LIBERO episode")
            if self.openpi is None:
                raise RuntimeError("OpenPI not configured")
            result = self.openpi.infer(req)
        else:
            result = _tabletop(scene, req, self.peer, prior)
            if isinstance(req, Piper):
                result["base_m"] = req.base_m
                if "reach" in result and not result["reach"]["passed"]:
                    result["passed"] = False
                    result["reason"] = "position_ik_unresolved"
        req.check_clock()
        return {
            **result,
            "model": req.model,
            "robot": req.robot,
            "schema": "brainsnn-proposal-result/v1",
            "simulation_only": True,
            "hardware_dispatch": False,
            "physical_validated": False,
            "captured_at_ms": req.captured_at_ms,
            "actions_sha256": fingerprint(result["actions"]),
            "latency_ms": round((perf_counter() - t0) * 1000, 3),
        }
