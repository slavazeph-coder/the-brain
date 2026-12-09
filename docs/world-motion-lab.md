# BrainSNN Motion Lab — fixed-base articulated coordination

Status: review branch implementation, not merged, deployed, or qualified on a physical robot. Based on main after integration PR #375 merged; the base tree matches its reviewed integration head. Existing World Builder acceptance criteria remain intact. No NVIDIA GRAIL or cuArms code or datasets are included: both have non-commercial research/evaluation restrictions. Independent research reference: [cuArms](https://research.nvidia.com/publication/2026-11_cuarms-gpu-accelerated-conflict-based-planning-multi-arm-manipulation), [cuArms license](https://github.com/NVlabs/cuarms/blob/main/LICENSE), [GRAIL](https://research.nvidia.com/labs/dair/grail/).

## Run in the application

Use the existing application startup flow. Open `/world/?open=motion-lab` or `/world/motion-lab.html`, compare the authored example or import a Motion Lab JSON scene. Download the source-bound review bundle and the full 12-case campaign. The catalog and offline shell expose the same local workbench. Run `node --test tests/world/motion-lab.test.mjs`. On a built site, run `python tests/world/motion_lab_browser_smoke.py --url http://127.0.0.1:4180/world/motion-lab.html --browser chromium` and repeat with WebKit. All existing World Builder, production build, TypeScript, worker and browser suites remain required.

## Contracts and limits

- Scene `brainsnn.motion-lab-scene.v1`: existing reviewed BrainSNN World v1 map, rectangular floor only; clearance 0.01–0.2 m; 0–24 delay ticks; 2–4 fixed serial revolute arms. Each has a declared profile, common canonical map parent, distinct child frame matching the arm ID, uncertaintyM, supplied maxJointSpeedRadS, and 2–8 joint angle arrays in radians. The default fixture is entirely authored. World Builder Y-up coordinates convert to the arm convention as (x, -z, world-y).
- The existing robot-arm kernel checks environment and self-collision paths with added calibration and clearance allowances. Unknown/no-go regions are full-height exclusion columns. Perimeter and floor are solid exclusions. Fixture/mount contacts need a different model. Each 250 ms scheduling tick is subdivided into four continuous swept bounds using midpoint capsules inflated by an angular-motion bound. Cross-arm segment-distance checks include initial and final holds. The bounded delay-grid search compares the simultaneous baseline with staggered solutions; it does not search arbitrary joint paths, model grasps, assign tasks or use a GPU.
- Source receipt `brainsnn.motion-lab-bundle.v1` hashes exact retained UTF-8 source and serialized report text. These are integrity checks, not signatures, authenticated sensor evidence or operator approval. Reverification recomputes the result. The authored demonstration is a kinematic reference, not learned from video or a trained policy. Skill index retains successes and failures, binds exact scene and body hashes, and refuses physical reuse.
- Grace handoff `brainsnn.grace-motion-review.v1` is review-only; the XIO CONNECT backend, authentication and task dispatch are untouched. Nothing in the workbench sends equipment commands.
- Optional native runner `scripts/world-motion/qualify.py` exports nested fixed-base revolute MJCF and calls actual MuJoCo mj_step if installed. Capsule geometry, inertials, gains, force limits and friction are authored assumptions, not OEM data. The CLI verifies report/source digests but does not independently replan; reverify in the JavaScript layer first. To inspect XML: `python scripts/world-motion/qualify.py review.json --output-dir ./motion-study-001 --xml-only`. To run dynamics, omit --xml-only in a pinned native simulation environment. Native execution remains unqualified in the originating session; no fabricated results.

## Remaining gates

1. Run all existing integration and new workbench gates against the exact updated branch; verify the actual arm/world kernels and desktop and phone-width Chromium and WebKit.
2. Execute the pinned native MuJoCo study with reviewed inertials and actuators, measure tracking/contact, and independently verify calibration. Authored model physics does not establish physical safety.
3. Develop a commercially permissible GPU planner backend and compare wall-clock time, scale, success rate and independent geometry checks against CPU. Full task-and-motion planning, dynamic obstacles, sensor simulation, video-to-motion, actual policy training, cross-body policy transfer, authenticated Grace task integration and physical OEM qualification remain open. Do not report the synthetic benchmark as a comparison with NVIDIA or a physical trial.

## Residual learning experiment

See [Residual policy learning](world-residual-learning.md) for the opt-in simulator policy, actual PPO trainer and paired held-out review protocol. The native arm dynamics and physical deployment remain independently gated.

## Touch Lab companion receiver
Import a self-contained review bundle in the tactile observations panel. The exact original normalized capture is hashed and the receipt is independently regenerated using the same core modules as Touch Lab. Contacts remain in the declared body frame. They are intentionally not passed into planning/collision checks, and no physical safety or policy promotion is inferred. Simulation/recorded origins remain explicit. This stacked PR depends on #378 and the exact evidence module contract in #384; reconcile the shared service-worker cache and audit on integration.
