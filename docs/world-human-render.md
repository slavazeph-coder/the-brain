# A hotel crossing with known wrist visibility

Render an authored worker crossing behind a stationary linen trolley and
measure when the camera can see each wrist. This is a local Blender scene
for testing the [pose benchmark](world-pose-benchmark.md). The corridor,
lighting, cart, clothes and articulated worker are procedural. The scene
uses no hotel footage or personal images.

## Reproduce the reference

From the repository root, use Blender 4.3.2 and FFmpeg with libx264.
Each run needs a fresh output directory. The script resets the scene, so
use a separate background process.

```sh
MOTION=brainsnn-r3f-app/public/connect/replay/example-crossing.json
blender -b --factory-startup --python-exit-code 1 \
  --python scripts/world_human_render.py -- \
  --motion "$MOTION" --out render --samples 12
```

The script writes one PNG per frame, H.264 video in `render/clip.mp4`, and
`render/projection.json`. To review a single frame, choose a different
directory and add `--still 15`. A still has no video or projection receipt.
The example contains 31 samples at 30 Hz. The first and last samples are
one second apart. Encoding every sample yields 31/30 seconds of video.

For a variation, point `BREATH` at a local checkout with its public hoodie
record. The [bridge](world-human-native.md) reads its height and garment
names. The same crossing is scaled about the hip's projection on the floor.
The renderer uses the hoodie tag to select a rust uniform instead of teal.
The variation remains a stylized preview. No garment simulation, generated
face, full skeletal rig, physics solve or muscle estimation runs here.

```sh
python3 scripts/world_human_bridge.py fit --motion "$MOTION" \
  --profile "$BREATH/breath/data/records/b_hoodie_man.json" --out fitted.json
blender -b --factory-startup --python-exit-code 1 \
  --python scripts/world_human_render.py -- \
  --motion fitted.json --out render-fitted --samples 12
```

## Interpret the labels

The fixed camera sees a 640 × 360 frame. The renderer positions the actor
in Blender metres as `[z − 0.6, x, y]` from each native joint. The 3 × 4
matrix in `projectionPx` multiplies native homogeneous coordinates. Divide
the first two results by the third to get image coordinates from the top
left. The script cross-checks wrist projections against Blender's camera
to within 0.001 pixel.

Each wrist casts one ray from the camera to its joint. The label is visible
if the first surface belongs to the corresponding hand, occluded when a
different surface intervenes, or outside when the projection misses the
frame. Occlusions include the cart and the actor's own body. Visibility is
defined at the joint centre. A partially visible hand can have a hidden
wrist. The pixel scale spans the projected floor to actor height at the
hips. Mesh joints follow the source timeline, so the simple authored gait
can slide against the carpet. The clip tests visibility and projection,
with no claims about balance, physical contact or real staff movement.

| CPU Cycles render | Frames | Visible wrists | Occluded wrists |
| --- | ---: | ---: | ---: |
| Authored 1.74 m crossing | 31 | 18 | 44 |
| BREATH record fitted to 1.80 m | 31 | 20 | 42 |

These counts describe reference geometry. A pose model's accuracy requires
independent predictions. The renderer accepts 2–300 frames in a 12 MiB clip
with the named hand, arm, leg, foot, hip and head markers. The camera and
geometry assume a worker facing forward along positive native Z in this
corridor. Check a still before interpreting another trajectory.

## Bind a decoded capture

Keep the exact MP4, JSON projection and motion file together. Their hashes
bind the encoded video and source motion. Use new receipts after re-encoding.
For a matching capture from the native decoder, run the following command.

```sh
python3 scripts/world_pose_bind.py capture/receipt.json render/projection.json \
  "$MOTION" labels.json
```

The [benchmark guide](world-pose-benchmark.md) covers independent prediction
receipts, frame alignment and recovery after an occlusion. Keep evaluation
labels separate from all model inputs.
