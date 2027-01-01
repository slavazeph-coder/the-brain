# The Brain — AI Memory

> Shared by Claude Code and Codex. Keep under 200 lines.
> Last updated: 2026-12-30

## Purpose

Central AI workspace — OpenClaw hub, agent library, and UI. Claude + Codex collaborate here.

## Architecture

→ see [architecture.md](architecture.md)

## Conventions

→ see [conventions.md](conventions.md)

## OpenClaw Status

- Gateway: running at ws://127.0.0.1:18789
- Version: 2026.3.11
- Agents: main, imessage
- Cron jobs: workspace-git-sync (3h), memory-cleanup-weekly, daily-self-review

## Current BrainSNN direction

→ [North star](../docs/north-star.md) — Dec 22: one checked record of a building; the number is records relied on by a paying customer. The homepage now opens with the [one-page hotel demo](../docs/front-door.md). Keep the illustration separate from Grace’s simulated routes and a visitor’s own captures. The title and menu retain the north star line. The production image holds only `brainsnn-r3f-app` and runs its `npm test`, so a test in there must not read the README, docs or workflows: put those checks in `tests/world`. Put additional tools in the menu.

- [Paired pallet worker](../brainsnn-r3f-app/scripts/pallet-study/README.md#pair-the-warehouse-rtx-4090) uses an XIO owner code distinct from browser grants. Keep frames ephemeral, paid calls opt-in and simulations separate from field approval. A warmup and a recorded field test are separate checks.
- [Scene studio](../brainsnn-r3f-app/scripts/pallet-study/README.md#scene-studio) shares private, tab-local video silhouettes and editable meshes across both pallet study implementations. Transfer via a scene file without frames. Keep physical screening, precomputed and imported LitchiSim experiments, and baseline financial plans distinct. Only existing approved timelines contribute to the wait sensitivity.
- [Grace pallet moves](../brainsnn-r3f-app/scripts/pallet-study/README.md) use the same public/pallet-study modules in XIO Connect. Recordings stay in the tab. Public MCP compare_pallet_fleets accepts demo numbers only. Keep the external PalletYard benchmark independent of recommendations. Stress trials and Blender exports are synthetic. Grace calibrates timings from operator-approved captures. Optional named site histories use XIO PostgreSQL and a single-use BrainSNN link. Browser SAM 3.1 + Qwen 4 and the CLI require separate per-request frame sharing consent.
- [Grace Room 101](../docs/grace-replay.md#teach-a-humanoid-in-room-101) uses local reviewed motion examples and prebuilt simulation poses. Keep the shared `room-study.mjs` validator identical in XIO Connect, keep recordings and spatial templates local and isolate the construction exercise. No hardware commands or inferred cleaning quality.
- The Room 101 guide compares two simulated hand profiles at the same timestamp. Keep the captioned concept film separate from private demonstrations. Savings use only supported work and avoidable payroll less review, remote help and equipment costs. Keep assumptions local and separate from the XIO trial worksheet.
- [Grace phone task trials](../docs/grace-replay.md#compare-a-recorded-hotel-task) keep frames local and use reviewed timing on the authored hotel only. The MCP exposes a fixed example. Keep cash savings separate from freed time, preserve all holds and keep [MimicNow timing](../docs/grace-mimicnow.md) offline. Apple FLiTo model terms exclude product development.
- [Shift simulation](../docs/grace-replay.md#compare-a-shift-with-return-trips) uses the current route with reversibility assumed. Keep the public workforce packet and default calculations compatible across BrainSNN and XIO Connect. The separate task scheduler also charges receiving and remote assistance. Only the public demo exports staffing CRUMBs. [Synthetic joints](../docs/world-human-native.md) and [RTMW diagnostics](../docs/world-pose-benchmark.md) cannot grant physical approval.

- [Robot camera and playback](../docs/robot-game.md) uses the original planner path and score. [Fleet replay](../docs/world-fleet-history.md) interpolates only continuous observations. Phone aiming uses live hold and viewpoint checks, with no camera effects or change to estimate status.
- When matching a phone reading or reference on a scan, use the shared focus handoff after the panel redraw. A smooth scroll can leave the 3D view off-screen on touch devices.

- [Site Rehearsal](../docs/world-site-rehearsal.md) recomputes retained Phone to Room marks. [Trace review](../brainsnn-r3f-app/world-play/runner/API.md#reported-arrivals-and-final-stop) checks reported arrivals independently of path offset and keeps delivery unverified. [Engineering](../docs/world-engineering.md) compares only the supplied rectangular beam sections.
- [Two-pass phone measurements](../docs/world-phone-measure.md) retain estimate status even after a successful scan. [Fleet history](../docs/world-fleet-history.md) compares recorded or authored shifts locally. [Grace’s fictional NOCA draft](../docs/world-noca.md) is preview-only over local MCP. No tool grants field approval or issues hardware commands.
- [Phone to Room, calibrated views and Blender](phone-room-2026-12-20.md)
- [Site Rehearsal, SDK and simulated process connectivity](site-rehearsal-2026-12-19.md)

→ [Operations Crew](operations-crew-2026-12-15.md) — six departments and thirty deterministic, source-bound checks over shared simulated alternatives; policy selection, actual study/CSV artifacts, worker-bounded API, SDK and MCP. Paid Grace and external actions retain their separate authority controls.

→ [Spatial Engine 1.0](spatial-engine-2026-12-15.md) — the same bounded reconstruction, map, route and export core in the browser, downloadable Node SDK and tenant-scoped HTTP API; Python client, retained-source hashes and replayable receipts. Native sensor qualification and paid Grace remain separate capabilities.

→ [Paid Grace autonomy](grace-autonomy-2026-12-15.md) — delegated AI review first, latest reviewed Gemini/Fable/OpenAI adapters, tenant prepaid allowance, bounded recovery and human exceptions. Cloud policy candidates retain independent local control requirements.

→ [Lost Signal](lost-signal.md) — simulated level selection, timed crossings and offline scan and object review.

→ [Wire a robot brain](wire-brain-2026-12-15.md) — Dec 15: /world/wire.html; the player wires a 10-neuron spiking controller and downloads it as Python, Arduino or ROS 2 code that self-tests against the browser.

→ [Nav2 package and site hygiene](nav2-package-and-site-hygiene-2026-12-15.md) — Dec 15: Workspace exports a SHA-checked Nav2 site package (map, poses, stock Humble/Jazzy trees, dry-run runner); real 404s, llms.txt, sitemap order, pilot questions.

→ [Grace hotel replay](../docs/grace-replay.md) — Dec 21. One deterministic goal and route comparison at /connect/replay/, failure holds, paired closed-loop hotel sensor trials with reviewed obstacle map or no obstacle-map prior, and a synthetic cart identity exercise. Sensor and identity tests are simulation-only and do not alter approval. XIO Connect stores owner-reviewed trials by building version. Explicit feedback scenarios retain the original plan/receipt and outcome digest, keep the business goal and require separate review; aggregate reports prompt evidence checks rather than inventing new physics. Sample results stay in the tab.

→ [Grace multi-camera validation](../docs/grace-multicam-validation.md) and [model/robot continuity](../docs/grace-continuity.md) — Dec 22. Three modeled hotel cameras produce one review-bound traversal or a missing-identity hold; external synthetic warehouse contacts score 69.79% IDF1, 28 identity switches and 0.258 m matched RMSE (below the gate). Four real local Ollama model calls preserve two review contexts; two manufacturer footprint simulations have distinct receipts and fresh-review requirements. No field qualification. Public MCP supplies bounded demo evidence only.
→ [XIO Connect pilot](../docs/mcp-connector.md) — Dec 20: one MCP server, nine building reads and a hotel replay, optional link-scoped packet and human review. Owner decisions never execute work.
→ [XIO Connect MCP connector](xio-connect-mcp-2026-12-19.md) — Dec 19: read-only remote MCP at /mcp for Claude and ChatGPT; provenance-labeled place record (observed/estimated/unknown) and the Maple Court demo building.

→ [Robot missions](../brainsnn-r3f-app/world-play/README.md) — practice rooms and reviewed maps open in /world/play/index.html. Use the shared World controller and build the offline SDK from the same files. Team snapshots, recorded arm exercises and Grace drafts grant no physical authority.

→ [Room proposals](../docs/world-room-design.md) use Object Studio, the scene compiler and photo-bake ownership. Keep proposals and unknown areas separate from observed evidence. The [multi-camera lab](../docs/world-multiview-evidence.md) recovers monitored poses from fixed references and can replay explicitly mapped CSV observations.

→ [Neural recording embeddings](neural-recording-embeddings-2026-12-11.md) — optional local Universal Brain Model adapter and source-bound latent review in Research; noncommercial weights, pretrained execution and downstream task qualification remain separate.

→ [SLAMer v2](../docs/world-slamer-v2.md) runs first-party RGB tracking, stereo densification and withheld-view scoring in the existing comparison and doorway workflows. Native scale remains relative. The six-frame Freiburg3 replay shows how strongly depth depends on lens calibration.

→ [Embodied sensory control](world-embodied-control.md) — native MuJoCo/SoRoSim grasp loops, persistent LIF and feedback controllers, Cortical SDK simulator recording, site-frame binding and honest held-out qualification inside Touch Lab.

→ [Native Depth Anything 3](world-depth-anything3-2026-12-10.md) — pinned Small/Base adapter, source-bound recorded example and same-frame COLMAP comparison; actual Small CPU execution and private API artifact delivery, with physical accuracy and deployed model service still separate.

→ [Operations simulation](world-operations-2026-12-10.md) — configurable equipment, shared-resource event simulation, 3D replay, source-bound scenario comparisons and callable Grace/MCP tools inside Industrial planning.

→ [Source-conditioned appearance repair](world-appearance-repair-2026-12-10.md) — GeoFix-inspired first-party RGB-D reprojection in the existing asset viewer, registered-mesh bridge, frozen held-out pixel scoring and native atlas replay qualification; learned model and field-quality claims remain separate.

→ [Staged plan review](world-plan-review-2026-12-09.md) — source-bound architectural/structural inputs, reserved-volume routing, staged review and expert corrections in the existing Trade coordination tool.
→ [Interactive physical inputs](world-interactive-physics-2026-12-09.md) — explicit sourced part properties, proxy contact/joint checks, native MuJoCo audit and authored cabinet example in the existing Operational Twin.
→ [Native multi-camera processing](world-native-multiview-2026-12-09.md) — Dec 9: PR399 native SAM2.1/RTMW, LiDAR fiducial calibration, observed moving UV/GLB assets, agent advisories and source-reproducing qualification; software checks and field evidence remain distinct.

→ [One space](../docs/one-space.md) — Dec 7: one map shared by the robot game, the Workspace and every tool page (`public/world/space.mjs`, tab-scoped sessionStorage; space bar on all 32 standalone tool pages; game rooms open via `/world/?room=`).
→ [One bar, one front](../docs/one-product-audit.md) — Dec 7: the space bar's `mode: 'app'` also opens Agent Lab, the Creative Engine and the photo and video studio (`useWorkspaceBar('<name>')` in `src/app/useWorkspaceBar.js` loads `/world/space-bar.mjs` at run time; hidden in the Workspace frame). At ≥1400 px without large text the Workspace pickers, Run a route and tabs share one row (CSS only, `workspace-surface.css`; an open picker falls back to two rows). The Save & share *tab* is now "Download" (IDs unchanged; the area keeps its name). One dark ground `#06060a` (`--b-dark-bg`) on all 48 pages, `theme-color` included; Inter self-hosted in `brand.css` (World SW cache v90, Walk v8). Every page links `/brand/brand.css` as its last stylesheet — `tests/world/brand-coverage.test.mjs` fails otherwise (street export template exempt). Moving it last exposed one same-specificity clash (survey review's file-input width), fixed with a more specific page selector. The studio smoke checks the row at 1440 px; other Workspace smokes run at 1280/1360, below the breakpoint.

→ [Motion Lab](world-motion-lab-2026-12-06.md) — multi-arm schedules, residual simulation policy and reproducible tactile observation review; no physical qualification or dispatch.
→ [Touch Lab](../docs/world-touch-lab.md) — calibrated taxel interfaces, native two-pad simulation and replayable Grace/Motion Lab review; hardware qualification outstanding.
→ [Spatial refinement](../docs/world-spatial-refinement.md) and [RGB-D constraints](../docs/world-rgbd-constraints.md) — fixed-observation pose review, registered sensor-derived relative measurements, 2,048-pose authored stress qualification; no learned LoopMap inference or physical accuracy claim.
→ [Dense object recovery](../docs/world-dense-object-recovery.md) — budgeted native-resolution crops, mask-level reconciliation, source-bound 2-D evidence, bounded semantic fusion, and [research protocol](../docs/research/brainsnn-spatial-study.md). Real detector/held-out physical evaluation and publication approval remain required.

→ [Shelf inventory](../docs/world-shelf-inventory.md) and [shot capture support](../docs/world-camera-studio.md) connect reviewed SKUs to aisle visits and camera paths to recorded viewpoints. The two workflows retain their respective source files and coordinate frames.

→ [Impact and skill comparison](../docs/world-simulation-comparison.md) — Dec 4: exact matched nodal solver-result playback, repeatable simulation-only docking training and cross-body held-out evaluation.

→ [Field evidence in World Builder](../docs/world-field-review.md) — Dec 3: #365 merged. Field import and whole-scan screening checked against PCL LMS400, TUM Freiburg, Stereolabs Sofa and Stanford Bunny. The [one-frame SVO exporter](../docs/world-zed-depth.md) preserves the original frame arrays and recording hash. Genuine ZED SDK/GPU playback still needs an operator run.

→ [Site geometry and Gaussian materials](world-spatial-materials-2026-12-03.md) — Dec 3: bounded polygon operations, explicit projection and height-aware visibility, plus source-bound material review and direct Gaussian relighting. CPU/browser execution; native cuGeo/4090 and unreleased Reason2Relight inference remain unqualified.

→ [Dynamic surfaces and correction](world-dynamic-surfaces-2026-12-02.md) — Proteus-inspired local clothed-template review, completed 4DAnything conversion checks, bounded research runner and fixed-task Genesis correction/retest. Actual model/GPU qualification remains distinct.

→ [Building-scale coordination study](building-coordination-2026-12-08.md) — Dec 8: synthetic 8-storey office, five rule-based specialists, reviewer loop (2,780 clashes → 0 in 3 rounds), instanced 3D view where drawn = counted, optional consented AI comments.

→ [Trade coordination](world-trade-coordination-2026-12-02.md) — Dec 2: shared building/service envelopes, sourced equipment and project rules, bounded trade designers and independent reviewers, IFC4/BCF2.1 exports and release gate fixes. Native tool at `/world/?open=trade-coordination`.

→ [Source-bound surface handoff](../docs/world-surface-handoff.md) — operator CLI for aligned depth, world normals, supported textured OBJ patches and derived ray ranges. Not a fused mesh, 4K atlas, physical LiDAR or collision-qualified output. Real-room and integration gates remain.

→ [Registered mesh workflow](../docs/world-registered-mesh.md) adds an optional local camera-ledger bridge, RGB-D fusion, visible-photo texturing and source-bound simulated sensor views. Scale provenance and independent validation remain distinct.

→ [Factory simulator handoff](../docs/world-factory-handoff.md) exports reviewed metric envelopes and an independent PLC conveyor example. [Genesis replay](../scripts/world-genesis/README.md) compares the existing tabletop Reach recording across engines, while the tabletop workbench compares both controllers across several layouts. The [moving-scene capture guide](../scripts/world-open4dgs/capture.md) records a second shared timing marker when available.

→ [Enterprise readiness](enterprise-readiness-2026-11-30.md) — Nov 30: security headers + security.txt, audit log and project deletion (API, sandbox, console), Team view, `/trust/` page, all inside the Workspace. Owner-only blockers ranked in `docs/enterprise-readiness.md`; backups first.

→ [Fixed-camera delivery bay review](../docs/world-site-camera.md) links retained detector frames to the exact schedule area. Reviewed sightings are distinct from simulated holds and field reports. A separately marked footprint on a reviewed metric map supports a simulated open-versus-closed route comparison. The two-visit benchmark supplies the qualification path.

→ [Work schedules in World Builder](../docs/world-work-schedule.md) — source-bound planner CSV, simulated holds and reviewed field records, plus typed IFC baseline export. The doorway trial is authored.

→ [One robot sees, another adapts](world-update-loop-2026-11-25.md) — Nov 25: XIO AI = platform, BrainSNN = engine, extend #321. Phone-as-robot-A walk → located → change found (seen-empty test) → proposed for review via #321 → per-robot reroute. Rendered-room proof; real room next. Shipped in #340 (Nov 28, bfde750a) with /platform/ and the calm homepage; #342 (5ef21fe5) parity + DB startup lock; post-deploy browser check `tests/world/live-site-check.mjs`.

→ [Photo and video depth review](world-depth-workbench-2026-11-23.md) — native frame/pixel/point review, pinned MoGe worker baseline, source identity checks and disabled separately licensed Depth Pro 2 connector; coordinated robot/scan release approved.

→ [Robot capability and scan projects](world-robot-capability-2026-11-22.md) — shared robot profile, native drivetrain/MPPI, arm and telemetry checks, batch scan queue and shared project evidence.

→ [Unified World Builder playground](world-studio-2026-11-21.md) — map-first phone and desktop workspace, shared tool library, in-page workbench and direct activity links.
→ [API sell-readiness audit](api-sell-readiness-2026-11-21.md) — Nov 21: World API works end to end with operator keys; monthly usage meter + CSV export added; compression/caching cut first load 65%; processing tenants, S3 and backups remain ops steps.
→ [BrainSNN Walk](brainsnn-walk-2026-11-22.md) — Nov 22: phone-first /walk/ PWA after myDAR (walk → tap features → honest GPS figure → export ZIP/GeoJSON/GPX/CSV → video to World Builder); LiDAR needs a native iOS app.
→ [Front door](brainsnn-front-door-2026-11-23.md) — Nov 23: `/` = three doors (Walk, World Builder, API); World Builder at `/world/`, old root links still open it; nav cut to 3 + Walk button; studio chapters show 2 core tools + More tools. Deletions wait for the owner's list.
→ [Five-sense cart trial and recorded views](brainsnn-five-senses-2026-11-20.md) — PR328, the continuation on the same evidence, two paired evaluations and simulated sensing.
→ [Linked showroom](world-linked-showroom-2026-11-20.md) — object selection, recovered video times, route comparisons, the camera walkthrough and recorded cart and gripper simulations.

→ [World Builder in action](world-feature-showcase-2026-11-19.md) — a shareable walkthrough and a six-chapter showcase with direct access to 45 playground activities.

→ [Arrange a room](world-scan-workshop-2026-11-19.md) — reviewed scan selections, reusable objects, a preview lamp and a source-bound handoff to repair.

→ [Stereo depth prototype](world-stereo-depth-2026-11-19.md) — estimated depth from rectified pairs and an independent viewer for StereoSplat exports.

→ [Open4DGS moving scenes](world-open4dgs-2026-11-19.md) — native export playback, local camera timing and the operator-run reconstruction workflow.

→ [One World Builder experience](world-unified-experience-2026-11-17.md) — owner’s v23 demo flow in one workspace; retained source/job results, native drawings, safe view switching and separate website/worker rollout.

→ [Robot-first World Builder playground](world-robot-first-playground-2026-11-18.md) — Arena-style choose a robot / build its world / let it try above the map, robot body on the map, camera buttons, tap-to-choose, undo/redo, More contrast; larger type on the playground only.

→ [World Builder playground usability](world-playground-usability-2026-11-17.md) — simpler entry and controls, preserved features, optional larger text/read-aloud and narrow-screen browser checks. Owner scope is World Builder.

→ [Unified world sandbox](world-sandbox-integration-2026-10-28.md) — native street objects, capture handoff, navigation and current scene exports inside the production World Builder.

→ [World launch integration](world-simready-launch-2026-10-27.md) — native-capture import, source-bound acceptance, real NVIDIA composition and Omniverse export integration; current deployment/access limits.

→ [World Builder handoff, October 24](../docs/world-builder-handoff.md). **Start here for World Builder:** what is live, how to run it, what is blocked (4090 access, rotating the Anthropic key, physical iPhone test), and the next steps in order. Demo recorders: `scripts/world-demo/`.

→ [Native deformable physics](brainsnn-deformable-physics-2026-10-17.md). Owner requests DeformX-like tasks; native MuJoCo rope strike, bounded motion search and recorded local instance packs. Distinguish browser physics from learned-policy/GPU qualification.

→ [Transparent robotics pricing](brainsnn-transparent-pricing-2026-10-17.md). Owner restores visible scale and the historical US$171.43 / 100,000-episode runtime-price illustration; keep assumptions explicit and separate from measured execution.

→ [Simple robotics testing offer](brainsnn-simple-robot-testing-2026-10-17.md). Owner requests a simpler robotics front door: Arcade + Test packs, one planned10-episode offer, secondary operator tools; keep interactive selection.

→ [Arena-led lobby and unified Review](brainsnn-reposition-2026-10.md). October17 owner correction restores the interactive arcade with robot/model selection before Run; this overrides the earlier hidden-control restraint. #186/#187 merged; current restoration and verification tracked here.


→ [Engine-first repositioning and comparison contract](brainsnn-engine-2026-09.md). Owner correction: new clients only; BrainSNN itself is the objective. Sept9: restore original cyan/violet Sapient Playground identity; keep the homepage simple.

→ [GPU host recovery](brainsnn-gpu-host-recovery-2026-09.md). PR143 now includes a supervised outbound HTTPS GPU worker; private real RTX4090 tests verify inference, fallback and recovery. Single-replica website activation and durable container restart remain operational work.

→ [Playground toys](brainsnn-playground-toys-2026-09.md). Poke the Brain is the homepage hero; Fool/Duel/Defend toy routes; toys live in brainsnn-r3f-app (ui/brainsnn-site is not deployed); see BUILD-NOTES.md and CONTENT-PLAYBOOK.md.

→ [vLLM candidate and finite GPU backlog](brainsnn-vllm-runtime-2026-09.md). Pinned local model/template verification, isolated cu124 child configuration and64-case checkpointed regression set; real promotion remains separately validated.

## Robot Arena production integration

→ [Robot evaluation packs](brainsnn-evaluation-packs-2026-10-17.md). Owner refocuses on the robot arcade and paid testing; resumable real ten-episode runner, report UI and measured scale gates replace the generic-audit recommendation.

→ [Paid Arena analysis](brainsnn-paid-analysis-2026-10-17.md). C$50 prepaid, fixed cost-bounded quotes, optional Gemini evidence sidecars and durable ledger; dedicated credential and live-validation gates remain required.

→ [Robot Arena and RTX 4090 handoff](brainsnn-robot-arena-2026-10.md). Production browser source lives in `brainsnn-r3f-app/public/arena/`; GPU worker source and handoff live in `robotics/arena/`.

→ [Native Arena inspection implementation](brainsnn-arena-inspection-2026-10-17.md). Owner-approved recorder, native viewer, portable evidence, comparison/reviews and bounded local LeRobot/MCAP tools; live GPU rollout requires verified host access.

→ [Local-first delivery and hardware availability](brainsnn-local-first-2026-10-17.md). Owner confirms 4090 unavailable and GB10 future only; durable pilot acceptance corrections and a separate GB10 qualification plan. Commercial direction is a recommendation, not validated demand.

→ [TViz and Arena inspection research](brainsnn-inspection-layer-2026-10.md). October16 source audit and historical proposal; native implementation now tracked above, ROS/SSH viewer remains optional.

→ [Fleet Learning Phase 2](world-fleet-learning-phase2-2026-11-02.md) — Nav2/ROS map-frame source bindings, 24 held-out offline tasks and an adverse synthetic result; physical validation pending.

## Detailed work notes

→ [Preserved work notes](work-notes-through-2026-12-15.md) — complete prior Active Work links and implementation history, moved here to keep this index below 200 lines.
