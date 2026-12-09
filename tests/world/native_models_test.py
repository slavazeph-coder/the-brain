#!/usr/bin/env python3
"""Model-adapter error-path tests. Stubs exercise contracts, not learned accuracy."""
from pathlib import Path
import contextlib
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts'))
import world_native_multiview as n


class DeviceTensor:
    """Refuses implicit conversion, as a CUDA tensor would."""
    def __init__(self, value):
        self.value = value
    def detach(self):
        return self
    def cpu(self):
        return self
    def numpy(self):
        return self.value
    def __array__(self):
        raise AssertionError('device tensor must be explicitly detached/copied')


class NativeModelContracts(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.cap = self.root / 'capture'
        self.cap.mkdir()
        rows = []
        for i in range(2):
            name = f'{i:06d}.jpg'
            self.assertTrue(cv2.imwrite(str(self.cap/name), np.full((24,32,3), i*70, np.uint8)))
            rows.append(dict(index=i, sourceIndex=i, videoTimeS=i*.04, pts=i,
                             timeBase='1/25', file=name, frameSha256=n.sha(self.cap/name), width=32, height=24))
        n.write(self.cap/'receipt.json', dict(schema='brainsnn.native-capture.v1', cameraId='cam-a',
                                            sourceSha256='a'*64, firstPtsS=0, frames=rows))
        self.config = self.root/'rtmw-test.py'
        self.config.write_text('# reviewed local test config\n')
        self.checkpoint = self.root/'model.pth'
        self.checkpoint.write_bytes(b'not learned weights: API contract stub only')
        self.job = dict(authorized_recording=True, no_identity_tracking=True, consented_single_subject=True,
                        capture=str(self.cap/'receipt.json'), config=str(self.config), configSha256=n.sha(self.config),
                        checkpoint=str(self.checkpoint), checkpointSha256=n.sha(self.checkpoint), device='cpu')
        self.out = self.root/'out'
        self.out.mkdir()
        self.torch = types.ModuleType('torch')
        self.torch.__version__ = 'test-double'
        self.torch.inference_mode = contextlib.nullcontext
        self.torch.cuda = types.SimpleNamespace(is_available=lambda:False)

    def pose_modules(self, *, head='RTMWHead', shape=(1,133,2), fail_load=False):
        api = types.ModuleType('mmpose.apis')
        mmrunner = types.ModuleType('mmengine.runner')
        model = types.SimpleNamespace(head=type(head, (), {'out_channels':133})(),
                                      dataset_meta={'num_keypoints':133}, cfg=types.SimpleNamespace(pretty_text='resolved config'))
        api.init_model = lambda *a, **k:model
        self.pose_calls = []
        def infer(*args, **kwargs):
            self.pose_calls.append(kwargs)
            return [types.SimpleNamespace(pred_instances=types.SimpleNamespace(
                keypoints=DeviceTensor(np.full(shape, 10., np.float32)),
                keypoint_scores=DeviceTensor(np.full(shape[:2], .8, np.float32))))]
        api.inference_topdown = infer
        self.strict_calls = []
        def strict_load(*args, **kwargs):
            self.strict_calls.append(kwargs)
            if fail_load:
                raise RuntimeError('checkpoint has missing keys')
        mmrunner.load_checkpoint = strict_load
        return {'torch':self.torch, 'mmpose':types.ModuleType('mmpose'), 'mmpose.apis':api,
                'mmengine':types.ModuleType('mmengine'), 'mmengine.runner':mmrunner}

    def test_pose_copies_device_predictions_and_strictly_loads_weights(self):
        with patch.dict(sys.modules, self.pose_modules()):
            r = n.pose(self.job,self.out)
        self.assertTrue(r['checkpointStrict'])
        self.assertEqual(self.strict_calls, [{'map_location':'cpu', 'strict':True}])
        self.assertEqual([len(x['keypoints']) for x in r['frames']], [133,133])
        self.assertEqual(len(self.pose_calls),2)
        self.assertEqual(r['captureSha256'],n.sha(self.cap/'receipt.json'))
        self.assertEqual(r['frames'][1]['videoTimeS'],.04)

    def test_wrong_head_or_incomplete_weights_never_produce_pose(self):
        with patch.dict(sys.modules, self.pose_modules(head='RTMCCHead')):
            with self.assertRaisesRegex(ValueError,'actual RTMW'):
                n.pose(self.job,self.out)
        self.assertEqual(self.pose_calls,[])
        with patch.dict(sys.modules, self.pose_modules(fail_load=True)):
            with self.assertRaisesRegex(RuntimeError,'missing keys'):
                n.pose(self.job,self.out)
        self.assertEqual(self.pose_calls,[])

    def test_pose_rejects_extra_instances_even_with_133_landmarks(self):
        with patch.dict(sys.modules, self.pose_modules(shape=(2,133,2))):
            with self.assertRaisesRegex(ValueError,'133-point'):
                n.pose(self.job,self.out)

    def sam_modules(self, *, nonfinite=False, mismatch_ids=False, proposals=True):
        build = types.ModuleType('sam2.build_sam')
        autom = types.ModuleType('sam2.automatic_mask_generator')
        self.reset_calls = []
        self.propagated = []
        mask = np.zeros((24,32),bool)
        mask[4:16,8:24] = True
        class Generator:
            def __init__(this,*args,**kwargs):
                pass
            def generate(this,image):
                return [dict(segmentation=mask,predicted_iou=.9,stability_score=.95,area=192)] if proposals else []
        owner = self
        class Predictor:
            def init_state(this,video_path,**kwargs):
                frames = sorted(Path(video_path).glob('*.jpg'))
                owner.assertEqual(len(frames),2)
                return {'frames':frames}
            def add_new_mask(this,state,frame_idx,obj_id,mask):
                owner.assertEqual((frame_idx,obj_id),(0,1))
            def propagate_in_video(this,state):
                for i in range(2):
                    owner.propagated.append(i)
                    logits = np.where(mask,1.,-1.)[None]
                    if nonfinite:
                        logits[0,5,9] = np.nan
                    yield i, ([2] if mismatch_ids else [1]), [DeviceTensor(logits)]
            def reset_state(this,state):
                owner.reset_calls.append(True)
        build.build_sam2 = lambda *a,**k:object()
        build.build_sam2_video_predictor = lambda *a,**k:Predictor()
        autom.SAM2AutomaticMaskGenerator = Generator
        return {'torch':self.torch,'sam2':types.ModuleType('sam2'),'sam2.build_sam':build,
                'sam2.automatic_mask_generator':autom}

    def test_sam_propagates_masks_and_preserves_timeline(self):
        with patch.dict(sys.modules, self.sam_modules()):
            r=n.sam(dict(self.job,variant='t',chunkFrames=2),self.out)
        self.assertEqual(self.propagated,[0,1])
        self.assertEqual(self.reset_calls,[True])
        self.assertEqual([x['videoTimeS'] for x in r['frames']],[0,.04])
        self.assertEqual([x['masks'][0]['area'] for x in r['frames']],[192,192])
        for row in r['frames']:
            m=row['masks'][0]
            self.assertEqual(n.sha(self.out/m['file']),m['sha256'])

    def test_sam_rejects_invalid_logits_and_ids_and_always_resets(self):
        for kwargs,message in [({'nonfinite':True},'mask logits'),({'mismatch_ids':True},'object mapping')]:
            with self.subTest(kwargs=kwargs), patch.dict(sys.modules,self.sam_modules(**kwargs)):
                with self.assertRaisesRegex(ValueError,message):
                    n.sam(self.job,self.out)
            self.assertEqual(self.reset_calls,[True])

    def test_no_sam_proposal_stays_unknown(self):
        with patch.dict(sys.modules,self.sam_modules(proposals=False)):
            r=n.sam(self.job,self.out)
        self.assertEqual([x['masks'] for x in r['frames']],[[],[]])
        self.assertEqual(self.propagated,[])
        self.assertEqual(list(self.out.iterdir()),[])


if __name__ == '__main__':
    unittest.main()
