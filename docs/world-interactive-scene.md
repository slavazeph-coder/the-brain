# Interactive parts in the operational twin

Open **Operational Twin** (`/world/?open=operational-twin`, standalone `/world/twin.html`),
then **Open interactive cabinet example → Simulation inputs**. The existing equipment,
source-document, assembly and authored-motion workflow now carries explicit physical
inputs into a native CPU simulation. Imported scene geometry stays unchanged.

## Why this layer

The owner's December 9 link, `https://lnkd.in/p/gc7Vg4VW`, points to Angela Dai's
SimNet++ announcement. The official project represents captured scenes as object/part
programs with articulation, physical properties and geometric/physical feedback:

- Paper: <https://arxiv.org/abs/2612.13621>
- Method: <https://arxiv.org/html/2612.13621v1>
- Project: <https://kaldir.vc.cit.tum.de/simnetpp/>
- Repository: <https://github.com/quan-meng/simnetpp>

At inspection on December 9, the repository contained a README, assets and MIT license;
its code was marked **Coming soon**, and the project dataset was also not released.
This change is an independent implementation of the useful representation-and-check
pattern. It imports no SimNet++ code, weights or ScanNet++ recordings. It does not claim
their reconstruction, segmentation, view retrieval, grasp inference or reported results.

BrainSNN already had source-bound component IDs, assembly parents, documents and kinematic
joints. The added step connects those records to explicit simulation inputs and executes
checks on the same component bounds. The useful path is captured/compiled geometry →
reviewed parts and sources → authored interactions → proxy checks → native simulation.

## Operator workflow

1. Open a metric compiler `scene.json` with its component graph. A geometry revision or
   changed source byte digest cannot reuse an old overlay.
2. Link retained text containing the dimensions/scale and physical inputs in **Sources &
   answers**. Source text is hashed. A document label is not an authority verification.
3. Review assembly parents and the existing authored joints in **Equipment** and **Motion**.
4. In **Simulation inputs**, enter each part's explicit fixed/free/jointed mode, mass,
   friction and material description. Enter the source document, locator and origin.
   Origins are `authored-example`, `operator-measured`, `manufacturer-supplied` or `inferred`.
   Each property keeps its origin independently in the exported overlay.
5. Declare a primary support for a free object. Review the metric scale against the source
   and retain its evidence. The checkbox records that review; it does not set metric
   verification to true.
6. Run **Review support and joint motion**. Missing values, rest overlaps, support failures
   and joint sample collisions remain visible. Editing/importing records invalidates the
   previous review. Changing a joint clears that part's physical inputs for renewed review.
7. **Export native simulation pack** requires complete inputs. Findings do not prevent a
   diagnostic export: a collision must remain reproducible in the native simulator.
8. Run the native audit below. Review its measured results before making any other use.

Blank values remain `null`; there is no material-to-mass or material-to-friction lookup.
Fixed scenery can have unknown mass. Every part in a moving assembly needs explicit mass.
All bounded scene parts must have physical records before an export is enabled; the tool
does not silently omit unknown geometry or replace an unknown value with a default.

## Representation and units

The optional `physics` field extends `brainsnn.operational-twin.v1` without breaking old
overlays. It contains `brainsnn.operational-physics.v1`, scale evidence, per-component
records and primary-support records. Documents and source scene bindings stay in the
existing overlay; references must resolve to retained documents linked to each component.

| Field | Meaning |
|---|---|
| `mass.value` / `unit: kg` | Explicit part mass; uniform box inertia is a simulation approximation |
| `friction.value[0]` | Dimensionless sliding coefficient |
| `friction.value[1]` | Torsional friction length, metres |
| `friction.value[2]` | Rolling friction length, metres |
| `material.value` | Retained descriptive evidence label; does not generate a shader or contact properties |
| `mode` | Fixed, root free-body, or the component's explicit authored joint |
| Support | One declared primary supporting component and its source locator |

Coordinate frame: right-handed, Y up, metres. The MJCF sets gravity to `0 -9.81 0` and
keeps rest-world body frames. Box geoms retain compiler yaw. Child body positions are
relative to parent rest centres; joint axes and pivots match the existing authored motion.
Nonzero joint homes become native range offsets, so the imported rest geometry remains
the initial native configuration. No motors, actuators or robot connection are generated.

## Browser checks

- Bounds: 128 component proxies, 32 joints, 3–33 requested samples per joint. The home
  value is also included if it falls between regular samples. Findings are capped and
  truncation is explicit.
- Overlap: oriented-box separating-axis testing, including cross-product axes. Reports
  penetration greater than 1 mm in the supplied proxies. Source meshes may differ from
  their boxes, so a proxy overlap requires review rather than an automatic geometry repair.
- Support: upright contact gap within 5 mm, actual intersection of the two proxy footprints,
  and uniform-mass assembly centre of mass projected into that contact polygon. Missing
  mass and tilted faces produce unknown findings. This is a static proxy screen, not a
  load-bearing, friction, tipping or structural calculation.
- Joint motion: sample one joint at a time with the others at home. There is no continuous
  collision proof, simultaneous-joint planning or automatic limit correction.

`proxyReviewClear` describes only this finite proxy screen. `dynamicsExecuted`,
`continuousSweepValidated`, `metricVerified` and `physicalRobotValidated` stay false in
browser output. The original overlay validation fields stay false as well.

## Native CPU audit

Install the pinned minimal runtime (a GPU and graphics renderer are unnecessary):

```sh
python -m pip install mujoco-core==4.0.1 numpy==2.3.5
python scripts/world-mujoco/audit_operational_twin.py \
  operational-simulation-pack.json --output-dir native-cabinet-audit
```

Alternatively, the script's inline dependency metadata supports `uv run`. The output
directory must be new. The command writes the exact `scene.xml` and `native-audit.json`.
Supply `--source-scene original-scene.json` to verify the original imported byte digest.

The pack preserves parsed scene content as a canonical JSON string as well as the original
import digest. Formatting changes mean the canonical digest can differ from original bytes;
the receipt reports `originalSourceBytesVerified` separately. The native auditor verifies
the XML, scene string, overlay string and source-document hashes, then compares compiled
geometry, rest transforms, assembly parents, mass, friction, degrees of freedom, pivots,
axes and ranges against the retained inputs. Rehashing a different XML does not hide a
compiled-property mismatch. XML includes, plugins, external files and actuators are refused.

The actual native run performs:

- Rest contact inspection.
- The same individual joint positions through MuJoCo's native forward/contact engine.
- 1,000 unactuated time steps at 2 ms, measuring each free body's displacement and final
  linear speed. Diagnostic thresholds are 20 mm displacement and 0.01 m/s final speed.
  These are explicit software diagnostic thresholds, not real-world acceptance limits.

MuJoCo omits fixed–fixed pairs from its native contact generation; browser proxy checks
cover those pairs. `diagnosticsClear` refers to the stated native dynamic tests. Warning
counts and input geometry scope are retained. Native execution sets `dynamicsExecuted`
true in its own receipt, while physical/metric verification remains false.

MuJoCo primary documentation: <https://mujoco.readthedocs.io/en/stable/XMLreference.html>
and <https://mujoco.readthedocs.io/en/stable/python.html>.

## Executed evidence and release gates

Local December 9 CPU evidence used the authored cabinet/box fixture: seven component
proxies, a sliding drawer, a hinged door and one free box. Both joints had 17 samples;
1,000 native steps simulated two seconds. No penetration deeper than 1 mm appeared, and
the free box settled by approximately `1.07e-5 m`. These numbers describe the authored
test inputs only. An adversarial taller door produced collisions in 12 drawer samples in
both the JavaScript check and the independently executed native contact engine.

```sh
node --test tests/world/operational-physics.test.mjs tests/world/operational-twin.test.mjs
python tests/world/operational_native_qualification.py
WORLD_BROWSERS=chromium,webkit python tests/world/operational_physics_browser_smoke.py
WORLD_BROWSERS=chromium,webkit python tests/world/operational_twin_browser_smoke.py
```

The browser suite checks desktop/mobile input edits, unknown-value blocking, stale review
invalidation, actual downloaded hashes and no outbound writes. Local Chromium could not
launch because the installed wrapper lacked its binary; the Playwright headless-shell
download also returned HTTP 403. CI browser execution remains a release gate and must
not be inferred from the Node/native results.

Still outside this implementation: real-capture part inference, an upstream released
SimNet++ model/dataset, mesh collision fidelity, measured material/centre-of-mass/inertia,
physical grasp testing, simultaneous articulated planning, a complete stability proof,
and field/robot validation.
