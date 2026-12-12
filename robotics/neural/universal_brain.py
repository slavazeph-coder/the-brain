"""Local-snapshot Universal Brain Model adapter.

The public runner deliberately runs in a dedicated process: its network guard
is process-wide. Install the pinned optional dependencies separately. No model
weights, recording, decoder or hardware connection are supplied by this module.
"""
from __future__ import annotations

import argparse
from contextlib import contextmanager
import hashlib
import importlib
import importlib.metadata
import json
import math
import os
from pathlib import Path
import re
import socket
import sys
import tempfile
import time
from unittest.mock import patch


SCHEMA_VERSION = "brainsnn.neural-embedding.v1"
CODE_REVISION = "8bb91c7dfe6336eb3839436aee4568d4b9bad0ed"
PACKAGE_VERSION = "0.1.1"
MODEL_DIMS = {"xtiny": 128, "tiny": 192, "small": 384, "base": 768}
MODALITIES = ("eeg", "meg", "ieeg", "fmri", "fnirs")
MAX_SOURCE_BYTES = 1024**3
MAX_CONFIG_BYTES = 1024**2
MAX_WEIGHTS_BYTES = 2 * 1024**3
MAX_INPUT_VALUES = 8_000_000
MAX_RECORDING_VALUES = 64_000_000
MAX_MODEL_TOKENS = 8192
MAX_EMBEDDING_MAGNITUDE = 1_000_000
FMRI_TEMPLATE_SHA256 = "46a61fff09392e1f3216debaf6c859b4d024e3d7633be72cc9b71478e3de9552"
_IDENTIFIER = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}\Z")
_REVISION = re.compile(r"[a-f0-9]{40}\Z")


def _number(value, minimum, maximum, label, *, strict_minimum=False):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{label} must be a number")
    if not math.isfinite(value) or not minimum <= value <= maximum or (strict_minimum and value == minimum):
        raise ValueError(f"{label} is outside its finite bounds")
    return float(value)


def _identifier(value, label):
    if not isinstance(value, str) or not _IDENTIFIER.fullmatch(value):
        raise ValueError(f"{label} must be a pseudonymous identifier beginning with a letter/digit, followed by at most 119 ASCII letters, digits, _, ., :, or -")
    return value


def _regular_file(value, maximum, label):
    path = Path(value).expanduser().resolve(strict=True)
    if not path.is_file() or not 0 < path.stat().st_size <= maximum:
        raise ValueError(f"{label} must be a nonempty regular file within its byte limit")
    return path


def _hash_file(path):
    before = path.stat()
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    after = path.stat()
    if (before.st_size, before.st_mtime_ns, before.st_ino) != (after.st_size, after.st_mtime_ns, after.st_ino):
        raise ValueError("A source or checkpoint file changed while it was being hashed")
    return digest.hexdigest()


def _strict_json(text):
    def invalid_constant(value):
        raise ValueError(f"Non-finite JSON constant {value} is not permitted")

    def unique_pairs(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError(f"Duplicate JSON key: {key}")
            result[key] = value
        return result

    return json.loads(text, parse_constant=invalid_constant, object_pairs_hook=unique_pairs)


def _check_suffix(path, modality):
    name = path.name.lower()
    suffixes = (".dtseries.nii",) if modality == "fmri" else (".snirf",) if modality == "fnirs" else (".fif", ".fif.gz", ".edf", ".bdf")
    if not name.endswith(suffixes):
        raise ValueError(f"{modality} requires a self-contained file ending in {', '.join(suffixes)}; sidecar formats are not supported")


def validate_request(*, recording, checkpoint_dir, size, modality, checkpoint_revision,
                     recording_id, clock_id, starts, duration=None, kind="recorded",
                     compute_device="cpu", permitted_use_confirmed=False, data_use_confirmed=False):
    """Validate file and policy choices before importing any optional dependency."""
    if permitted_use_confirmed is not True or data_use_confirmed is not True:
        raise ValueError("Explicit permitted-use and data-use confirmations are required; research mode does not grant a license")
    if size not in MODEL_DIMS or modality not in MODALITIES:
        raise ValueError("Select a released model size and supported recording modality")
    if kind not in ("recorded", "synthetic") or compute_device not in ("cpu", "cuda"):
        raise ValueError("Select recorded/synthetic source kind and cpu/cuda compute device")
    if not isinstance(checkpoint_revision, str) or not _REVISION.fullmatch(checkpoint_revision):
        raise ValueError("checkpoint_revision must be an exact 40-character lowercase hexadecimal revision")
    _identifier(recording_id, "recording_id")
    _identifier(clock_id, "clock_id")
    if not isinstance(starts, (list, tuple)) or not 1 <= len(starts) <= 64:
        raise ValueError("Provide 1–64 explicit window start times")
    seconds = _number(duration if duration is not None else (16 if modality in ("fmri", "fnirs") else 8), 0, 60, "duration", strict_minimum=True)
    normalized = [_number(start, 0, 86400, "window start") for start in starts]
    if any(normalized[index] <= normalized[index - 1] for index in range(1, len(normalized))):
        raise ValueError("Window starts must be strictly increasing; overlap is allowed")
    if any(start + seconds > 86400 for start in normalized):
        raise ValueError("Windows must end within the first 86400 seconds of the recording")
    source = _regular_file(recording, MAX_SOURCE_BYTES, "Recording")
    _check_suffix(source, modality)
    snapshot = Path(checkpoint_dir).expanduser().resolve(strict=True)
    if not snapshot.is_dir():
        raise ValueError("checkpoint_dir must be an existing local snapshot directory")
    config_path = _regular_file(snapshot / "config.json", MAX_CONFIG_BYTES, "Checkpoint configuration")
    weights_path = _regular_file(snapshot / "model.safetensors", MAX_WEIGHTS_BYTES, "Checkpoint weights")
    if source in (config_path, weights_path):
        raise ValueError("Recording and checkpoint files must be distinct")
    with config_path.open("rb") as stream:
        config_bytes = stream.read(MAX_CONFIG_BYTES + 1)
    if len(config_bytes) > MAX_CONFIG_BYTES:
        raise ValueError("Checkpoint configuration exceeds its byte limit")
    config = _strict_json(config_bytes.decode("utf-8"))
    parsed_config_sha256 = hashlib.sha256(config_bytes).hexdigest()
    brain = config.get("brain_model_config", {}) if isinstance(config, dict) else {}
    dimension = brain.get("encoder_dim")
    if isinstance(dimension, bool) or dimension != MODEL_DIMS[size]:
        raise ValueError("Checkpoint encoder dimension does not match the selected released size")
    tokenizer = brain.get("tokenizers", {}).get(modality)
    if not isinstance(tokenizer, dict) or not isinstance(tokenizer.get("extractor"), dict):
        raise ValueError("Checkpoint does not contain the selected modality's processor configuration")
    # The released haemodynamic extractors add +5 seconds to their request.
    # Caller/receipt times are sample-clock times, so compensate this configured
    # behavior when calling Processor rather than mislabeling samples as t-5.
    offset = tokenizer["extractor"].get("offset", 0)
    expected_offset = 5 if modality in ("fmri", "fnirs") else 0
    if isinstance(offset, bool) or not isinstance(offset, (float, int)) or offset != expected_offset:
        raise ValueError("Checkpoint extractor offset does not match the pinned released preprocessing")
    if modality == "fmri":
        projection = tokenizer["extractor"].get("projection", {})
        if (projection.get("name") != "CiftiProjector" or projection.get("standard_order") is not True
                or projection.get("selected_rois") != ["cortex", "subcortical"] or projection.get("mode") != "drop"):
            raise ValueError("fMRI requires the released CIFTI standard-order projection")
    return {"source": source, "snapshot": snapshot, "config_path": config_path, "weights_path": weights_path,
            "size": size, "modality": modality, "revision": checkpoint_revision,
            "recording_id": recording_id, "clock_id": clock_id, "starts": normalized,
            "duration": seconds, "kind": kind, "compute_device": compute_device, "tokenizer": tokenizer, "offset": offset,
            "parsed_config_sha256": parsed_config_sha256}


@contextmanager
def offline_execution():
    """Prevent implicit Python-network downloads during this single-process run."""
    def denied(*_args, **_kwargs):
        raise RuntimeError("Network access is disabled for neural inference. Provision the checkpoint and any required MNE/template assets locally first.")

    settings = {"HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "HF_DATASETS_OFFLINE": "1", "HF_HUB_DISABLE_TELEMETRY": "1"}
    with patch.dict(os.environ, settings), patch.object(socket.socket, "connect", denied), patch.object(socket.socket, "connect_ex", denied), patch.object(socket, "create_connection", denied):
        yield


def _load_runtime():
    try:
        distribution = importlib.metadata.distribution("universal-brain")
        if distribution.version != PACKAGE_VERSION:
            raise RuntimeError(f"universal-brain {PACKAGE_VERSION} is required")
        direct_url = _strict_json(distribution.read_text("direct_url.json") or "{}")
        if direct_url.get("vcs_info", {}).get("commit_id") != CODE_REVISION:
            raise RuntimeError("Installed Universal Brain Model must come from the pinned Git commit; install requirements-universal-brain.txt")
        torch = importlib.import_module("torch")
        upstream = importlib.import_module("universal_brain")
    except (ImportError, importlib.metadata.PackageNotFoundError) as error:
        raise RuntimeError("Optional Universal Brain Model dependencies are not installed; see scripts/universal-brain/README.md") from error
    return torch, upstream


def _check_snirf_container(path):
    """An external/virtual HDF5 dataset would escape the single-file source hash."""
    h5py = importlib.import_module("h5py")
    with h5py.File(path, "r") as handle:
        seen = set()
        stack = [handle]
        while stack:
            group = stack.pop()
            address = h5py.h5o.get_info(group.id).addr
            if address in seen:
                continue
            seen.add(address)
            if len(seen) > 10000:
                raise ValueError("SNIRF has too many HDF5 groups")
            for key in group:
                link = group.get(key, getlink=True)
                if isinstance(link, (h5py.ExternalLink, h5py.SoftLink)):
                    raise ValueError("SNIRF external/soft links are not supported by the single-file source contract")
                value = group[key]
                if isinstance(value, h5py.Group):
                    stack.append(value)
                elif isinstance(value, h5py.Dataset) and (value.external or value.is_virtual):
                    raise ValueError("SNIRF external/virtual datasets are not supported")


def _recording_duration(request):
    """Reject split files and out-of-range windows before preprocessing."""
    path, modality = request["source"], request["modality"]
    if modality == "fmri":
        nibabel = importlib.import_module("nibabel")
        image = nibabel.load(str(path))
        if not isinstance(image, nibabel.Cifti2Image) or len(image.shape) != 2:
            raise ValueError("fMRI requires a CIFTI-2 dtseries with time and standard fs_LR grayordinate axes")
        time_axis = image.header.get_axis(0)
        brain_axis = image.header.get_axis(1)
        if not isinstance(time_axis, nibabel.cifti2.SeriesAxis) or not isinstance(brain_axis, nibabel.cifti2.BrainModelAxis):
            raise ValueError("fMRI axes must be SeriesAxis and BrainModelAxis")
        if image.shape[1] != 91282 or getattr(time_axis, "unit", None) != "SECOND":
            raise ValueError("fMRI requires the standard 91282-grayordinate fs_LR layout and seconds")
        torch = importlib.import_module("torch")
        # The upstream FsLRPatches implementation already needs this exact HCP
        # asset. Require it locally and compare the entire axis, not only 91282.
        template_path = Path(torch.hub.get_dir()) / "hcp" / "91282_Greyordinates.dscalar.nii"
        if not template_path.is_file():
            raise ValueError("fMRI requires the local canonical HCP grayordinate template; see the adapter README. No template was downloaded.")
        template_path = _regular_file(template_path, 64 * 1024**2, "fMRI canonical template")
        if _hash_file(template_path) != FMRI_TEMPLATE_SHA256:
            raise ValueError("Local canonical HCP template does not match the pinned SHA-256")
        canonical = nibabel.load(str(template_path)).header.get_axis(1)
        if not isinstance(canonical, nibabel.cifti2.BrainModelAxis) or not bool(brain_axis == canonical):
            raise ValueError("fMRI brain-model axis must match the canonical HCP fs_LR 91k vertex/voxel order, structures, affine and volume shape")
        step = _number(float(time_axis.step), 0, 60, "fMRI sampling interval", strict_minimum=True)
        duration = image.shape[0] * step
        _check_full_recording_budget(request, image.shape[1], image.shape[0], duration)
        return duration
    if modality == "fnirs":
        _check_snirf_container(path)
    mne = importlib.import_module("mne")
    suffix = path.name.lower()
    if suffix.endswith((".fif", ".fif.gz")):
        raw = mne.io.read_raw_fif(str(path), preload=False, on_split_missing="raise", verbose="ERROR")
    elif suffix.endswith(".edf"):
        raw = mne.io.read_raw_edf(str(path), preload=False, verbose="ERROR")
    elif suffix.endswith(".bdf"):
        raw = mne.io.read_raw_bdf(str(path), preload=False, verbose="ERROR")
    else:
        raw = mne.io.read_raw_snirf(str(path), preload=False, verbose="ERROR")
    try:
        files = {Path(item).resolve() for item in raw.filenames if item is not None}
        if files != {path}:
            raise ValueError("Split or multi-file recordings are not supported; export a self-contained recording first")
        rate = float(raw.info["sfreq"])
        if not math.isfinite(rate) or rate <= 0:
            raise ValueError("Recording sample rate is invalid")
        duration = raw.n_times / rate
        _check_full_recording_budget(request, len(raw.ch_names), raw.n_times, duration)
        return duration
    finally:
        raw.close()


def _check_full_recording_budget(request, channels, samples, duration):
    # Official Processor.prepare keeps a preprocessed whole recording in RAM,
    # even when only one short window is requested. Check the file header before
    # this allocation; post-processor window checks alone cannot bound it.
    rate = _number(request["tokenizer"]["extractor"].get("frequency"), 0, 1000, "Preprocessing rate", strict_minimum=True)
    if not math.isfinite(duration) or duration <= 0 or channels < 1 or samples < 1:
        raise ValueError("Recording header dimensions are invalid")
    resampled_values = channels * math.ceil(duration * rate + 1)
    if channels * samples > MAX_RECORDING_VALUES or resampled_values > MAX_RECORDING_VALUES:
        raise ValueError("Whole-recording preprocessing exceeds the 64-million-value budget; export a shorter self-contained recording first")


def _check_tensor(torch, value, label, maximum):
    if not torch.is_tensor(value) or value.numel() < 1 or value.numel() > maximum:
        raise ValueError(f"{label} is missing or exceeds the tensor value limit")
    if not bool(torch.isfinite(value).all().item()):
        raise ValueError(f"{label} contains non-finite values")


def _check_inputs(torch, inputs, request):
    if not isinstance(inputs, dict) or set(inputs) != ({"x"} if request["modality"] == "fmri" else {"x", "channel_positions"}):
        raise ValueError("Official processor returned unsupported input fields")
    x = inputs["x"]
    _check_tensor(torch, x, "Processed signal", MAX_INPUT_VALUES)
    if len(x.shape) != 3 or x.shape[0] != 1:
        raise ValueError("Processed signal must contain one channels-by-samples window")
    channels, samples = int(x.shape[1]), int(x.shape[2])
    patchifiers = request["tokenizer"].get("patchifiers", {})
    time_patch = patchifiers.get("time", {}).get("patch_size")
    if isinstance(time_patch, bool) or not isinstance(time_patch, int) or time_patch < 1:
        raise ValueError("Unsupported time patchifier in checkpoint")
    space = patchifiers.get("space", {})
    modality = request["modality"]
    if modality == "fmri":
        if channels != 91282 or space.get("name") != "FsLRPatches" or space.get("grid") != "glasser":
            raise ValueError("Only the released fs_LR Glasser fMRI patchifier is supported")
        # Conservative bound: 360 cortical parcels plus fewer than 664 standard
        # subcortical structures. Using 1024 overestimates this release's tokens.
        spatial_patches = 1024
    else:
        positions = inputs["channel_positions"]
        _check_tensor(torch, positions, "Channel positions", 100_000)
        if len(positions.shape) != 3 or tuple(positions.shape[:2]) != (1, channels):
            raise ValueError("Channel positions must match the processed channels")
        if modality == "fnirs":
            if channels % 2 or space.get("name") != "SourceDetectorPairs" or space.get("pairs_per_patch") != 1:
                raise ValueError("fNIRS needs consecutive HbO/HbR channel pairs and the released pair patchifier")
            spatial_patches = channels // 2
        else:
            if space.get("name") != "NonOverlapping" or space.get("patch_size") is not None:
                raise ValueError("Unsupported channel patchifier in checkpoint")
            spatial_patches = channels
    estimated_tokens = spatial_patches * math.ceil(samples / time_patch)
    if estimated_tokens > MAX_MODEL_TOKENS:
        raise ValueError("Window exceeds the conservative 8192-token inference budget; reduce its duration or channels")


def _pool_tokens(torch, tokens, dimension):
    _check_tensor(torch, tokens, "Encoder output", MAX_MODEL_TOKENS * dimension)
    if len(tokens.shape) != 3 or tokens.shape[0] != 1 or tokens.shape[2] != dimension:
        raise ValueError("Encoder output must have shape (1, tokens, selected embedding dimension)")
    token_count = int(tokens.shape[1])
    if not 1 <= token_count <= MAX_MODEL_TOKENS:
        raise ValueError("Encoder token count is outside the inference budget")
    pooled = tokens.detach().to(device="cpu", dtype=torch.float64).mean(dim=1)[0].tolist()
    if len(pooled) != dimension or any(not math.isfinite(value) or abs(value) > MAX_EMBEDDING_MAGNITUDE for value in pooled):
        raise ValueError("Pooled embedding contains unsupported or non-finite values")
    return token_count, pooled


def run_embedding(**kwargs):
    """Run the pinned official processor and encoder on an existing local file.

    ``checkpoint_revision`` is the operator's snapshot declaration; content
    hashes identify the bytes actually read. Neither is a device attestation.
    """
    request = validate_request(**kwargs)
    paths = (request["source"], request["config_path"], request["weights_path"])
    hashes = tuple(_hash_file(path) for path in paths)
    if hashes[1] != request["parsed_config_sha256"]:
        raise ValueError("Checkpoint configuration changed after validation; no inference was started")
    source_bytes = paths[0].stat().st_size
    started = time.monotonic()
    with offline_execution():
        torch, upstream = _load_runtime()
        if request["compute_device"] == "cuda" and not torch.cuda.is_available():
            raise RuntimeError("CUDA was selected but is unavailable; no CPU fallback was performed")
        duration = _recording_duration(request)
        if not math.isfinite(duration) or any(start + request["duration"] > duration + 1e-8 for start in request["starts"]):
            raise ValueError("A requested window extends beyond the recording")
        # The pinned API uses `device` for modality and `.to` for CPU/CUDA.
        # A local snapshot must not be combined with upstream's revision option.
        processor = upstream.load_processor(str(request["snapshot"]), device=request["modality"])
        encoder = upstream.load_encoder(str(request["snapshot"]), device=request["modality"], progress=False).eval().to(request["compute_device"])
        windows = []
        with torch.inference_mode():
            for index, start in enumerate(request["starts"]):
                inputs = processor(str(request["source"]), starts=[start - request["offset"]], duration=request["duration"])
                _check_inputs(torch, inputs, request)
                token_count, pooled = _pool_tokens(torch, encoder(**inputs), MODEL_DIMS[request["size"]])
                windows.append({"index": index, "startS": start, "durationS": request["duration"], "tokenCount": token_count, "embedding": pooled})
    if tuple(_hash_file(path) for path in paths) != hashes:
        raise ValueError("Recording or checkpoint changed during inference; no receipt was accepted")
    elapsed = (time.monotonic() - started) * 1000
    if not math.isfinite(elapsed) or not 0 <= elapsed <= 604800000:
        raise RuntimeError("Execution duration is outside the receipt bounds")
    return {
        "schemaVersion": SCHEMA_VERSION,
        "source": {"recordingId": request["recording_id"], "sha256": hashes[0], "modality": request["modality"], "kind": request["kind"], "clockId": request["clock_id"], "fileBytes": source_bytes},
        "model": {"id": f"facebook/universal-brain-{request['size']}", "size": request["size"], "revision": request["revision"], "codeRevision": CODE_REVISION, "configSha256": hashes[1], "weightsSha256": hashes[2], "codeLicense": "MIT", "weightsLicense": "CC-BY-NC-4.0", "embeddingDim": MODEL_DIMS[request["size"]]},
        "processing": {"pipeline": "universal_brain.load_processor", "pooling": "mean_tokens", "computeDevice": request["compute_device"], "packageVersion": PACKAGE_VERSION, "elapsedMs": elapsed},
        "usage": {"researchOnly": True, "commercialUse": False, "permittedUseConfirmed": True, "dataUseConfirmed": True, "controlAllowed": False},
        "execution": {"backend": "universal_brain", "inferenceExecuted": True},
        "windows": windows,
    }


def write_receipt(receipt, output, *, protected_paths=()):
    """Create a complete JSON file atomically; never replace an existing file."""
    destination = Path(output).expanduser().absolute()
    if destination.exists() or destination.is_symlink():
        raise ValueError("Output already exists; select a new filename")
    if destination.resolve() in {Path(path).resolve() for path in protected_paths}:
        raise ValueError("Output cannot replace a recording or checkpoint")
    if not destination.parent.is_dir():
        raise ValueError("Output directory must already exist")
    payload = json.dumps(receipt, allow_nan=False, separators=(",", ":"), ensure_ascii=True) + "\n"
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=destination.parent, prefix=".neural-receipt-", delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(payload)
            stream.flush()
            os.fsync(stream.fileno())
        # Hard-link creation is atomic and fails if another process creates the
        # destination. Unlike os.replace, this never overwrites a new file.
        os.link(temporary, destination)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def main(argv=None):
    parser = argparse.ArgumentParser(description="Offline Universal Brain Model recording-to-embedding receipt. Optional local checkpoint; no decoding or control.")
    parser.add_argument("--recording", required=True, help="Self-contained recording file, at most 1 GiB")
    parser.add_argument("--checkpoint-dir", required=True, help="Existing local release snapshot; no downloads")
    parser.add_argument("--checkpoint-revision", required=True, help="Operator-declared exact 40-character snapshot revision")
    parser.add_argument("--size", choices=MODEL_DIMS, default="tiny")
    parser.add_argument("--modality", choices=MODALITIES, required=True)
    parser.add_argument("--recording-id", required=True, help="Pseudonymous recording identifier")
    parser.add_argument("--clock-id", required=True, help="Recording sample-clock identifier")
    parser.add_argument("--starts", type=float, nargs="+", required=True, help="1–64 ascending window starts in recording seconds")
    parser.add_argument("--duration", type=float, help="Window duration in seconds; defaults to 8, or 16 for fMRI/fNIRS")
    parser.add_argument("--kind", choices=("recorded", "synthetic"), default="recorded")
    parser.add_argument("--compute-device", choices=("cpu", "cuda"), default="cpu")
    parser.add_argument("--permitted-use-confirmed", action="store_true", help="Confirm rights permit this exact use; research mode does not grant a license")
    parser.add_argument("--data-use-confirmed", action="store_true", help="Confirm authorization to process this recording")
    parser.add_argument("--output", required=True, help="New JSON filename in an existing directory")
    values = vars(parser.parse_args(argv))
    output = values.pop("output")
    try:
        if Path(output).exists() or Path(output).is_symlink():
            raise ValueError("Output already exists; select a new filename")
        receipt = run_embedding(**values)
        write_receipt(receipt, output, protected_paths=[values["recording"], Path(values["checkpoint_dir"]) / "config.json", Path(values["checkpoint_dir"]) / "model.safetensors"])
    except (ValueError, RuntimeError, OSError, ImportError) as error:
        print(f"Neural embedding failed: {error}", file=sys.stderr)
        return 2
    print(f"Created {len(receipt['windows'])} embedding windows. Imported receipts remain declarations until independently reproduced.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
