"""Operator-selected network peers. A request cannot supply a URL or credentials."""

from __future__ import annotations

import hashlib
import json
import os
from dataclasses import dataclass, field
from secrets import token_hex
from urllib.parse import urlsplit

import httpx
import numpy as np

from robotics.arena.workers.arena import core, runtime

from . import planner, vision
from .contracts import Panda, Proposal


def fingerprint(data):
    raw = json.dumps(
        data, allow_nan=False, sort_keys=True, separators=(",", ":")
    ).encode()
    return hashlib.sha256(raw).hexdigest()


def endpoint(url, schemes):
    parsed = urlsplit(url)
    if (
        parsed.scheme not in schemes
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
        or parsed.path not in ("", "/")
        or any(ord(c) <= 32 for c in url)
        or "\\" in url
        or parsed.port == 0
        or (
            parsed.scheme == schemes[0]
            and parsed.hostname not in {"localhost", "127.0.0.1", "::1"}
        )
    ):
        raise ValueError("Expected a secure service origin or loopback")
    return url.rstrip("/")


def propose(req: Proposal):
    """No image, prompt, tenant credential or project is needed by this peer."""
    plan = planner.plan(req.scene, req.start, policy="auto")
    return {
        "schema": "brainsnn-proposal/v1",
        "input_sha256": fingerprint(req.model_dump()),
        "actions": plan["actions"],
        "dt": plan["dt"],
        "policy": plan["policy"],
    }


@dataclass(frozen=True)
class Peer:
    origin: str
    secret: str = field(repr=False)

    def __post_init__(self):
        endpoint(self.origin, ("http", "https"))
        if (
            len(self.secret) < 32
            or not self.secret.isascii()
            or not self.secret.isprintable()
        ):
            raise ValueError("Invalid peer credential")

    def plan(self, scene, start):
        req = Proposal(scene=scene, start=start, nonce=token_hex(16)).model_dump()
        try:
            # Never forward either caller headers or API keys through redirects or ambient proxies.
            with httpx.stream(
                "POST",
                self.origin.rstrip("/") + "/v1/policy",
                json=req,
                headers={
                    "Authorization": "Bearer " + self.secret,
                    "Accept-Encoding": "identity",
                },
                timeout=4.0,
                follow_redirects=False,
                trust_env=False,
            ) as response:
                response.raise_for_status()
                if response.headers.get("content-encoding", "identity") != "identity":
                    raise ValueError()
                body = bytearray()
                for part in response.iter_raw():
                    if len(body) + len(part) > 256 * 1024:
                        raise ValueError()
                    body.extend(part)
            data = json.loads(body)
            if (
                data["schema"] != "brainsnn-proposal/v1"
                or data["input_sha256"] != fingerprint(req)
                or data["dt"] != planner.DT
                or data["policy"] not in planner.POLICIES
            ):
                raise ValueError()
            if data["actions"] == []:
                return {
                    "actions": [],
                    "passed": False,
                    "reason": "peer_abstained",
                    "policy": "hybrid",
                    "duration_s": 0.0,
                    "distance_m": 0.0,
                    "dt": planner.DT,
                }
            # Trust neither the peer's verdict nor a trajectory in a different frame.
            return {
                **planner.replay(scene, start, data["actions"]),
                "policy": "hybrid",
                "peer_policy": data["policy"],
                "proposal_sha256": fingerprint(data),
            }
        except (
            ValueError,
            TypeError,
            KeyError,
            RecursionError,
            httpx.HTTPError,
            OverflowError,
        ):
            raise RuntimeError("Remote policy unavailable or invalid") from None


@dataclass(frozen=True)
class OpenPI:
    """Use the repo's existing bounded OpenPI client and exact metadata check."""

    settings: runtime.Settings = field(repr=False)

    @classmethod
    def configured(cls):
        if not os.getenv("ARENA_CHECKPOINT_REVISION"):
            return None
        original = runtime.Settings.from_env()
        endpoint(original.policy_url, ("ws", "wss"))
        if os.getenv("ARENA_OPENPI_REVISION") != core.OPENPI_REVISION:
            raise ValueError("Pin the Arena OpenPI client revision")
        # Service does not expose the Arena session API. It uses its policy client only.
        import re

        if not re.fullmatch("sha256:[a-f0-9]{64}", original.checkpoint_revision):
            raise ValueError("Invalid OpenPI checkpoint revision")
        if not 0 < original.inference_timeout <= 30:
            raise ValueError("Invalid OpenPI timeout")
        import openpi_client  # noqa: F401

        return cls(original)

    def infer(self, request: Panda):
        agent, d1 = vision.decode(request.agentview, (224, 224))
        wrist, d2 = vision.decode(request.wrist, (224, 224))
        try:
            policy = runtime.connect_policy(self.settings)
            try:
                response = policy.infer(
                    {
                        "prompt": request.task,
                        "observation/image": agent,
                        "observation/wrist_image": wrist,
                        "observation/state": np.array(request.state),
                    }
                )
            finally:
                policy.close()
            actions = np.asarray(response["actions"])
            if (
                actions.ndim != 2
                or actions.shape[1] != 7
                or not core.REPLAN_STEPS <= len(actions) <= 256
                or actions.dtype.kind != "f"
                or not np.isfinite(actions).all()
            ):
                raise ValueError()
            return {
                "profile": core.PROFILE_ID,
                "checkpoint": self.settings.checkpoint_revision,
                "action_space": "LIBERO OSC_POSE delta and gripper",
                "dt": 1 / core.CONTROL_HZ,
                "frame_sha256": [d1, d2],
                "actions": actions[: core.REPLAN_STEPS].tolist(),
                "passed": False,
                "reason": "requires_libero_rollout",
                "simulation_checked": False,
            }
        except Exception:  # noqa: BLE001 - sanitize all remote policy client errors
            raise RuntimeError(
                "OpenPI failed or did not match the required profile"
            ) from None
