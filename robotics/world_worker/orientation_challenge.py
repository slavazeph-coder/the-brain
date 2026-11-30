"""Build matched control/tagged inputs for the 8-of-32 phone orientation check."""
import argparse
import datetime as dt
import hashlib
from pathlib import Path
import shutil
import tempfile
import time

from PIL import Image

from ..scene_compiler.nav2_export import _publish_directory
from . import reconstruction_comparison as rc
from . import sparse_colmap


ROTATED = tuple(range(1, 32, 4))
SCHEMA = 'brainsnn.orientation-challenge.v1'


def _raster_digest(image):
    return hashlib.sha256(image.tobytes()).hexdigest()


def _prepare_pair(source, index, tmp, control, tagged):
    with Image.open(source) as parent_image:
        canonical = parent_image.convert('RGB')
    # PNG losslessly stores the decoded source pixels. Both experimental arms pass
    # through the same actual photo preparation, including its JPEG encode.
    png = tmp / 'input.png'
    canonical.save(png, format='PNG', exif=b'')
    sparse_colmap.prepare_photo(png, control)
    if index in ROTATED:
        sideways = canonical.transpose(Image.Transpose.ROTATE_90)
        exif = Image.Exif()
        exif[274] = 6
        sideways.save(png, 'PNG', exif=exif)
    sparse_colmap.prepare_photo(png, tagged)
    if rc.sha(control) != rc.sha(tagged):
        raise ValueError(f'Tagged input changed the normalized camera pixels in frame {index}.')
    return {'index': index, 'image': source.name, 'parentFrameSha256': rc.sha(source),
            'parentDecodedRgbSha256': _raster_digest(canonical), 'taggedExifOrientation': 6 if index in ROTATED else 1,
            'normalizedJpegSha256': rc.sha(control)}


def _header(receipt, role):
    return {'role': role, 'parentCaptureSha256': receipt['captureSha256'], 'rotatedIndices': list(ROTATED) if role == 'tagged' else [],
            'method': 'Lossless stored-PNG rotation, EXIF normalization before resize, matched JPEG encode.'}


def build(case, out):
    case, out = Path(case).resolve(), Path(out).absolute()
    parent = rc.validate_capture(case)
    if len(parent['frames']) != 32:
        raise ValueError('Orientation check requires exactly 32 prepared frames.')
    if out.exists() or out.is_symlink() or out.resolve().is_relative_to(case):
        raise ValueError('Use a fresh output directory outside the immutable source case.')
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.orientation-', dir=out.parent) as tmpdir:
        tmp = Path(tmpdir)
        stage = tmp/'bundle'
        roles = ('control', 'tagged')
        for role in roles:
            (stage/role/'frames').mkdir(parents=True)
        started = time.monotonic()
        rows = []
        for i, original in enumerate(parent['frames']):
            name = original['image']
            rows.append(_prepare_pair(case/'frames'/name, i, tmp, stage/'control/frames'/name, stage/'tagged/frames'/name))
        result = {'schema': SCHEMA, 'parentCaptureSha256': parent['captureSha256'], 'identicalPreparedFrames': len(rows),
                  'rotatedIndices': list(ROTATED), 'rasterEvidence': rows}
        for role in roles:
            arm = stage/role
            # Retain original source indices, timestamps, dimensions and transforms.
            # The reconstructed images occupy the same raster frame after normalization.
            frames = [{**row, **rc.frame_record(arm/'frames'/row['image'])} for row in parent['frames']]
            prep = {**parent['preparation'], 'orientationChallenge': _header(parent, role),
                    'challengePreparationSecondsBothArms': time.monotonic()-started}
            capture = {**parent, 'frames': frames, 'preparation': prep,
                       'createdAt': dt.datetime.now(dt.timezone.utc).isoformat()}
            capture.pop('captureSha256')
            capture['captureSha256'] = hashlib.sha256(rc.canonical(capture)).hexdigest()
            rc.write_json(arm/'capture.json', capture)
            template = {'schema':'brainsnn.comparison-annotations.v1', 'captureSha256':capture['captureSha256'],
                        'referenceBasis':'physical-readings', 'landmarks':[], 'spans':[], 'floorLandmarks':[]}
            rc.write_json(arm/'annotations.template.json', template)
            if (case/'annotate.html').is_file() and not (case/'annotate.html').is_symlink():
                shutil.copyfile(rc.ROOT/'scripts/world-demo/benchmark/comparison_annotator.html', arm/'annotate.html')
            rc.validate_capture(arm)
            result[role+'CaptureSha256'] = capture['captureSha256']
        if rc.validate_capture(case) != parent:
            raise ValueError('Parent changed during orientation challenge.')
        rc.write_json(stage/'orientation-challenge.json', result)
        _publish_directory(stage, out)
    return result


def verify(case, out):
    """Re-create the documented raster controls before accepting an experiment report."""
    case, out = Path(case), Path(out)
    parent = rc.validate_capture(case)
    report = rc.read_json(out/'orientation-challenge.json')
    if (report.get('schema') != SCHEMA or report.get('parentCaptureSha256') != parent['captureSha256']
            or report.get('rotatedIndices') != list(ROTATED) or report.get('identicalPreparedFrames') != 32
            or len(parent['frames']) != 32 or len(report.get('rasterEvidence', [])) != 32):
        raise ValueError('Invalid orientation challenge or parent capture.')
    with tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir)
        for i, original in enumerate(parent['frames']):
            row = _prepare_pair(case/'frames'/original['image'], i, tmp, tmp/'control.jpg', tmp/'tagged.jpg')
            if row != report['rasterEvidence'][i]:
                raise ValueError('Rendered challenge digest differs from original frame evidence.')
    for role in ('control', 'tagged'):
        arm = rc.validate_capture(out/role)
        if (arm['captureSha256'] != report.get(role+'CaptureSha256') or arm['sources'] != parent['sources']
                or arm['preparation'].get('orientationChallenge') != _header(parent, role)):
            raise ValueError('Orientation challenge arm has incorrect source binding.')
        for row, original, proof in zip(arm['frames'], parent['frames'], report['rasterEvidence'], strict=True):
            if row != {**original, 'sha256':proof['normalizedJpegSha256'], 'bytes':row['bytes']}:
                raise ValueError('Orientation challenge changed image pixels, film order or raster coordinates.')
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['build','verify'])
    parser.add_argument('--case', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args(argv)
    (build if args.command == 'build' else verify)(args.case, args.out)
    print(args.out/'orientation-challenge.json')


if __name__ == '__main__':
    main()
