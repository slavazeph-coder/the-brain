# The Brain — AI Memory

> Shared by Claude Code and Codex. Keep under 200 lines.
> Last updated: 2026-12-15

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

→ [Spatial Engine 1.0](spatial-engine-2026-12-15.md) — the same bounded reconstruction, map, route and export core in the browser, downloadable Node SDK and tenant-scoped HTTP API; Python client, retained-source hashes and replayable receipts. Native sensor qualification and paid Grace remain separate capabilities.

→ [Paid Grace autonomy](grace-autonomy-2026-12-15.md) — delegated AI review first, latest reviewed Gemini/Fable/OpenAI adapters, tenant prepaid allowance, bounded recovery and human exceptions. Cloud policy candidates retain independent local control requirements.

→ [Lost Signal](lost-signal.md) — simulated level selection, timed crossings and offline scan and object review.

→ [Wire a robot brain](wire-brain-2026-12-15.md) — Dec 15: /world/wire.html; the player wires a 10-neuron spiking controller and downloads it as Python, Arduino or ROS 2 code that self-tests against the browser.

→ [Nav2 package and site hygiene](nav2-package-and-site-hygiene-2026-12-15.md) — Dec 15: Workspace exports a SHA-checked Nav2 site package (map, poses, stock Humble/Jazzy trees, dry-run runner); real 404s, llms.txt, sitemap order, pilot questions.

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

## Active Work

→ [Shared matches for DeepBA](world-deepba-experiment-2026-11-16.md): fresh source-bound correspondence packs, graph screening and CPU replay; upstream DeepBA inference and physical qualification remain unavailable.

→ [Reviewed appearance objects](world-object-workshop-2026-11-15.md): manual retained point/Gaussian grouping, rigid edits, seeded variants and source-bound authored camera output; full extraction and physical qualification remain open.

→ [Local camera studio](world-camera-studio-2026-11-15.md): source-bound appearance paths, labelled local videos and explicit generated/metric/robot evidence limits.

→ [Meshlets Lab](meshlets-lab-2026-11-02.md): isolated experimental r187 renderer, source-bound browser receipts and explicit failed strict WebGPU qualification.

→ [Autonomy trial](world-autonomy-trial-2026-11-11.md) — sensors → 4 cm map → A* → MPPI on reviewed maps, crate-drop replanning and a sealed paired break-it-on-purpose trial at /world/autonomy.html; no legged MPC.

→ [Surface inspection and MetricTrail trial](world-surface-metrictrail-2026-11-14.md): source-bound local mesh inspection and an isolated pinned long-video research bridge; license, GPU and physical qualification boundaries.

→ [Movement source reset](movement-source-reset-2026-11-14.md): shared source-reset cancellation prevents a previous recording's pending acceleration estimate from entering a new phone clip or its exports.

→ [Hosted as-built IFC and capture photos](world-asbuilt-hosted-2026-11-14.md): owner-only real worker execution, preserved IFC/capture bytes and source-bound retained frame projections; separate private worker release required.

→ [As-built IFC review](world-asbuilt-review-2026-11-14.md): prior IFC import, four linked evidence/model views, bounded reviewed placement copies and separate component recognition/position checks; authored regression evidence and physical validation limits.

→ [World Builder operational twin](world-operational-twin-2026-11-14.md): source-bound equipment records, manual excerpts, spares/issues and explicitly authored joint previews; local overlays, original geometry and validation status preserved.

→ [Registered laser-scan input](world-laser-scan-input-2026-11-13.md) — PR #294 coarse wall/clutter regressions, bounded thinning, colour normalization and real-scan validation limits.

→ [Demo replay export](world-demo-replay-2026-11-02.md) — private saved-frame/camera replay videos, real partial capture evidence, source-bound exports and release limits.

→ [Revit and Xactimate building exports](world-building-exports-2026-10-27.md) — sandbox integration, calibrated underlay, source/revision-bound downloads and required deployed acceptance.

→ [World Builder dimensional evidence](world-builder-dimensions-2026-10-24.md) — source-bound backend physical-reference checks, semantic sizing boundaries and the next BIM qualification slice.

→ [World Builder flagship](world-builder-2026-10.md) — real local photo previews, CPU and bounded photo/video GPU reconstruction, source-bound local VLM reviews, private tenant boundaries, measured-evidence worksheets and bounded HEVC/capture tests; reconstruction → proposed planning map handoff (Oct 21) with exact rescaling from a user-measured distance (Oct 22); metric scenes with GLB, USD and IFC (Oct 23); Lyra 1 GB10 trial approved (Oct 24); DXF, Rhino 3DM, quantities and a fit check of every point, with the floor-leveling fix (Oct 24, #226–#229); a synthetic meeting-room benchmark scored against exact truth, which fixed the hand-off trim, weak-floor leveling and sparse furniture (Oct 25, #233); full public real-to-sim qualification remains open.

<!-- Both AIs append notes here as they work -->

### Layer 103 — 39 Hz Soliton Field (backend)

Added a deterministic microtubule ionic-soliton / gamma-synchrony layer to the
BrainSNN backend layer stack (now 103 layers).

- `brainsnn-r3f-app/src/lib/solitonLayer.js` — Kuramoto ring of 13 protofilament
  oscillators near 39 Hz (coherence collapses under manipulation pressure) plus a
  KdV-flavored leapfrogging soliton train. Fully seeded/reproducible.
- Wired into `runLayerRouter` (`solitonField` output + L103 engine-trace entry),
  registered in `layerCatalog.js` as core layer 103, exposed at `POST /api/soliton`
  (offline, no model key). Tests in `layerRouter.test.js`.
- Deepened: time-series traces (coherence/frequency waveform), KdV soliton widths +
  per-packet tracks + collision events (analytic phase shift), DFT spectral peaks,
  delta..gamma oscillation bands + theta-gamma PAC coupling, context-aware base Hz,
  `receipt.solitonHash`. Endpoints `GET /api/soliton/presets`, `POST /api/soliton/explore`
  (ensemble-averaged sweep). UI: `SolitonFieldPanel.jsx` in the results view. Tests in
  `solitonLayer.test.js`.

### PenguinWalk Arena — Shipped 2026-03-21

Club Penguin-style AI debate arena live at https://penguinwalk.co

**What shipped:**

- ArenaHome with 3D animated penguins (React Three Fiber + @react-spring/three)
- 10 animation states with spring physics (waddle, belly flop, dizzy, snowball, etc.)
- Battle card chat UI with per-model colors and personality system
- Pre-scripted demo debates (zero LLM cost, SSE replay)
- 4-tier monetization: Demo → Free (3 credits) → Basic $19/mo → Pro $49/mo
- Tier-gated debate route with dynamic model selection per tier
- TierGate auth modal, CreditMeter, pricing page
- Stripe checkout/webhook stubbed (ready to wire)
- Railway Postgres added, schema deployed

**Next up:**

1. Rigged GLTF penguin models (biggest visual jump — replace coded geometry with bone-rigged .glb)
2. Interactive environment (ice rink, snowfall, audience NPCs)
3. Content-reactive animations (sentiment → expressions, @mention reactions)
4. Stripe keys + real payments
5. Sound design (typing, victory jingle, crowd reactions)

### BrainSNN + TRIBE v2 — Started 2026-04-05

3D brain viewer with Meta's TRIBE v2 foundation model for real neural predictions.

**What shipped:**

- React Three Fiber 3D brain with 7 regions (CTX, HPC, THL, AMY, BG, PFC, CBL)
- 3D neural flow grid: GPU-animated TubeGeometry pathways with custom GLSL shaders
- Signal pulse waves radiate through the connectome web when regions fire
- Secondary cross-links between adjacent pathways create mesh/web visual
- Three data modes: Simulation (STDP), TRIBE v2 (real fMRI predictions), Live EEG
- TRIBE v2 FastAPI server: maps fsaverage5 cortical mesh to 7 regions via Desikan-Killiany
- Pre-computed scenario packs (sensory burst, memory replay, emotional salience, executive)
- EEG input via Web Bluetooth (Muse) and Web Serial
- WebM recording + GIF export via FFmpeg.wasm
- Quality tiers: low/high/ultra with PerformanceMonitor auto-switching
- Inspector panel with sparklines, pathway analysis, region details

- Cognitive Firewall: regex-based content manipulation scoring (4 dimensions + evidence)
- Gemma 4 deep analysis engine: AI-powered manipulation detection via Google AI Studio or Ollama
  - Multimodal support: text, images, video, audio
  - Auto-routes through Gemma 4 when VITE_GEMMA_API_ENDPOINT is configured
  - Falls back to regex scoring when API unavailable
  - Supports Google AI Studio API and OpenAI-compatible endpoints (Ollama/vLLM)

- Session Intelligence: brain state snapshots with save/load/compare/export/import/report
- Neural Analytics Dashboard: sparkline trends, Pearson correlation matrix, z-score anomaly detection, threshold alerts
- Neural Narrative Engine: real-time human-readable brain activity narration
- Toast notification system for alerts, exports, mode switches
- Keyboard shortcuts (Space, b, r, 1-3, s, e, q, ?) with help modal
- Share & Embed: shareable URLs with encoded brain state, iframe embed codes, JSON export
- Onboarding walkthrough: 7-step guided tour for first-time users
- Vercel deployment config + .env.example

**Stack:** React 18, Vite, React Three Fiber, Three.js, postprocessing, FastAPI, TRIBE v2, Gemma 4

**35 Layers:**
1. 3D Brain Viewer (R3F)  2. Neural Flow Grid (GLSL)  3. TRIBE v2 (Meta fMRI)
4. Cognitive Firewall (regex)  5. Gemma 4 (AI deep analysis)  6. Snapshots
7. Analytics Dashboard  8. Narrative Engine  9. Toast Notifications
10. Keyboard Shortcuts  11. Share & Embed  12. Onboarding Walkthrough
13. Split Brain View (side-by-side 3D comparison)
14. AI Voice Narrator (Web Speech API)
15. Analysis Plugin System (sentiment, readability, credibility)
16. WebSocket Live Sync (multi-user rooms + chat)
17. Activity Heatmap Timeline (canvas color matrix)
18. Knowledge Brain — Second Brain system (LLM-Wiki framework, gap detection, self-learning)
    - Real file system scanner (find/tree output, Obsidian vault import)
    - LLM-Wiki markdown generator (auto-creates structured wiki from knowledge map)
    - Gemma 4 knowledge intelligence (AI gap analysis, learning path generation)
    - Knowledge mode in 3D viewer (regions relabeled as knowledge domains)
    - Error boundaries around heavy panels
    - Accessibility: focus-visible styles, prefers-reduced-motion, ARIA hints
19. MCP Brain Bridge — 14 tools exposed via JSON-RPC (cannibalized from GitNexus)
    - In-browser tool catalog + tester + audit log + config snippet UI
    - Standalone Node stdio MCP server (`mcp-server/`) with WebSocket relay
    - Tools: get_brain_state, list/save/compare snapshots, scan_content,
      apply_scenario, get_correlations, detect_anomaly, classify_knowledge,
      narrate_state, impact_analysis (blast radius through connectome)
20. Code-Aware Knowledge Brain — code → graph → communities → hybrid search
    - Regex parser for JS/TS/Python/Go/Rust (functions, classes, imports, exports)
    - Pure-JS Louvain-lite community detection with modularity score
    - BM25 + trigram Jaccard hybrid search via Reciprocal Rank Fusion
    - Maps detected code communities onto brain regions as activation pattern
21. Brain Steward — Agent Autopilot using the Layer 19 MCP tool catalog
    - Configurable control loop (2/4/8/15s tick) with rules + activity feed
    - Auto-snapshot on z-score anomalies (1.5–3σ threshold)
    - Narrate on state change, optional TTS speech, scenario-shift detection
    - Closes the feedback loop: brain observes itself through its own tools
22. Conversation Brain — multi-turn transcript → per-turn cognitive drift
    - Parses speaker-prefixed or JSON transcripts
    - Each turn scored via Cognitive Firewall + applied to simulated brain
    - Pressure-over-turns bar timeline, peak turn highlighted
    - Final drift grid (per-region delta vs baseline) + "apply final state"
23. Cognitive Immunity Score — persistent 0–100 resilience metric
    - 4 dimensions: awareness, resilience, depth, consistency
    - Daily streak-based consistency multiplier
    - Events feed from firewall/convo/steward/snapshots/gemma/code/knowledge
    - Dial + breakdown bars + sparkline + event log UI
    - Storage key: `brainsnn_immunity_v1`, localStorage-backed
24. Real Embeddings — transformers.js via esm.run CDN (no build dep)
    - Model: Xenova/all-MiniLM-L6-v2 (384-dim, quantized, ~25MB)
    - Lazy-loaded on demand, client-side inference only
    - Cache: in-memory Map + localStorage (cap 500 vectors)
    - Upgrades bm25.hybridSearchSemantic with cosine similarity
    - CodeBrainPanel auto-uses embeddings when ready; falls back to trigram
    - EmbeddingsPanel: status indicator, enable button, test embed console
25. Red Team Simulator — synthetic attack corpus vs the Cognitive Firewall
    - 65 samples across 5 manipulation categories + benign controls
    - Urgency / outrage / fear / certainty / combo + 15 benign
    - Detection rate + false-positive rate at 3 thresholds (0.2/0.3/0.4)
    - F1 score + A–F verdict grade with color
    - Per-category matrix, missed attacks, false positives
    - Proves whether the firewall actually works
26. Dream Mode — idle-triggered replay consolidation (hippocampal analogue)
    - Idle monitor: after N seconds (15s–2m) drifts into dream phase
    - Replays recent snapshots in slow cycles (1.2s/2.4s/4s)
    - STDP weight reinforcement on co-active region pairs
    - Region-blend drift toward replayed states (consolidation)
    - Brain self-consolidates like a sleeping cortex
    - Any activity (button click, scan) wakes the brain
27. Adversarial Training — self-improving firewall via n-gram lift mining
    - Closes the loop on Layer 25 — learns from missed attacks
    - Mines discriminative bigrams/trigrams (lift ≥ 3, min 2 attack hits)
    - Laplace-smoothed P(n-gram|attack) / P(n-gram|benign) ranking
    - Persists learned patterns in localStorage (cap 40, highest-lift kept)
    - scoreWithLearned() augments base scoring by pattern match count × avg lift
    - Shows before/after detection rate + FPR + F1 delta after each train run
28. Neuro-RAG — semantic retrieval over pasted documents
    - Parse `=== Title ===` delimited docs → 180-word chunks w/ 40-word overlap
    - Embeds each chunk via Layer 24 transformers.js (when ready)
    - Cosine similarity retrieval with top-k citations + highlight
    - Falls back to BM25 + trigram hybrid when embeddings unavailable
    - Maps retrieval onto brain: HPC = recall strength, CTX = breadth, PFC = focus
    - All processing in-browser, docs never leave the machine
29. Affective Trigger Decoder — 12-affect taxonomy across 4 clusters
    - threat (fear/anger/disgust), reward (joy/awe/pride),
      social (belonging/nostalgia/shame), cognitive (curiosity/certainty/confusion)
    - Russell's circumplex (valence × arousal) plot with quadrant detection
    - Per-region glow color override on 3D brain — AMY glows red for fear,
      pink for belonging, lavender for awe — same neural button, different finger
    - Cross-category insight: when fear + shame + nostalgia all hit AMY,
      labels the convergence ("same neural target, different route")
    - Additive layer on top of Layer 4: tells you WHICH feeling is installed
30. Neurochemistry Sandbox — 6 NT sliders with real region-effect profiles
    - dopamine (BG+PFC), serotonin (PFC−AMY), cortisol (AMY↑ HPC↓),
      oxytocin (AMY↓ PFC↑), norepinephrine (THL+AMY), acetylcholine (CTX+HPC)
    - 9 presets: baseline, caffeine, meditation, acute stress, SSRI (4wk),
      flow state, sleep deprivation, panic attack, MDMA phase II
    - Gain slider controls how strongly NT deviation translates to region change
    - "Match from last decode" derives NT signature from Layer 29 affect
      fingerprint — lets you see the chemistry beneath the feeling
    - Region impact preview shows real-time bars per region (green=+/red=−)
31. Brain Evolve — evolutionary search over firewall rulesets
    - Cannibalized from GAIR-NLP/ASI-Evolve: UCB1 bandit + Island + MAP-Elites
      samplers ported from Python to ~250 LOC JS
    - Learn → Design → Experiment → Analyze loop: mines n-gram lift from
      red team corpus (Layer 25), mutates rulesets (add/drop/widen/narrow
      /swap-category/crossover), scores each candidate's F1 against the
      corpus, distills a short lesson per round
    - Feature bins for MAP-Elites: FPR tier × pattern-count tier — keeps
      diversity (stops the search from just piling on patterns)
    - localStorage persistence — pause + resume an evolution run
    - "Promote winner to active firewall" swaps the live Layer 4 regex set
      with the evolved ruleset; all callers (scoreContent, mcpBridge,
      conversation, adversarial training) pick it up automatically
    - Refactor: added DEFAULT_RULES + scoreContentWithRules +
      getActiveRules/setActiveRules/resetActiveRules + serialize/deserialize
      so rules are mutable JSON-safe objects that can be evolved
32. Attack Evolve — co-evolution counterpart to Layer 31
    - Evolves attack strings to DODGE the current active firewall
    - String-level mutations: inject-benign (wrap in "just FYI..." framing),
      soften-synonyms (urgent→time-sensitive, scandal→incident, etc),
      letter-split (u-r-g-e-n-t breaks \b boundaries), reorder sentences,
      drop-trigger, crossover-attacks
    - Fitness = evasion × continuity: child must still resemble an attack
      (≥25% shared content words with parent) — prevents trivial "replace
      with benign text" solutions
    - "Promote to red team corpus" injects evolved attack into Layer 25
      corpus — next Layer 31 evolution round must catch it
    - Seeds from selected categories (combo/urgency/outrage/fear/certainty)
    - Closes the arms race: Layer 31 defense ↔ Layer 32 offense
    - Refactor: ATTACK_CORPUS now mutable + addCustomAttack +
      resetAttackCorpus; _ATTACK_CORPUS_DEFAULTS preserved as source of truth
33. Multimodal RAG Router — cannibalized from HKUDS/RAG-Anything
    - Content-type classification: text / image / table / equation / code
    - Per-modality handlers render each item into embeddable text
    - Image → Gemma 4 vision caption (Layer 5), Table → row-level sentences,
      Equation → symbol set + LaTeX, Code → identifiers + comments
    - belongs_to hierarchy edges (doc → section → block) for Layer 34
    - Modality-weighted cosine retrieval, BM25 fallback
    - Direct content insertion API (insertContentList) accepts pre-parsed JSON
    - Brain mapping: CTX rises with images, PFC with tables/equations/code
    - All in-browser, no LightRAG / MinerU / LibreOffice
34. Vector-Graph Fusion — reranks Layer 33 with graph coherence
    - Builds lightweight graph from belongs_to hierarchy + sequence adjacency
    - Runs Layer 20 Louvain community detection over item graph
    - For each cosine hit, pulls in siblings (same doc/section),
      sequence neighbors, and Louvain community members
    - RRF-style weighted fusion: (1−w)×vectorScore + w×graphScore
    - Graph weight slider (0–80%) in panel; default 35%
    - Brain mapping: BG lights up on structured recall (graph pulls)
35. Direct Content Insertion — JSON paste for external parsers
    - Accepts [{ type, docTitle, section?, ...payload }] arrays
    - Validates schema client-side before insert
    - Appends to existing Layer 33 index or creates a new one
    - Schema reference for MinerU / Docling / Obsidian / MCP tool output
    - No markdown parsing needed — structured JSON straight in
36. Autopsy Mode — per-speaker cognitive profile from any transcript
    - Reuses Layer 22 parser (Speaker: text / JSON / blank-block formats)
    - Each message scored via Cognitive Firewall, rolled up per speaker
    - Output: avg pressure, peak quote, dominant affect (fear/outrage/
      urgency/certainty/belonging/shame/awe/neutral), turn count
    - URL fetcher pre-fills from article/thread links
    - Shareable /a/<hash> card with title + 5 top speakers as bars +
      overall pressure tier (Steady / Tilted / Heavy / Hostile)
    - Answers "which speaker installed which feelings in whom"
    - localStorage handle shared with immunity + quiz + bypass loops
37. Cognitive Fragments — Obsidian-style dense 3D micro-neuron cloud
    - ~240 fragments across 7 regions (CTX densest), gaussian-clustered
    - Intra-region nearest-neighbor edges (each fragment → 2 siblings)
    - Sparse cross-region threads between nearby region centers
    - Single InstancedMesh draw call + single LineSegments geometry,
      positions breathe each frame, scale + color modulate with region
      activity
    - Quality tiers: ultra/high full density, low skipped entirely
38. Daily Firewall Challenge — 3 items per UTC day, global leaderboard
    - 40-item corpus rotates via day-of-year; everyone sees the same
      three items on any given UTC day
    - Slider 0-100 per item; correct = within ±20 of truth score
    - Streak stored in localStorage (brainsnn_daily_streak_v1)
    - Shareable /d/<hash> card with date + handle + correct/3 +
      accuracy + streak; tier = Off day / Warm-up / Solid / Sharp
      eye / Clean sweep
    - Duolingo-style daily return loop
39. Propaganda Templates — named manipulation technique detection
    - 15 templates: gaslighting, DARVO, love bombing, scarcity, social
      proof, authority name-drop, loaded question, straw man, whatabout-
      ism, false dichotomy, fear appeal, hidden-truth conspiracy, moral
      outrage bait, purity test, guilt trip
    - detectTemplates(text) returns [{id,label,desc,hits}]
    - Extends scoreContent() output with .templates — surfaces as
      chips in the Cognitive Firewall panel beneath Evidence traces
40. Sentence Heatmap — per-sentence pressure annotation
    - Splits text into sentences (terminator-aware), scores each
    - pressureBand() tiers into Calm/Low/Tilted/Heavy/High with color
    - Inline heatmap view in the Firewall panel — toggle to reveal
    - Shows mean, peak, and count of high-pressure sentences
    - Answers "which exact sentence is doing the damage"
41. Refutation Library — counter-response per propaganda template
    - 15 refutations (core stance + copy-ready script + meta-stance)
      keyed to Layer 39 template IDs
    - Template chips in the Firewall panel become clickable; opening
      one reveals the refutation with a Copy-response button
    - Shifts the tool from "diagnosis" to "diagnosis + prescription"
42. Counter-Draft — neutralize manipulative text with before/after
    - Local substitution path: ~40 regex rules rewrite urgency,
      outrage, certainty, fear, CAPS-LOCK vocabulary to neutral
      equivalents
    - Gemma path (when VITE_GEMMA_API_ENDPOINT configured): asks the
      model for a neutral rewrite; falls back to local on any error
    - Before/after scored through the Firewall, reduction reported
      as -N pts
    - Shareable /x/<hash> card with before / after quote blocks and
      5-tier verdict (Stubborn / Nudged / Softened / Dampened /
      Fully neutralized)
43. Time-Series Autopsy — manipulation pressure over time
    - Date-aware line parser accepts ISO, slash-date, and "Mon DD YYYY"
      formats; undated lines fall into implicit order
    - Linear-regression slope → Escalating / Rising / Stable / Cooling
      / De-escalating trend label
    - Escalation detector flags any 3-window rolling spike > +25 pts
    - Shareable /t/<hash> card with bar-sparkline, trend tier, peak
      date, and escalation count
44. Inbox Mode — bulk message triage
    - Splits on ---/=== lines or From:/Subject: headers (or blank-
      line blocks as last resort)
    - Scores each message, sorts by pressure desc, extracts sender +
      subject + templates
    - inboxSummary(items) → {count, meanPressure, high, worst}
    - Shareable /n/<hash> anonymized card (localparts redacted,
      domains kept), top 5 messages + pressure tier
45. Semantic Templates — embedding-based manipulation detection
    - Re-uses Layer 24's MiniLM pipeline (transformers.js)
    - 2-3 canonical seed phrases per Layer 39 template, averaged and
      normalized into a single reference vector per technique
    - matchSemanticTemplates(text, 0.42) returns top-5 template hits
      by cosine similarity above the threshold
    - mergeTemplateResults(regex, semantic) unions the two, regex
      preferred when both fire for the same template
    - Catches paraphrases regex misses ("you're making it up" →
      gaslighting); semantic chips are outlined in cyan to
      distinguish from regex-purple
46. Firewall Receipts — deterministic, verifiable scan stamp
    - receiptCanonical({text, score, ts}) normalizes text + rounds
      scores + buckets timestamp to UTC day → stable canonical string
    - SHA-256 via SubtleCrypto (falls back to FNV-1a when Subtle is
      unavailable); rendered as R-XXXX-XXXX for copy-paste
    - verifyReceipt() re-hashes and returns {ok, expected, got}
    - Last 20 receipts stored in localStorage for a rolling log
    - Surfaces inline under every scan in the Firewall panel
47. Diff Mode — side-by-side comparison of two texts
    - runDiff({labelA,textA,labelB,textB}) scores both, reports delta,
      picks a "cleaner" winner (lower pressure)
    - diffVerdict(absDelta) tiers Tied / Edge / Clear / Landslide
    - Shareable /v/<hash> card with 2-column quote blocks, verdict
      chip, and Δ-pts badge
    - Perfect for candidate statements, pre/post-edit diffs, quoted-
      vs-summary framings
48. Ad Transparency — archetype combo detection
    - 7 archetypes: growth-hacker ad / phishing / political-attack /
      conspiracy-hook / cult recruitment / abusive-gaslighting /
      FOMO launch pitch
    - Each archetype = required templates + bonus templates + min
      match count. detectArchetypes(mergedTemplates) returns hits
      sorted by score
    - Surfaces as red-tinted chips in the Firewall panel beneath
      the template + semantic chips
    - Shifts "you have these templates" → "this reads like X genre"
49. Scan Anywhere — bookmarklet + deep-link contract
    - One-line JS bookmarklet grabs selection (or title+URL fallback)
      and opens /?scan=<text> in a new tab
    - Firewall panel accepts ?scan=<text> and ?scan-url=<url> on
      mount to pre-fill the textarea / URL input
    - ScanAnywherePanel in-app documents the full deep-link contract
      (every /?<letter>=<hash> rehydration is listed)
    - Turns any page on the web into a Firewall input
50. Weekly Recap — local-only stats rolled into a share card
    - computeWeeklyRecap() reads Immunity + DailyChallenge + Receipts
      localStorage, computes delta vs 7-day-ago baseline, event
      counts, mean pressure, daily-play stats
    - Shareable /w/<hash> card with 6 stat tiles + handle + delta
      badge. Private data stays private unless user taps Share
51. Style Fingerprint — stylometric signature + author-match
    - 12-dim vector per text: sentence-length distribution, function-
      word frequency, commas/sentence, semicolons/1k, caps runs,
      exclamations, ellipsis, em-dash, avg word length, hedging rate
    - compareFingerprints() → cosine similarity; verdict tiers
      Distinct / Weak / Plausible / Likely / Very likely same author
    - FingerprintPanel shows per-feature bar comparison so the user
      can see WHY two texts match or differ
52. Multi-lingual Firewall — Spanish + French pattern packs
    - LANGUAGE_PACKS { es, fr } mirror the 4 DEFAULT_RULES dimensions
    - detectLanguage(text) uses character-frequency + stopword
      heuristics to route between en / es / fr for short inputs
    - scoreContent() auto-selects the right pack when user hasn't
      manually set activeRules; falls back to English otherwise
    - Result object now carries .language + .languageLabel; shown as
      a badge next to the Gemma / Regex-fallback source tag
53. Echo Detector — coordinated-campaign signature finder
    - 5-word shingle Jaccard similarity → pairwise edges ≥ 0.35
    - Union-find clusters items into "script groups"
    - echoRisk() tier: Organic / Scattered / Partial / Coordinated
    - EchoPanel takes --- delimited messages, shows per-cluster
      exemplar quote + members
54. Public Scoring API — POST /api/score
    - Node-side Firewall (en/es/fr) + template detection + receipt
      generation, independent of the SPA bundle
    - 20 req/min/IP rate-limit (in-memory with bucketed counter)
    - Optional auth: BRAINSNN_PUBLIC_API_KEYS env accepts comma-list;
      default demo key 'demo-public-launch-key' for the landing
    - OpenAPI spec at /api/openapi.json
    - ApiDocsPanel in-app surface: key input + live "Try it" button
      that POSTs from the browser + cURL snippet for dev docs
55. Custom Rules Editor — user-defined Firewall regex
    - Add/remove/import/export rules per category
      (urgency/outrage/certainty/fear), persisted in localStorage
      (brainsnn_custom_rules_v1)
    - applyMergedRules() unions DEFAULT_RULES with user rules and
      promotes the combined set via setActiveRules() — every scan,
      quiz, autopsy, conversation, and adversarial round picks it up
    - Export as 'custom-rules-v1' JSON, portable between devices
56. Badge System — retroactive, deterministic progression
    - 13 badges across bronze/silver/gold tiers; computed from
      existing signals (immunity, streak, scan count, peak pressure,
      custom rules, polyglot, bypass submit) — no extra bookkeeping
    - Shareable /b/<hash> card with handle + earned/total ratio +
      badge-chip rack (earned tinted, locked grayed)
    - Duolingo-style progression without the annoying nags
57. Data Portability — export/import/wipe all BrainSNN localStorage
    - Scans every brainsnn_* key into a 'brainsnn-bundle-v1' JSON
      envelope. Download button + clipboard export + file-import
      + overwrite-existing toggle + wipe-all with confirm
    - Lets power users move state between devices and feel safe
      experimenting
58. Image OCR Firewall — screenshot → text → Firewall
    - tesseract.js loaded lazily from esm.sh CDN on first use so
      the main bundle stays slim
    - Paste (⌘V), drop, or pick a file; preview renders; progress
      bar tracks OCR; extracted text editable before handoff
    - "Scan in Firewall →" deep-links via /?scan=<text>
    - All in-browser — images never leave the device
59. Audio Firewall — Web Speech API live transcribe → scan
    - isSpeechSupported() + createSpeechSession() wrapper around
      SpeechRecognition (Chrome/Edge/Safari)
    - 7 language options (en-US/GB, es, fr, de, it, pt-BR)
    - Rolling Firewall score on the live transcript as it grows;
      "Scan in Firewall →" hands the final transcript to /?scan=
    - Graceful no-op in unsupported browsers (Firefox)
60. Firewall Macros — named preset scan suites
    - Each macro: name + array of sample texts + expected tier
      (auto/low/mid/high) + optional notes
    - runMacro() batch-scores against the active ruleset, reports
      per-sample pressure + mean + peak + "matches expectation"
      check
    - 3 seed macros on first run (Phishing suite / Wellness benign
      / Political attack) so users see the shape immediately
    - Pairs with Layer 55 for tweak-and-verify rule development
61. Firewall Diagnostic — self-audit the active ruleset
    - Runs every pattern against the red-team corpus + benigns
    - Reports F1 / detection rate / FPR / A-F grade at a chosen
      threshold, plus dead patterns (zero hits) and FP contributors
      (patterns that fire on benigns)
    - One-click audit for any ruleset — defaults, evolved, or the
      user's custom set — so you can see whether your tweaks
      helped or broke things
62. Hypothesis Mode — structured inquiry over evidence
    - State a suspicion (8 canned hypotheses: gaslighting, DARVO,
      love-bombing, guilt-trip, phishing, cult recruitment,
      political attack, high-pressure overall)
    - Paste evidence items separated by --- or blank lines
    - Each item scored for/against the hypothesis; aggregate
      confidence tiers to Supported / Mixed / Weak / Refuted
    - Turns the tool from diagnosis into structured belief testing
63. Context Memory — persistent per-entity scan tracking
    - Tag a scan with an entity name ("boss", "@handle", "Slack:john")
    - recordScan() appends to a flat rolling log (cap 500), with
      entity, ts, pressure, templates, and excerpt
    - ContextMemoryPanel shows per-entity rollup: mean pressure,
      peak, top templates, sparkline of pressure over time
    - Same Firewall scan that handles a single message now builds a
      long-term profile of the source
64. Debate Mode — two-speaker momentum + winner
    - analyzeDebate() picks the top-2 speakers by turn count, scores
      each turn, tracks cumulative per-speaker averages
    - Declares the "manipulation race winner" = speaker with the
      LOWER mean pressure
    - DebatePanel shows per-speaker header cards + cumulative-average
      line graph + peak-pressure turn callout
65. Firewall Replay — record / export / import scan sessions
    - pushStep(kind, ...) adds events from Firewall / Counter-Draft /
      Autopsy / sharing. startRecording/stopRecording/reset control
      the session. Cap 200 steps, localStorage-persisted.
    - exportReplay → 'brainsnn-replay-v1' JSON with title + steps.
      parseReplay validates version and surfaces steps in the panel.
    - Useful for demos ("here's me breaking the firewall"), bug
      reports, and rule-dev walkthroughs.
66. Coverage Heatmap — which pattern caught which word
    - coverageFor(text) walks every active regex, records all match
      spans + per-pattern hit count
    - tokenizeWithSpans() collapses overlaps into display tokens
    - CoveragePanel shows inline color-coded highlights (urgency/
      outrage/certainty/fear tints) + sorted list of fired patterns
    - Completes the rule-dev loop with Layer 55 + 61 + 60
67. Calendar Heatmap — GitHub-style scan-activity grid
    - buildDailyBuckets() rolls receipt log + context entries into
      per-day {count, meanPressure, peak}
    - 53-week × 7-day grid with green / orange / red cell tinting
      based on mean pressure + scan count
    - Instant visual answer to "how much manipulative content hit
      me this quarter?"
68. Tone Shifter — adversarial training companion to Counter-Draft
    - SHIFT_STYLES: urgency / outrage / certainty / fear / guilt-trip
    - shiftTone(text, styleId) injects style-specific substitutions
      + prefix/suffix framing; reports before/after pressure delta
    - Defensive framing: helps users see "what would my writing look
      like if it drifted into this style" for self-audit + red-team
69. Similarity Search — "have I seen this before?"
    - Searches recentReceipts() + context entries
    - Prefers MiniLM embeddings (Layer 24) when warm; trigram
      Jaccard fallback otherwise
    - Returns top-K matches with score + source tag (receipt /
      context) + excerpt + pressure
70. Explanation Mode — plain-English narration
    - explain(text, score, { templates, archetypes }) builds a
      headline + per-dimension blurbs + evidence summary + template
      summary + archetype match + language-pack note
    - Surfaces as a cyan callout inside the Firewall panel so every
      scan arrives with an auditable "here's why" paragraph
71. Neural Oscillations — delta / theta / alpha / beta / gamma
    - 5 bands with canonical frequency ranges + region-affinity weights
    - User toggles bands; gain slider sets modulation strength
    - BrainFragments reads state each frame and adds per-region sine
      offsets on top of raw region activity — bands visible as
      "breathing" patterns in the 3D scene
    - State persists to brainsnn_osc_v1 localStorage
72. Layer Explorer — searchable index of every shipped layer
    - LAYER_CATALOG with {id, name, group, blurb} for all 74 layers
    - Groups: view / firewall / share / data / backend / progression
    - Free-text + group filter; shows counts per group; acts as a
      map of the product now that it's too big for one scroll
73. Text Adventure Training — choose-your-reply scenarios
    - Tree-of-nodes manipulation playbooks (phishing-1, gaslighting-1
      ship first); each choice has a score delta + feedback note
    - Final verdict tier (Hooked / Wobbled / Sharp / Resilient) +
      move-by-move feedback walkthrough
    - Records an Immunity event per playthrough so the trainer also
      nudges the long-term score
74. Firewall Comparator — defaults vs active side-by-side
    - compareRulesets(text, a, b) scores the same text under two
      different rulesets and returns pressure delta + evidence diff
      (only-A / shared / only-B chip lists)
    - Default pair: DEFAULT_RULES vs getActiveRules() (defaults ∪
      custom or evolved). Answers "did my rule changes actually
      catch anything new?"
75. Region Drill-Down — camera zoom + fragment boost
    - Module-level store (drilldown.js) with subscribe listeners so
      the 3D scene reads state synchronously each frame
    - FocusController pulls camera in to ~2.6 units (from 5.4) when
      drilled, with tighter lerp
    - BrainFragments adds a per-frame focusBoost (sin-pulsed) to the
      focused region's fragments so they stand out
    - DrillDownPanel: 7 region pills + Exit button + per-region
      metadata card (role / oscillation bias / firewall tie)
76. Streaming Scoring API — POST /api/score/stream (SSE)
    - Sequentially emits "dim" events per dimension, "tpl" per
      detected template, and a final "final" event with the
      complete score + receipt
    - 20 req/min/IP rate-limit. Wired into ApiDocsPanel with a live
      event-log viewer so devs can see the stream shape inline
77. Session Rooms — private head-to-head challenge rooms
    - POST /api/rooms + GET /api/rooms/:room. Upstash-backed (LPUSH
      + LTRIM + 7-day EXPIRE); in-memory fallback when env missing
    - Each entry: {handle, source, score, streak, ts, meta}. Sources
      supported: daily / immunity / streak
    - SessionRoomsPanel creates/joins a room, submits the user's
      current score, renders a sorted mini-leaderboard. Share link
      is just the origin + ?room=<id>
78. Vertical Card Variants — 1080×1920 OG for TikTok/Reels/Stories
    - viral/og.js renderNode now accepts size='vertical' → wraps the
      standard horizontal card in a padded flex-column with a bold
      BRAINSNN wordmark and the viral tagline
    - /api/og?size=vertical&type=<type>&h=<hash> returns 1080×1920
      PNG, opening TikTok/Reels/Stories as a native share surface
79. Compliment Detector — grounded praise vs love-bombing
    - scoreCompliment(text) returns {genuineness, loveBombingRisk,
      specificityHits, maximalistHits, hedgingHits, verdict}
    - Grounded = specific + observed + bounded; love-bombing =
      superlative + unconditional + premature
    - Inverse of the Firewall; completes the "real vs manufactured
      closeness" story
80. Decoy / Sarcasm Detector — FPR reducer
    - analyzeDecoy(text) returns sarcasm + callout scores + a
      suggestedAdjustment multiplier (0.15-1.0)
    - CognitiveFirewallPanel shows an inline attenuated pressure
      ("adj × 0.35 → 12%") when markers fire so callers see both
      the raw and adjusted score
    - Catches cases where the user is describing manipulation
      rather than performing it ("classic phishing", scare-quotes,
      "supposedly", reported speech)
81. Browser Extension Generator — installable MV3 extension
    - src/utils/extensionSource.js emits manifest.json + background.js
      + README.md strings for a minimal Chromium Manifest V3 extension
      that adds "Scan with BrainSNN" to the right-click menu
    - ExtensionPanel: inline preview + download-each-file buttons
    - Zero server round-trips; users drop the files in a folder and
      Load Unpacked takes 30 seconds
82. MCP Tool Expansion — layer 19 catalog upgraded
    - Adds 11 tools to BRAIN_TOOLS: run_autopsy, counter_draft,
      run_diff, detect_archetypes, compare_rulesets, get_immunity,
      test_hypothesis, explain_scan, todays_daily, analyze_time_series,
      issue_receipt
    - Claude Code / Codex agents can now drive the full post-L19
      layer surface over the existing JSON-RPC bridge
83. Rule Pack Library — curated named regex bundles
    - 7 seeded packs: workplace-gaslighting, dating-scams, crypto-rug,
      news-bias, political-persuasion, hustle-culture, recruitment
    - Install / uninstall at the pack level; pack rules are tagged so
      user handwritten rules are never touched by pack ops
    - Installation rehydrates via Layer 55 applyMergedRules()
84. Scan Archive — starred long-term scans
    - Up to 200 entries with full 400-char excerpts + pressure +
      templates + language + entity + tags
    - searchArchive() filters across every indexed field
    - Firewall panel gains a "★ Star" button next to Confidence
    - Export as JSON or CSV
85. Journalism Bulk Mode — CSV / JSON → enriched scores
    - parseInput() auto-detects CSV vs JSON, finds the text column
      from conventional headers (text / content / body / message /
      tweet / post / status)
    - analyzeBatch() scores every row + tallies aggregate stats
    - exportEnriched() re-emits the original data with bsnn_* score
      columns appended for reporter-style batch workflows
86. Privacy Budget — what BrainSNN stores about you
    - snapshotBudget() walks localStorage, tags each key with the
      layer that wrote it, reports bytes + quota percentage
    - Per-key delete + refresh controls; full-wipe via Layer 57
    - Makes data-practices legible at a glance
87. Genre Classifier — what kind of text is this?
    - 9 genres (news-headline, ad-copy, political-speech, personal-
      message, customer-support, academic, dating-profile, legalese,
      corporate-allhands) each with ~4 regex patterns
    - classifyGenre(text) returns ranked list + primary + signal
      strength. Feeds the rest of the pipeline with a reading tag
88. Persona Simulator — 4-lens reader
    - simulatePersonas(text) reweights Firewall dimensions per
      persona (Skeptic / Ally / Target / Observer) and emits a one-
      line interpretation per lens
    - The delta between lenses is where manipulation lives — forces
      the user to rotate perspectives
89. Refutation Composer — scaffolded reply drafts
    - composeReply(text, {tone}) stitches Opening + per-template
      refutation.script + Close from detected templates
    - Three tones: direct / soft / firm. Output is a draft to edit,
      not a finished message
90. Personal Dictionary — your own manipulation phrases
    - addEntry({phrase, note, weight, tag}) stores up to 120 entries
      in brainsnn_personal_dict_v1
    - scanPersonal(text) returns matched entries + personalPressure
      contribution; hits track per-entry firing count
    - Complements Layer 55 custom rules — regex for patterns vs
      literal strings for specific remembered moments
91. PWA Install — manifest + service worker + install prompt
    - public/manifest.webmanifest + public/sw.js
    - SW: cache-first for hashed assets, network-first for /api + /r,
      SPA shell fallback for offline navigations. Version bumped on
      releases to invalidate old shells.
    - Captures beforeinstallprompt; PwaInstallPanel triggers it.
    - iOS covered by apple-mobile-web-app-* meta tags + "Add to Home
      Screen" fallback.
92. Command Palette — ⌘K fuzzy-search jump
    - Global ⌘K / Ctrl-K listener mounts a centered overlay with
      fuzzy subsequence scoring across LAYER_CATALOG
    - ↑↓ navigate, ↵ select — scrolls the target panel into view and
      briefly rings it in cyan
93. Feedback Calibration — per-user running calibration
    - Firewall result panel gains ⬇ too cold / ✓ accurate / ⬆ too hot
      buttons. Each rating lands in brainsnn_feedback_v1.
    - calibrationReport() computes bias + a suggestedMul (0.6-1.4)
      that shows up inline as "calibrated → X%"
    - FeedbackPanel exposes totals + history + a Clear control
94. Role Tour — role-based guided walkthrough
    - 5 roles (writer / parent / developer / security / researcher)
      with 6 steps each. Every step is a {layer, tip} pair.
    - "Jump" button uses the same flash-panel helper as the command
      palette to scroll + highlight.
    - Answers "what do I actually do with 90+ panels?"
95. Image Bbox Annotation — draw Firewall matches on the screenshot
    - src/utils/ocr.js upgraded to return per-word bounding boxes
      via tesseract's data.words; src/utils/imageAnnotation.js maps
      matched regex spans back to merged word bboxes
    - OcrPanel overlays a canvas above the image and strokes a
      category-colored rectangle for every match
96. Cross-device Sync — 6-char code, 10-min TTL
    - viral/api-sync.js POST /api/sync + GET /api/sync/:code.
      Upstash SETEX; in-memory Map fallback; rate-limited 6/min/IP
    - SyncPanel generates a code, uploads the Layer 57 bundle on
      Send, fetches + imports on Receive
97. Hotkey Map — Shift-? cheat sheet + 2-letter jumps
    - src/utils/hotkeys.js curates ~45 2-letter codes over
      LAYER_CATALOG. Typing two letters (outside form fields) flashes
      the target panel. Shift-? opens a modal cheat-sheet.
98. Theme + Accessibility — dark/light/auto + high-contrast
    - src/utils/theme.js writes data-theme / data-high-contrast /
      data-reduce-motion onto <html> + a --bsnn-font-scale custom
      property. Honors prefers-color-scheme and prefers-reduced-motion
    - ThemePanel exposes the four axes with instant persistence
99. Federated Community Firewall — weekly rotated pack
    - viral/api-community.js GET /api/community-pack returns the
      pack-of-the-UTC-week from a rotation of curated packs
    - CommunityPackPanel installs via Layer 83 tagging so the
      community pack uninstalls cleanly without touching user rules
100. Milestone Dashboard — 100 layers shipped
    - MilestonePanel synthesizes LAYER_CATALOG by group, surfaces
      per-user immunity / streak / scan-count / receipt stats, and
      lists the four ways to navigate (⌘K / Shift-? / Role Tour /
      Layer Explorer). The "you made it here" panel.

### TechEx hackathon push (May 11-19, 2026)

Targeting lablab.ai's Transforming Enterprise Through AI hackathon —
all four reachable prize/track categories: Best Gemini, Best Veea
(Lobster Trap), Security & Trust, Data & Intelligence. Submission
canon: /HACKATHON.md.

101. Gemini Deep Analysis — Google Gemini 2.5 adapter
    - src/utils/geminiEngine.js: direct call to
      generativelanguage.googleapis.com with model switching
      (gemini-2.5-flash default, gemini-2.5-pro opt-in)
    - Exports analyzeContentWithGemini, analyzeMultimodalWithGemini,
      captionWithGemini, rewriteWithGemini, checkGeminiHealth
    - Return shape identical to gemmaEngine so every downstream
      layer (Multimodal RAG captioning, Counter-Draft, manipulation
      analysis) is engine-agnostic
    - GeminiAnalysisPanel pre-screens every prompt via Lobster Trap
      before send; multimodal upload supported
    - Env: VITE_GEMINI_API_KEY, VITE_GEMINI_MODEL,
      VITE_GEMINI_API_BASE (optional override)
102. Veea Lobster Trap — deep prompt inspection + policy enforcement
    - src/utils/lobsterTrap.js: inspectPrompt() + inspectToolCall()
      + inspectPromptRemote() (Veea endpoint when configured)
    - Detects 12 prompt-injection families, 8 secret patterns
      (AWS/Google/OpenAI/Anthropic/GitHub/Slack/PEM), 4 PII classes
      with inline redaction
    - Wired into mcpBridge.handleToolCall so every MCP tool dispatch
      is inspected; destructive tools (reset_brain, apply_scenario,
      trigger_burst) gated by allowToolDestructive policy flag
    - Audit log persisted to brainsnn_lobster_log_v1 (cap 200)
    - LobsterTrapPanel: live allow/redact/block stats + policy
      editor + try-it tester + rolling audit log
    - 3 new MCP tools: lobster_trap_inspect, lobster_trap_log,
      lobster_trap_policy — agents can observe and steer the policy
      layer from outside the browser
    - Env: VITE_LOBSTER_TRAP_URL, VITE_LOBSTER_TRAP_KEY (optional;
      local heuristics run zero-network when unset)

### Final submission verification — 2026-05-11

- PRs #29, #30, #31 are merged into main as of commit 568a445.
- Railway production service `wonderful-charisma/the-brain` has
  VITE_GEMINI_API_KEY and VITE_GEMINI_MODEL=gemini-2.5-flash set; the
  2026-05-11 redeploy `9fcd0c88` succeeded.
- E2E Test 9 exposed an MCP stdio bug: `mcp-server/server.js` imported
  invalid `node:ws` and pure Lobster Trap / hypothesis tools could not
  run without a browser relay. Fix branch: claude/e2e-fix-test-9.
- E2E Test 2 exposed the Railway Docker/Vite build-time-env footgun:
  service variables are not visible to `RUN npm run build` unless the
  Dockerfile declares them as `ARG`; otherwise the production bundle
  bakes empty `import.meta.env.VITE_*` values.
- E2E Test 10 exposed that Session Rooms created share URLs but did not
  consume `?room=<code>` on load; shared room links must prefill and
  fetch the room leaderboard immediately.
- E2E Test 2 also exposed Gemini JSON truncation: 1024 output tokens can
  cut off `recommendedAction` and yield invalid JSON on the golden prompt;
  Gemini analysis needs at least 2048 output tokens.

### Reconstruct page on BrainSNN — 2026-07-07

- Added `brainsnn-r3f-app/src/app/ReconstructPage.jsx` as the direct
  `/reconstruct` route for the proof-first Reconstruct grabber.
- AppShell now recognizes `/reconstruct`; the BrainSNN landing header and
  footer link to the page without leaving the SPA.
- The page uses marker `data-build-marker="reconstruct-grab-page"` for
  local/live verification and links to
  `https://github.com/XioAISolutions/Reconstruct`.
- Verified locally with `npm run lint`, `npm test`, `npm run build`,
  `npm run test:e2e`, and Playwright screenshots on desktop/mobile.

### Project Review studio — 2026-11-18

- See [world-project-review.md](world-project-review.md) for the source-bound
  finish-scope review workflow, owner-only bounded AI team, deterministic rates
  and quantities, preliminary approval receipts, and qualification boundaries.

### API access waitlist — 2026-11-19

- See [api-waitlist-2026-11-19.md](api-waitlist-2026-11-19.md) for the
  `/world/api.html` waitlist form, its PostgreSQL storage, rate limits,
  owner-only export and what it promises visitors.

### Site-wide brand layer and visual pass — 2026-11-28

- See [brand-layer-2026-11-28.md](brand-layer-2026-11-28.md): one shared `public/brand/brand.css` on every page,
  service-worker cache bumps when it changes, and the bugs the audit found (phone crash on Defend the Brain, layout shifts).

### Hugging Face dataset and Space — 2026-12-05

- See [huggingface-2026-12-05.md](huggingface-2026-12-05.md): the practice-rooms dataset and the robot game Space, how
  to regenerate and upload them, and the one page other sites may frame.

### Robot arcade stranger test — 2026-12-08

- See [../docs/arena-stranger-test.md](../docs/arena-stranger-test.md): what a first-time visitor could not reach or
  understand in `/arena/`, the twelve fixes (hero Run button, worker explained, robot-only More menu, one name "Robot
  arcade", pinch zoom, full-height viewport, restored `gl.clear` with a fake-WebGL regression test) and what is left
  for the owner (visitor-facing margin field, default pack).
