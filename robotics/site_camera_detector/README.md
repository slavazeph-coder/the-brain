# Fixed-camera detection

From the repository root, use a dedicated Python 3.12 virtual environment. Choose one runtime for that environment. The optional CUDA path requires a working NVIDIA driver and the CUDA/cuDNN libraries compatible with ONNX Runtime 1.22.1.

```sh
python -m pip install -r robotics/site_camera_detector/requirements-cpu.txt
# On a provisioned NVIDIA worker, use requirements-cuda.txt instead.
python -m robotics.site_camera_detector fetch-model --out waldo41-s.onnx
python -m robotics.site_camera_detector detect delivery-bay.mp4 \
  --model waldo41-s.onnx --provider cpu \
  --camera-id yard-north --view-id gate-post-v1 --visit-id monday-am \
  --capture-start 2026-11-30T08:00:00-05:00 --interval-s 2 --max-frames 50 \
  --min-score 0.05 --out monday-am.observations.json
```

Use the actual local file and its independently established recording start in place of these example values. Use `--provider cuda` on the GPU worker. The CLI verifies the pinned weights on every run. Fetching the model is a separate, explicit command. Output must be a new filename. The implementation also accepts JPEG, PNG, TIFF, BMP and WebP stills, and MOV, MP4, M4V, WebM, Matroska and AVI video that PyAV can decode.

The camera ID identifies the camera. The view ID identifies a fixed pose and framing. Assign a new view ID if the camera moves, is zoomed, or is cropped. The visit ID identifies one acquisition session. Original source bytes are hashed. The supplied capture start is the clock time of the first displayed frame. Subsequent timestamps use the decoded presentation timeline, with real gaps retained. A still supplies one timestamped frame.

The output contains exact-model identity, inference provider, confidence floor, frame timestamps, image SHA-256 and normalized 2D boxes. For each selected frame, the detector orients its pixels and creates a JPEG up to 1,280 pixels on its long edge. It uses that exact retained JPEG for inference, resized and centered on a 640-pixel grey square. Large source images and distant small objects can lose detail. There is one pass per frame, with no image tiling. A job samples at most 128 frames and supports reports up to 24 MiB. Both still and video reports preserve the requested sampling interval and frame limit under `sampling.intervalSeconds` and `sampling.maxFrames`. The frame list contains every selected frame, including those with zero detections. For timing and counts, use the retained offsets and actual list length. The default samples the first 50 available instants at a two-second interval. Frame count limits do not imply coverage of the remainder of a recording.

Use these detections as candidates for review. Confidence scores, source IDs and a camera clock do not establish site coordinates or physical clearance. The detector leaves field review and schedule decisions to the workbench. Camera or model changes need new on-site evaluation. Test the pinned model locally with `WORLD_SITE_CAMERA_MODEL=/path/to/waldo41-s.onnx python -m pytest -q tests/world/test_site_camera_detector.py`.

[MirilAI model card and license](https://huggingface.co/MirilAI/WALDO41-YOLOv26/tree/75add1ffe4cdb55e7519eccb5c58cf6e1ae44bb3) · [Upstream ONNX preprocessing and output contract](https://huggingface.co/MirilAI/WALDO41-YOLOv26/blob/75add1ffe4cdb55e7519eccb5c58cf6e1ae44bb3/tools/onnx_predict.py)
