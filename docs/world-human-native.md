# Bringing synthetic people into hotel replay

Use the offline bridge with approved synthetic inputs. It exports one actor per
file for visual review and simulated timing. Keep the raw inputs locally. The
bridge never invokes a renderer, a cloud service, a model or a robot.

## Try a one-second crossing

The converter uses Python and NumPy. The contract tests ran on Python 3.12
and NumPy 2.3.5. From the repository root, choose fresh output names.

```sh
python3 scripts/world_human_bridge_test.py -v
python3 scripts/world_human_bridge_test.py --example crossing.json
```

Open `crossing.json` in the motion importer at `/connect/replay/`. The example
uses 31 authored SCORE-format samples at 30 Hz. A 1.74 m character walks
1.2 m in one second. The two activation channels are test values.
`authoredExample: true` identifies this example and any fitted variants.
No Babon generation or biomechanics run contributed to these samples.
The [Blender renderer](world-human-render.md) uses this example to generate a hotel video and wrist visibility labels.

## Change the actor using a real profile

For an installed BREATH checkout, use a person record from `breath/data/records`.
For SCORE, use an outfit from `data/people/outfits`. The shell variables below
point to the respective checkout roots.

```sh
python3 scripts/world_human_bridge.py fit --motion crossing.json \
  --profile "$BREATH/breath/data/records/b_hoodie_man.json" --out fitted.json
python3 scripts/world_human_bridge.py fit --motion crossing.json \
  --profile "$SCORE/data/people/outfits/worker_hivis.json" --out uniform.json
```

The geometry preview scales the existing skeleton about the floor directly
beneath its hips. It assumes level ground at Y = 0. It retains the horizontal
path and timing and clears all muscle activity. Garment names are metadata.
**Fitted skeletons are for visualization only.** Scaling cannot reproduce cloth,
shoe contacts, a person's gait, a workload or muscle recruitment. Use a new
native run for a different body or outfit when evaluating those effects.

I/O checks used these four upstream JSON inputs with the authored crossing.
Each variant retained 1.2 m/s with `motor: null`. The bridge reads height and
garment labels and excludes names, descriptions and asset paths from the output.

| Upstream input | Height | Garments |
| --- | ---: | --- |
| [BREATH stairwell](https://github.com/Babon-Innovations-b-v/breath/blob/1ff2dfeb1f856bf5d81acb502e541540ce5f4274/breath/data/records/a_stairwell_woman.json) | 1.68 m | Tee, jeans, puffer |
| [BREATH hoodie](https://github.com/Babon-Innovations-b-v/breath/blob/1ff2dfeb1f856bf5d81acb502e541540ce5f4274/breath/data/records/b_hoodie_man.json) | 1.80 m | Trousers, hoodie, jacket |
| [BREATH coat](https://github.com/Babon-Innovations-b-v/breath/blob/1ff2dfeb1f856bf5d81acb502e541540ce5f4274/breath/data/records/c_older_woman.json) | 1.64 m | Trousers, rollneck, coat, scarf |
| [SCORE uniform](https://github.com/Babon-Innovations-b-v/score/blob/17cbc945fed77078894c7ee00ff2a48941f43f8d/data/people/outfits/worker_hivis.json) | 1.58 m | Trousers, jacket |

## Read existing native motion

```sh
python3 scripts/world_human_bridge.py breath --body body.npz --out breath.json
python3 scripts/world_human_bridge.py score --scene sim_bodies.json \
  --actor walker --measures measures/walker.json --out score.json
```

- [BREATH frames](https://github.com/Babon-Innovations-b-v/breath/blob/1ff2dfeb1f856bf5d81acb502e541540ce5f4274/breath/person/frames.py)
  writes `body.npz`. The bridge skips the bind and lead-in at `clip_start`,
  extracts joint translations from `worlds` at 30 Hz, and derives the bind
  mesh's vertical extent. The walk is in place, so travel speed is unknown.
- [SCORE sim body](https://github.com/Babon-Innovations-b-v/score/blob/17cbc945fed77078894c7ee00ff2a48941f43f8d/score/stages/sim_body/__init__.py)
  writes the scene and actor measures. Preserve the original order of the
  `segments` object because it indexes each frame's `poses`. Keep the two
  files from the same run. Their native format has no shared signed run ID.
  Actor height is optional. The clip keeps the actor's local frame, without
  the cast's scene placement or turn.

## Prepare an experimental MOTOR job

Use a [SCORE people-clips-made rig](https://github.com/Babon-Innovations-b-v/score/blob/17cbc945fed77078894c7ee00ff2a48941f43f8d/tools/characters/maker/prop_skeleton.py)
with SOMA's low-resolution topology, 27 parent-first joints, a standing or
walking clip, and compatible weights. Confirm the rig's topology and its
ground contact in the source scene. For the example below, the assumed mass
is 70 kg and the floor is flat at Y = 0. The bridge chains the supplied local
joint transforms into world transforms. It does no contact correction. It does
not import a building's ground mesh or stairs.

```sh
python3 scripts/world_human_bridge.py prepare --rig rig.npz --clip walking \
  --kg 70 --out trial
```

Inspect `trial/preview.json` for motion alone. The folder also holds a native
`job.json`, `targets.npz` and a hash manifest. For an optional local solve,
set `MOTOR_PYTHON` to the absolute path of a Python interpreter with
[MOTOR](https://github.com/Babon-Innovations-b-v/motor/tree/bb9b7a1f8389803c0aa3f511fb0c00779a3dba58)
and its dependencies installed. Use a trusted checkout and a job freshly
generated by the bridge. Only the first command below executes the solver.

```sh
(cd trial && "$MOTOR_PYTHON" -m motor.run job.json out.json)
python3 scripts/world_human_bridge.py motor --folder trial \
  --result trial/out.json --out solved.json
```

The importer checks the job and target hashes, actor key derived from rig,
clip and mass, rate, ordered segments and per-frame muscle count. It uses
the original target joint translations for playback. It reports the arithmetic
mean and maximum of the solver's activation values across frames and muscles.
These quantities are model estimates. They cannot establish fatigue, injury
risk, staff performance, safe workload or suitability for deployment.
Inspect solver residuals and fit separately. The contract tests use a miniature
mesh and authored output to exercise the file interface. A full SOMA, Newton
and MuJoCo solve and a rendered comparison remain unverified.

## Data contract

`brainsnn.human-motion.v1` includes `simulationOnly: true` and
`solverVerified: false`. Source names identify the file format. Hashes identify
the exact inputs used for conversion and cannot authenticate their producer.
The source digest hashes the compact JSON input-hash object in read order,
including its final newline. Compare the entire exported file when binding a
benchmark. Use only files whose origin and rights you have checked.

- `jointNames` indexes `jointsM[frame][joint]` in metres, X/Y/Z with Y up.
  `pathM` gives X/Z hip offsets from frame zero. Both are rounded to five
  decimal places. A camera projection must include the clip-to-scene transform.
- `durationS` spans the first sample to the last. `speedMps` uses the sum of
  half-second hip chords divided by this time, including stops. It is null for
  BREATH or a maximum displacement below 20 cm. A small turn may be smoothed.
- The bridge accepts 2–1,800 motion frames at 1–240 Hz and up to 128 joints.
  Job preparation needs 15–1,800 frames. Individual JSON inputs are capped
  at 96 MiB, motion input for fitting at 12 MiB, profiles at 1 MiB and NPZ
  archives at 512 MiB with each requested array limited to 48 MiB. Object
  arrays are rejected. Unused skin frames are never unpacked.
- For the [synthetic pose benchmark](world-pose-benchmark.md), use native
  motion with a matching fixed camera, independent visibility labels, and
  a corresponding render. A fitted preview has no matching images by itself.
