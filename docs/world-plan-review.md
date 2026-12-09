# Architecture, structure and staged plan review

The existing **Trade coordination** tool now carries entered architectural and
structural requirements through its service designers, deterministic checks and
independent final reviewers. Open `/world/?open=trade-coordination`, load a
floor map, IFC slice, compiled scene or saved review, and expand **Architecture,
structure and staged plan review** in the service-design section.

## What works

- **Drawing dimensions:** compare two entered metric points with the dimension
  on the source drawing and an explicitly entered tolerance. Either missing
  value stays unknown. The three-dimensional distance also exposes conflicting
  elevations. These comparisons do not calibrate a source image or attest a
  survey.
- **Reserved spaces:** edit a box by its X/Y/Z minima and maxima. The X/Z plan
  view shows source geometry, service paths, dimension lines and reserved
  footprints. Service routing uses the same three-dimensional reserved boxes
  as blockers, including its existing route-clearance allowance. Source
  obstacles and connections can be explicitly exempted by ID; no source
  structure is moved or removed.
- **Required project information:** record an explicit value and document
  locator for architectural or structural inputs, or leave the value unknown.
  Nothing inserts typical loads, beam sizes, fire ratings or code values.
- **Review checkpoints:** read the source, check inputs, build a real proposal,
  check the model and approve the study. The build record is created only after
  the existing local or AI runner returns a replayable run. A model checkpoint
  cannot pass with unresolved calculated findings or requested AI revisions.
- **Expert corrections:** an edited existing plan rule can record the named
  reviewer, reason, before/after rule digests and previous context digest. The
  next run receives the corrected rule through the normal design context.
  This is an explicit project correction history, not model training or an
  automatically inferred universal engineering rule.

Each plan rule records `architecture` or `structure`, its entered values, an
evidence label, a document locator, and an optional exact source-file SHA-256.
The UI can edit source references without pretending that a typed citation has
been verified against the document contents.

## A complete review

1. Open a reviewed metric source and add or verify the service connections.
2. Add the drawing dimensions, reserved spaces and required information. Fix
   conflicting dimensions and supply missing evidence before checking inputs.
3. Enter the reviewer's name and note. Record **Read the source**, then **Check
   inputs**. The UI enables route planning for the exact reviewed inputs.
4. Run the local planner or the configured owner-only AI team. The latter keeps
   its existing explicit provider consent and call budgets. The 2D plan shows
   the candidate service paths; the existing 3D proposal view is also available.
5. Inspect the actual candidate, record **Check model**, then **Approve this
   study**. Acceptance of the service proposal remains the existing explicit
   geometry action. Open findings stay visible and cannot be turned into a
   successful checkpoint by reviewer prose.
6. Save the design review package. Reopening it restores requirements, actual
   run receipts and the review/correction ledger. Editing a dimension, source,
   role selection, brief or model invalidates the old checkpoint's applicability.

The source model remains immutable. Traced floor-plan geometry comes from the
existing workspace flow; this feature does not extract a buildable model from
an arbitrary PDF or photograph. The plan editor changes requirement overlays.
Architectural design adequacy, structural analysis, equipment sizing and code
compliance remain separate professional review tasks.

## Contracts and integration

`trade-design.mjs` accepts three additional rule types in the existing
`brainsnn.trade-design-context.v1` rules array:

| Type | Additional fields | Evaluation |
| --- | --- | --- |
| `plan-dimension` | `name`, `discipline`, `from`, `to`, `expectedLengthM`, `toleranceM`, `evidence` | Finite source-bound points; exact entered three-dimensional distance and tolerance |
| `plan-reservation` | `name`, `discipline`, `min`, `max`, `allowedObstacleIds`, `excludeConnectionIds`, `evidence` | Source and service envelope intersections; reserved volume constrains actual route search |
| `required-input` | `name`, `discipline`, `value`, `evidence` | Explicit value and source-reference completeness; no engineering inference |

Each also retains the normal unique rule `id` and `type`. A null dimension,
tolerance or required value is supported and produces `not-evaluated`.
Evidence and source-revision checks run in the same core used by both the
browser worker and the existing AI server. The server sends these requirements
and their calculated results to the selected trade roles and final reviewers.
The architecture/structure checks are deterministic; they are not additional
model calls or licensed-engineer agents.

`trade-plan-review.mjs` provides the bounded review ledger. It records source
hash/revision, complete model/context/input digests, actual candidate/run digests
where applicable, reviewer notes and a chained record digest. It supports up to
64 records and 128 KiB per source revision. Imported ledgers validate their
chain and stage sequence; retained run/input bodies are used to recompute
applicable checkpoints. Older run bodies can fall outside the existing
four-receipt retention limit; their historical ledger entries remain labelled
as earlier inputs and are not reused to approve a new run.

The hashes establish internal consistency and exact-input binding. Reviewer
names, timestamps and imported provider identities remain declarations, not
signed attestations. The UI's staged workflow is a review aid, not an access
control layer: direct API consumers still receive the deterministic plan
findings through the existing design endpoint. Existing owner authorization
and provider consent remain enforced by that endpoint.

Saved design states with ledger entries use `brainsnn.trade-design-state.v2`.
The v1 format stays valid and is still emitted when there are no ledger entries.
The surrounding design package and trade-session formats remain compatible.

## Research fit and source attribution — 9 December 2026

- [Naman Mehta's coordinated fit-out demonstration](https://www.linkedin.com/posts/naman-mehta-13698414b_aec-aiinconstruction-interiorfitout-activity-7536415330068377600-v_9o)
  presents a floor-plan workflow with architecture, structural and MEP roles.
  The author describes the screen as a visual representation of parallel work.
  This implementation uses the already existing real service-design run and
  adds architectural/structural constraint evidence and actual review records.
  It makes no reproduced time-saving, certified fit-out or autonomous
  structural-design claim.
- [Chaitanya Bharech's experiment review](https://www.linkedin.com/posts/cbharech_aiinconstruction-blendermcp-constructiontech-activity-7531929917220102144-O8Eh)
  identifies input conflicts, missing-data assumptions, staged approvals and
  expert correction as practical gaps in 2D-to-3D workflows. Those mechanisms
  motivate the explicit unknown values, preflight, revision binding and
  correction ledger here. No third-party source code was imported.
- [SimNet++ paper](https://arxiv.org/abs/2612.13621) separates visual, geometric
  and physical checks for part-based scene programs. Its physical-scene work
  is a companion capability, distinct from this construction requirement
  review. The [official repository](https://github.com/quan-meng/simnetpp)
  advertised code coming soon at review time; the project advertised dataset
  release coming soon. No SimNet++ code, scene data or reported results are
  attributed to this implementation.

## Qualification

```sh
node --test tests/world/trade-design.test.mjs tests/world/trade-plan-review.test.mjs
WORLD_BROWSERS=chromium,webkit python tests/world/trade_plan_review_browser_smoke.py
```

The new Node scenarios exercise inconsistent dimensions and levels, incomplete
requirements, actual reserved-volume rerouting, immutable source geometry,
stale review inputs, correction history, imported-record tampering, stage
sequence, blocked approvals and v1/v2 saved-state compatibility. The browser
suite operates the real integrated UI at 1360 and 390 pixels, performs a local
worker run, saves and reopens the resulting package, and verifies that later
edits invalidate approvals. It supplies authored geometry and makes no live
model call or real-building accuracy claim.

Local Node execution passed at development time. Local browser startup was
blocked by the unavailable Chromium binary; the browser suite must complete
on the release CI runner before browser qualification is claimed.
