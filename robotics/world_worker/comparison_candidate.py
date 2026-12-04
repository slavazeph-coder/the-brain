"""Score a locally exported pose candidate on existing frozen comparison frames."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import sys

from . import comparison_measurements as measurements
from . import reconstruction_comparison as comparison

SCHEMA = 'brainsnn.external-camera-candidate.v1'
SCALE_BASES = ('arbitrary-units', 'model-estimated')
_SOURCE_REVISION = re.compile(r'(?:[a-f0-9]{40}|[a-f0-9]{64})')
_SHA256 = re.compile(r'[a-f0-9]{64}')


def score_candidate(*, case, cameras, annotations, method, source_revision, scale_basis, checkpoint_sha256=()):
    if not isinstance(method, str) or not method.strip() or len(method) > 160 or not method.isprintable():
        raise ValueError('Provide a printable candidate method name within 160 characters.')
    if not isinstance(source_revision, str) or not _SOURCE_REVISION.fullmatch(source_revision):
        raise ValueError('Source revision must be a full lowercase Git commit or package SHA-256.')
    if scale_basis not in SCALE_BASES:
        raise ValueError('Declare arbitrary units or native model-estimated metres.')
    if (not isinstance(checkpoint_sha256, (list, tuple)) or len(checkpoint_sha256) > 16
            or any(not isinstance(value, str) or not _SHA256.fullmatch(value) for value in checkpoint_sha256)
            or len(set(checkpoint_sha256)) != len(checkpoint_sha256)):
        raise ValueError('Provide up to 16 distinct lowercase checkpoint SHA-256 digests.')
    if scale_basis == 'model-estimated' and not checkpoint_sha256:
        raise ValueError('At least one checkpoint SHA-256 is required for model-estimated metres.')

    case = Path(case).resolve()
    capture = comparison.validate_capture(case)
    predictions = comparison.read_json(cameras, limit=2 * 1024**2)
    marked = comparison.read_json(annotations)
    capture_sha = capture['captureSha256']
    if not isinstance(predictions, dict) or predictions.get('captureSha256') != capture_sha:
        raise ValueError('Candidate cameras must carry the exact shared capture SHA-256.')
    rows = predictions.get('frames')
    if not isinstance(rows, list) or not rows or any(
            not isinstance(row, dict) or 'imageSha256' not in row for row in rows):
        raise ValueError('Every candidate camera must carry its prepared JPEG SHA-256.')

    report = measurements.score(predictions, marked, capture, model_estimated_metres=scale_basis == 'model-estimated')
    turn_check = comparison.learned_turn_check(case, capture, predictions)
    if comparison.validate_capture(case)['captureSha256'] != capture_sha:
        raise ValueError('The shared capture changed during candidate review.')
    return {
        'schema': SCHEMA,
        'candidate': {'method': method, 'sourceRevision': source_revision, 'checkpointSha256': list(checkpoint_sha256),
                      'provenance': 'operator-declared', 'nativeScaleBasis': scale_basis},
        'captureSha256': capture_sha,
        'poseCoverage': comparison.pose_coverage(capture, predictions),
        'captureConsistency': turn_check,
        'measurementReport': report,
        'scope': 'Review of externally supplied camera poses against fixed image observations. '
                 'The measured anchor fits one scale; model-estimated scale is also reported before that fit.',
        'inferenceExecutedByBrainSNN': False,
        'inputUseAttested': False,
        'annotationsPredeclared': False,
        'promotionEligible': False,
        'metricVerified': False,
        'surveyAccuracyValidated': False,
        'physicalRobotValidated': False,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--case', type=Path, required=True)
    parser.add_argument('--cameras', type=Path, required=True)
    parser.add_argument('--annotations', type=Path, required=True)
    parser.add_argument('--method', required=True)
    parser.add_argument('--source-revision', required=True)
    parser.add_argument('--scale-basis', choices=SCALE_BASES, required=True)
    parser.add_argument('--checkpoint-sha256', action='append', default=[], help='Repeat for each licensed checkpoint used.')
    parser.add_argument('--out', type=Path, required=True, help='New local JSON report file.')
    options = vars(parser.parse_args(argv))
    out = options.pop('out')
    try:
        report = score_candidate(**options)
        serialized = json.dumps(report, indent=2, ensure_ascii=False, allow_nan=False) + '\n'
        if len(serialized.encode('utf-8')) > comparison.MAX_JSON_BYTES:
            raise ValueError('Candidate report exceeds the comparison JSON budget.')
        with out.open('x', encoding='utf-8') as stream:
            stream.write(serialized)
        print(str(out.resolve()))
    except (ValueError, OSError, RuntimeError, ImportError, OverflowError) as error:
        print(f'Candidate review error: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
