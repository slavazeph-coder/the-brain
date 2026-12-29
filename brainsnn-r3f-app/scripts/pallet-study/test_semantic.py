"""Offline gateway contract and local media tests. No credentials or network required."""
import base64
from contextlib import redirect_stdout
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import semantic as cli


def cycle():
    return [{"label": step, "startSec": i, "endSec": i + 1, "confidence": .74}
            for i, step in enumerate(["pickup", "loaded", "wait", "loaded", "drop", "return"])]


def segmentation():
    items = [{"track_id": 2, "frame_id": i, "score": .84, "bbox_xywh": [.05 + i * .02, .15, .2, .3]}
             for i in range(24)]
    items.extend({"track_id": 1, "frame_id": i, "score": .95, "bbox_xywh": [.7, .4, .12, .3]}
                 for i in range(24))
    return {"object": "vid.segment.masks", "items": items}


class Constraints(unittest.TestCase):
    def test_single_complete_reviewable_cycle(self):
        self.assertEqual(cli.checked_actions({"actions": cycle()}, 6), cycle())
        for changed in ({"label": "drive"}, {"label": "return"}, {"startSec": True},
                        {"confidence": float("nan")}, {"confidence": 1.01},
                        {"endSec": 7}, {"dispatch": True}, {"startSec": .5}):
            rows = cycle()
            rows[1].update(changed)
            with self.subTest(changed=changed), self.assertRaises(ValueError):
                cli.checked_actions({"actions": rows}, 6)
        misplaced = cycle()
        misplaced[1]["label"], misplaced[2]["label"], misplaced[3]["label"] = "wait", "loaded", "wait"
        for rows in [[], cycle()[1:], misplaced, cycle() + cycle(), cycle() * 6]:
            with self.assertRaises(ValueError):
                cli.checked_actions({"actions": rows}, 6)

    def test_segmentation_rejects_weak_static_or_malformed_tracks(self):
        times = list(range(24))
        boxes = cli.pallet_boxes(segmentation(), times)
        self.assertEqual(len(boxes), len(times))
        self.assertEqual(boxes[0]["x"], .05)
        for change in [{"score": .15}, {"score": None}, {"score": 4}, {"track_id": 0},
                       {"frame_id": -1}, {"bbox_xywh": [.9, .2, .3, .3]},
                       {"bbox_xywh": [.3, .1, .25, .2]}]:
            body = segmentation()
            for item in body["items"][:24]:
                item.update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                cli.pallet_boxes(body, times)

    def test_no_follow_retry_or_gateway_text_in_errors(self):
        with patch.object(cli.http.client, "HTTPSConnection") as conn:
            conn.return_value.getresponse.return_value.status = 307
            with self.assertRaisesRegex(ValueError, "307"):
                cli.request_model({}, "test")
            conn.assert_called_once_with("gateway.vlm.run", timeout=120)
            conn.return_value.request.assert_called_once()
            conn.return_value.close.assert_called_once()

    def test_approval_and_credential_guards_before_conversion(self):
        with patch.dict(os.environ, {"VLMRUN_API_KEY": ""}), patch.object(cli, "prepare") as prepare:
            with self.assertRaisesRegex(ValueError, "VLMRUN_API_KEY"):
                cli.main(["a.mov", "--send-to-vlm-run", "--output", "result.json"])
            with self.assertRaisesRegex(ValueError, "Offline"):
                cli.main(["a.mov", "--output", "result.json"])
            prepare.assert_not_called()

    def test_transfer_bounds_and_destination(self):
        with TemporaryDirectory() as temp, patch.object(cli.http.client, "HTTPSConnection") as conn:
            video = Path(temp) / "too-big.mp4"
            with video.open("xb") as f:
                f.truncate(cli.MAX_BYTES + 1)
            with self.assertRaisesRegex(ValueError, "250 MiB"):
                cli.main([str(video)])
            with self.assertRaisesRegex(ValueError, "local"):
                cli.main(["https://example.org/video.mp4"])
            old = video.with_suffix(".json")
            old.write_text("{}")
            with patch.dict(os.environ, {"VLMRUN_API_KEY": "mock"}), self.assertRaises(ValueError):
                cli.main([str(video), "--output", str(old), "--send-to-vlm-run"])
            self.assertEqual(old.read_text(), "{}")
            conn.assert_not_called()


@unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg required")
class Media(unittest.TestCase):
    def test_generated_clip_default_offline_and_explicit_mocked_inference(self):
        with TemporaryDirectory() as temp, patch.object(cli.http.client, "HTTPSConnection") as conn, \
                patch.dict(os.environ, {"VLMRUN_API_KEY": "mock-only"}), redirect_stdout(io.StringIO()):
            folder = Path(temp)
            clip = folder / "secret-address.mov"
            output, preview = folder / "labels.json", folder / "preview"
            subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=white:s=640x360:r=10:d=6",
                            "-f", "lavfi", "-i", "sine=duration=6", "-threads", "1", "-c:v", "libx264",
                            "-c:a", "aac", "-metadata", "title=private-title", str(clip)], check=True)
            args = [str(clip), "--redact", "0,0,0.3,0.3"]
            cli.main(args + ["--preview", str(preview)])
            conn.assert_not_called()
            self.assertFalse(output.exists())
            sample = preview / "samples.mp4"
            probe = json.loads(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries",
                "format_tags:stream=codec_type,width,height,nb_frames", "-of", "json", str(sample)]))
            self.assertEqual([s["codec_type"] for s in probe["streams"]], ["video"])
            self.assertNotIn("private-title", json.dumps(probe))
            self.assertEqual(probe["streams"][0]["width"], 512)
            raw = subprocess.check_output(["ffmpeg", "-v", "error", "-i", str(sample), "-frames:v", "1",
                                           "-f", "rawvideo", "-pix_fmt", "gray", "-"])
            self.assertLess(raw[512 * 32 + 32], 24)
            self.assertGreater(raw[512 * 150 + 300], 230)

            def response(data):
                return json.dumps({"choices": [{"finish_reason": "stop", "message": {
                    "content": json.dumps(data)}}]}).encode()

            network = conn.return_value
            gateway = network.getresponse.return_value
            gateway.status = 200
            gateway.read.side_effect = [response({"content": segmentation()}), response({"actions": cycle()})]
            cli.main(args + ["--output", str(output), "--send-to-vlm-run"])
            self.assertEqual(network.request.call_count, 2)
            calls = network.request.call_args_list
            for call in calls:
                self.assertEqual(call.args[:2], ("POST", "/openai/chat/completions"))
                self.assertNotIn(clip.name.encode(), call.args[2])
                self.assertEqual(call.args[3]["Authorization"], "Bearer mock-only")
            sam, qwen = [json.loads(call.args[2]) for call in calls]
            self.assertEqual(sam["model"], "facebook/sam3.1")
            self.assertEqual(qwen["model"], "qwen/qwen4-35b-a3b")
            video = sam["messages"][0]["content"][1]["video_url"]["url"]
            self.assertEqual(base64.b64decode(video.split(",")[1]), sample.read_bytes())
            self.assertLessEqual(sum(p["type"] == "image_url" for p in qwen["messages"][0]["content"]), 60)
            result = json.loads(output.read_text())
            self.assertEqual(set(result), {"schema", "method", "durationSec", "sha256", "actions", "tracks"})
            self.assertEqual(result["durationSec"], 6)
            self.assertEqual(result["sha256"], hashlib.sha256(clip.read_bytes()).hexdigest())
            self.assertEqual(result["actions"], cycle())
            self.assertEqual(len(result["tracks"]), 24)
            self.assertEqual(result["tracks"][-1]["timeSec"], 5.8)
            for needle in ("mock-only", "secret-address", "private-title", "video/mp4", "image/jpeg"):
                self.assertNotIn(needle, output.read_text())


if __name__ == "__main__":
    unittest.main()
