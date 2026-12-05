import importlib.util
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
CLI = ROOT / 'scripts/world-refill/refill_capture.py'
spec = importlib.util.spec_from_file_location('refill_capture', CLI)
capture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(capture)

NOW = 1800000000000
FLIP = [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, -1, 1, 0, 0, 0, 1]
WORLD = [0, -1, 0, 2, 1, 0, 0, 3, 0, 0, 1, 4, 0, 0, 0, 1]


def site():
    return {'site': 'Test', 'referenceId': 'batch-1', 'references': {
        'tempToleranceC': 1, 'fillMin': 100, 'fillMax': 120, 'referenceTempC': 21, 'vocMaxDelta': 20},
        'map': {'frame': 'bench', 'survey': 'survey-1', 'bays': {
            'bay-2': {'tagId': 7, 'tagSizeM': .08, 'worldFromTag': WORLD}}}}


def event(sense='sight', source='scrubber', value=None, **extra):
    return {'id': sense, 'source': source, 'sense': sense, 'bay': 'bay-2', 'atMs': NOW-20,
            'instrument': 'bench', 'calibration': 'setup-1', 'value': {'tag': 'bay-2'} if value is None else value, **extra}


def freeze(*rows, config=None):
    return capture.compose(config or site(), 'bay-2', NOW, [json.dumps(r).encode() + b'\n' for r in rows])


class CaptureTest(unittest.TestCase):
    def test_survey_and_camera_transform(self):
        sight = event(value={'tag': 'bay-2', 'cameraFromTag': FLIP})
        run = freeze(sight)
        self.assertEqual(run['mapPose']['positionM'], [2, 3, 5])
        self.assertEqual(run['mapPose']['worldFromCamera'][:4], [0, 1, 0, 2])
        self.assertEqual(run['mapPose']['atMs'], sight['atMs'])
        self.assertEqual(run['observations'][0]['mapPose']['observationId'], 'sight')
        self.assertEqual(len(run['captureSha256']), 64)
        self.assertNotIn('mapPose', freeze(event()))
        c = site()
        c.pop('map')
        self.assertNotIn('mapPose', freeze(sight, config=c))
        peer = freeze({**sight, 'source': 'courier'})
        self.assertIn('mapPose', peer['observations'][0])
        self.assertNotIn('mapPose', peer)

    def test_map_survey_plan_axes_and_tied_latest_frames(self):
        c = site()
        c['map']['planAxes'] = ['x', 'z']
        sight = event(value={'tag': 'bay-2', 'cameraFromTag': FLIP})
        run = freeze(sight, {**sight, 'id': 'tie'}, config=c)
        self.assertEqual(run['mapSurvey']['planAxes'], ['x', 'z'])
        self.assertEqual(run['mapSurvey']['bays'], [{'bay': 'bay-2', 'positionM': [2, 3, 4]}])
        self.assertNotIn('mapPose', run)
        self.assertNotIn('planAxes', freeze(sight)['mapSurvey'])
        c['map']['planAxes'] = ['x', 'x']
        with self.assertRaisesRegex(ValueError, 'planAxes'):
            freeze(sight, config=c)

    def test_encoded_output_limit(self):
        with tempfile.TemporaryDirectory() as name:
            with self.assertRaisesRegex(ValueError, 'exceeds import limit'):
                capture.write_output(str(Path(name)/'unused.json'), {'note': 'x'*capture.MAX_RUN_BYTES})

    def test_rejects_reflected_scaled_or_behind_camera(self):
        for offset, new_value in [(0, -1), (0, 1.1), (12, .2), (11, -1)]:
            near = FLIP.copy()
            near[offset] = new_value
            with self.subTest(offset=offset, new_value=new_value), self.assertRaises(ValueError):
                freeze(event(value={'tag': 'bay-2', 'cameraFromTag': near}))

    def test_preserves_all_channels_and_sample_clock(self):
        rows = [event(), event('hearing', 'dock', {'tag': ''}), event('touch', 'dock', {'seated': False}),
                event('taste', 'dock', {'conductivityUsCm': 22.3, 'tempC': 19.8}),
                event('smell', 'courier', {'index': 107, 'baseline': 83, 'temperatureC': 21.2})]
        run = freeze(*rows)
        self.assertEqual(run['observations'], rows)
        self.assertEqual(run['atMs'], NOW)
        self.assertEqual(run['origin'], 'recorded')

    def test_malformed_measurements_and_duplicates(self):
        for row in [event(atMs=NOW+1), event(atMs=True), event(calibration=None), event(origin='simulated'),
                    event('touch', 'courier', {'seated': True}), event('touch', 'dock', {'seated': 'false'}),
                    event('smell', 'courier', {'index': 0, 'baseline': 28}),
                    event('taste', 'dock', {'conductivityUsCm': -1, 'tempC': 30})]:
            with self.subTest(row=row), self.assertRaises(ValueError):
                freeze(row)
        with self.assertRaisesRegex(ValueError, 'duplicate observation'):
            freeze(event(), event())
        for raw in ('{"a":true,"a":false}', '[NaN]'):
            with self.assertRaises(ValueError):
                capture.read_json(raw)

    def test_instrument_input_file_and_failed_retry(self):
        with tempfile.TemporaryDirectory() as name:
            folder = Path(name)
            config, run = folder/'s.json', folder/'run.json'
            config.write_text(json.dumps(site()))
            args = [sys.executable, str(CLI), 'compose', '--config', str(config), '--bay', 'bay-2',
                    '--at-ms', str(NOW), '--output', str(run)]
            result = subprocess.run(args, input=json.dumps(event()), text=True, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            original = run.read_bytes()
            result = subprocess.run(args, input='{"id":', text=True, capture_output=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(run.read_bytes(), original)
            self.assertIn('line 1', result.stderr)

    @unittest.skipUnless(importlib.util.find_spec('cv2'), 'optional OpenCV 4.7+ image detector')
    def test_real_detector_on_synthetic_marker_frame(self):
        import cv2
        import numpy as np
        from types import SimpleNamespace
        c = site()
        c['camera'] = {'sizePx': [400, 400], 'intrinsics': [500, 500, 199.5, 199.5],
                       'distortion': [0, 0, 0, 0, 0], 'instrument': 'cam', 'calibration': 'bench', 'maxReprojectionPx': 1}
        with tempfile.TemporaryDirectory() as name:
            path = Path(name)/'tag.png'
            page = np.full((400, 400), 255, dtype=np.uint8)
            family = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_APRILTAG_36h11)
            page[100:300, 100:300] = cv2.aruco.generateImageMarker(family, 7, 200)
            cv2.imwrite(str(path), page)
            args = SimpleNamespace(image=path, id='frame', source='scrubber', bay='bay-2', at_ms=NOW)
            row = capture.sight_from_frame(args, c)
            self.assertEqual(row['value']['tag'], 'bay-2')
            self.assertTrue(math.isclose(row['value']['cameraFromTag'][11], .2, abs_tol=.005))
            self.assertIn('mapPose', freeze(row, config=c))
            page.fill(255)
            cv2.imwrite(str(path), page)
            self.assertEqual(capture.sight_from_frame(args, c)['value']['tag'], '')


if __name__ == '__main__':
    unittest.main()
