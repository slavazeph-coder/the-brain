# BrainSNN spatial knowledge and semantic perception

## Scope

This independent implementation builds a bounded read-only graph in the browser
from existing World maps, Toronto's bundled 2025 reference massing GeoJSON,
or a narrow CityGML 2.0 building semantic subset. It retains exact UTF-8 source
text, source and graph SHA-256, source-scoped identities, attributes with
explicit provenance, and parent containment. A graph/query receipt can be
replayed from its exact original source, not merely trusted by its own hash.

Open /world/?open=spatial-knowledge. Choose Toronto (the existing 168 polygon
features, NOT a count of distinct verified buildings), or take an explicit
snapshot of the current local space. Import local CityGML with inline
Building/BuildingPart/RoofSurface/WallSurface/GroundSurface/Door/Window
elements having gml:id. Code values stay codes; only explicit metric
measuredHeight is normalized. No XLinks, external entities, other thematic
modules, geometry transformations, or full CityGML round-trip are supported.

The supported query JSON has schema brainsnn.spatial-query.v1, operation
list/count/get/near, optional node type, typed filters, source ID, near centre
and bounded limit. Unknown values are explicit in the coverage counts.
For compound filters a known false predicate excludes a row; otherwise any
unresolved predicate is unknown. Near queries are centre-distance estimates,
not boundary distances, robot clearance or routes; geographic and local
frames are never fused. Full match IDs and counts survive result pagination.
No arbitrary Cypher or generated code is executed. A model may propose this
JSON contract after seeing the exported schema, but Grace is not connected yet.

## pykci integration boundary

Source project: https://github.com/hcu-cml/pykci (MIT code; separate dataset
and plugin licenses); paper https://arxiv.org/abs/2607.01605.
Use its full CityGML 2.0 thematic graph, Neo4j Spatial and 3D Tiles tooling
in an operator-owned, pinned environment rather than duplicating its
geometry engine. The first BrainSNN adapter is independent and does not
install or run pykci. No Neo4j server is provisioned, no Cesium runtime
is bundled, and no citywide performance is claimed.

Next production integration:
1. Version-pin pykci and its licensed dependencies and qualify official
   CityGML inputs and round-trip census without assuming current as-built.
2. Store graph versions with tenant isolation, source hashes, source time,
   per-fact provenance, and retained geometry/coordinate reference system.
3. Use a separate read-only Neo4j account and parameterized fixed query
   templates derived from BrainSNN's typed intent. Never run arbitrary
   LLM-generated Cypher; enforce query timeout, result budget and scope.
4. Preserve OSM/ML/reconstruction attributes separately from source facts
   and keep match ambiguity and missing coverage visible.
5. Add 3D Tiles/Cesium rendering with explicit source feature mapping;
   do not align a local phone map with a city graph without surveyed or
   independently qualified registration.
6. Qualify city-scale accuracy and throughput on an authorized dataset,
   using AuthentiCity (https://github.com/hcu-cml/authenticity) as an
   external benchmark candidate, with unanswered and unknown cases counted.

## Dual-speed perception boundary

The second inspiration is Autoware Foundation Vision Pilot
(https://autowarefoundation.github.io/vision_pilot/) alongside a small VLM
on Renesas R-Car. For BrainSNN, retain the geometric perception/planner
path and add slower semantic suggestions as review evidence, not control.
A bounded frame context identifies the graph hash, frame hash, capture time
and source IDs visible to the declared perception provider. Model advice
must reference the identical graph/frame and visible IDs or explicitly use
a null ID (unidentified). The live review window is 30 seconds. Invalid,
stale or mismatched input is rejected. Advice cannot contain metric
coordinates, velocity, planner commands or geometry updates. Receipts
explicitly distinguish declared frame/model context from authenticated
execution: neither is verified by this contract.

SmolVLM2-500M-Video-Instruct
(https://huggingface.co/HuggingFaceTB/SmolVLM2-500M-Video-Instruct) is an
Apache-2.0 candidate for isolated, consented offline image/video annotation.
Its model card excludes high-stakes/critical automated decision-making.
Do not use it to authorize or alter live robot/vehicle motion, or for
unauthorized surveillance. Actual inference, weights, GPU/edge timing
and Vision Pilot/CARLA integration are NOT implemented in this branch.
Use authored, non-personal fixtures for qualification, measure latency,
false positives, unknown/abstention rate and hallucinated-ID rejection.
Only reviewed evidence may enter the knowledge graph later; never promote
model suggestions to measurements.

## Verification

Node tests exercise the actual Toronto dataset and query coverage, graph
identity, refusal paths and the semantic contract. Chromium and WebKit tests
exercise the exact browser source, query and download flows, a real local
CityGML XML parser, the tab's map, stale suggestions and phone-sized layout.
No model inference is mocked as real execution. The dedicated workflow and
normal World Builder gates must pass at the exact release head.

Toronto reference attribution: Open Government Licence – Toronto.
See the existing Street Studio source-provenance JSON for vintage and
limitations. No current as-built verification, physical validation,
hardware action, deployment, or NVIDIA certification is claimed.
XIO AI Solutions is a member of NVIDIA Inception (company-confirmed);
membership grants no product endorsement or third-party asset rights.
# Retained source comparison (December 9 integration)

The existing spatial intelligence page now also contains **Compare retained
source scopes**. This folds the independent Ask the Space work into the same
page while preserving the existing single-source queries and frame-bound
semantic advisory review. `/world/?open=spatial-knowledge` and the earlier
`/world/?open=ask-the-space` link open this same workbench.

Open the comparison panel to retain the bundled Toronto municipal reference,
a snapshot of the current space, and CityGML 2.0 or 3.0 building metadata.
Select one source scope before asking a supported question or running typed
query JSON. The graph has explicit containment edges, source and provenance
hashes, field locators, units, code spaces and unknown values. It never assumes
that a room map is aligned to a city building. The panel retains one snapshot
per supported format; the programmatic graph accepts up to eight distinct
source snapshots within its combined 16 MiB budget.

The panel provides inventory, filters, attribute coverage, record details,
containment relationships, geographic envelope filtering, source envelope
views and answer receipt download/replay. Missing roof/accessibility data is
unknown. CityGML import in this panel covers building metadata and containment,
not native geometry, CRS conversion, XLink resolution or a lossless round trip.

The original `spatial-knowledge.mjs` API and its schema remain unchanged.
The additional `spatial-knowledge-multisource.mjs` API exports `buildGraph`,
`executeQuery`, `answer`, `verifyAnswer`, `compileQuestion` and `querySchema`.
The separate module prevents an incompatible overload of the released
single-source `buildGraph(kind, text)` contract. Input buffers and incoming
receipts are copied before asynchronous hashing/replay.

The operator CLI uses the additional API:

```sh
node scripts/world-knowledge/query.mjs --toronto --question 'How many forms are taller than 20 m?'
node scripts/world-knowledge/query.mjs --world world.json --kind map-object --question 'List unknown regions'
node scripts/world-knowledge/query.mjs --toronto --world world.json --query query.json
node scripts/world-knowledge/query.mjs --toronto --verify answer.json
```

The first command returns five matching forms from the retained 168-feature
municipal reference. These are source records, not a current as-built census.
Receipt verification rebuilds the result from the exact loaded source bytes
and metadata; a hash does not establish source authenticity or field accuracy.

The integrated browser workflow exercises both the original queries/advisory
review and the added Toronto, room, CityGML 2/3, envelope, evidence and tamper
replay paths in Chromium and WebKit at desktop and phone widths. Local
December 9 qualification passed 36 related Node tests and the actual CLI
answer/replay. Local browser binaries were unavailable, so inspect fresh CI
before reporting browser qualification for this integration.
