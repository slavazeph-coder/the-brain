"""Real RGB/depth decoding, registered mesh bridge, shared engine and frozen holdout."""
from __future__ import annotations

import hashlib
import importlib.util
from io import BytesIO
import json
from pathlib import Path
import struct
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]


def module(name):
    spec = importlib.util.spec_from_file_location('appearance_' + name, ROOT / 'scripts/world-appearance-repair' / (name + '.py'))
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


prepare, qualify = module('prepare'), module('qualify')


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def small_glb():
    positions = np.asarray([[-2, -2, 2], [2, -2, 2], [2, 2, 2], [-2, 2, 2]], dtype='<f4').tobytes()
    indices = np.asarray([0, 1, 2, 0, 2, 3], dtype='<u2').tobytes()
    binary = positions + indices
    doc = {'asset': {'version': '2.0'}, 'scene': 0, 'scenes': [{'nodes': [0]}], 'nodes': [{'mesh': 0}],
           'meshes': [{'primitives': [{'attributes': {'POSITION': 0}, 'indices': 1, 'mode': 4}]}],
           'buffers': [{'byteLength': len(binary)}],
           'bufferViews': [{'buffer': 0, 'byteOffset': 0, 'byteLength': len(positions)},
                           {'buffer': 0, 'byteOffset': len(positions), 'byteLength': len(indices)}],
           'accessors': [{'bufferView': 0, 'componentType': 5126, 'count': 4, 'type': 'VEC3', 'min': [-2, -2, 2], 'max': [2, 2, 2]},
                         {'bufferView': 1, 'componentType': 5123, 'count': 6, 'type': 'SCALAR'}]}
    raw = json.dumps(doc, separators=(',', ':')).encode()
    raw += b' ' * (-len(raw) % 4)
    return struct.pack('<III', 0x46546C67, 2, 28 + len(raw) + len(binary)) + struct.pack('<II', len(raw), 0x4E4F534A) + raw + struct.pack('<II', len(binary), 0x004E4942) + binary


def fixture(folder):
    mesh = folder / 'scene.glb'
    mesh.write_bytes(small_glb())
    rows, cols = np.indices((16, 16))
    frames = []
    for name, x in [('left', -.25), ('target', 0), ('right', .25)]:
        world_x = (cols - 7.5) / 16 * 2 + x
        world_y = (rows - 7.5) / 16 * 2
        rgb = np.stack((100 + 35 * world_x, 120 + 30 * world_y, 160 + 15 * world_x), axis=-1).clip(0, 255).astype(np.uint8)
        image = folder / (name + '.png')
        Image.fromarray(rgb).save(image)
        pose = [[1, 0, 0, x], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]
        frame = {'id': name, 'width': 16, 'height': 16, 'fx': 16, 'fy': 16, 'cx': 7.5, 'cy': 7.5,
                 'worldFromCamera': pose, 'rgb': {'path': image.name, 'sha256': sha(image.read_bytes())}}
        if name != 'target':
            depth = np.full((16, 16), 2, dtype='<f4')
            depth[6:10, 4:12] = 0  # source observations missing in an overlapping patch
            stream = BytesIO()
            np.lib.format.write_array(stream, depth, version=(1, 0), allow_pickle=False)
            path = folder / (name + '.npy')
            path.write_bytes(stream.getvalue())
            frame['depth'] = {'path': path.name, 'sha256': sha(path.read_bytes()), 'units': 'm', 'convention': 'camera-z'}
        frames.append(frame)
    ledger = {'schema': 'brainsnn.mesh-camera-views.v1', 'sourceGlbSha256': sha(mesh.read_bytes()),
              'poseSource': 'Authored exact translated cameras', 'scaleBasis': 'Authored metres; not field measured',
              'syntheticFixture': True, 'coordinateFrame': 'right-handed-y-up',
              'cameraAxes': 'camera-x-right-y-down-z-forward', 'poseConvention': 'camera-to-world',
              'translationUnits': 'm', 'frames': frames}
    views = folder / 'views.json'
    views.write_bytes(prepare.encoded(ledger))
    render = folder / 'render.png'
    Image.fromarray(np.full((16, 16, 3), 25, dtype=np.uint8)).save(render)
    return mesh, views, render, ledger


class AppearanceBridgeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.folder = Path(self.temp.name)
        self.mesh, self.views, self.render, self.ledger = fixture(self.folder)

    def tearDown(self):
        self.temp.cleanup()

    def prepared(self, **kwargs):
        return prepare.prepare(self.mesh, self.views, 'target', self.render, **kwargs)

    def save_ledger(self):
        self.views.write_bytes(prepare.encoded(self.ledger))

    def test_registered_camera_scaling_and_unknown_depth(self):
        source, raw, receipt, held = self.prepared(edge=8, holdout=True)
        doc = json.loads(raw)
        self.assertEqual(source, self.mesh.read_bytes())
        self.assertEqual(doc['target']['cx'], 3.5)
        self.assertEqual(doc['target']['fx'], 8)
        self.assertEqual(doc['target']['width'], 8)
        self.assertTrue(any(value is None for value in doc['views'][0]['depth']))
        self.assertFalse(receipt['heldoutPhotographUsedForRepair'])
        self.assertFalse(receipt['geometryChanged'])
        self.assertNotEqual(held['rgb'], doc['target']['rgb'])
        self.assertEqual(held['inputSha256'], sha(raw))

    def test_target_and_duplicate_reference_exclusion(self):
        for ids in (['target', 'left'], ['left', 'left']):
            with self.assertRaises(ValueError):
                self.prepared(reference_ids=ids)
        self.ledger['frames'][0]['worldFromCamera'] = self.ledger['frames'][1]['worldFromCamera']
        self.save_ledger()
        with self.assertRaisesRegex(ValueError, 'target camera pose'):
            self.prepared()

    def test_reject_target_photo_leakage_despite_changed_id_and_pose(self):
        self.ledger['frames'][0]['rgb'] = self.ledger['frames'][1]['rgb'].copy()
        self.save_ledger()
        with self.assertRaisesRegex(ValueError, 'duplicated'):
            self.prepared(holdout=True)

    def test_refuse_changed_registered_evidence_and_input_render(self):
        (self.folder / 'left.png').write_bytes((self.folder / 'target.png').read_bytes())
        with self.assertRaisesRegex(ValueError, 'SHA-256'):
            self.prepared()

    def test_malformed_depth_cannot_pass_with_rehashed_descriptor(self):
        stream = BytesIO()
        np.lib.format.write_array(stream, np.zeros((16, 16), dtype='<f8'), version=(1, 0), allow_pickle=False)
        (self.folder / 'left.npy').write_bytes(stream.getvalue())
        self.ledger['frames'][0]['depth']['sha256'] = sha(stream.getvalue())
        self.save_ledger()
        with self.assertRaisesRegex(ValueError, 'float32'):
            self.prepared()

    def test_publish_refuses_existing_directory(self):
        artifacts = self.prepared(holdout=True)
        output = self.folder / 'prepared'
        prepare.publish(output, *artifacts)
        self.assertEqual((output / 'source.glb').read_bytes(), self.mesh.read_bytes())
        with self.assertRaisesRegex(ValueError, 'new output'):
            prepare.publish(output, *artifacts)

    def test_shared_engine_and_separate_holdout_improve_observed_pixels(self):
        artifacts = self.prepared(holdout=True)
        output = self.folder / 'prepared'
        prepare.publish(output, *artifacts)
        report = qualify.qualify(output / 'source.glb', output / 'input.json', output / 'holdout.json')
        self.assertGreater(report['acceptedCoverage'], .5)
        self.assertLess(report['acceptedCoverage'], 1)
        self.assertGreater(report['regions']['acceptedEvidence']['mseImprovement'], 1000)
        self.assertEqual(report['regions']['unsupported']['mseImprovement'], 0)
        self.assertTrue(report['unacceptedPixelsUnchanged'])
        self.assertFalse(report['photorealisticQualityEstablished'])
        self.assertFalse(report['modelExecuted'])

    def test_frozen_split_rejects_changed_inputs_and_target_as_render(self):
        artifacts = self.prepared(holdout=True)
        output = self.folder / 'prepared'
        prepare.publish(output, *artifacts)
        held_path = output / 'holdout.json'
        held = json.loads(held_path.read_bytes())
        held['inputSha256'] = '0' * 64
        held_path.write_bytes(prepare.encoded(held))
        with self.assertRaisesRegex(ValueError, 'different input'):
            qualify.qualify(output / 'source.glb', output / 'input.json', held_path)
        with self.assertRaisesRegex(ValueError, 'degraded render'):
            prepare.prepare(self.mesh, self.views, 'target', self.folder / 'target.png', holdout=True)

    def test_conflicting_source_pixels_are_excluded_from_accepted_metrics(self):
        Image.fromarray(np.full((16, 16, 3), [250, 15, 10], dtype=np.uint8)).save(self.folder / 'right.png')
        self.ledger['frames'][2]['rgb']['sha256'] = sha((self.folder / 'right.png').read_bytes())
        self.save_ledger()
        output = self.folder / 'conflict-prepared'
        prepare.publish(output, *self.prepared(holdout=True))
        report = qualify.qualify(output / 'source.glb', output / 'input.json', output / 'holdout.json')
        self.assertGreater(report['regions']['conflictingEvidence']['original']['pixels'], 0)
        self.assertEqual(report['regions']['conflictingEvidence']['mseImprovement'], 0)
        self.assertTrue(report['unacceptedPixelsUnchanged'])

    def test_qualification_replays_owned_input_even_if_original_is_temporarily_replaced(self):
        prepared = self.folder / 'snapshot-prepared'
        prepare.publish(prepared, *self.prepared(holdout=True))
        source, input_path, held = prepared / 'source.glb', prepared / 'input.json', prepared / 'holdout.json'
        baseline = qualify.qualify(source, input_path, held)
        original = input_path.read_bytes()
        changed = json.loads(original)
        changed['target']['rgb'] = [240] * len(changed['target']['rgb'])
        actual_run = subprocess.run

        def replace_during_replay(*args, **kwargs):
            input_path.write_bytes(prepare.encoded(changed))
            try:
                return actual_run(*args, **kwargs)
            finally:
                input_path.write_bytes(original)

        with patch.object(qualify.subprocess, 'run', side_effect=replace_during_replay):
            report = qualify.qualify(source, input_path, held)
        self.assertEqual(report['inputSha256'], sha(original))
        self.assertEqual(report['regions'], baseline['regions'])

    def test_qualification_rejects_a_replay_identity_mismatch(self):
        prepared = self.folder / 'identity-prepared'
        prepare.publish(prepared, *self.prepared(holdout=True))
        actual_run = subprocess.run

        def altered_receipt(args, **kwargs):
            completed = actual_run(args, **kwargs)
            output = Path(args[args.index('--out') + 1])
            path = output / 'run.json'
            report = json.loads(path.read_bytes())
            report['inputSha256'] = '0' * 64
            path.write_bytes(prepare.encoded(report))
            return completed

        with patch.object(qualify.subprocess, 'run', side_effect=altered_receipt):
            with self.assertRaisesRegex(ValueError, 'identity differs'):
                qualify.qualify(prepared / 'source.glb', prepared / 'input.json', prepared / 'holdout.json')

    def test_cli_review_reopen_preserves_original_manifest_as_input(self):
        prepared = self.folder / 'review-prepared'
        prepare.publish(prepared, *self.prepared(holdout=True))
        first, second = self.folder / 'first-run', self.folder / 'second-run'
        for input_path, output in [(prepared / 'input.json', first), (first / 'review.json', second)]:
            run = subprocess.run(['node', str(ROOT / 'scripts/world-appearance-repair/run.mjs'),
                                  '--source', str(prepared / 'source.glb'), '--input', str(input_path),
                                  '--out', str(output)], capture_output=True, text=True, timeout=60)
            self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual((second / 'input.json').read_bytes(), (prepared / 'input.json').read_bytes())
        report = json.loads((second / 'run.json').read_bytes())
        self.assertEqual(report['inputSha256'], sha((second / 'input.json').read_bytes()))
        self.assertEqual((first / 'repaired.rgb').read_bytes(), (second / 'repaired.rgb').read_bytes())
        self.assertTrue(qualify.qualify(prepared / 'source.glb', second / 'input.json', prepared / 'holdout.json')['unacceptedPixelsUnchanged'])

    def test_encoded_pngs_are_valid_and_original_source_is_preserved(self):
        artifacts = self.prepared()
        prepared = self.folder / 'prepared'
        prepare.publish(prepared, *artifacts)
        output = self.folder / 'rendered'
        run = subprocess.run(['node', str(ROOT / 'scripts/world-appearance-repair/run.mjs'),
                              '--source', str(prepared / 'source.glb'), '--input', str(prepared / 'input.json'),
                              '--out', str(output)], text=True, capture_output=True, timeout=60)
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual((output / 'source.glb').read_bytes(), self.mesh.read_bytes())
        for name in ('original', 'reprojected', 'repaired', 'coverage', 'accepted', 'conflict', 'support'):
            with Image.open(output / (name + '.png')) as image:
                self.assertEqual(image.size, (16, 16))
                image.verify()


if __name__ == '__main__':
    unittest.main()
