#!/usr/bin/env python3
"""Rerun appearance repair and score a frozen, separately held-out photograph."""
from __future__ import annotations

import argparse
import hashlib
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from robotics.world_worker.demo_replay import read_json


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def snapshot(path, maximum):
    require(path.is_file() and not path.is_symlink() and 0 < path.stat().st_size <= maximum,
            'Qualification needs bounded regular evidence files.')
    with path.open('rb') as stream:
        raw = stream.read(maximum + 1)
    require(0 < len(raw) <= maximum, 'Qualification evidence changed size while reading.')
    return raw


def json_snapshot(raw):
    def unique_keys(items):
        result = {}
        for key, value in items:
            require(key not in result, 'Duplicate evidence JSON keys.')
            result[key] = value
        return result
    value = json.loads(raw, object_pairs_hook=unique_keys)
    # Reject Infinity, NaN and numeric overflow before any score is computed.
    json.dumps(value, allow_nan=False)
    require(isinstance(value, dict), 'Qualification evidence must be a JSON object.')
    return value


def metrics(prediction, truth, mask):
    count = int(mask.sum())
    if not count:
        return {'pixels': 0, 'mse': None, 'mae': None, 'psnrDb': None, 'exactMatch': None}
    difference = prediction[mask].astype(np.float64) - truth[mask].astype(np.float64)
    mse = float(np.mean(difference**2))
    return {'pixels': count, 'mse': mse, 'mae': float(np.mean(np.abs(difference))),
            'psnrDb': 10 * math.log10(255**2 / mse) if mse else None, 'exactMatch': mse == 0}


def qualify(source, input_path, holdout_path):
    source, input_path, holdout_path = map(Path, (source, input_path, holdout_path))
    # Parse, hash and replay the very same snapshots. Reading JSON and hashing its
    # path separately can otherwise attach one document's score to another's hash.
    input_raw = snapshot(input_path, 48 * 1024**2)
    holdout_raw = snapshot(holdout_path, 48 * 1024**2)
    source_raw = snapshot(source, 64 * 1024**2)
    input_doc = json_snapshot(input_raw)
    require(input_doc.get('schema') == 'brainsnn.appearance-repair.v1', 'Qualification needs the original repair input, not an edited result.')
    held = json_snapshot(holdout_raw)
    required = {'schema', 'targetId', 'width', 'height', 'rgb', 'inputSha256', 'sourceSha256', 'referenceIds'}
    require(required <= set(held) and not set(held) - required - {'origin', 'originalImageSha256'}, 'Unexpected held-out manifest fields.')
    require(held['schema'] == 'brainsnn.appearance-repair-holdout.v1', 'Invalid held-out schema.')
    input_hash, source_hash, holdout_hash = digest(input_raw), digest(source_raw), digest(holdout_raw)
    require(held['inputSha256'] == input_hash and held['sourceSha256'] == source_hash, 'Held-out split is bound to different input or source bytes.')
    target = input_doc['target']
    width, height = target['width'], target['height']
    require(type(width) is int and type(height) is int and 0 < width * height <= 262_144, 'Invalid target dimensions.')
    require(held['targetId'] == target['id'] and (held['width'], held['height']) == (width, height), 'Held-out camera or raster dimensions do not match.')
    references = input_doc['views']
    require(held['referenceIds'] == sorted(view['id'] for view in references) and target['id'] not in held['referenceIds'],
            'Frozen reference split differs from the repair inputs.')
    rgb = held['rgb']
    require(isinstance(rgb, list) and len(rgb) == width * height * 3 and all(type(value) is int and 0 <= value <= 255 for value in rgb),
            'Held-out RGB must be an exact bounded sRGB8 array.')
    truth = np.asarray(rgb, dtype=np.uint8).reshape(-1, 3)
    require(rgb != target['rgb'], 'An unchanged target photograph cannot serve as the degraded render.')
    for view in references:
        require(not (view['width'] == width and view['height'] == height and view['rgb'] == rgb),
                'Held-out target pixels leaked into the reference pool.')
        require(not np.allclose(view['worldFromCamera'], target['worldFromCamera'], atol=1e-9, rtol=0),
                'Held-out camera pose leaked into the reference pool.')
    with tempfile.TemporaryDirectory(prefix='brainsnn-appearance-qualification-') as temporary:
        output = Path(temporary) / 'replayed'
        frozen_source, frozen_input = Path(temporary) / ('source' + source.suffix), Path(temporary) / 'input.json'
        frozen_source.write_bytes(source_raw)
        frozen_input.write_bytes(input_raw)
        completed = subprocess.run(['node', str(Path(__file__).with_name('run.mjs')), '--source', str(frozen_source),
                                    '--input', str(frozen_input), '--out', str(output)], capture_output=True, text=True, timeout=180)
        require(completed.returncode == 0, completed.stderr.strip() or 'The shared appearance engine could not reproduce the input.')
        run = read_json(output / 'run.json', maximum=8 * 1024**2)
        require(run['inputSha256'] == input_hash and run['source']['sha256'] == source_hash
                and run['source']['bytes'] == len(source_raw) and (run['width'], run['height']) == (width, height),
                'Replayed engine identity differs from the frozen qualification inputs.')
        def artifact(name, channels):
            raw = (output / name).read_bytes()
            require(len(raw) == width * height * channels and digest(raw) == run['artifacts'][name]['sha256'],
                    'Replayed raster output has an invalid identity or dimension.')
            return np.frombuffer(raw, dtype=np.uint8).reshape(-1, channels) if channels > 1 else np.frombuffer(raw, dtype=np.uint8)
        original, repaired = artifact('original.rgb', 3), artifact('repaired.rgb', 3)
        accepted = artifact('accepted.u8', 1) > 0
        conflict = artifact('conflict.u8', 1)
        conflicted = (conflict > 0) & ~accepted
        unsupported = ~(accepted | conflicted)
        require(np.array_equal(original[~accepted], repaired[~accepted]), 'Repair changed a pixel without accepted source evidence.')
        regions = {}
        for name, mask in [('all', np.ones(width * height, dtype=bool)), ('acceptedEvidence', accepted),
                           ('conflictingEvidence', conflicted), ('unsupported', unsupported)]:
            before, after = metrics(original, truth, mask), metrics(repaired, truth, mask)
            regions[name] = {'original': before, 'repaired': after,
                             'mseImprovement': before['mse'] - after['mse'] if before['pixels'] else None}
        require(digest(snapshot(input_path, 48 * 1024**2)) == input_hash and digest(snapshot(source, 64 * 1024**2)) == source_hash
                and digest(snapshot(holdout_path, 48 * 1024**2)) == holdout_hash, 'Qualification inputs changed during replay.')
        return {'schema': 'brainsnn.appearance-repair-qualification.v1', 'sourceSha256': source_hash,
                'inputSha256': input_hash, 'holdoutSha256': holdout_hash, 'targetId': target['id'],
                'referenceIds': held['referenceIds'], 'originDeclared': held.get('origin', 'unknown'),
                'metricsConvention': 'per-pixel sRGB8 channels; PSNR uses peak255; exact-match PSNR is null',
                'regions': regions, 'acceptedCoverage': float(accepted.mean()),
                'unacceptedPixelsUnchanged': True, 'targetExcludedFromRepair': True,
                'modelExecuted': False, 'realSourceIndependentlyAuthenticated': False,
                'physicalGeometryValidated': False, 'photorealisticQualityEstablished': False,
                'replayedSummary': run['summary']}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('source', 'input', 'holdout', 'out'):
        parser.add_argument('--' + name, type=Path, required=True)
    args = parser.parse_args()
    try:
        report = qualify(args.source, args.input, args.holdout)
        with args.out.open('x', encoding='utf-8') as stream:
            json.dump(report, stream, indent=2, allow_nan=False)
            stream.write('\n')
        print(json.dumps({'report': str(args.out), 'acceptedCoverage': report['acceptedCoverage'],
                          'acceptedEvidence': report['regions']['acceptedEvidence']}))
    except (ValueError, OSError, TypeError, KeyError, subprocess.TimeoutExpired) as error:
        print(f'Appearance qualification refused: {error}', file=sys.stderr)
        return 2
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
