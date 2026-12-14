# BrainSNN Robot SDK

The game exports a plan. This package checks its geometry and replays it locally. A separate, explicitly enabled adapter can submit reviewed survey goals to a commissioned ROS 2 Jazzy / Nav2 mobile robot. **The adapter has only been exercised offline with simulated data and mocked action responses. It requires integration and physical qualification before deployment.**

## Using the same project as the game

Open **Projects → Export project**. If the active route passes the browser checks, the file includes a simulation-only replay with its project ID, revision and SHA-256. Replace the example filename with your actual export. The offline tools below do not upload the file or request motion.

```sh
python3 try_sdk.py route-project-R2.json --trace project-run.json
node scenarios.mjs route-project-R2.json > scenarios.json
```

Return **project-run.json** with **API & SDK → Open trace** while the matching revision is active. Keep the original mission bytes for any API job. The HTTP service accepts mission JSON only. A project export contains local notes, history and possibly a floor plan. Keep it private. An embedded hash detects inconsistent bytes and does not establish trust. The scenario CLI and offline replay use the embedded mission, independent of editing history. A project without a valid replay can still open in the editor.

## First run

Unzip the kit on Linux with Python 3.10 or newer. From the unzipped directory, start a temporary loopback service, validate First Delivery, replay the plan and save the positions with one command.

```sh
python3 try_sdk.py --trace first-run.json
```

In the game choose **API & SDK → Open trace** and select the new file. The demo closes the service and deletes its temporary state. It creates the named trace only if that file does not already exist. Use `python3 try_sdk.py mission.json --trace second-run.json` with your own export. The trace reads the longer local history of up to 4,096 events. The default live API page still covers a rolling 512-event window. Check the trace’s partial flag before comparing a full trip.

- [REST and Python walkthrough](API.md) covers the persistent local service, authentication, validation, telemetry, cancellation and the review inbox.
- [Node SDK and TypeScript](node-sdk/README.md) includes a native client for applications on the same host.
- [OpenAPI 3.1](openapi.json) describes the protocol. Keep tokens in the local app or service environment.
- Run `node scenarios.mjs delivery.json > scenarios.json` under Node 22+ to test the mission with the game’s five simulated conditions. The controller plans from the goal list. This differs from HTTP replay, which checks and follows the exported polyline. Neither tests an actual vehicle.

## Try the offline replay

Use Linux and Python 3.10 or newer. The replay and tests need only the standard library. From the unpacked directory run

```sh
python3 runner.py sample.json
python3 runner.py mission.json > run.jsonl
python3 -m unittest -v
```

Replace `mission.json` with an exported mission. Exit code 0 means every goal completed. A refusal or interruption exits with code 2 and a reason on stderr. Each output line records one decision, pose or arrival. Offline replay follows the polyline at the selected speed in virtual time with instantaneous heading changes. It checks geometric clearance, progress along the exported route and goal order. The replay has no ROS connection and does not model dynamics, sensor error, grasping or a physical delivery.

## What can run

- The file must be a `brainsnn.mission.v1` export with `motionAuthorized: false`. The runner binds the exact bytes to a SHA-256 digest, validates the start and each ordered goal, and checks every segment against the map limits, floor and obstacles. Unknown and restricted objects are solid. The clearance radius equals half the body diagonal plus the margin. Units are metres, radians and seconds.
- All game missions stay offline. Live input requires an observed, scale-reviewed and map-reviewed rectangular World v1 survey with `source: "survey"`. Nonrectangular floor polygons are replay-only. Treat provenance flags as claims. Independently verify the survey, obstacles, clearances, payload, frame alignment and goals against the physical site before issuing a local review.
- The adapter sends one [NavigateToPose](https://api.nav2.org/actions/jazzy/navigatetopose.html) action per goal. A Nav2 installation plans and replans its own route. The preview polyline is never converted into motor commands. The local operator supplies the arrival headings. Nav2 and the independent supervisor must enforce speed, footprint, no-go zones and the safe operating area along the **actual** path, including recovery maneuvers.
- This package provides no emergency stop, drive interlock, sensor stack, localization source or certified safety function. Use an independent protective stop and a fail-closed drive guard that can stop motion even if Linux, networking, the ROS graph or this process fails. Review the [Nav2 Collision Monitor limitations](https://docs.nav2.org/jazzy/configuration_and_development/configuration_guide/core_servers/collision_monitor/configuring_collision_monitor_node/).

## On-robot integration contract

Install and source ROS 2 Jazzy with `rclpy`, `action_msgs`, `nav2_msgs`, `geometry_msgs`, `std_msgs` and a commissioned Nav2 stack. There are no pip dependencies. Use a dedicated, access-controlled ROS graph with authenticated peers, synchronized wall clocks and simulation time disabled. Hashes, session tokens and topic counts alone cannot authenticate a publisher.

The node runs at `/<robot_id>/brainsnn_mission_runner`. All names below are relative to `/<robot_id>/`. Use one active runner and one interlock and localization publisher per robot. The topics use reliable, volatile QoS with a queue depth of 5.

| Interface | ROS type | Direction and requirement |
| --- | --- | --- |
| `navigate_to_pose` | `nav2_msgs/action/NavigateToPose` | The local Nav2 action server accepts map-frame targets and returns success with zero error code. |
| `brainsnn/pose` | `geometry_msgs/msg/PoseWithCovarianceStamped` | Supply fresh, planar, map-frame poses with a normalized yaw quaternion and valid nonzero XY and yaw covariance. |
| `brainsnn/runner` | `std_msgs/msg/String` | The runner publishes JSON every ~0.1 s with `schema` set to `brainsnn.runner.v1`, `session`, `robot_id`, `site_id`, `mission_sha256`, `map_sha256`, `stamp_unix` and `state`. |
| `brainsnn/interlock` | `std_msgs/msg/String` | An independent site supervisor sends fresh, validated JSON approvals for this session only. |

The supervisor must verify the robot identity, independently derived active map digest, approved mission digest, navigation constraints and active protections. Use the same independently defined map artifact and byte representation at review and at runtime. Do not copy a requested digest into an approval without verification. The supervisor returns `schema` equal to `brainsnn.interlock.v1`, the current session, both IDs, both verified digests, `stamp_unix`, strictly increasing integer `seq` and four booleans `permit`, `route_clear`, `localized` and `drive_guard_ok`. Each must be true for dispatch and continuation. During `checking` the supervisor may indicate readiness while physically holding motion. Only accept a current, approved `running` lease. Revoke drive authority upon `stop`, `finished`, a lost lease, or any fault. The supervisor must independently restrict actual navigation and verify device stop.

Publish pose and interlock updates at 10 Hz or faster. The adapter rejects timestamps over 0.5 s old or over 0.05 s in the future, discontinuities, unauthorized map changes and expired approvals. It stops on an unacknowledged goal after 3 s, no 3 cm improvement toward the endpoint for 12 s, or a goal lasting 180 s. A valid detour may trigger the progress timeout. These software limits are conservative integration defaults. Commission the independent physical stop response for the vehicle and site.

## Local operator review

Keep the review outside the browser in a protected local directory. Use a regular file owned by the runner account or root with private permissions such as 0600. The example below is deliberately disabled and expired. Its numbers are illustrative. Create a fresh review for each run only after independent verification.

```json
{
  "schema": "brainsnn.local-review.v1",
  "approved": false,
  "mission_sha256": "<SHA-256 of exact approved mission file>",
  "map_sha256": "<SHA-256 of verified active site map artifact>",
  "robot_id": "unit07",
  "site_id": "warehouseA",
  "expires_unix": 0,
  "frame": "map",
  "top_left_x": 0,
  "top_left_y": 0,
  "yaw_rad": 0,
  "bounds_xy": [0, -8, 13, 0],
  "start_yaw_rad": 0,
  "goal_yaws_rad": [0],
  "tolerance_m": 0.10,
  "max_xy_sd_m": 0.04,
  "max_yaw_sd_rad": 0.06,
  "profile": {
    "schema": "brainsnn.follower-profile.v1",
    "reviewed": false,
    "robot_id": "unit07",
    "model_id": "rover",
    "width_m": 0.78,
    "depth_m": 0.86,
    "footprint_radius_m": 0.580517,
    "safety_margin_m": 0.10,
    "max_speed_m_s": 0.65
  }
}
```

Use `sha256sum` on the independently approved files. The review expires within one hour. The profile must match the exact physical body dimensions including payload and the selected model ID. Supply half the body diagonal within 0.000001 m. Bounds are `[min_x,min_y,max_x,max_y]` in the map frame with clearance applied inside them. The map position is the top-left XY translation plus the rotation by `yaw_rad` of `(x,-z)`. Give one absolute map heading in `goal_yaws_rad` per goal. The start and arrival headings must match within `max_yaw_sd_rad`, which also limits yaw uncertainty. The supervisor must verify pose, clearance, positioning error and the safe stop envelope against site conditions.

After commissioning with a simulated ROS graph, verifying all fault cases and validating the physical stop independently, the on-site entry point is

```sh
python3 runner.py survey-mission.json --live --robot unit07 --site warehouseA \
  --review /etc/brainsnn/reviews/run07.json --stop-file /run/brainsnn/unit07.stop
```

The review directory must allow creation of a sibling `.consumed` file. Each review path is consumed before connection, even if connection fails. The stop directory must already exist. Presence of the stop file, SIGINT, SIGTERM or SIGHUP requests a stop. On a fault the runner revokes its lease and requests cancellation of its own goal. It waits up to three seconds for a terminal action result and never auto-resumes. A terminal action response does not prove physical standstill. If motion is uncertain, use the independent site stop immediately and verify the robot is stationary.

## Lost Signal • offline research preview

Use Python 3.10+, NumPy and SciPy in an isolated research environment for this optional module. No new dependencies are needed for the normal route runner. Open **Robot missions → Projects → Lost Signal → Review a sensor or object recording**. Files remain local. Only use trusted, authorized inputs. Choose a fresh output path. The panel accepts up to 4 MB and 6,000 samples. Replay advances by sample index and shows elapsed seconds. The recording never becomes a robot command.

### Motion

Use a local [FORM-HOI](https://huggingface.co/datasets/nvidia/form-hoi) object pose array (N × 4 × 4, metres, homogeneous transforms, xyzw output quaternions). Use the actual source rate in place of 30. A sibling failure_segments.json is read automatically. Supply a normalized dictionary or nested lists of half-open integer ranges with --qc if the source schema differs. Every marked sample and its adjacent edges are excluded from the travel total. Absence of flags is no assurance of accuracy. Optional --hands takes an N × 2 × 3 NumPy array of left and right positions in the same coordinates. --span produces paired proxy points for inspection only, with no IK, collision or force model.

    python signal_lab.py object poses.npy --fps 30 --out object.json
    python signal_lab.py stereo tracked.npz --fps 30 --span 0.32 --out tracked.json

The stereo archive contains projections (V × 3 × 4 calibrated pinhole matrices, positive depth), model (K × 3 metric object points) and pixels (N × V × (2+K) × 2 undistorted pixel coordinates). Supply two hand points followed by at least three non-collinear, corresponding object points. Alternatively supply synchronized grayscale images (N × V × H × W) and first-frame seeds (V × (2+K) × 2). Natural feature tracking searches ±7 pixels with forward/backward rejection. Start with short textured clips. Fast motion, occlusion and poor registration can reject the sequence. Whole-body pose inference and humanoid control are out of scope.

For a load comparison, pre-register the clip to the selected 13 × 8 m floor. X is right, Y is down the plan and Z is up. Time zero is departure. This is a planar overlay with a fixed 46 cm object radius, no person model and no height filtering. At 10 Hz it can miss between-sample contacts. Short clips are marked partial. Flagged frames or gaps over 200 ms prevent comparison. Never interpret a positive gap as physical clearance.

### Mapping and session review

Use a local [Odyssey devkit](https://github.com/Fusion-Goettingen/odyssey-devkit) sequence. Confirm timestamp units, gyro radians per second, a level Z-up first scan, sensor frame alignment and relative sensor elevations for each deck before use. Example values are illustrative.

    python signal_lab.py odyssey ParkingGarage1 --seconds-per-tick 1e-9 --heights 0 3.2 6.4 --limit 300 --out map.json
    python signal_lab.py compare pair.npz --out proposal.json

The reader expects metadata/lidar_timestamps.txt, ouster/TIMESTAMP.bin (float32 × 6), m300/imu.txt (time and gyro columns 0, 8–10) and optional refsys/lidar_poses_ref.txt. The reference only scores the estimated path after first-pose alignment. Gyro integration and constant velocity seed trimmed scan registration. Nearby keyframes can correct current pose locally. No global pose graph optimization, per-point deskew or accelerometer bias estimation is performed. Floor indices follow the supplied heights, with null for transitions. A 20 cm cell must recur in three scans to enter map.points.npy. Distant returns may include ghosts or genuine objects. Repeated reflections and parked vehicles can persist. Inspect map_at_capacity, flagged samples, residuals, loop candidates and reference errors before interpreting results.

For pair.npz supply base and observed persistent xyz arrays plus guess, a coarse 4 × 4 transform from observed to base. Reject pairs on different floors before use. Review proposed additions and unobserved points over 40 cm from matches per session. These are manual review records. No shared map is changed. Repeated geometry can cause false matches. Full gyro fusion and session comparisons have synthetic regression coverage only.

To check a partial sequence without IMU files, run `python signal_lab.py pairs ParkingGarage1 --limit 7 --out pairs.json`. The report lists identity-seeded pair fits for numerically sorted filenames. Inspect timestamp gaps. This mode cannot estimate trajectory accuracy. On the first seven scans of [Odyssey ParkingGarage1](https://odyssey.uni-goettingen.de/download/ParkingGarage1/) (Kurda, Steuernagel, Jung and Baum, CC BY 4.0), consecutive median residuals after filtering and subsampling were 0.091–0.112 m. No source frames are redistributed.
