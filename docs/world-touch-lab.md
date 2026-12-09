# Touch Lab — BrainSNN World Builder

Open `/world/?open=touch-lab` or `/world/touch-lab.html`. This is a review-only tactile workbench, not a certified safety system or a trained material classifier.

## Delivered
- Source-bound capture with 1–128 calibrated taxels, body-frame XYZ positions in metres, raw ADC counts, explicit origin, robot/device/frame and clock IDs, monotonic sequence/time checks, bounded 10,000 frames.
- Median unloaded/known-load calibration; robust MAD noise; rejected saturation, missing values, unresolved fit, drift after an explicitly declared unloaded check and out-of-range force extrapolation. One-point force estimates are provisional; pressure is only calculated when measured area is supplied. Temperature is recorded if supplied, not compensated.
- Rotatable 3D point projection of declared body-frame sensor locations. Neighbor-connected simultaneous contact clusters and force-weighted centroid; no unmeasured full mesh, world pose, or sub-taxel accuracy claim.
- Deterministic authored 24-taxel fixture, selected-frame replay, ON/OFF event encoding, same-clock context correlation, explicit missing readings, raw JSON and source-digested Grace/Motion Lab review file. No backend or dispatch.
- Generic Web Serial USB JSONL source, ROS 2 Float32MultiArray or serial file bridge, example ESP32-S3 firmware, opt-in MuJoCo two-pad simulation producer. These are adapters/prototypes, not vendor-certified integrations. The raw ROS example uses its own host monotonic receipt clock, not synchronized hardware timestamps.
- Window force-pattern reference comparison, with explicit protocol, provenance and abstention. Requires independent labeled measurements; no inference of slip, stiffness, texture or material without qualified shear/motion/load protocols.

## Hardware acquisition
1. Use a low-voltage, board-compatible multiplexer and force sensors; verify ADC input limits/pins and stable reference, then build a 16-taxel example from `scripts/world-touch/esp32_skin/esp32_skin.ino`. No wiring or physical commissioning has been performed.
2. Survey each taxel center in a named robot body frame. Use metres. Measure actual effective area if reporting pressure, otherwise set areaM2=null. Independently measure unloaded and known-force samples, 5–2048 per taxel. Enter a traceable calibration reference and instrument/device identity; rawMin/rawMax must be the ADC bounds.
3. Import a calibration-trial JSON: {"schema":"brainsnn-tactile-calibration/v1","origin":"recorded","id":"skin-cal-1","robotId":"robot-1","deviceId":"esp32-skin-01","frameId":"body","calibrationReference":"bench-ledger-1","neighborM":0.05,"contactN":0.3,"maxGapMs":60,"taxels":[{"id":"T1","xyzM":[0,0,0],"rawMin":0,"rawMax":4095,"unloaded":[999,1000,1001,1000,999],"loadedSamples":[1999,2000,2001,2000,1999],"referenceN":5,"maxDriftRaw":20,"areaM2":null}]} (illustrative numbers only; provide all real taxels in sensor order). Existing normalized profile JSON can also be imported. To obtain a normalized profile, use the exported capture's profile or the calibration function.
4. On secure Chromium with Web Serial, connect at 115200. Before starting contacts, use the explicit unloaded-check option while the skin is unloaded. It starts a fresh capture on the next valid frame; export any earlier samples first. The browser generates a unique default clock ID per page load; use a declared common clock only when synchronized independently. Missing check means provisional calibration. A declared clock ID is not proof of synchronization.
5. Alternatively run `python scripts/world-touch/capture.py profile.json session.json --clock-id bench-clock --source serial --port /dev/ttyACM0` (requires pyserial), or `--source ros2 --topic /touch/raw` in a ROS 2 environment (requires rclpy and std_msgs). Use the file import. The generic ROS topic needs an upstream vendor adapter; no specific FPGA or ROS package is bundled.
6. Attach a JSON context file with schema brainsnn-sense-events/v1, origin, robotId, clockId and events [{id,sense,tMs,referenceId,label}]. Sight, hearing, smell and taste only; matching time is correlation, not causation. Same clock is required.
7. Export raw capture and review. The digest binds normalized capture JSON, not signed device identity. Grace/Motion Lab import is a portable review contract; no authenticated backend receiver is wired.
8. Run the optional native fixture `python scripts/world-touch/mujoco_capture.py sample.json` in a compatible installed MuJoCo + NumPy environment. Native dynamics must be run and independently verified; the browser demo is authored, not this native fixture.

## Qualification gates
- CI: Node regression tests, app build/type checks, desktop/mobile Chromium and WebKit; offline shell assets. Do not infer browser behavior from Node-only checks.
- Physical: calibrated loads across the operating range and repeated unload checks; drift, hysteresis, cross-talk, temperature, calibration residual and repeatability; multi-touch and independent centroid/force ground truth.
- Benchmark target, not result: p95 visualization update latency <=50 ms on chosen hardware, report acquisition-to-render separately from display; report dropped/reordered/invalid frames and clocks. Hardware timestamp synchronization, real 3D shell registration, shear/temperature compensation and vendor-specific ROS drivers require bench work.
- Reference classification: independent held-out labels, fixed acquisition protocol and explicit abstention; report coverage, accuracy and false claims. A force pattern alone cannot establish slip, texture, stiffness, material or safety.
- Protect real robots with independent local safety controllers. No auto-dispatch, fleet command, force limit certification or safety approvals.

## Qualification and portable receipt
The review embeds normalized source capture JSON and SHA-256. Import rederives every field and refuses mismatches; this is not device authentication. Tracks continue only across complete, adjacent frames and mutually unique overlapping groups. Splits, merges, gaps and unknown readings break tracks. Health reports sample intervals and faults. The 48-case authored benchmark reports compute time only. Grace and Motion Lab receivers are separately reviewed; no automatic dispatch or world registration claim.

See [field qualification and held-out learning protocol](world-touch-field-qualification.md) for the new offline benchmark, registration and reference-model CLI. The separate Grace receiver is implemented in XIO-CO PR #69; deployment is a distinct release gate.
