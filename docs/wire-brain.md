# Wire a robot brain

`/world/wire.html` — a game where the player's wiring *is* the robot controller.

The other BrainSNN games let the player change the room while the BrainSNN planner drives. Here the player builds the
driver: they draw wires between a two-wheel robot's senses (an always-on neuron, two light eyes, three wall senses),
two optional helper neurons and two wheel neurons. Each wire either pushes or holds back, with a strength from 1 to 3.
The result is a 10-neuron leaky integrate-and-fire network (Braitenberg-style), stepped at 1 ms and read out at 50 Hz
as two forward wheel commands.

## Files

| File | What it holds |
| --- | --- |
| `public/world/wire-core.mjs` | Neuron model, robot body and senses, rooms, six levels with tested answers, the new-rooms check, share codes. No DOM. |
| `public/world/wire-export.mjs` | Generates `brain.json`, `wired_brain.py`, `wired_brain.ino` and `wired_brain_ros2.py`. |
| `public/world/wire.html`, `wire.css`, `wire.mjs` | The page: SVG brain editor, canvas room, run loop, exam grid, downloads. |
| `tests/world/wire-brain.test.mjs` | Level answers, lesson failures, determinism, the robot-ready check and export parity. |

## Rules that keep the exports honest

- The neuron update uses only `+ - * /` and comparisons on literal constants (`exp(-dt/tau)` is written out once).
  CPython and 64-bit C++ therefore reproduce the browser's wheel commands exactly; the test compiles and runs both.
- Every export carries a self-test: a fixed, brain-independent sense sequence (`selftestInputs`) and the browser's
  outputs. `python3 wired_brain.py` exits non-zero if the largest difference is above 1e-12. The Arduino sketch prints
  the difference on boards with 64-bit doubles and skips the check on AVR (32-bit `double`).
- The ROS 2 node is checked against a stand-in `rclpy` only: sign conventions (game left is negative, ROS left is
  positive), 50 Hz `cmd_vel`, and zero velocity on missing, late, invalid or uncovered scan sectors. A backward
  clock also stops motion. The scan subscription uses `rclpy.qos.qos_profile_sensor_data`, whose
  [best-effort reliability](https://design.ros2.org/articles/qos) is compatible with sensor-data publishers;
  a queue depth alone would request the default reliable subscription. The fixture checks the actual QoS
  profile passed to `create_subscription`. The [LaserScan header](https://github.com/ros2/common_interfaces/blob/rolling/sensor_msgs/msg/LaserScan.msg)
  identifies acquisition of the first ray and must use the node's current ROS clock domain. Acquisition age and
  time since arrival are checked separately against `scan_timeout` (default 0.25 seconds). Zero, malformed,
  future, stale, replayed or out-of-order stamps stop the controller. Integer nanoseconds preserve ordering at
  epoch scale. Stops clear the cached scan while retaining accepted timestamp and clock watermarks: a newly
  delivered old scan or a clock that catches up cannot alone restore motion. A fresh, later acquisition is needed.
  Each of the three required sectors must have a finite in-range reading by default.
  A scanner that documents positive infinity as clear to its `range_max` can explicitly opt in with
  `--ros-args -p allow_infinite_ranges:=true`; empty sectors, NaN and negative infinity still stop the controller.
  The node has not run on a ROS graph.
- The Arduino sketch drives only while its enable pin is pulled to ground; opening the switch stops both wheels.
  A missing ultrasonic echo also stops both wheels by default: the sensor cannot distinguish an out-of-range object
  from a disconnected or failed sensor. `NO_ECHO_IS_CLEAR = true` explicitly restores the alternative no-echo
  policy only when the operator selects it. Both policies and the enable switch are covered by the compiled sketch test.

## The robot-ready check

Ten seeded rooms (`NEW_ROOM_SEEDS`), each checked reachable by a grid search, with ±0.04 sense noise, one wheel 4–15%
weaker and a dropped box in four of them. Ready means 8 rooms reached with 3 bumps or fewer in total. `CHAMPION` is the
spoiler brain the tests hold to that bar and to clearing levels 4–6 without bumps.

## Limits

The room is a 2-D top view with a circular robot, ideal ray-cast distance senses and a lamp that boxes do not shade.
Passing here says the wiring is sensible, not that a specific robot is safe. Real kits need sensor calibration
(the sketch's `LIGHT_DARK`/`LIGHT_BRIGHT`), a speed cap and a stop switch.
