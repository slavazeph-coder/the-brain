"""Local 4090 adapter contracts. No weights, CUDA device or network credentials required."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

import local_models as local
import semantic


def cycle():
    return [{"label": name, "startSec": i, "endSec": i + 1, "confidence": .75}
            for i, name in enumerate(semantic.ORDER)]


def observations(n):
    # One stationary pallet, another whose row position changes on every frame.
    for i in range(n):
        rows = [(0, .9, [.1 + i * .03, .2, .12, .3]), (85, .95, [.7, .2, .2, .25])]
        if i % 2:
            rows.reverse()
        ids, scores, boxes = zip(*rows)
        yield i, {"out_obj_ids": ids, "out_probs": scores, "out_boxes_xywh": boxes}


def track(n):
    model = Mock()
    model.init_state.return_value = {"num_frames": n}
    model.propagate_in_video.return_value = observations(n)
    return local._instances(model, "frame-directory", n)


class NativeContracts(unittest.TestCase):
    def test_sam_multiplex_zero_id_and_stationary_object(self):
        data = track(5)
        self.assertEqual(len(data["items"]), 10)
        path = semantic.pallet_boxes(data, [0, .5, 1, 2, 3])
        self.assertEqual([p["x"] for p in path], [.1 + i * .03 for i in range(5)])

    def test_decline_two_plausible_moving_pallets(self):
        data = track(6)
        for row in data["items"]:
            if row["track_id"] == 2:
                row["bbox_xywh"][0] -= row["frame_id"] * .028
        with self.assertRaisesRegex(ValueError, "Two pallets"):
            semantic.pallet_boxes(data, list(range(6)), reject_ambiguous=True)

    def test_require_confident_labels_and_evidence_at_lift_and_release(self):
        times = [i / 4 for i in range(16)]
        tracks = semantic.pallet_boxes(track(16), times)
        for subset in (tracks[:4], tracks[-4:]):
            with self.assertRaisesRegex(ValueError, "evidence"):
                local._checked_cycle({"actions": cycle()}, 4, subset, times)
        weak = cycle()
        weak[2]["confidence"] = .2
        with self.assertRaisesRegex(ValueError, "uncertain"):
            local._checked_cycle({"actions": weak}, 4, tracks, times)

    def test_active_worker_refuses_change_until_rechecked(self):
        with TemporaryDirectory() as temp, patch.dict(os.environ, GRACE_MODEL_DIR=temp), \
             patch.object(local, "_warmed", None), patch.object(local, "_device", return_value="4090"), \
             patch.object(local, "_warmup") as probe, patch.object(local.shutil, "which", return_value=__file__), \
             patch.object(local, "FILES", {"fixture": (4, hashlib.sha256(b"test").hexdigest())}):
            file = Path(temp) / "fixture"
            file.write_bytes(b"test")
            self.assertTrue(local.status()["ready"])
            self.assertTrue(local.status()["ready"])
            local._runtime()
            file.write_bytes(b"fake")
            with self.assertRaisesRegex(ValueError, "changed"):
                local._runtime()
            self.assertFalse(local.status()["ready"])
            probe.assert_called_once()

    def test_reject_bad_frame_counts_and_misaligned_outputs(self):
        for n, outputs in [(6, list(observations(5))), (5, list(observations(3))),
                           (5, list(observations(4)) + list(observations(1))),
                           (5, [(0, {"out_obj_ids": [], "out_probs": [.6], "out_boxes_xywh": []})])]:
            model = Mock()
            model.init_state.return_value = {"num_frames": n}
            model.propagate_in_video.return_value = outputs
            with self.assertRaises(ValueError):
                local._instances(model, "frame-directory", 5)

    def test_require_exact_checkpoint_hash_and_both_shards(self):
        with TemporaryDirectory() as temp, patch.dict(os.environ, GRACE_MODEL_DIR=temp):
            fixture = {name: (4, hashlib.sha256(b"test").hexdigest()) for name in local.FILES}
            with patch.object(local, "FILES", fixture):
                for name in fixture:
                    f = Path(temp) / name
                    f.parent.mkdir(exist_ok=True)
                    f.write_bytes(b"test")
                self.assertEqual(local._artifacts()[0], Path(temp))
                (Path(temp) / local.SECOND).write_bytes(b"fake")
                with self.assertRaisesRegex(ValueError, "Qwen 4"):
                    local._artifacts()

    def test_fail_closed_diagnostics_filtered_subprocess_environment(self):
        with patch.dict(os.environ, {"LLAMA_ARG_HOST": "0.0.0.0", "HF_TOKEN": "secret",
                                     "VLMRUN_API_KEY": "secret", "HTTPS_PROXY": "secret"}):
            self.assertFalse(set(local._env()) & {"HF_TOKEN", "LLAMA_ARG_HOST", "VLMRUN_API_KEY", "HTTPS_PROXY"})
            self.assertEqual(local._env()["HF_HUB_OFFLINE"], "1")
            for exc in [OSError("/private/file"), ValueError("token")]:
                with patch.object(local, "_runtime", side_effect=exc):
                    report = local.status()
                    self.assertFalse(report["ready"])
                    self.assertNotIn(str(exc), json.dumps(report))
        with patch.object(local.shutil, "which", return_value=None):
            self.assertFalse(local.status()["ready"])

    def test_reject_cpu_and_another_gpu(self):
        with patch.object(local.subprocess, "run") as run:
            for devices in [b"(none)", b"CUDA0: NVIDIA GeForce RTX 3090 (24 GB)", b"CUDA1: NVIDIA GeForce RTX 4090 (24 GB)"]:
                run.return_value.stdout = devices
                with self.assertRaisesRegex(ValueError, "4090"):
                    local._device("llama-server")
            run.return_value.stdout = b"  CUDA0: NVIDIA GeForce RTX 4090 (24564 MiB, 19992 MiB free)"
            self.assertIn("4090", local._device("llama-server"))

    def test_weak_sam_skips_qwen_and_hosted_gateway(self):
        with patch.object(local, "_runtime", return_value=(Path("/tmp"), "server", "device")), \
             patch.object(local, "_sam", return_value={"object": "vid.segment.masks", "items": []}), \
             patch.object(local, "_qwen") as ask, patch.object(semantic, "request_model") as remote:
            with self.assertRaisesRegex(ValueError, "one moving pallet"):
                local.suggest([0, 1, 2], [None] * 3, None, 4)
            ask.assert_not_called()
            remote.assert_not_called()

    def test_only_local_unix_inference_and_release_on_bad_response(self):
        with patch.object(local.subprocess, "Popen") as start, patch.object(local, "_request") as request:
            proc = start.return_value
            proc.poll.return_value = None
            request.side_effect = [{"status": "ok"}, {"modalities": {"vision": True}},
                                   {"choices": [{"finish_reason": "length", "message": {"content": "{}"}}]}]
            with self.assertRaises(ValueError):
                local._qwen(Path("/models"), "llama-server", {})
            command = start.call_args.args[0]
            self.assertTrue(command[command.index("--host") + 1].endswith(".sock"))
            self.assertIn("--offline", command)
            self.assertIn("/models/" + local.VISION, command)
            self.assertEqual(request.call_args.args[2]["model"], "Qwen/Qwen4-35B-A3B")
            proc.terminate.assert_called_once()
            proc.wait.assert_called_once()

    def test_reject_text_only_server_before_any_samples_are_sent(self):
        with patch.object(local.subprocess, "Popen") as start, patch.object(local, "_request") as request:
            start.return_value.poll.return_value = None
            request.side_effect = [{"status": "ok"}, {"modalities": {"vision": False}}]
            with self.assertRaises(ValueError):
                local._qwen(Path("/models"), "llama-server", {})
            self.assertEqual(request.call_count, 2)
            start.return_value.terminate.assert_called_once()


@unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "needs FFmpeg")
class Media(unittest.TestCase):
    def test_warmup_rejects_false_detections_and_actions(self):
        with patch.object(local, "_sam") as sam, patch.object(local, "_qwen") as qwen:
            sam.side_effect = [track(16), {"items": []}, {"items": []}]
            qwen.side_effect = [{"actions": cycle()}, {"actions": []}]
            with self.assertRaisesRegex(ValueError, "SAM 3.1"):
                local._warmup(Path("/unused"), "llama-server")
            with self.assertRaisesRegex(ValueError, "warmup"):
                local._warmup(Path("/unused"), "llama-server")
            local._warmup(Path("/unused"), "llama-server")
            self.assertEqual(sam.call_count, 3)
            self.assertEqual(qwen.call_count, 2)
            self.assertEqual(len(sam.call_args.args[1]), 16)

    def test_mov_labels_are_clip_bound_validated_and_never_approved(self):
        with TemporaryDirectory() as temp:
            clip = Path(temp) / "private.mov"
            output = Path(temp) / "labels.json"
            subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=128x192:r=4:d=4",
                            "-threads", "1", "-c:v", "libx264", str(clip)], check=True)
            with patch.object(local, "_runtime", return_value=(Path(temp), "server", "device")), \
                 patch.object(local, "_sam", return_value=track(16)), \
                 patch.object(local, "_qwen") as qwen, patch.object(semantic, "request_model") as remote:
                qwen.return_value = {"actions": cycle()[:-1]}
                args = [str(clip), "--output", str(output)]
                with self.assertRaises(ValueError):
                    local.main(args)
                self.assertFalse(output.exists())
                qwen.return_value = {"actions": cycle()}
                self.assertEqual(local.main(args), 0)
                remote.assert_not_called()
                with self.assertRaises(ValueError):
                    local.main(args)
                content = qwen.call_args.args[-1]["messages"][0]["content"]
                self.assertEqual(len(content), 1 + 16 * 2)
                self.assertIn("xywh", content[1]["text"])
                self.assertNotIn(clip.name, json.dumps(content))
            result = json.loads(output.read_bytes())
            self.assertEqual(set(result), {"schema", "method", "sha256", "durationSec", "actions", "tracks"})
            self.assertEqual(result["sha256"], hashlib.sha256(clip.read_bytes()).hexdigest())
            self.assertEqual(result["method"], "sam-qwen")
            self.assertEqual(result["actions"], cycle())
            self.assertEqual(len(result["tracks"]), 16)
            self.assertEqual(output.stat().st_mode & 0o777, 0o600)


if __name__ == "__main__":
    unittest.main()
