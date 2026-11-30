# Comparing two camera-zone anchors

This is a public parking occupancy experiment for BrainSNN’s fixed-camera review. The same aerial object detector produced both sets of boxes. Only the point used to decide whether a box falls inside the registered parking space changed.

## Result

| PUCPR space 1 | Occupied / empty frames | Bottom-center occupied detected | Bottom-center empty flagged | Box-center occupied detected | Box-center empty flagged |
|---|---:|---:|---:|---:|---:|
| September 14, 2012 | 25 / 39 | 22 / 25 | 6 / 39 | 24 / 25 | 0 / 39 |
| September 15, 2012 | 21 / 43 | 19 / 21 | 19 / 43 | 21 / 21 | 0 / 43 |
| Combined | 46 / 82 | 41 / 46 (89.1%) | 25 / 82 (30.5%) | 45 / 46 (97.8%) | 0 / 82 (0%) |

The declared pass criterion required at least 90% occupied recall and at most 5% false flags on empty frames, with at least 10 occupied frames and 20 empty frames combined. The geometric box center passed. One occupied frame was missed. The default bottom-center rule missed the target on both metrics. Replaying the production evaluator yielded the same count file as the independent confirmation, with SHA-256 `e9b7a28a46a9bdb43e71f0b0c918465dc962918ac8101234c11133f852730831`.

## Protocol

1. The September 12 and 13 experiment revealed that a car in the next row could project its bottom edge inside the empty space. Before examining new outcomes, fix the alternative point as the geometric center of each box. Freeze the original space 1 polygon, the LightVehicle class and the first trial’s 0.15 score threshold.
2. Choose the next two chronological PUCPR dates with at least 50 distinct published image and annotation pairs. September 14 had 110, September 15 had 148. Select 64 evenly spaced filename ranks across each day. Verify unique JPEG content across all four sampled dates. All 128 confirmation frames had usable labels.
3. Use the production CPU WALDO 4.1-S pipeline, the same bit-exact MJPEG frame transport and the original camera-relative timestamps for both scoring rules. Each rule treats its point on the polygon boundary as inside. The reproduction command calls the production zone evaluator for both the default and opt-in registrations.
4. Measure each date separately and pool counts across the two. The four per-day digests in the harness bind the selected JPEG bytes, published occupancy flags, space ID 1 contour and capture filenames to the original PKLot archive. The source archive SHA-256 is `e89bbc1dc735298c478688d50c7a682fb3b0076a87b6634923132709f2d2fa9b`.

The samples revisit one parking space through one fixed camera. Successive frames can show the same parked vehicle. Zero false flags among these 82 empty frames is an observed count. Transfer to a different viewpoint, commercial trucks, partially obstructed bays and physical robot clearance requires separate validation.

## Reproduce

Run from the repository root with the site-camera CPU dependencies, FFmpeg, Node and the pinned WALDO 4.1-S ONNX weights. The command downloads the pinned PKLot index and selected public JPEGs, or reuses a verified data cache. It publishes the counted results and retained inference outputs under `anchor-check/` in the requested work directory. For a fresh recomputation use a new work directory.

```sh
python scripts/world-site-camera/pklot_anchor_check.py \
  --work /tmp/brainsnn-pklot \
  --model /path/to/waldo41-yolov26s-p2-obnubilated.onnx
```

The source images and independent occupancy labels are by Paulo R. L. de Almeida, Luiz S. Oliveira, Eunelson Silva Jr., Alceu S. Britto Jr. and Alessandro Koerich. PKLot is available under CC BY 4.0. [Original paper](https://doi.org/10.1016/j.eswa.2015.02.009) · [University dataset and licence](https://web.inf.ufpr.br/vri/databases/parking-lot-database/) · [Pinned mirror and XML conversion](https://huggingface.co/datasets/Voxel51/PKLot/tree/17654327c54c4b6e551606ffa99a8999fea9f42b)
