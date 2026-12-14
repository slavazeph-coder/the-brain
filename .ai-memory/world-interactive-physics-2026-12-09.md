---
type: project
description: Source-bound physical part inputs, proxy review and native MuJoCo diagnostics in the operational twin
---

# Interactive part diagnostics — December 9

The user's SimNet++ announcement link maps to part-based physical representation and
geometric/native feedback. Upstream code and dataset were still marked coming soon;
no upstream model or data were imported. See `docs/world-interactive-scene.md`.

The existing operational twin now accepts optional per-part mass, three friction
parameters, material labels, explicit body modes and primary support relations, all
with retained document locators and declared evidence origins. Unknown values stay null.
The new Simulation inputs tab edits these records and exports an exact-source MJCF pack.
Old overlays still load. Geometry and physical validation flags are unchanged.

Browser review uses oriented box SAT, contact-polygon support and individual-joint samples.
Native `scripts/world-mujoco/audit_operational_twin.py` verifies compiled input equivalence
and runs pinned mujoco-core 4.0.1 contacts, joint sweeps and a bounded unactuated settle.
The authored seven-part cabinet/box passes; a deliberately oversized door is independently
caught by both engines. Native results are software evidence, not field qualification.

Root release owns offline assets and combined CI. New modules:
`operational-twin-physics.mjs` and `operational-twin-interactive-example.mjs`.
Tests: `operational-physics.test.mjs`, `operational_native_qualification.py`,
`operational_physics_browser_smoke.py`, plus prior operational twin regressions.

## Object Studio — December 14

See [Object Studio](../docs/world-object-studio.md) for the local photo/video,
registered-mask and reviewed-scan routes to editable, source-linked meshes.
The application entry is /world/objects.html. The standalone renderer and
short-lived worker are built by scripts/build-object-studio.mjs in the app.
Cannon trials and the two-link arm contact example are simulation only.
The TUM desk RGB run had very low monitor coverage in a withheld view.
Keep mask-based volume hypotheses out of mesh exports and collision data.
