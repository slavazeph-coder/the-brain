"""Package one externally generated SBM image for a local World Builder replay."""

import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import struct
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile
import zlib


MAX_BYTES = 32 * 1024 * 1024
UPSTREAM = "https://github.com/shiyiwang958/Scalable-Beckmann-Maps"
UPSTREAM_REVISION = "31245c6b36ede60b9fbea580e6f4d1224e12ff3b"
MODEL_CARD = "https://huggingface.co/sbm-models/sbm"
MODELS = {
    "b": (
        "t2i/sbm_t2i_b_step1165000_ema0_9999.pt",
        "5eddd640e3d9d71e4469b954e8b2de12eda1016cb86820be204ec64b6411832b",
    ),
    "xl": (
        "t2i/sbm_t2i_xl_step1200000_ema0_9999.pt",
        "7ab757929a1876c7fd240279ebb19005f87dcc189b7f58725d863777893fed1a",
    ),
}
PNG = b"\x89PNG\r\n\x1a\n"
UTC = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z", re.ASCII)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_png(path):
    mode = os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW
    with os.fdopen(os.open(path, mode), "rb") as handle:
        before = os.fstat(handle.fileno())
        require(stat.S_ISREG(before.st_mode) and 0 < before.st_size <= MAX_BYTES,
                "Use a regular PNG from 1 byte to 32 MiB.")
        content = handle.read(MAX_BYTES + 1)
        after = os.fstat(handle.fileno())
    require(before.st_size == len(content) == after.st_size and before.st_mtime_ns == after.st_mtime_ns
            and before.st_ctime_ns == after.st_ctime_ns, "The input changed during reading.")
    require(content.startswith(PNG), "Use one original SBM PNG sample.")

    pos = len(PNG)
    image_chunks = 0
    while pos + 12 <= len(content):
        count, kind = struct.unpack_from(">I4s", content, pos)
        end = pos + 8 + count
        require(end + 4 <= len(content), "An input PNG chunk is truncated.")
        expected_crc = struct.unpack_from(">I", content, end)[0]
        require(zlib.crc32(memoryview(content)[pos + 4:end]) == expected_crc, "An input PNG chunk checksum differs.")
        if pos == len(PNG):
            require(kind == b"IHDR" and count == 13, "The PNG needs a valid image header.")
            width, height, depth, color, compression, filtering, interlaced = struct.unpack_from(">IIBBBBB", content, pos + 8)
            require((width, height, depth, compression, filtering, interlaced) == (256, 256, 8, 0, 0, 0)
                    and color in (2, 6), "Use a 256 × 256, 8-bit RGB or RGBA SBM sample, without interlacing.")
        if kind == b"IDAT":
            image_chunks += 1
        if kind == b"IEND":
            require(count == 0 and image_chunks > 0 and end + 4 == len(content), "The PNG image end is invalid.")
            return content
        pos = end + 4
    raise ValueError("The PNG image is incomplete.")


def utc_time(value):
    require(isinstance(value, str) and UTC.fullmatch(value) is not None,
            "Use a UTC timestamp such as 2026-12-03T14:00:00Z.")
    return datetime.fromisoformat(value).astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def short_text(value, name, limit):
    require(isinstance(value, str) and 0 < len(value.strip()) <= limit and not any(ord(c) < 32 for c in value),
            f"{name} must contain 1–{limit} printable characters.")
    return value.strip()


def package_asset(image, output, *, model, seed, site, zone, generated_at, available_at=None):
    require(model in MODELS, "Select the published SBM text-to-image model b or xl.")
    require(type(seed) is int and 0 <= seed <= 2**32 - 1, "Seed must be an integer between 0 and 4294967295.")
    site = short_text(site, "Site name", 100)
    zone = short_text(zone, "Zone name", 100)
    generated_at = utc_time(generated_at)
    available_at = utc_time(available_at) if available_at is not None else generated_at
    require(generated_at <= available_at, "Availability cannot precede generation.")
    content = read_png(image)
    digest = hashlib.sha256(content).hexdigest()
    model_name = f"SBM-{model.upper()} text-to-image"
    asset = {"name": "generated.png", "bytes": len(content), "sha256": digest, "model": model_name, "seed": str(seed)}
    checkpoint, checkpoint_sha = MODELS[model]
    receipt = {
        "schema": "brainsnn.beckmann-generated-asset/v1",
        "evidenceKind": "simulated", "provenance": "operator-declared external generation",
        "inferenceExecutedByBrainSNN": False, "generationIndependentlyVerified": False,
        "upstreamRepository": UPSTREAM, "documentedUpstreamRevision": UPSTREAM_REVISION,
        "modelCard": MODEL_CARD, "publishedCheckpoint": checkpoint, "publishedCheckpointSha256": checkpoint_sha,
        "asset": asset, "generatedAt": generated_at, "availableAt": available_at,
    }
    timeline = {
        "schema": "brainsnn.site-timeline/v1", "mode": "site", "siteName": site,
        "zones": [{"id": "scenario-zone", "name": zone}],
        "sources": [{"id": "beckmann", "name": model_name, "type": "generated-asset", "freshForSeconds": 3600,
                     "reference": f"{UPSTREAM}/tree/{UPSTREAM_REVISION}"}],
        "records": [{"id": f"sbm-{digest[:16]}", "zoneId": "scenario-zone", "sourceId": "beckmann",
                     "capturedAt": generated_at, "availableAt": available_at, "state": "unknown", "asset": asset,
                     "summary": "Imported synthetic scenario image with operator-declared model and seed."}],
    }

    output = Path(output)
    require(output.suffix.lower() == ".zip", "Choose a new .zip output path.")
    with tempfile.TemporaryDirectory(dir=output.parent, prefix=".beckmann-") as folder:
        temporary = Path(folder) / "asset.zip"
        with ZipFile(temporary, "x", ZIP_DEFLATED) as archive:
            archive.writestr(asset["name"], content)
            archive.writestr("site-timeline.json", json.dumps(timeline, indent=2) + "\n")
            archive.writestr("generation-receipt.json", json.dumps(receipt, indent=2) + "\n")
        os.link(temporary, output)
    return receipt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="An individual 256 × 256 T2I sample, for example 000.png.")
    parser.add_argument("output", type=Path, help="A new ZIP archive.")
    parser.add_argument("--model", choices=MODELS, required=True)
    parser.add_argument("--seed", type=int, required=True)
    parser.add_argument("--site", required=True)
    parser.add_argument("--zone", required=True)
    parser.add_argument("--generated-at", required=True)
    parser.add_argument("--available-at")
    args = parser.parse_args()
    try:
        receipt = package_asset(args.input, args.output, model=args.model, seed=args.seed, site=args.site,
                                zone=args.zone, generated_at=args.generated_at, available_at=args.available_at)
    except (OSError, ValueError) as error:
        parser.error(str(error))
    print(f"Saved {args.output} · SHA-256 {receipt['asset']['sha256']}")


if __name__ == "__main__":
    main()
