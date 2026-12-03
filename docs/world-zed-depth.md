# Review a ZED depth frame

Open **Inspect ZED sensor depth** in World Builder. The example has authored
depth and confidence values. To review an actual capture, select a BrainSNN
depth JSON produced with the converter below. The review runs in the
browser, with no SDK, processing connection or upload.

1. Pick a pixel to read its camera-forward depth, distance along the ray and
   ZED confidence score.
2. Lower the confidence-score limit to remove less trustworthy points. ZED
   scores range from 0 (higher confidence) to 100 (lower confidence). Missing
   depth and missing scores remain missing.
3. Save the visible camera-frame points as PLY, or save the original depth
   JSON to retain all supplied values. The project summary records the filter
   and the number of unavailable, withheld and visible samples.

## Export one frame from a recording

On the GPU host with ZED SDK 5.6, matching `pyzed` and NumPy, choose the local SVO/SVO2 and its zero-based frame index. The playback command opens the recording on SDK GPU 0. For the Neural Max mode, prepare the model on that GPU before export. The command checks the local model status before opening the recording. Alternatively, `--depth-mode PERFORMANCE` uses the SDK's conventional stereo mode.

```sh
python scripts/world-zed-depth/export_svo_frame.py indoor.svo2 \
  --frame 20 --capture-origin recorded --depth-mode NEURAL_MAX --out indoor-frame-20.zip
```

Extract the ZIP and open **review.json** in the depth workbench. **frame.npz** contains the full-resolution SDK depth and confidence arrays and matching rectified-left intrinsics. **receipt.json** identifies the original recording by SHA-256 and filename, preserves its zero-based frame index and SDK image timestamp in nanoseconds when available, and records the SDK version, depth mode, filtering settings and artifact hashes. The timestamp is stored as decimal text to preserve nanosecond precision. Keep the original recording for independent replay.

The command seeks, grabs once, verifies the SDK returned the selected frame, then retrieves both rasters. Depth stabilization and hole filling are disabled. Both confidence thresholds are set to 100, while saturated-area removal stays enabled. Select `--units mm` to request millimetres from the SDK. The default is metres, and the review always uses metres. Declare `simulated` for synthetic inputs or `unspecified` for unknown origins.

The exporter accepts recordings up to 16 GiB and frames up to 24 megapixels. It stages a private copy and prepares the completed ZIP beside the destination, which needs enough free space for the recording plus two copies of the retained frame. The destination filesystem must support hard links. Concurrent exports to the same filename preserve the first finished bundle.

The SDK need only replay a file. [Stereolabs' camera recordings](https://support.stereolabs.com/articles/9966071424) include indoor and outdoor samples. The adapter tests use a fake SDK and the production browser parser. A recorded SDK run is required to qualify an actual capture and inference mode. The expected calls can be inspected in the [SDK recording export](https://github.com/stereolabs/zed-sdk/blob/b3aaef6/recording/export/svo/python/svo_export.py) and [Python 5.6 bindings](https://github.com/stereolabs/zed-python-api/blob/dd38c94bfd0d403978383f944c4ffcdbd82ee2c3/src/pyzed/sl.pyx).

## Convert arrays from an existing SDK application

Capture or replay an SVO/SVO2 in your existing ZED application, with its
camera and SDK configuration. After a successful grab, retrieve depth and
confidence from that same grab at the default camera resolution. Use the
SDK's **rectified-left** intrinsics at that resolution. The SDK can already
discard some depths according to its runtime settings. Browser filtering
operates on the values the SDK returned.

```python
import numpy as np
import pyzed.sl as sl

# zed is your opened sl.Camera, immediately after a successful grab.
depth, confidence = sl.Mat(), sl.Mat()
if zed.retrieve_measure(depth, sl.MEASURE.DEPTH) != sl.ERROR_CODE.SUCCESS:
    raise RuntimeError("Could not retrieve ZED depth")
if zed.retrieve_measure(confidence, sl.MEASURE.CONFIDENCE) != sl.ERROR_CODE.SUCCESS:
    raise RuntimeError("Could not retrieve ZED confidence")
left = zed.get_camera_information().camera_configuration.calibration_parameters.left_cam
np.savez(
    "field-frame.npz",
    depth=np.asarray(depth.get_data(), dtype=np.float32),
    confidence=np.asarray(confidence.get_data(), dtype=np.float32),
    camera=np.array([left.fx, left.fy, left.cx, left.cy], dtype=np.float64),
)
```

Use the units configured on the SDK host. Set `--capture-origin simulated`
for a simulator or synthetic SVO, and `--capture-origin unspecified` if the
origin is unavailable. The last two options are producer metadata.

```sh
python scripts/world-zed-depth/export_frame.py field-frame.npz \
  --units m --capture-origin recorded --sdk-version 5.6.0 \
  --depth-mode NEURAL_MAX --out field-frame-depth.json
```

The local converter requires NumPy. It keeps a hash of the exact NPZ bytes,
decimates the two rasters together without filling holes, and rescales the
pinhole intrinsics by the same stride. It converts millimetres to metres and
masks nonfinite, zero and negative depths, values above 1,000 m, and invalid
confidence scores. Keep the NPZ alongside the generated JSON if you need to
check the original export. The browser hashes the JSON it opens and treats
the source hash and capture origin as declarations from the producer.

The browser review covers a single camera-local frame. Playback and Neural Max execution live on the operator’s SDK host. Site registration, crop-row analysis and robot navigation require additional inputs. Confidence values do not quantify
physical accuracy or establish obstacle clearance.

Sources: [StereoLabs depth API](https://docs.stereolabs.com/docs/development/zed-sdk/modules/depth-sensing/using-the-api)
· [Depth confidence](https://docs.stereolabs.com/docs/development/zed-sdk/modules/depth-sensing/depth-settings/)
· [Rectified camera parameters](https://support.stereolabs.com/articles/9470159136-why-is-there-a-difference-in-camera-parameters-between-the-zed-sdk-api-and-the-zed-explorer-tool)
· [ZED SDK 5.6 release](https://docs.stereolabs.com/docs/development/zed-sdk/release-notes/5-x/5-6)
