"""Opt-in synthetic inference check against an operator's private OpenPI server."""

from __future__ import annotations

import argparse
import json
import os
import time
from base64 import b64encode
from datetime import UTC, datetime
from io import BytesIO
from pathlib import Path

from PIL import Image

from robotics.arena.workers.arena import checkpoint_manifest, core

from .contracts import Panda
from .engine import Engine
from .providers import OpenPI


def _image(rgb):
    stream = BytesIO()
    Image.new("RGB", (224, 224), rgb).save(stream, "PNG")
    return b64encode(stream.getvalue()).decode("ascii")


def _probe(checkpoint: Path, manifest: Path) -> dict:
    provider = OpenPI.configured()
    if provider is None or not os.getenv("ARENA_POLICY_URL"):
        raise ValueError("Explicit policy configuration required")
    revision = checkpoint_manifest.verify(checkpoint, manifest)
    if provider.settings.checkpoint_revision != revision:
        raise ValueError("Checkpoint does not match configured revision")
    request = Panda(
        robot="panda-libero",
        site_id="synthetic",
        revision=1,
        model="pi05",
        task="put the bowl on the plate",
        agentview=_image((25, 80, 160)),
        wrist=_image((180, 90, 40)),
        state=[0.0] * 8,
        share_observation=True,
        max_age_ms=30000,
        captured_at_ms=time.time_ns() // 1_000_000,
    )
    result = Engine(openpi=provider).compute(
        {"kind": "libero", "episode": "synthetic"}, request
    )
    timing = result["server_reported_inference_ms"]
    if (
        timing is None
        or result["checkpoint"] != revision
        or result["reason"] != "requires_libero_rollout"
        or result["hardware_dispatch"]
        or result["passed"]
    ):
        raise ValueError("Incomplete or inconsistent response")
    # A controlled server can echo metadata. This only establishes a wire exchange.
    return {
        "schema": "brainsnn-openpi-check/v1",
        "observed_at": datetime.now(UTC).isoformat(),
        "input": "synthetic-dual-rgb-v1",
        "profile": core.PROFILE_ID,
        "openpi_revision": core.OPENPI_REVISION,
        "local_checkpoint_sha256": revision,
        "server_metadata_matches": True,
        "action_chunk_received": True,
        "retained_rows": len(result["actions"]),
        "action_width": len(result["actions"][0]),
        "actions_sha256": result["actions_sha256"],
        "server_reported_inference_ms": timing,
        "client_elapsed_ms": result["latency_ms"],
        "gpu_verified": False,
        "remote_weights_independently_verified": False,
        "simulation_checked": False,
        "hardware_dispatch": False,
        "physical_validated": False,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument(
        "--send-synthetic",
        action="store_true",
        required=True,
        help="Send one synthetic observation to the configured policy endpoint.",
    )
    args = parser.parse_args(argv)
    try:
        if args.output.resolve().is_relative_to(args.checkpoint.resolve()):
            raise ValueError("Keep reports outside checkpoint")
        # Reserve an unused name before an operator-authorized inference is sent.
        with args.output.open("x", encoding="utf-8") as file:
            try:
                report = _probe(args.checkpoint, args.manifest)
                json.dump(report, file, allow_nan=False, indent=2)
                file.write("\n")
                file.flush()
            except BaseException:
                args.output.unlink(missing_ok=True)
                raise
    except (OSError, ValueError, ImportError, RuntimeError, LookupError, TypeError):
        parser.exit(
            1,
            "OpenPI check failed. Verify dependencies, manifest, private server and new output path.\n",
        )
    print(
        "Received a synthetic action chunk. GPU execution and task success remain unverified."
    )


if __name__ == "__main__":
    main()
