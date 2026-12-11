"""Native DA3 inference on the comparison harness's unchanged prepared frames.

Only images and capture provenance are passed to the predictor. Annotations,
reference distances and other engines' cameras are never predictor inputs.
"""
from __future__ import annotations

from pathlib import Path

from . import comparison_measurements as measurements
from . import reconstruction_comparison as comparison


def run(case, out, capture, *, source_dir, model_dir, model='small', device='cpu', process_res=252):
    if source_dir is None or model_dir is None:
        raise RuntimeError('Depth Anything 3 needs --da3-source and --da3-model-dir; no downloads are performed.')
    # Import the native backend only for this optional arm; CPU COLMAP and the
    # benchmark's offline scoring do not acquire a PyTorch dependency.
    from . import depth_anything3

    case, out = Path(case).resolve(), Path(out)
    if comparison.validate_capture(case)['captureSha256'] != capture['captureSha256']:
        raise ValueError('DA3 input capture differs from the frozen comparison.')
    frames = capture['frames']
    paths = [case / 'frames' / frame['image'] for frame in frames]
    detail = depth_anything3.run_prepared(
        paths, out, source_dir=Path(source_dir).resolve(), model_dir=Path(model_dir).resolve(),
        model=model, device=device, process_res=process_res, preparations=frames,
        sources=capture['sources'], capture_sha256=capture['captureSha256'])
    if comparison.validate_capture(case)['captureSha256'] != capture['captureSha256']:
        raise ValueError('DA3 shared capture changed during inference.')
    cameras = comparison.read_json(out / 'cameras.json', limit=2 * 1024 ** 2)
    if cameras.get('captureSha256') != capture['captureSha256']:
        raise ValueError('DA3 cameras belong to a different capture.')
    rows = cameras.get('frames')
    if not isinstance(rows, list) or not rows or any(
            not isinstance(row, dict) or 'imageSha256' not in row
            or 'preparedToCameraPixelCenter' not in row for row in rows):
        raise ValueError('DA3 cameras need exact prepared-image hashes and pixel transforms.')
    # Validate full raster, pose, calibration and source identity even when the
    # operator did not provide physical reference annotations for scoring.
    measurements._cameras(cameras, {frame['image']: frame for frame in frames})
    if not isinstance(detail, dict) or detail.get('inferenceExecuted') is not True \
            or detail.get('metricVerified') is not False:
        raise ValueError('DA3 must retain real inference provenance and unverified scale.')
    return {**detail, 'engine': 'depth-anything-3', 'scaleBasis': 'arbitrary-units',
            'comparisonInputs': 'Exact shared JPEGs in receipt order; no reference poses, distances or annotations.',
            'referenceCamerasUsed': False, 'heldOutReferencesUsedForInference': False,
            'inputFrames': len(frames), 'registeredFrames': len(rows),
            'registrationFraction': len(rows) / len(frames),
            'metricVerified': False, 'surveyAccuracyValidated': False, 'physicalRobotValidated': False}
