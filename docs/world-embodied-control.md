# Embodied control in BrainSNN

Touch Lab now closes a simulated body–sense–controller–action loop. An object is grasped by two compliant fingers; a support withdraws and contact friction changes while the controller observes forces, slip, finger deformation and optional object motion. The resulting actuator commands change native physics. Every control interval is recorded for replay and comparison.

Open `/world/?open=touch-lab` and choose **Compare both controllers**. The browser runs MuJoCo 4.0.1 locally in a worker. The previous tactile capture, calibration, USB and recording-review tools remain below the trial. Choose MuJoCo or SoRoSim++ under **Recorded physics**, then **Open recorded comparison** to inspect retained actual native runs without starting another simulation.

## Delivered boundaries

| Component | Implemented behavior | Evidence limit |
| --- | --- | --- |
| Browser body | Native MuJoCo WebAssembly, two compliant jaw hinges, contact forces, friction change, moving support and free object | Authored mechanics and ideal solver sensors; no calibrated physical robot |
| Python MuJoCo | Same source XML, task, observations and controller equations | CPU simulation; not MuJoCo Warp/GPU throughput qualification |
| Python SoRoSim++ | Pinned native C++ build, two Cosserat flexures, contact solver and state-preserving material transition | A different body discretization; cross-engine task transfer is tested, numerical equivalence is not assumed |
| Conventional control | Persistent bounded force feedback and slip-driven target adaptation | Fixed coefficients; no fitting during evaluation |
| Software SNN | Sixteen persistent LIF neurons, sensory-current encoding and spike-count force decoding | An engineered digital controller, with no natural neural-code or biological-learning claim |
| Cortical API | Explicit channel/stimulation configuration, API-clocked loop, raw/spike/stimulation/application-stream recording and bounded decoder | Actual SDK simulator exercised; CL1 device timing, culture response and hardware control remain unqualified |
| Site coordinates | Source-retaining metric SE(3) frame chain, map revision, pose clock and freshness checks | Consumes a declared localization result; does not run Vega or establish localization accuracy |
| Grace/MCP | `brain_embodied_review` validates source bytes, model digests, clocks, traces, metrics and matched comparisons | Review only; no motor or fleet command is generated |

## Using the browser trial

1. Choose mass, the surface friction after two seconds, and the sensory inputs to retain. Removing touch, body state or vision is an information ablation; it does not change physical dynamics.
2. Run the spiking controller alone or compare it with the conventional controller. Both use the same model, seed, task conditions and ablation. The UI remains responsive because physics executes in a worker.
3. Inspect the recorded body, contacts, force trace, spikes and task outcome. The replay advances recorded samples only. Changing a setting never changes an existing recording.
4. Download the episode study. Reopening recomputes metrics and comparison records, verifies retained model bytes and checks any site-binding receipts. An imported execution claim remains a source declaration, not independent attestation.
5. A cancellation retains the completed prefix as a failed/interrupted attempt. A failed attempt cannot supply a successful comparison delta. The previous valid record remains available if an import is rejected. The latest accepted record is retained locally when IndexedDB is available.

## Native commands

From the repository root, use an isolated Python 3.12 environment:

```sh
python3.12 -m venv .venv-embodied
.venv-embodied/bin/python -m pip install -r robotics/embodied/requirements-physics.txt
.venv-embodied/bin/python -m robotics.embodied --backend mujoco --controller snn --output output/embodied/snn.json
.venv-embodied/bin/python -m robotics.embodied --backend mujoco --study --all-ablations --output output/embodied/mujoco-study.json
```

The study command retains all 24 requested episodes: three declared conditions, two controllers and four information variants. The development condition is seed 7 at 80 g with friction 0.8→0.35. Held-out seed 31 uses 120 g, friction 0.7→0.25 and no vision; seed 47 uses 60 g and friction 0.55→0.18. Coefficients were frozen after development and before those held-out conditions were evaluated. The runner never selects a favorable subset or retunes coefficients.

To build and execute the optional SoRoSim++ backend on Linux x86-64 with AVX2/FMA and a C/C++ compiler:

```sh
.venv-embodied/bin/python robotics/embodied/install_sorosimpp.py --build-dir /tmp/brainsnn-sorosim-build
.venv-embodied/bin/python -m robotics.embodied --backend sorosimpp --study --output output/embodied/sorosim-study.json
```

The installer checks the full upstream commit `33be4e9ffa6e0feaaa5c3eb191f9210da0425125`, pins its build dependencies and Coal submodule, builds in the caller's virtual environment without `sudo`, sets runtime library search paths, verifies a fresh native import and writes `installation-receipt.json` with binary hashes. It does not silently substitute another engine if the build or native execution fails. Read the upstream licences retained with the source before redistributing the native package.

An explicit task JSON can be supplied with `--config`; a study accepts a list of task objects. Optional `--site-binding` consumes the contract documented in [spatial embodiment](world-spatial-embodiment.md). Inputs are finite and bounded; time steps must align with the native 1 ms integration step. An execution failure is retained in output and causes a nonzero CLI exit. A completed task in which the object drops is a measured unfavorable outcome, not a software exception.

## Mechanics and sensing

The canonical MuJoCo source is `brainsnn-r3f-app/public/world/embodied-fixture.xml`. Both the native Python runner and app build read it; this also works with the app-only Railway Docker build context. The build copies the source into the generated runtime directory and bundles the replay renderer separately, so the homepage does not load Three.js for this feature.

The MuJoCo model has inward slider actuators and compliant hinge fingers. A free object rests on a moving support until the support withdraws from 0.70 to 0.90 seconds. At the declared disturbance time, pad/object sliding friction changes. Gravity, solver contact and applied effort determine retention or dropping; no path or success outcome is prescribed.

Observations contain named frame, clock, normal and tangential contact force, contact-relative tangential speed, joint rotation/displacement, material-attached taxel coordinates, finger points, object pose/velocity and support position. Normal/shear readings come only from pad–object contacts. Slip uses the actual relative velocity at contact points, weighted by contact load. These are ideal simulator observations without real sensor noise, latency or calibration error.

SoRoSim++ uses a separately authored HURDF with constant-curvature Cosserat flexures. Its Python API lacks a runtime friction setter, so pre/post material models are retained together and the transition transfers native state and time. Model bundles, integration choices and transition details are retained in runtime metadata. Its dynamics and soft-body discretization differ from MuJoCo; matched controller pairs are compared within the same engine and model, never merged into a purported identical simulation.

## Persistent controller and causal trace

Both controllers see the same observable feature vector. They never receive hidden mass, friction, disturbance time or success thresholds. Contact slip above 4 mm/s increases the target normal force; otherwise it slowly decreases toward a fixed lower bound. Body-state input can relieve effort when measured bend exceeds the configured controller threshold. Vision, when enabled, supplies ideal observed vertical object velocity; it is not a camera model or image-recognition result.

The feedback baseline uses proportional/integral force-error correction. The SNN has two groups of eight LIF neurons with a 1 ms integration step, 20 ms membrane time constant, 2 ms refractory period and threshold diversity. Positive/negative force error drives the respective population. Increase/decrease spike counts feed a bounded force integrator. Membrane voltage, refractory state, force target and decoder state persist through the episode. Weights and coefficients remain fixed; this is control-state adaptation rather than synaptic learning.

Frame zero retains the reset observation with zero applied effort. Each later frame retains the post-physics observation, the action applied over that interval and the neural response computed from the preceding observation. Validation checks sequence, clocks, observation age, action bounds, spike windows and recomputed metrics. It does not infer that an arbitrary imported trace was physically executed merely because the trace is internally consistent.

## Qualification findings

The bundled actual native MuJoCo recording contains 201 frames for each four-second default episode. The native Python run reproduces the same controller outcomes. Compact source-bound reports are in `docs/qualification/embodied/`; full traces are generated by the commands above and retained as CI artifacts.

| Default task | Feedback | Software SNN |
| --- | ---: | ---: |
| Object held after support withdrawal | Yes | Yes |
| Peak sampled normal force per pad | 1.365 N | 1.562 N |
| Integrated contact slip | 7.260 mm | 11.591 mm |
| Spikes | 0 | 401 |
| Samples over 8 N force limit | 0 | 0 |

The baseline uses less peak sampled force and produces less slip on this task. These data do **not** establish an SNN advantage.

The full MuJoCo matrix completed 24/24 episodes: all eight development combinations held the object, while all sixteen held-out combinations dropped it. Removing proprioception did not change the low-bend trials, so these runs do not establish a contribution from that input. The six-episode SoRoSim++ study also completed all requested trials: both development trials held and all four held-out trials dropped. These failures are retained alongside successful trials; task-general control and sim-to-real transfer remain unresolved.

Force peaks, force-limit counts and slip integrals use retained **20 ms control samples**, not the 1 ms solver-step extrema. Zero reported violations does not prove that no intermediate peak occurred. No measured hardware latency, safety rating, GPU speedup or physical performance is inferred from these simulation results.

## Cortical API boundary

`robotics/embodied/cortical.py` opens no session at import time. The default controller mode requires the SDK simulator and verifies `cl.is_simulator()` before opening the session. Stimulation and readout channels are explicit, disjoint and checked against the selected backend. Caller-supplied pulse/current settings require an identification reference; they are not inferred from the digital LIF model.

The adapter uses the API's own tick/sample clock, retains requested and delivered stimulations and returned spike events, and saves raw samples, spikes, stimulations and application streams to HDF5. An actual `cl-sdk==1.0.1` simulator exercise completed 101 frames over two seconds, with 21 requested/delivered stimulations and 11 decoded synthetic-source spikes. Its HDF5 file retained all 100 application control rows, 50,501 raw sample frames, 149 all-channel spike events and 21 stimulation events. The extra sample after the final tick preserves the final application event within the recording's half-open time interval; it is not another control update. The random-source control dropped the object. The SDK reports that jitter detection is unsupported, and `hardwareTimingQualified` remains false.

Install and reproduce the optional SDK exercise from the repository root:

```sh
python -m pip install -r robotics/embodied/requirements-cortical.txt
mkdir -p qualification/cl-recordings
env -u CL_SDK_REPLAY_PATH -u CL_SDK_DATA_SOURCE \
  -u CL_SDK_DATA_SOURCE_CONFIG -u CL_SDK_DATA_SOURCE_METADATA \
  CL_SDK_RANDOM_SEED=7 CL_SDK_ACCELERATED_TIME=1 \
  python -m robotics.embodied --backend mujoco --controller cl-sdk \
  --config robotics/embodied/examples/sdk-stress-task.json \
  --cl-config robotics/embodied/examples/sdk-stimulation.json \
  --recording-dir qualification/cl-recordings \
  --output qualification/cl-sdk-episode.json
BRAINSNN_REQUIRE_CL_SDK=1 python -m pytest tests/embodied/test_cortical.py -q
```

The requirements pin `cl-sdk==1.0.1`. The authored stimulation settings are **SDK controls only**, not a hardware calibration or a natural neural code. The command explicitly clears replay/custom-source selection and enables the SDK's accelerated sample clock. Recorded synthetic-event counts describe the retained exercise; a random source and startup alignment do not establish biological reproducibility or wall-clock latency. Choose a new output path for another run: the CLI refuses to overwrite a recorded episode. The required-SDK test fails when the package is absent, opens only simulator mode, and checks raw samples, spikes, delivered stimulation and every application row in the actual HDF5 recording.

The hardware adapter requires explicit selection and validates the backend before device access. It has interface tests only. No CL1 device, neuronal culture, physical robot, natural cortical code or biological learning has been qualified. The portable World episode format deliberately accepts simulation records only; a future hardware evidence contract must preserve hardware provenance rather than relabel biological data as simulation.

## Release checks

The dedicated `World embodied control qualification` workflow runs:

- Python observation, controller, causal recording and SE(3) tests against actual MuJoCo.
- Actual MuJoCo WebAssembly contact/control tests and Python/JavaScript parity checks.
- A pinned SoRoSim++ native build and required-native tests, followed by all six frozen tasks.
- The 24-episode MuJoCo study, including all unfavorable held-out outcomes.
- The real MCP transport for review, source digest and tamper rejection.
- Chromium and WebKit desktop/phone runs with actual worker physics, replay, downloads, persistence, rejected imports, cancellation and Workspace entry; the existing Touch Lab capture workflow is exercised separately.

Production build/type checks and the existing application/World test suites remain release gates. Passing these gates establishes the implemented software behavior; hardware and field qualification require their own evidence.
