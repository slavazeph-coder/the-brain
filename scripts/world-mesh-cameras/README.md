# Worker cameras for mesh projection

From the repository root, use the local worker job directory containing `output/camera-frames.json`, its original reconstruction receipt, preview PLY and private prepared images. Export the Arena handoff from those same source points after entering a scale. The bridge supports a positive, user-entered metre scale and a recorded `fromSource` similarity. An image set can have an unchecked trajectory. A worker-reported fold blocks conversion.

```sh
python scripts/world-mesh-cameras/from_ledger.py \
  --job /data/site/job --handoff /data/site/arena-cloud.json \
  --out /data/site/mesh-views --count 8 --edge 256
```

The command checks the ordered XYZ/RGB handoff against the ledger-bound reconstruction PLY and compiles the same coordinates with the existing Blender scene compiler. It publishes the new `scene.glb`, `views.json`, registered RGB PNGs and a `source.json` receipt together into a fresh directory. It accepts PINHOLE and SIMPLE_RADIAL lenses, shifts native COLMAP pixel centres by half a pixel, and crops rectified views to supported source pixels. Selection evenly samples ledger order, including endpoints for two or more views. The receipt preserves the original image hashes and the declared scale. Source images can remain private to the job.

Use Python with NumPy, Pillow and trimesh and an installed Blender executable. The default eight views with a 256-pixel longest edge fit the sensor ray budget. Camera poses refer only to the specific compiled GLB. An independently exported mesh needs its own registration. Self-reported scale, model-to-image fit and rendered depths do not establish survey accuracy or collision safety.

A local CPU run on NVIDIA's 27.3-second `metrictrail_demo.mp4` registered 18 of 60 frames with the BrainSNN COLMAP worker. Its film-order check covered 17 turns. The bridge compiled the native output with a **test-only entered scale of 1.0** and rectified four camera views. At 80 × 45 pixels the synthetic sensor returned 675, 2,440, 1,822 and 1,189 hits, respectively. Four RGBs coloured 410 of 17,396 triangles (3.03% of surface area). This checks artifact interoperability and exposes incomplete coverage. It contains no measured room size, sensor ground truth or physical robot recording. A separate twelve-photo attempt using frames from the same clip failed the upstream worker's camera parameter bounds.

The camera sidecar propagates `syntheticFixture: true` if the bound reconstruction receipt explicitly labels a fixture. Existing worker receipts generally omit this field. An absent flag carries no claim about image origin.
