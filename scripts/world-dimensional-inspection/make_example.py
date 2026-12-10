"""Generate the explicitly authored inspection example through the real native CLI.

No captured scanner data or physical accuracy result is represented by this example.
The output directory must be new. Run from any directory with --out PATH.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]


def write(path, value):
    payload = (json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + '\n').encode()
    path.write_bytes(payload)
    return hashlib.sha256(payload).hexdigest()


def generate(out):
    out = Path(out).resolve()
    out.mkdir(parents=True, exist_ok=False)
    points = []
    radius = .075
    angle = math.radians(2)
    for center_x, tilt, color in [(-.35, 0., [64, 205, 220]), (.35, angle, [242, 179, 69])]:
        for level in range(9):
            axial = -.06 + .12 * level / 8
            for index in range(96):
                theta = 2 * math.pi * index / 96
                x, y, z = radius * math.cos(theta), axial, radius * math.sin(theta)
                # Rotation around Z, then translate. Every source return is retained.
                points.append([center_x + x * math.cos(tilt) - y * math.sin(tilt),
                               .06 + x * math.sin(tilt) + y * math.cos(tilt), .15 + z, *color])
    for center_x in (-.35, .35):
        for index in range(128):
            theta = 2 * math.pi * index / 128
            points.append([center_x + radius * math.cos(theta), .35, .15 + radius * math.sin(theta), 150, 195, 255])
    for y, color in [(-.20, [130, 155, 165]), (-.05, [185, 115, 215])]:
        for i in range(21):
            for j in range(17):
                points.append([-.35 + .7 * i / 20, y, -.2 + .4 * j / 16, *color])
    cloud = {'units': 'm', 'coordinateFrame': 'right-handed-y-up',
             'source': 'Authored bore-and-face inspection example; no physical scan',
             'scale': {'source': 'authored-example', 'metresPerUnit': 1, 'selfReported': True, 'verified': False},
             'points': points}
    source_sha = write(out / 'cloud.json', cloud)
    reference = {'id': 'authored-mechanical-reference', 'revision': '1',
                 'origin': 'authored-software-fixture', 'physicalReference': False,
                 'description': 'Two 150 mm bores, two 150 mm circles and parallel planes. Bore B is intentionally tilted by 2 degrees.',
                 'diameterMetres': .15, 'centerDistanceMetres': .7,
                 'nominalAxisAngleDegrees': 0, 'faceSeparationMetres': .15}
    reference_sha = write(out / 'reference.json', reference)
    settings = {'maxRmsResidualMetres': .0005, 'maxP95ResidualMetres': .001}

    def feature(name, kind, lo, hi):
        options = dict(settings)
        if kind in ('circle', 'cylinder'):
            options['minCoverageDegrees'] = 270
        if kind == 'cylinder':
            options['minAxialSpanMetres'] = .08
        return {'id': name, 'kind': kind, 'roi': {'min': lo, 'max': hi}, 'settings': options}

    def reading(name, kind, features, nominal, tolerance, uncertainty):
        row = {'id': name, 'kind': kind, 'features': features, 'nominal': nominal,
               'tolerance': {'lower': -tolerance, 'upper': tolerance}}
        if uncertainty is not None:
            row['uncertainty'] = {'expanded': uncertainty, 'coverageFactor': 2,
                                  'basis': 'Authored example value; not a calibrated sensor uncertainty'}
        return row

    manifest = {'schema': 'brainsnn.dimensional-inspection-manifest.v1',
                'source': {'path': 'cloud.json', 'sha256': source_sha, 'units': 'm',
                           'coordinateFrame': 'right-handed-y-up', 'registered': True,
                           'inputUpAxis': 'y', 'metresPerUnit': 1, 'evidenceBasis': 'authored-regression-fixture'},
                'reference': {'id': reference['id'], 'revision': '1', 'path': 'reference.json',
                              'sha256': reference_sha, 'frozen': True},
                'features': [feature('bore-a', 'cylinder', [-.44, -.01, .06], [-.26, .14, .24]),
                             feature('bore-b', 'cylinder', [.26, -.01, .06], [.44, .14, .24]),
                             feature('circle-a', 'circle', [-.44, .345, .06], [-.26, .355, .24]),
                             feature('circle-b', 'circle', [.26, .345, .06], [.44, .355, .24]),
                             feature('face-a', 'plane', [-.36, -.205, -.21], [.36, -.195, .21]),
                             feature('face-b', 'plane', [-.36, -.055, -.21], [.36, -.045, .21])],
                'measurements': [reading('circle-diameter', 'diameter', ['circle-a'], .15, .001, .0002),
                                 reading('center-spacing', 'center-distance', ['circle-a', 'circle-b'], .7, .001, .0002),
                                 reading('axis-alignment', 'axis-angle', ['bore-a', 'bore-b'], 0, 1, .05),
                                 reading('face-separation', 'plane-separation', ['face-a', 'face-b'], .15, .001, None)]}
    write(out / 'manifest.json', manifest)
    subprocess.run([sys.executable, str(ROOT / 'robotics/world_worker/dimensional_inspection.py'),
                    '--manifest', str(out / 'manifest.json'), '--out', str(out / 'report.json')], check=True)
    return out


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', required=True, help='A new output directory')
    args = parser.parse_args()
    print(generate(args.out))
