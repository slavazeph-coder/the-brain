# BrainSNN Engineering Workbench

The shared BrainSNN World map can now be exported as a bounded engineering job,
not as an arbitrary agent-generated Python script. The first implementation
contains eleven explicit operations across six domains, plus a roadmap for the
31 libraries described in Dirk Alexander Molitor's December 7, 2026 post:
https://www.linkedin.com/posts/dirk-molitor_python-is-becoming-the-universal-api-for-ugcPost-7535473902819430400-lzC4/

## Run the first layer

Open /world/?open=engineering-workbench (or /world/engineering-lab.html).
Select an operation. Map quantities and floor DXF can explicitly snapshot the
active space, with both scale and map review flags. Polygonal maps are refused
until a polygon adapter is implemented. The reviewed source is not changed.
The other operations have editable, labeled authored examples.

Download request.json and run in an operator-owned environment from the repo root:

    python -m robotics.engineering catalog
    python -m robotics.engineering run request.json --out job
    python -m robotics.engineering verify job

The result directory is new and receives exact request bytes, result JSON,
any named native artifact, and a receipt. Import all files into the browser
workbench to validate hashes against the current request. Keep a trusted
receipt digest separately if provenance matters:
    python -m robotics.engineering verify job --expected-receipt-sha256 DIGEST

This is an integrity check, not a signature or attestation. The browser never
executes Python, uploads these files, dispatches Grace, modifies the map, or
connects to hardware. Explicit analyst/engineer sign-off stays outside the job.

## Eleven operations (implementation is not qualification)

| Operation | Actual runtime | Output |
|---|---|---|
| world-quantities | Python stdlib | Floor and excluded footprint union; object bounding boxes |
| cad-box-step | CadQuery | One authored rectangular solid STEP with native readback |
| world-floor-dxf | ezdxf | Closed floor/object outlines in metric DXF, audit/readback |
| beam-study | Python stdlib | Simply supported elastic beam closed-form study |
| beam-section-search | Python stdlib | Bounded rectangular-section comparison with an explicit baseline, mass, stress and deflection |
| box-volume-mesh | Gmsh | Native linear tetrahedral volume mesh and count readback |
| rc-step | Python stdlib | Ideal RC response samples |
| rf-reflection | scikit-rf | One-port impedance/return loss/VSWR for supplied S11 |
| feedback-step | python-control | First-order feedback step response with analytical cross-check |
| can-decode | cantools | Offline DBC payload interpretation; no bus access |
| requirements-trace | Python stdlib | Declared evidence coverage and missing links, not verification |

These are intentionally narrow first adapters. A mesh is not an FEM solution;
an authored box is not scan-to-CAD; analytic RC is not SPICE; an offline frame
is not a verified sensor. No vendor certification, structural code compliance,
fabrication approval, policy deployment or physical validation is claimed.

## Compare rectangular beam sections

Choose **Structural / compare beam sections** in the same workbench. Download
the request, execute it through the existing CLI, and import the complete job.
The browser shows a readable comparison and preserves the full JSON result.
Editing any request bytes clears the old comparison and prevents its reuse.

Supply one material's Young's modulus and density, a span, a uniform external
load, explicit stress and deflection limits, source declarations, and 1–128
candidates. Each candidate has a unique ID, width and vertical height in metres.
The baseline ID must refer to one supplied candidate. Section area, second
moment and section modulus are derived from those dimensions consistently.
`includeSelfWeight` is required: when true, each candidate's own weight adds to
the uniform load using 9.80665 m/s². The external load must exclude that weight.

The operation exhaustively evaluates the finite supplied set and selects its
lowest-mass candidate satisfying the declared limits and numerical model
screens. Equal masses break ties by ID, independently of input order. All
candidate results and rejection reasons remain visible. If none passes,
`selectedId` and the baseline mass-reduction percentage are null. Baseline
feasibility is reported separately; a mass reduction does not imply that the
baseline itself passed.

This is a simply supported, prismatic, linear elastic Euler–Bernoulli beam
study under uniform load. The model screens require span divided by the largest
cross-section dimension at least 10
and deflection/span at most 0.02. These are explicit numerical screening
assumptions, not validated engineering acceptance criteria. Source labels and
allowable stress are declarations, not verified material certificates. No
joint, shear-deformation, buckling, fatigue, wear, assembly interaction, FEM,
code-compliance or physical qualification result is produced. The optimum is
only within the supplied finite candidate set. Existing review-only receipt
flags and the absence of hardware commands remain unchanged.

Core tests include an independent analytical fixture, self-weight loading,
infeasible and out-of-model candidates, deterministic ties and invalid input
rejection. The browser smoke executes a real Python job, imports its result,
checks the comparison and verifies that an edited request rejects old evidence.

## Named-library roadmap

The catalog enumerates all 31 libraries and distinguishes the six implemented
native adapters from remaining candidates and external/hardware requirements.

- Mechanical: build123d and pythonocc-core need independent solid and topology
  fixtures before adding boolean/fillet/assembly tools.
- FEM/MDO: pyNastran is file/deck processing, not a solver; OpenMDAO/GEMSEO need
  bounded optimization with independent convergence tests. PyMAPDL/PyAEDT
  require licensed Ansys installations; do not substitute simulated results.
- Electronics: SKiDL/kiutils need netlist/board round-trip and ERC/DRC evidence;
  PySpice needs a real ngspice or Xyce installation.
- System simulation: FMPy can execute native FMU code and must be isolated;
  OMPython requires OpenModelica. Do not run arbitrary uploaded executables.
- Lab: PyVISA, PyMeasure, nidaqmx, OpenHTF, python-can and pyXCP need
  authenticated, explicit device permissions, physical safety and independent
  interlocks. cocotb needs a pinned RTL simulator; asammdf needs an offline
  log decoder with bounded input. No write or calibration actions exposed.
- Requirements: capellambse, sysml2py, ReqIF, Doorstop and StrictDoc need
  round-trip models with schema and evidence-reference preservation.

The six native adapters are separately installed in CI (CadQuery 2.6.1,
ezdxf 1.4.2, Gmsh 4.14.1, scikit-rf 1.8.0, control 0.10.2, cantools
40.7.1). Top-level versions are pinned; transitive versions are captured in
qualification artifacts, not locked yet. Missing packages or failing solver
checks fail closed. Review dependency licenses before any commercial
distribution (including Gmsh's GPL/commercial licensing options); no native
packages are bundled into the application or automatically installed by a job.

## Integration and release gates

A future Grace integration may propose this exact JSON contract from reviewed
world evidence. No unrestricted Python or arbitrary subprocesses should be
accepted from agent/client input. Add isolated workers, CPU/memory/time
quotas, tenant authentication, license controls, approval state and signed
execution evidence before remote or multi-tenant execution. Native packages
are trusted operator-installed code, not a sandbox.

The World engineering qualification workflow runs core contracts, real native
adapter fixtures separately, and a local receipt round trip on desktop and
phone widths using Chromium and WebKit. Review the exact head's job outcomes
and artifacts before claiming qualification. XIO AI Solutions' company-confirmed
NVIDIA Inception startup-program membership does not certify any engineering
result or provide third-party software/asset rights.
