"""Transport contracts with real decoding. No production credentials or footage."""
import base64
import contextlib
import io
import json
from pathlib import Path
import shutil
import unittest
from unittest.mock import patch

import grace_worker as worker


class TestWorker(unittest.TestCase):
    def test_pair_requires_all_three_warmups(self):
        status = dict(ready=True, device=worker.GPU, sam=worker.local_models.SAM, qwen=worker.local_models.QWEN, issues=[])
        with patch.object(worker.local_models, "status", return_value=status), patch.object(worker, "contact") as load:
            load.return_value = {"samples": [[0, 0, 0, 0, 0]] * 202}
            self.assertEqual(worker.preflight()["gpu"], worker.GPU)
            with patch.dict(status, {"ready": False}), self.assertRaises(RuntimeError):
                worker.preflight()
            load.side_effect = ValueError("must not reach client")
            with self.assertRaisesRegex(RuntimeError, "LitchiSim CUDA"):
                worker.preflight()

    @unittest.skipUnless(shutil.which("ffmpeg"), "needs FFmpeg")
    def test_jpeg_to_timed_silent_clip_and_cleanup(self):
        jpg = worker.media(["ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                            "testsrc=size=192x128:rate=1", "-frames:v", "1",
                            "-threads", "1", "-c:v", "mjpeg", "-f", "image2pipe", "-"])
        frames = [{"timeSec": i / 2, "jpeg": base64.b64encode(jpg).decode()} for i in range(8)]
        data = {"durationSec": 4, "frames": frames}
        seen = []

        def inspect(times, paths, reduced, duration):
            self.assertEqual(duration, 4)
            self.assertEqual(times, [i / 2 for i in range(8)])
            self.assertEqual([p.read_bytes() for p in paths], [jpg] * 8)
            seen.append(reduced)
            streams = json.loads(worker.media(["ffprobe", "-v", "error", "-of", "json",
                                               "-show_streams", str(reduced)]))["streams"]
            self.assertEqual([(s["codec_type"], s["nb_frames"]) for s in streams], [("video", "8")])
            return [], []

        with patch.object(worker.local_models, "suggest", side_effect=inspect) as model:
            worker.recognize(data)
            self.assertFalse(Path(seen[0]).parent.exists())
            for bad in [{**data, "url": "https://example.invalid"}, {**data, "durationSec": 2},
                        {**data, "frames": frames[::-1]}, {**data, "frames": frames * 9}]:
                with self.assertRaises(ValueError):
                    worker.recognize(bad)
            model.assert_called_once()

    def test_worker_failure_is_sanitized_and_has_no_command_channel(self):
        job = {"id": "j" * 32, "kind": "labels", "input": {}}
        with patch.object(worker, "call") as response, patch.object(worker, "recognize",
                side_effect=Exception("private")) as model, contextlib.redirect_stdout(io.StringIO()) as logs:
            worker.handle("secret", job)
            response.assert_called_once_with("secret", {"op": "failed", "id": job["id"]})
            worker.handle("secret", {**job, "kind": "execute"})
            self.assertEqual(model.call_count, 1)
            self.assertNotIn("private", logs.getvalue())
            with self.assertRaises(ValueError):
                worker.handle("secret", {**job, "id": "../not-a-job"})

    def test_origin_fixed_one_worker_credential_no_redirect(self):
        with patch.object(worker.http.client, "HTTPSConnection") as connection:
            conn = connection.return_value
            conn.getresponse.return_value.status = 302
            with self.assertRaises(RuntimeError):
                worker.call("x"*32, {"op": "pull"})
            connection.assert_called_once_with("www.xioai.co", timeout=25)
            self.assertEqual(conn.request.call_args.args[:2], ("POST", "/api/pallet-study"))
            self.assertEqual(set(conn.request.call_args.args[3]), {"Content-Type", "Authorization"})
            conn.close.assert_called_once()


if __name__ == "__main__":
    unittest.main()
