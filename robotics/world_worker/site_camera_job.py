"""Run the fixed-camera ONNX detector on one original private worker upload."""
import argparse
import json
from pathlib import Path
import re
import sys

if __package__ in (None, ''):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from robotics.site_camera_detector import capture
from robotics.site_camera_detector.model import PROVIDERS
from robotics.world_worker.reconstruction_comparison import read_json


OPTIONS_KIND = 'site-camera-options'
ARTIFACT = 'site-camera-observations.json'
SCHEMA = 'brainsnn.site-camera-request.v1'
MAX_OPTIONS = 8192
UTC = re.compile(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,3})?Z')


def validate_options(options, name='capture.jpg'):
    fields = {'schema', 'cameraId', 'viewId', 'visitId', 'captureStartUtc', 'intervalSeconds', 'maxFrames'}
    if not isinstance(options, dict) or set(options) != fields or options.get('schema') != SCHEMA:
        raise ValueError('Supply exactly the fixed-camera request fields for schema ' + SCHEMA + '.')
    if not isinstance(options['captureStartUtc'], str) or not UTC.fullmatch(options['captureStartUtc']):
        raise ValueError('Supply the operator capture start in UTC with Z and at most millisecond precision.')
    capture.validate_options(name, options['cameraId'], options['viewId'], options['visitId'],
                             options['captureStartUtc'], 'cpu', 0.05, options['intervalSeconds'], options['maxFrames'])
    if options['intervalSeconds'] > 86400:
        raise ValueError('The upload sampling interval is limited to one day.')
    return options


def validate_upload(path, kind):
    if kind != OPTIONS_KIND:
        raise ValueError('Unknown fixed-camera options kind.')
    return validate_options(read_json(path, MAX_OPTIONS))


def validate_request_inputs(rows, *, has_source):
    kinds = sorted(kind for kind, _ in rows)
    if has_source or kinds not in (['image', OPTIONS_KIND], [OPTIONS_KIND, 'video']):
        raise ValueError('Fixed-camera detection requires one image or video and one request, with no prior job.')
    inputs = dict(rows)
    media_kind = 'image' if 'image' in inputs else 'video'
    name = inputs[media_kind]
    expected = capture.IMAGE_TYPES if media_kind == 'image' else capture.VIDEO_TYPES
    if not isinstance(name, str) or Path(name).suffix.lower() not in expected:
        raise ValueError('The original capture filename must match its declared media kind.')
    return media_kind, validate_options(inputs[OPTIONS_KIND], name)


def run(request, model, provider):
    if not isinstance(request, dict) or request.get('schema') != 'brainsnn.adapter.v1':
        raise ValueError('Expected the World Builder adapter manifest.')
    rows = request.get('inputs')
    if not isinstance(rows, list) or len(rows) != 2 or any(not isinstance(row, dict) for row in rows):
        raise ValueError('Expected exactly two worker inputs.')
    checked, media_path = [], None
    for row in rows:
        kind = row.get('kind')
        path = Path(row.get('path', ''))
        if not path.is_absolute() or path.is_symlink() or not path.is_file():
            raise ValueError('Each input must name an absolute regular worker file.')
        if kind == OPTIONS_KIND:
            checked.append((kind, validate_upload(path, kind)))
        elif kind in ('image', 'video'):
            checked.append((kind, row.get('name')))
            media_path = path
        else:
            raise ValueError('Unexpected capture input kind.')
    kind, options = validate_request_inputs(checked, has_source='source' in request)
    output = Path(request.get('output_dir', ''))
    if not output.is_absolute() or output.is_symlink() or not output.is_dir():
        raise ValueError('Expected the private worker output directory.')
    report = capture.assemble(media_path, options['cameraId'], options['viewId'], options['visitId'],
                              options['captureStartUtc'], model, provider, 0.05, options['intervalSeconds'],
                              options['maxFrames'], source_name=dict(checked)[kind])
    capture.write_report(report, output / ARTIFACT)
    (output / 'manifest.json').write_text(json.dumps({'artifacts': [{'name': ARTIFACT, 'kind': 'observations'}]}))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input-manifest', required=True, type=Path)
    parser.add_argument('--model', required=True, type=Path)
    parser.add_argument('--provider', required=True, choices=PROVIDERS)
    args = parser.parse_args()
    run(read_json(args.input_manifest, 32 * 1024), args.model, args.provider)
