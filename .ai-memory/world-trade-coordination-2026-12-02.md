---
type: project
description: Native trade coordination from the Chaseway reference and release blocker fixes
---

# Trade coordination, December 2

Owner asked to use https://lnkd.in/p/eTUhzpxY and build all outstanding work. The
reference is Chaseway's shared-model trade routing, clash review and IFC/BCF
handoff. Public run requires sign-in; performance/code compliance not verified.
Existing authorization to finish and merge remains active.

Native tool: `/world/?open=trade-coordination`, in Renovation and world layer tools.
See `docs/world-trade-coordination.md` for exact geometry/search/export limits.
Uses original source hashes, conservative envelopes, bounded worker rerouting,
explicit acceptance, review history, user rates and IFC4/BCF2.1 exports. Code
compliance remains not-assessed. No invented AI trade conversation.

The source renderer's generated `public/arena/site-renderer.js` **is tracked**;
regenerate it after changing `src/arena/site-renderer.js`. Mesh sections and fitted
lighting now follow transforms; sections also clip the shadow pass. Real Chromium
desktop+phone scene workflow and authored pixel comparisons passed locally.

Previous main d859928 release was skipped because mobile browser_smoke asserted
innerText on a provenance badge inside the closed Map options disclosure. The
app's source state was correct; tests now open the visible disclosure and still
assert the exact badge. Never bypass release checks to make Railway deploy.

Native export validation uses IfcOpenShell0.9.0 and lxml6.1.1, with pinned official
buildingSMART schemas. It verifies actual IFC schema/tessellation and matching
BCF viewpoints/GlobalIds. Physical quality, automatic scan registration and
licensed engineering evaluation are not established by these authored tests.

Release follow-up: PR #362 was opened at head 9682b044. The complete local World
suite passed 973 tests; the app suite passed 1,135 tests plus 73 paid-analysis
tests, the production build, engine smoke and all 11 Arena HTTP checks. The
independent native interchange tests and Chromium desktop/phone flows also passed.
The final UI audit reproduced and fixed superseded file-read errors overwriting
a newer source's status. Real replay-video testing also fixed cancellation showing
an old canvas and completion retaining old replay labels. After the fixes,
Chromium recorded a playable 1280×800 VP9 WebM with two distinct saved states;
ffprobe/ffmpeg decoded it, and cancel/finish restored the current canvas exactly
without changing the saved model.
WebKit revision 2336 downloaded, but this host lacks GTK4/Graphene libraries and
the normal package manager cannot install them without privileges; its browser
result must remain pending until the existing CI job runs.

At 17:25 UTC on December 2, GitHub had created no workflow runs/check suites for
PR #362. The official Actions/Webhooks incident began at 16:26 UTC and reports
delayed or missing workflow creation. One close/reopen retry had no effect.
Do not weaken the release checks: verify the final PR head after GitHub recovers,
then merge and follow the main release workflow and exact Railway web commit
through live verification. The then-current healthy website was still commit
39f2f31a, while main d859928's previous release remained skipped.

## Service design and independent review follow-up

The next reference resolves to Solvaix's original simulated restaurant post:
https://x.com/Solvaix/status/2127846480975372671 (via Daniel Rodríguez Miguel's
LinkedIn repost). It describes seven trade designers and three reviewers while
explicitly retaining licensed engineering and hydraulic/load calculations for a
real job. The other short link, https://lnkd.in/p/gK9_ZbJm, remained behind a
LinkedIn sign-in page; do not infer its author or feature claims.

`public/world/trade-design.mjs` adds source-bound equipment/ports/connections,
sourced maximum-length, gravity-fall, freeze-exposure and protected-volume rules,
immutable design inputs and replay-validated receipts. Missing evidence stays
not evaluated. The authored local restaurant shortens hot water from 11 m to 7 m
against an entered 8 m limit and routes the falling drain outside a recorded −18 °C
zone. Its sprinkler/beam protected-volume failure remains open: 10 checks pass,
1 fails, 0 geometric issues. Only water/drainage routes change; 7 rates stay
unpriced. Local mode records 0 provider calls and no AI reviewers. Moving a
sprinkler requires explicit port/volume plus matching endpoint edits and a new
input hash; a designer cannot remove the fixed source beam.

`src/server/tradeReview.js` and `/api/world/trade-review` use existing owner
sessions, explicit consent, exact input hashes and the shared Gemini call ceiling.
Nonempty selected designers run sequentially, with at most 1 concrete correction
before independent geometry/systems/evidence calls against the same final model.
Maximum 11 calls; defaults 180 s (cap 240 s), 3 runs/session/hour, 10/process/hour,
concurrency 1. See `docs/world-trade-coordination.md` for byte limits/configuration.
Cancellation retains uncooperative provider slots until settlement. Provider
identity and imported acceptance are declarations, not signed proof. No live
provider run has been established by the authored HTTP/browser fixtures.

The installed Google SDK defaults to 5 transport attempts even when the app's
retry helper is configured with 0 retries. Both trade-review and project-review
now explicitly set `httpOptions.retryOptions.attempts:1` so each paid specialist
stage makes one transport attempt. Backend contract tests passed 16/16; TypeScript
lint required `NODE_OPTIONS=--max-old-space-size=8192` on this checkout after the
default heap exhausted. These checks establish software contracts, not provider
performance or building-code compliance.

Local service planning and receipt replay now run in a terminable background
worker. Geometry-only sessions retain `trade-session.v1`; `trade-session.v2`
includes service state, and standalone `trade-design-package.v1` JSON reopens in
the same coordinator. Keep the latest 4 receipts with an explicit truncation
flag; combined JSON is capped at 12 MiB and saved-project snapshots at 512 KiB.
Source/geometry/brief/role edits invalidate pending acceptance. Guided edits
retain equipment kinds, original evidence SHA/locator pairs and extra rules.
Browser and CI results must be reported from actual runs, not inferred from the
authored provider contracts or successful type checking.

## CI keyboard integration follow-up

- Adding Coordination between BIM workbench and Depth also changes the shared tab-keyboard sequence in the native biomechanics browser gate. Assert Coordination after the first ArrowRight, then Depth after the next, retaining the wrap to Repair. The exact browser block passed Chromium at 1360, 390 and 320 px with large reading mode; native OpenSim remains exercised by CI.

- The companies page on base main already uses “Real spaces. One spatial intelligence API.” The robot-game browser smoke and post-deploy live verifier still asserted the older phone-video headline; both must match the current full heading with whitespace tolerance while retaining navigation, five output rows and no-public-prices checks. Full Chromium game/company flows passed at desktop and phone sizes after this assertion-only correction.

## Forma cabinet and capture kit

The service-bay comparison reuses the coordinator's example and the ground planner. Its cabinet GLB has a separate 0.90 × 0.60 m planning footprint. Both placements use the same cart, start and goal. The dimensioned models rebuild with the isolated lockfile in `scripts/world-forma`. The capture kit uses two printable parts and a stationary ArUco sheet. Physical fit and real-room accuracy require field measurements. [Build and check the assets](../scripts/world-forma/README.md)

## BIM field view · December 14

[Field review](../docs/world-field-ar.md) uses the same current coordination
model, source and envelope checks. The handoff opens /world/field-ar.html from
an applied design. IFC alone gives envelopes. Never infer hidden services from
them. The square and short tracked rectangle modes use metric Y-up wall
references and image-space checks. The authored studio and synthetic video tests
do not establish field accuracy. Keep a missing or stale pose out of exports.
