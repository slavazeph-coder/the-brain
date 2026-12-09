"""Native visibility and aggregate-agent boundaries; authored regression inputs."""
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import world_native_multiview as native
import native_multiview_test as fixture


class InputTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_capture_cannot_claim_different_image_dimensions(self):
        video = self.root / "source.mp4"
        fixture.video(video, np.full((120, 160, 3), 128, np.uint8))
        out = native.newdir(self.root / "capture")
        cap = native.decode({**fixture.AUTH, "cameraId": "test", "video": str(video), "videoSha256": native.sha(video)}, out)
        cap["frames"][0]["width"] = 161
        native.write(out / "receipt.json", cap)
        with self.assertRaisesRegex(ValueError, "dimensions mismatch"):
            native.capture(out / "receipt.json")

    def texture_job(self):
        geom = self.root / "geometry.npz"
        np.savez(geom, positions=np.array([[[0., 0., 2.]]]), normals=np.array([[[0., 0., -1.]]]))
        views = []
        for index in range(2):
            name = f"cam-{index}"
            video = self.root / (name + ".mp4")
            fixture.video(video, np.full((120, 160, 3), (10, 20, 220), np.uint8))
            out = native.newdir(self.root / name)
            cap = native.decode({**fixture.AUTH, "cameraId": name, "video": str(video), "videoSha256": native.sha(video)}, out)
            native.write(out / "receipt.json", cap)
            camera = dict(id=name, sourceSha256=cap["sourceSha256"], width=160, height=120, fx=100, fy=100, cx=79.5, cy=59.5, centreM=[0, 0, 0], cameraToWorldRotation=np.eye(3).tolist(), offsetS=0, lens="undistorted-pinhole")
            calibration = self.root / f"cal-{index}.json"
            native.write(calibration, dict(schema="brainsnn.native-calibration.v1", passed=True, roomSha256="a"*64, camera=camera))
            depth = self.root / f"depth-{index}.npy"
            distances = np.full((120, 160), 2.)
            # This pixel contributes 25% of bilinear color but is not nearest-rounded.
            distances[59, 79] = 9.
            np.save(depth, distances)
            mask = self.root / f"mask-{index}.png"
            cv2.imwrite(str(mask), np.full((120, 160), 255, np.uint8))
            views.append(dict(capture=str(out / "receipt.json"), calibration=str(calibration), calibrationSha256=native.sha(calibration), frameIndex=0, frameSha256=cap["frames"][0]["frameSha256"], depth=str(depth), depthSha256=native.sha(depth), mask=str(mask), maskSha256=native.sha(mask)))
        return {**fixture.AUTH, "geometry": str(geom), "geometrySha256": native.sha(geom), "roomSha256": "a"*64, "timeS": 0, "views": views}

    def test_occluded_bilinear_neighbor_cannot_supply_color(self):
        out = native.newdir(self.root / "texture")
        result = native.texture(self.texture_job(), out)
        self.assertEqual(result["coveredTexels"], 0)
        self.assertEqual(cv2.imread(str(out / "atlas.png"), cv2.IMREAD_UNCHANGED)[0, 0, 3], 0)

    def test_soft_masks_and_negative_frame_indices_are_rejected(self):
        job = self.texture_job()
        job["views"][0]["frameIndex"] = -1
        with self.assertRaisesRegex(ValueError, "frame index"):
            native.texture(job, native.newdir(self.root / "negative"))
        job["views"][0]["frameIndex"] = 0
        mask = job["views"][0]["mask"]
        cv2.imwrite(mask, np.full((120, 160), 128, np.uint8))
        job["views"][0]["maskSha256"] = native.sha(mask)
        with self.assertRaisesRegex(ValueError, "binary visibility mask"):
            native.texture(job, native.newdir(self.root / "soft"))

    def advisory(self, answer):
        report = self.root / "report.json"
        if not report.exists():
            native.write(report, dict(schema="brainsnn.multiview-report.v1", coverage=dict(cameraCount=3, frames=5, private="private-source-name", sensitivePath="/private"), metrics=dict(medianFitReprojectionPx=.5, reconstructed=True)))
        requests = []
        class Client:
            def open(self, request, timeout):
                requests.append(request)
                return io.BytesIO(json.dumps(answer).encode())
        env = dict(BRAIN_NATIVE_NEMOTRON_URL="https://example.invalid/v1/chat/completions", BRAIN_NATIVE_NEMOTRON_TOKEN="test-token", BRAIN_NATIVE_NEMOTRON_MODEL="nvidia/nemotron-test")
        with patch.dict(os.environ, env), patch.object(native.urllib.request, "build_opener", return_value=Client()):
            receipt = native.advisory(dict(report=str(report), reportSha256=native.sha(report), provider="nemotron", allowAggregateAgentRequest=True), self.root)
        return receipt, requests

    def test_nemotron_completed_aggregate_advisory(self):
        answer = dict(model="nvidia/nemotron-test", choices=[dict(finish_reason="stop", message=dict(role="assistant", content="Review the held-out errors."))])
        receipt, requests = self.advisory(answer)
        body = json.loads(requests[0].data)
        self.assertEqual(json.loads(body["messages"][1]["content"]), dict(cameraCount=3, frames=5, medianFitReprojectionPx=.5))
        self.assertNotIn("private", requests[0].data.decode())
        self.assertTrue(receipt["reviewRequired"])
        self.assertFalse(receipt["hardwareCommandsAllowed"])
        self.assertEqual(requests[0].get_header("Authorization"), "Bearer test-token")

    def test_nemotron_truncated_or_action_response_is_not_a_completed_advisory(self):
        with self.assertRaisesRegex(ValueError, "did not complete"):
            self.advisory(dict(choices=[dict(finish_reason="length", message=dict(role="assistant", content="Partial"))]))
        with self.assertRaisesRegex(ValueError, "tool calls"):
            self.advisory(dict(choices=[dict(finish_reason="stop", message=dict(role="assistant", content="Run it", tool_calls=[dict(name="move_robot")]))]))


if __name__ == "__main__":
    unittest.main()
