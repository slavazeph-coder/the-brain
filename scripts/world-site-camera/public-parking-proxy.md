# Public parking-space check

**The detector missed the false-alarm target.** On the held-out visit it flagged 34 of 36 occupied frames and 19 of 28 vacant frames. These correspond to 94.4% occupied recall and a 67.9% false-positive rate on empty frames. Acceptance required recall of at least 90% and false positives of at most 5%.

| Visit, PUCPR space 1 | Frames used | Occupied flagged / missed | Empty flagged / unflagged | Occupied recall | Empty false-positive rate |
| --- | ---: | ---: | ---: | ---: | ---: |
| Sept 12, 2012 · calibration | 64 of 141 | 29 / 2 | 23 / 10 | 93.5% | 69.7% |
| Sept 13, 2012 · held out | 64 of 124 | 34 / 2 | 19 / 9 | 94.4% | 67.9% |

All 128 reference frames were scorable. The detector returned unknown in 11 held-out frames, including both misses. Each frame was evaluated exactly once at the threshold frozen on the first day. The held-out day contains repeated views of the same parking stall and cars. The percentages describe these frames, with limited independence between samples. This benchmark provides an external parking-space proxy for a light-vehicle detector. Truck delivery-bay occupancy, metric geometry, clearance and physical robot routing remain unverified.

## Run the same check

From the repository root, use Python 3.12 with the pinned CPU detector requirements, Node 22 or later and FFmpeg on PATH. The first command downloads the pinned public annotation index (267 MB) and the selected original JPEGs (43 MB). Run each stage against the same work directory. It retains per-frame labels, exact detection inputs, checksums and the full report locally.

```sh
python -m pip install -r robotics/site_camera_detector/requirements-cpu.txt
python -m robotics.site_camera_detector fetch-model --out waldo41-s.onnx
python scripts/world-site-camera/pklot_proxy.py fetch --work ./pklot-run
python scripts/world-site-camera/pklot_proxy.py calibrate --work ./pklot-run --model waldo41-s.onnx
python scripts/world-site-camera/pklot_proxy.py score --work ./pklot-run --model waldo41-s.onnx
```

See `pklot-run/calibrate/frozen.json` and `pklot-run/score/score.json`. Score reports the measured pass or miss in the JSON. The recipe revalidates its cached downloads and closed stages on reuse. An edited, previously completed stage is preserved and rejected. The original run's dataset, model and output fingerprints are recorded in [the machine-readable result](./pklot-proxy-result.json).

## Selection and provenance

The camera was the alphabetically first one with two qualifying dates. We took its first two chronological dates with at least 50 labelled images and selected up to 64 evenly spaced image ranks across each whole day. Calibration chose the lowest numbered fixed four-corner space with at least 10 occupied and 10 empty examples on the first day, with one of each as a fallback. Space 1 met the higher criterion. No held-out labels or score influenced that choice. The detector used the registered polygon, the LightVehicle class, the bottom center of each detected box, and the standard calibration threshold grid. The chosen threshold was 0.15.

The fixed-camera JPEGs and human occupancy labels are from Almeida, Oliveira, Silva Jr., Britto Jr. and Koerich, *PKLot: A robust dataset for parking lot classification*, Expert Systems with Applications 42 (2015), 4937–4949. The authors publish PKLot under CC BY 4.0. The pinned Voxel51 mirror transcribes the original XML labels and normalizes polygon coordinates. We restored the integer vertices from the 1,280 × 720 images. For all 128 selected frames we independently checked the source JPEG bytes, slot IDs, occupancy flags and polygon vertices against the original archive. [Original dataset and terms](https://web.inf.ufpr.br/luizoliveira/research-interests/pklot/) · [Paper](https://doi.org/10.1016/j.eswa.2015.02.009) · [Pinned annotated mirror](https://huggingface.co/datasets/Voxel51/PKLot/tree/17654327c54c4b6e551606ffa99a8999fea9f42b) · [Pinned original archive mirror](https://huggingface.co/datasets/teenygrad/pklot/tree/9604b05ad6dfd5ab5817b5fa6600d375754562fb)

The original observations are still photographs. We copied their JPEG packets into two derived MJPEG time-lapses to run the normal video worker path. Every retained frame's capture time matched its source filename after interpreting the camera wall clock in the Curitiba timezone. Absolute UTC is an assumption. Time intervals between photos come from their filenames. The worker's one-second sampling interval retained all 64 selected photos per visit and did not create intermediate frames. The measured runs used WALDO 4.1-S with ONNX Runtime 1.22.1 CPU, Pillow 13.0.0, NumPy 2.5.4, PyAV 19.0.1, FFmpeg 7.1.5 and Node 24.22.3. Encoding and hashes can vary across software versions.

In the original held-out false alarms the box center sat above the stall's far edge while the bottom center fell just inside it. The first false alarm shows a car in the adjacent row behind the vacant stall. This identifies a viewpoint-dependent failure in assigning image boxes to a bay. The measured rates and threshold here remain the original ones.
