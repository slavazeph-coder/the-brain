# Capture a refill-bay encounter

`refill_capture.py` turns a finite window of instrument readings into a run that the BrainSNN refill-bay page can import. It records values, units, source identity, time of acquisition and calibration. The decision is advisory. Each JSONL input belongs to one scrubber encounter. Use separate logs for simultaneous encounters and retain the original frames and recordings with the exported run.

## Prepare the site

1. Assign a stable name to each bay, for example `bay-2`. Print a different 36h11 AprilTag for each bay. Measure its outside black-square edge in metres after printing. For optional localization, survey the tag centre and orientation in the site's known coordinate frame. Attach an ID to the survey and record it in the configuration. Mark used tags on the dock so a moved tag can be resurveyed.
2. Give each physical instrument an ID and each calibration a revision. Use one acquisition clock across sources or verify clock offsets against the freshness windows before each session. Bring up a single scrubber and a known dock first. The role names `scrubber`, `courier` and `dock` in this version refer to the instruments assigned to this encounter; keep their actual serials in `instrument`.
3. Mount the switch so a seated robot holds it closed. For a load cell, measure tare and repeatable loads for partial and full docking on the actual fixture. Select a local threshold, dwell and release hysteresis on held-out approaches. The sensor adapter emits its measured `seated` state and can retain the raw force, units and calibration ID. Record the independent operator result before revealing the detector decision during a blinded trial.
4. For the VOC input, supply the paired temperature and relative humidity to the gas sensor, advance the device's VOC index algorithm at its specified sampling cadence and record only valid conditioned readings. Collect a baseline at the same waypoint under repeatable operating conditions. Retain the raw signal, temperature, humidity and baseline revision with the measured index. An unusual reading triggers another visit.
5. For the liquid input, record conductivity in µS/cm and liquid temperature in °C from the relevant clean fill line. Check the probe against its calibration standard. Collect local water and known approved batches, then define a site-specific conductivity and temperature window. Keep temperature-compensation settings consistent across calibration and measurement. A matching sample supports a range check; chemical identity or hygiene requires an independent measurement.
6. Use a fresh two-bay test configuration. The following JSON illustrates the file shape. Replace **all** sample values and site, device, survey and calibration labels with measured commissioning values. Omit `map` if a survey is unavailable. Omit `camera` when an external detector supplies the ID and pose.

```json
{
  "site": "training-site", "referenceId": "fill-batch-and-voc-study-v1",
  "references": {"vocMaxDelta": 30, "fillMin": 180, "fillMax": 220, "referenceTempC": 21, "tempToleranceC": 1},
  "map": {"frame": "room-metres", "survey": "bench-survey-v1", "planAxes": ["x", "y"], "bays": {
    "bay-1": {"tagId": 1, "tagSizeM": 0.08, "worldFromTag": [1,0,0,0, 0,1,0,0, 0,0,1,1, 0,0,0,1]},
    "bay-2": {"tagId": 2, "tagSizeM": 0.08, "worldFromTag": [1,0,0,2, 0,1,0,0, 0,0,1,1, 0,0,0,1]}
  }},
  "camera": {"instrument": "scrubber-camera-2", "calibration": "intrinsic-calibration-v1",
    "sizePx": [640,480], "intrinsics": [510,510,320,240], "distortion": [0,0,0,0,0], "maxReprojectionPx": 1.5}
}
```

## Acquire instrument events

Use the [bench sensor guide](sensor-node.md) for the Raspberry Pi contact, air and fill-line readers. Stream one JSON object per line to `trial.jsonl`. Every object needs `id` (unique per observation), `source`, `sense`, `bay` (observation context, entered or measured independently), `atMs` (Unix milliseconds at acquisition), `instrument`, `calibration` and `value`. Empty `tag` encodes an unreadable tag. `bay` and `value.tag` can disagree. On a Linux host, capture a bounded session from a USB serial adapter that emits this format after setting the board's actual baud rate, then close the session before freezing the decision. Board uptime or host receipt of buffered messages is insufficient to date a sample.

| Channel | Allowed source | Required value fields |
| --- | --- | --- |
| Sight | `scrubber`, `courier` | `tag`; optional calibrated `cameraFromTag` |
| Hearing | `dock` | `tag` from the acoustic swipe decoder |
| Touch | `scrubber`, `dock` | `seated` boolean |
| Smell | `scrubber`, `courier` | `index`, `baseline` on the VOC index scale 1–500 |
| Taste | `dock` | `conductivityUsCm`, `tempC` |

The following is a format example using a fictitious event. Preserve real instrument timestamps in field runs.

```json
{"id":"attempt07-seat","source":"dock","sense":"touch","bay":"bay-2","atMs":1800000000000,"instrument":"bay2-switch-B","calibration":"seat-test-17","value":{"seated":false}}
```

The optional frame reader uses OpenCV 4.7+ with ArUco and NumPy. It reads a camera frame in its original orientation and resolution. Calibrate the lens using the same focus and resolution. For a single known marker it estimates pose, retains the detected corners and checks the reprojection error. More than one detection leaves the bay unreadable; a visible unregistered tag keeps its decoded ID. Measure pose error against independent surveyed positions and check difficult viewing angles. The reprojection limit alone cannot rule out a mistaken planar pose.

```sh
python3 scripts/world-refill/refill_capture.py image --config site.json --image dock-frame.png \
  --source scrubber --bay bay-2 --id trial07-frame --at-ms "$frame_acquisition_ms" >> trial.jsonl
```

Read the [acoustic strip guide](acoustic-tag.md) for the dock microphone, printed strip and WAV decoder. Glue code that reads calibrated upstream AprilTag poses can skip the frame reader and emit the same sight JSONL. Use row-major right-handed rigid transforms in metres. `cameraFromTag` maps a point in the tag frame to OpenCV's camera frame (x right, y down, z forward). `worldFromTag` maps from the **same** tag frame to the surveyed site frame. The tag frame origin is its centre, x right, y up and z out of the printed face. BrainSNN derives the camera's pose using `worldFromTag × inverse(cameraFromTag)`. Each located observation retains the survey, frame, time and device. A scrubber camera pose can serve as the encounter's map reference at that instant. A dock tag by itself supplies no measured camera pose. `mapSurvey` retains the positions of up to 256 surveyed tags. Define `planAxes` in the map configuration to select the two coordinate axes that represent its floor plan. Omit it for surveys with an unknown floor plane.

## Freeze and review a decision

```sh
python3 scripts/world-refill/refill_capture.py compose --config site.json --events trial.jsonl \
  --bay bay-2 --at-ms "$decision_unix_ms" --output trial07.json
```

To use standard input, replace `--events trial.jsonl` with `--events -` and finish the finite capture with EOF. For a live acquisition omit `--at-ms` to use host wall-clock time when the capture closes. For historical playback always specify the original decision time. Later events belong in a later decision. Captures are bounded to 4,096 observations, 1 MiB of raw JSONL and 256 KiB per exported run. The recorder rejects invalid, future-dated or duplicate observations and only replaces the output after all readings pass validation. `captureSha256` identifies the original input bytes for later comparison. `origin: recorded` describes imported evidence supplied by the operator, without attesting to its hardware origin.

Open the refill-bay page from the Robot Handshake Lab and import `trial07.json`. Preserve incomplete attempts. For the 30-trial comparison, record the actual bay, seating and fill outcome independently of the detector, store references while the run IDs are blinded, and compare the same approaches in both modes. Replay the original decision time and raw evidence before investigating a mismatch.

## Ask another node for a fresh measurement

On a Linux bench, mount the same directory on the coordinator and peer, with support for hard links, atomic rename and filesystem locks. Give the coordinator and peer accounts a dedicated shared group, pre-provision the mailbox root with that group and mode `2770` (setgid and group read/write/execute), and ensure both accounts have access. The coordinator creates the role, requests and replies directories with mode `2770` even under umask `022`; existing directories must already be group-writable setgid directories with the same group. The coordinator rejects misconfigured paths rather than widening existing permissions. Use one mailbox root per site and synchronize both host clocks. With a recent recorded run, select the pending peer observation on the browser page and export its request. Alternatively the coordinator can publish and await a request in one command. For example, when the missing check is dock seating, run:

```sh
node scripts/world-refill/peer_exchange.mjs --run current-run.json --source dock --sense touch \
  --mailbox /mnt/refill-mail --output after-contact.json
```

The printed request ID determines the input and output filenames below. Substitute it for `REQUEST_ID`. On the dock computer, use site, reference, role, bay, instrument and calibration values from the local commissioning record. A handheld USB handoff can use `--request` and `--output` directly; both transfer and sampling must fit within the request's one-minute window. A shared mount is more practical for a short-lived contact measurement.

```sh
request_id=REQUEST_ID
mailbox=/mnt/refill-mail
python3 scripts/world-refill/sensor_node.py touch --source dock --bay bay-2 --pin 17 \
  --instrument dock-switch-2 --calibration seat-geometry-17 | \
python3 scripts/world-refill/peer_reply.py --site training-site --reference-id fill-batch-and-voc-study-v1 \
  --source dock --bay bay-2 --instrument dock-switch-2 --calibration seat-geometry-17 \
  --mailbox "$mailbox" --request "$mailbox/dock/requests/$request_id.json" \
  --output "$mailbox/dock/replies/$request_id.json" --events -
```

A courier can answer a request to revisit the air-reading waypoint. Condition the sensor and establish its local baseline before issuing the request, then record the courier's new sample at the flagged bay. For a short finite acquisition log use the ID of the actual after-request sample:

```sh
python3 scripts/world-refill/peer_reply.py --site training-site --reference-id fill-batch-and-voc-study-v1 \
  --source courier --bay bay-2 --instrument air-pair-3 --calibration waypoint-air-check-5 \
  --mailbox /mnt/refill-mail --request "/mnt/refill-mail/courier/requests/$request_id.json" \
  --output "/mnt/refill-mail/courier/replies/$request_id.json" --events courier-visit.jsonl \
  --observation-id "$measured_event_id"
```

The responder accepts exactly one matching reading, requires its original acquisition time and rejects expired requests, simulated input, future samples, duplicate IDs and mismatched attribution. If an instrument row supplies `site` or `referenceId`, that field must match the responder's configuration. Otherwise those two labels come from the commissioned instrument's local assignment. These files carry operator-supplied evidence on a trusted bench network. The worker does not authenticate devices. It publishes complete JSON by atomic rename, and competing worker processes use a filesystem lock to preserve the first distinct reply. A repeat with the same measurement within its valid window is idempotent.

For a browser-issued request, import the reply into the same open encounter that issued it. The coordinator path writes the updated run to `--output`; import that run to inspect the new measurement and decision. Preserve both request and reply files alongside the original capture for review.
