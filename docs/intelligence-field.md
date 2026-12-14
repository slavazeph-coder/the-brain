# Review a recorded PiPER transfer

Compare an independently recorded tool position and gripper state against a [Robot Lab](robot-intelligence.md) proposal. The review runs offline, reads seven local files and prints a JSON report. It has no robot transport and writes nothing to the account.

Only the base [PiPER position model](intelligence-piper.md) is supported. The reference is the common closed-finger origin at local z = 0.13503 m on link6. PiPER-H, replacement hands and other tool references require their own models. The review rejects them.

## Run a comparison

From the repository root with the Robot Lab dependencies installed, pass the comparison limits for the study. The values below illustrate the file format and command. They have no hardware safety meaning.

```bash
python -m robotics.intelligence.field /data/transfer-17 --tolerance-mm 3 --jitter-ms 5
```

| Exit | Meaning |
| --- | --- |
| 0 | An operator-reported recording matches the comparison criteria. A human must still review the evidence. |
| 2 | Missing or invalid evidence, unsupported hardware, failed simulation or a proposal that cannot be reproduced exactly. |
| 3 | See `reasons` for mismatches, incomplete samples, intervention, unsuccessful outcome or a fixture. |

Every report sets `physical_validated` and `dispatch_allowed` to false. A matching tool position gives no evidence of link clearance, orientation, continuous motion between observations, payload retention or real-world readiness. The observer must check actual pickup, transport and release independently.

## Assemble the private evidence directory

Keep the directory outside version control. The six JSON files must each be at most 4 MiB. Preserve the original Python JSON numbers in the site and receipt. Hash files as exact bytes, including any newline. Every evidence file must be nonempty and regular. File symlinks are rejected.

1. Save the original **request.json** with the fields sent to `/v1/plans`, including `robot`, `site_id`, `revision`, `task`, `start` and `base_m`. Only local PiPER requests with a fresh grip simulation and no camera input or capture timestamp are supported.
2. Save **receipt.json** from `arm.get_plan(plan_id)` and **site.json** from `arm.scene()` using the authenticated SDK. Both snapshots must report `current: true`. The offline tool checks those claims for internal consistency. It cannot independently query the current site.
3. Save **calibration.json** from the calibration record. Use the same aligned arm base as the proposal. Supply a right-handed, row-major 4×4 sensor-to-site transform for column vectors in metres. Report a positive position uncertainty bound in millimetres and the validity window in Unix milliseconds.
4. Save **trace.json** with the actual tracker observations. Use one sample at the start and one at each 50 ms proposal step. Preserve missing observations, gaps and interruptions. Do not fill them from the proposal.
5. Retain the independent observation, such as video or a recording log, as **evidence.bin** up to 64 MiB. The tool checks its digest. It does not interpret the contents.
6. Save **outcome.json** from the observer with all interventions, including any assistance on a completed transfer.

The following Python illustrates packaging existing records. It assumes the original request, current SDK snapshots, calibration, trace, observer report and binary evidence have already been collected. Use a fresh directory.

```python
from pathlib import Path
from robotics.localization.contracts import encode, sha

root = Path("/data/transfer-17")
root.mkdir(mode=0o700)
def save(name, value):
    raw = encode(value)
    (root / name).write_bytes(raw)
    return sha(raw)

save("request.json", request)
save("site.json", site)
save("receipt.json", receipt)
cal_hash = save("calibration.json", calibration)
trace_hash = save("trace.json", {**trace, "calibration_sha256": cal_hash})
(root / "evidence.bin").write_bytes(evidence_bytes)
save("outcome.json", {**outcome, "trace_sha256": trace_hash,
                      "evidence_sha256": sha(evidence_bytes)})
```

### Required recorder fields

| File | Fields |
| --- | --- |
| Calibration | `device`, `sensor_id`, `site_id`, `revision`, `scene_sha256`, `base_m`, `site_from_sensor`, `uncertainty_mm`, `valid_from_ms`, `valid_until_ms` |
| Trace | `origin`, `device`, `sensor_id`, `calibration_sha256`, `plan_id`, `request_sha256`, `result_sha256`, `started_ms`, `samples` |
| Outcome | `observer_id`, `trace_sha256`, `evidence_sha256`, `status`, `interventions` |

- Both device records must independently identify the same `variant`, `serial`, `firmware` and `tool`. The supported values are `PiPER` and `agilex_piper_finger_origin` for variant and tool. Use identifiers of 1–96 ASCII letters, digits, periods, underscores or hyphens beginning with a letter or digit.
- The trace origin is `operator_recording` or `fixture`. The three plan identifiers come from the original receipt. Start time is Unix milliseconds on the proposal clock. The entire recording must follow proposal creation, fit the calibration window and end by review time.
- Each sample has `elapsed_ms` as integer milliseconds from zero, `xyz_m` as the measured three-vector in sensor coordinates and `closed` as a measured boolean. Jitter must be below 25 ms. The reviewer compares by index without time warping. A count mismatch keeps the comparison of the available prefix and flags the record.
- Observer status is `success`, `failed`, `intervened` or `inconclusive`. Each intervention includes `elapsed_ms` and a `kind` of `stop`, `manual_assist`, `restart` or `other`. Use an empty array for an uninterrupted observation.

The comparison replays the native planner, grip and reach checks, excluding only measured inference latency from equality. Any mismatch with the exact native result stops review. The worst sampled Euclidean error plus declared measurement uncertainty must fit the chosen tolerance. The report omits commands, raw telemetry, device serial number and observer ID. Its `bundle_sha256` links the seven file digests. Preserve the report with the original evidence and comparison limits. A digest cannot authenticate a device, calibrator, site revision or witness.

Run `python -m pytest -q tests/intelligence/test_field.py` to reproduce the SDK, native replay, timing, calibration and tamper checks. The tests use the 57-position workshop simulation and authored measurements with a known 0.5 mm offset. No physical PiPER recording has been qualified.
