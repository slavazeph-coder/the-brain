---
type: project
description: Wire a robot brain game at /world/wire.html; the player's wiring is a spiking controller exported to Python, Arduino and ROS 2
---

# Wire a robot brain (Dec 15)

- Page `/world/wire.html`; core `public/world/wire-core.mjs`, exporters `wire-export.mjs`, doc `docs/wire-brain.md`, tests `tests/world/wire-brain.test.mjs`.
- Why it exists: every other BrainSNN game changes the room while the BrainSNN planner drives, so nothing the player makes runs on a robot. Here the wiring is the controller.
- Keep the neuron step to + - * / on literal constants. That is what makes CPython and g++ match the browser bit for bit. Any `Math.exp` in the step breaks parity across languages.
- Level answers, the lessons (uncrossed eyes fail, eyes alone hit the box) and `CHAMPION` are all pinned by tests. Retune levels with the test, not by eye.
- Robot-ready = 8/10 seeded rooms and at most 3 bumps, with sense noise and one weaker wheel. The ROS 2 node is stub-checked only; nothing has driven hardware.
- Events: wire_brain_viewed/run/level_completed/tested/exported. `wire_brain_exported` is the number that says whether anyone takes a brain to a real robot.
- Shared links use `+` in the code: read `location.hash` by hand, never with URLSearchParams.

## Integration review

- Consolidated with Universal Brain Model research (#409), dock replay (#418), warehouse picking (#421), Grace and the current room/camera/field-AR additions. Keep all shell assets and cache-version assertions together; the combined cache is `v115-warehouse-grace`.
- A fresh empty or invalid ROS scan previously became clear space and could publish motion. Require valid metadata and observed coverage in all three sectors, stop on stale or backward-clock data, and reset the controller on stops. Positive infinity is accepted only with the explicit `allow_infinite_ranges` scanner policy. NaN, negative infinity and missing sectors never become clear space.
- Arduino no-echo previously drove despite a missing front sensor. Default `NO_ECHO_IS_CLEAR` to false; allow the prior behavior only as an explicit operator choice. Stop and reset on unknown echoes or an open enable switch.
- Both regressions failed against the original exports and pass with the fix. The Python/C++ neuron arithmetic is unchanged; these remain simulator and stand-in API checks, not hardware qualification.
- Integration checks: 66 focused World tests, 28 neural adapter contract tests, six dock adapter tests, and the Python-to-browser neural receipt check passed. Application checks passed with 1,176 app tests, 73 Arena analysis tests, TypeScript lint and a production build.

## PR #422 acquisition-time review

- The generated ROS callback stamped local arrival as freshness without checking `LaserScan.header.stamp`. A regression with repeated fresh deliveries of 500-ms-old acquisitions failed before the fix because wheel commands remained nonzero. Review: https://github.com/slavazeph-coder/the-brain/pull/422#discussion_r4934506800.
- Require a valid positive first-ray acquisition stamp in the node's ROS clock domain, no future timestamp, and a strictly newer stamp than the last accepted acquisition. Check acquisition age and the independent arrival watchdog on every tick. Use integer nanoseconds so one-nanosecond replay/order/future boundaries remain exact at epoch scale.
- A backward clock cannot be hidden by a freshly delivered scan. Stops clear cached data while retaining clock and acquisition watermarks; clock catch-up needs a fresh later scan before motion can resume. The fixture covers stale/future/replayed/out-of-order/missing/malformed stamps, exact expiry, and backward-clock delivery. Positive-infinity opt-in and Python/C++ numerical parity remain unchanged. These are generated-code stand-in tests only, with no ROS graph or hardware execution.
- Validation: the new stale-acquisition regression failed on the old exporter; after the fix, `node --test tests/world/wire-brain.test.mjs` passed all 10 tests with no skips, including exact Python/C++/Arduino parity and the ROS stand-in fixture.

## PR #422 sensor QoS review

- Passing only queue depth `10` to the generated LaserScan subscription requested reliable QoS and could not match standard best-effort scanner publishers. Import and pass `rclpy.qos.qos_profile_sensor_data` for `scan`; the optional light subscription and command publisher retain their existing profiles.
- The stand-in now records each actual subscription QoS argument. Its new sensor-profile assertion failed before the export change. This checks the generated API contract without claiming a live DDS/ROS graph qualification. Keep the acquisition-age, arrival watchdog, replay/order, backward-clock and range-coverage checks alongside this compatibility fix.
- Full wire qualification passed all 10 tests with no skips after the fix. Review: https://github.com/slavazeph-coder/the-brain/pull/422#discussion_r4934675854.
