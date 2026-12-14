---
type: implementation
description: Native sensory-to-action control, shared source evidence, SoRoSim and Cortical SDK qualification, and site-frame binding in Touch Lab.
---

# Embodied sensory control

- Entry: `/world/?open=touch-lab`; implementation and measured limits: `docs/world-embodied-control.md`.
- Browser MuJoCo 4.0.1 worker and Python runner use the same canonical `brainsnn-r3f-app/public/world/embodied-fixture.xml`. Keep the model inside the app root: Railway builds with app-only context.
- WASM native output parameters require `mj.DoubleBuffer(...).GetView()`, not an ordinary Float64Array. Ordinary arrays silently leave contact forces zero. Native enum arguments use `.value`.
- Real optional SoRoSim++0.1.0 source build is pinned at `33be4e9ffa6e0feaaa5c3eb191f9210da0425125`; `robotics/embodied/install_sorosimpp.py` pins toolchain dependencies, sets RPATH and records binary hashes. No fallback backend. HURDF flexures differ from MuJoCo hinge discretization.
- Frozen feedback and 16-neuron persistent LIF controllers, causal trace, ablations, metric recomputation and source hashes. Actual default both held; feedback had lower slip and peak sampled force. All16 held-out MuJoCo combinations dropped; all4 held-out SoRoSim trials dropped. Never present these results as SNN superiority or generalized grasp control.
- Metrics use20ms retained samples; physics integrates1ms. Zero force-limit samples is not proof of zero intermediate solver peaks.
- `brain_embodied_review` is review-only MCP. Imported native execution remains a declaration; model/source hashes authenticate bytes, not devices or physics execution.
- Cortical API adapter executed actual cl-sdk1.0.1 simulator, including HDF5 raw/spike/stimulation streams. CL1 hardware remains interface-test-only; no device opened. World records remain simulation-only.
- `site_frames.py` and `embodied-site.mjs` bind points through metric SE(3) calibrations and current map/pose clocks, retaining body coordinates on stale/lost/unknown-scale input. Recompute every imported spatial receipt. Vega was the reference; no Vega API/model is configured.
- Generated renderer/runtime bundles stay ignored. Three.js importer is explicitly allowed because it is bundled separately and imported only after opening a trial.
- Session memory sync helper was unavailable; memory is preserved through the normal repository commit.

## Robot Lab, December 2026

[Private Robot Lab API](../docs/robot-intelligence.md) uses the existing MuJoCo grip fixture for independent proposal screening. Preserve the original held-out failures. The fixed preload held 18/24 new stress cases and adaptive held 17/24. The learned selector trailed exhaustive geometric checks by seven paths in 352 cases. Signed-in site access uses a separate local ledger. Never interpret a recorded path, an OpenPI chunk, a position-only PiPER solution or an IFC candidate as physical clearance. The Grace review consumes the original Save JSON bytes.

Robot Lab signup and prepaid checkout are optional server integrations. Both start disabled. Use a separate ledger for every Stripe mode and tenant credentials separate from World Projects. The portable viewer excludes account forms and service calls. The pinned π0.5 client has loopback protocol coverage with a synthetic policy. Run the checkpoint check against a real GPU before claiming model execution. The PiPER field reviewer accepts matching recorded evidence for comparison only and rejects the H variant. The mobile workbench must let a user scroll to controls after loading an unanchored tool page.
