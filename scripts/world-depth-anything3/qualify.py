#!/usr/bin/env python3
"""Execute pinned local DA3 on its two published SOH photographs and verify artifacts.

No weights or images are downloaded by this script. This proves execution and
artifact interoperability, not physical accuracy, speedup, or production rollout.
"""
from __future__ import annotations
import argparse
import hashlib
import importlib.metadata
import json
from pathlib import Path
import platform
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from robotics.world_worker import camera_frames, depth_anything3


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-dir', required=True, type=Path)
    parser.add_argument('--model-dir', required=True, type=Path)
    parser.add_argument('--out', required=True, type=Path)
    parser.add_argument('--device', choices=('cpu', 'cuda'), default='cpu')
    parser.add_argument('--model', choices=('small', 'base'), default='small')
    parser.add_argument('--process-res', type=int, default=252)
    args = parser.parse_args(argv)
    pins = depth_anything3.preflight(args.source_dir, args.model_dir, args.model)
    out = args.out.absolute(); out.mkdir(parents=True, exist_ok=False)
    photos = [args.source_dir.resolve()/'assets/examples/SOH'/name for name in ('000.png', '010.png')]
    request = {'schema': 'brainsnn.adapter.v1', 'output_dir': str(out/'output'),
               'inputs': [{'name': p.name, 'kind': 'image', 'path': str(p)} for p in photos]}
    (out/'request.json').write_text(json.dumps(request, indent=2)+'\n')
    started = time.monotonic()
    result = depth_anything3.run(request, source_dir=args.source_dir, model_dir=args.model_dir,
        model=args.model, device=args.device, process_res=args.process_res)
    ledger = camera_frames.load_record(out, ledger_path=out/'output/camera-frames.json')
    if len(ledger['frames']) != 2 or not result['inference_executed'] or result['metric_verified']:
        raise RuntimeError('Actual model execution or complete camera binding was not established.')
    operation_seconds = time.monotonic() - started
    receipt = {'schema': 'brainsnn.da3-execution.v1', 'inferenceExecuted': True,
        'physicalAccuracyQualified': False, 'productionDeployed': False,
        'fixture': 'Two original SOH photographs in the pinned official source checkout',
        'sourceUrl': f'https://github.com/ByteDance-Seed/Depth-Anything-3/tree/{depth_anything3.SOURCE_REVISION}/assets/examples/SOH',
        **pins, 'device': args.device, 'processResolution': args.process_res,
        'python': platform.python_version(),
        'dependencies': {name: importlib.metadata.version(name) for name in
            ('torch', 'torchvision', 'numpy', 'opencv-python-headless', 'Pillow', 'huggingface-hub', 'safetensors')},
        'adapterSha256': depth_anything3.file_hash(Path(depth_anything3.__file__)),
        'operationSeconds': operation_seconds,
        'operationScope': 'Adapter preflight, source preparation, model import/load/inference, consistency filtering and artifact verification; excludes CLI startup and receipt serialization.',
        'modelStageSeconds': result['elapsed_seconds'], 'modelStageScope': result['time_scope'],
        'precision': result['precision'], 'registeredFrames': len(ledger['frames']),
        'previewPoints': result['preview_points'], 'viewCounts': result['view_counts'], 'consistency': result['consistency'],
        'sources': result['sources'], 'artifacts': [camera_frames.file_record(out, out/'output'/name)
            for name in ('manifest.json', 'reconstruction.json', 'reconstruction.ply', 'camera-frames.json', 'cameras.json', 'depth-predictions.npz')]}
    (out/'execution.json').write_text(json.dumps(receipt, indent=2, allow_nan=False)+'\n')
    print(json.dumps(receipt, indent=2))


if __name__ == '__main__':
    main()
