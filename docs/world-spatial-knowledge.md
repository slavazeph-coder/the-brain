# BrainSNN Spatial Intelligence — Ask the Space

## What this release adds

Open `/world/?open=ask-the-space` or `/world/spatial-knowledge.html`. This
local-first workbench queries an explicit source snapshot. It shares the
existing World Builder map through One Space, reads the existing Toronto
municipal reference, and accepts a bounded CityGML building metadata import.
The same JavaScript graph and query implementation runs in Node and the
browser. It never sends data to a model or a remote service.

The implementation is inspired by [pykci](https://github.com/hcu-cml/pykci),
MIT-licensed upstream commit `8e913a2ee556c2fd1ebe4bc44020827f3337df62`
(Nguyen, Arzoumanidis and Dehbi, [paper](https://arxiv.org/abs/2607.01605)).
No upstream source or datasets were copied, installed or executed in this
release. pykci's full CityGML/Neo4j pipeline is a future adapter, not a claimed
BrainSNN capability. This first layer deliberately avoids free-form generated
Cypher and does not require a database or LLM to reproduce an answer.

## Source model and limitations

- Toronto: actual repository GeoJSON and municipal provenance JSON, exact
  SHA-256 of both. 168 municipal massing forms, not 168 unique buildings.
  The reference records contain 115 LiDAR-derived heights (2015 vintage) and
  53 site-plan-derived heights (observation dates unspecified). 2025 is the
  release, not a common survey date. Retain Open Government Licence – Toronto
  attribution and source URL. Footprint envelope intersection is only a
  coarse screen, not polygon intersection, legal survey or geodetic distance.
- World: exact JSON snapshot of the selected active map; room, objects and
  containment relationships. Generated maps never receive reviewed flags.
  Unknown/no-go envelopes are retained. Local X/Z metres are not automatically
  aligned with geographic longitude/latitude. An embedded tool refuses to
  substitute a stale tab map while its live Workspace is unavailable.
- CityGML: browser XML parser, CityModel 2.0/3.0, Building and BuildingPart
  IDs, explicit metre measuredHeight, direct yearOfConstruction, function
  and roofType source codes, nesting relationships. No external entity
  declarations, XLink dereference, geometry import, CRS conversion, codelist
  decoding or lossless round-trip. Unsupported/ambiguous fields are unknown.
  This is a metadata subset, not a full standards-conformance claim. Imported
  XML and its licence remain the operator's responsibility.

Every node ID is scoped to exact source bytes (and municipal metadata bytes).
This is identity within a snapshot, not persistent cross-capture recognition.
Facts carry status, basis, locator, unit and optional codeSpace. Missing or
unsupported values are null/unknown, not false, zero or a negative result.
The graph has source containment and local room/building containment edges.
It does not infer that a room belongs to a particular city building. That
requires a separately reviewed registration/identity link.

Limits: 8 sources, 16 MiB combined source bytes, 10,000 records, 500,000
municipal vertices, 100 returned rows per group. The browser currently keeps
one snapshot per source format. Counts cover the whole selected scope even
when result rows are truncated. Graph JSON is exportable; no server database
or persistent tenant storage is provided.

## Typed Grace contract

`querySchema()` exposes the bounded operation/field catalog. A trusted caller
builds the graph from source bytes and submits:

    {
      "schema": "brainsnn.spatial-query.v1",
      "scope": "<exact source ID from graph.sources>",
      "operation": "filter",
      "kind": "massing-form",
      "field": "heightM",
      "comparison": "gt",
      "value": 20,
      "limit": 100
    }

Operations: inventory, filter, coverage, describe, related, bbox. All fields,
types, scopes, comparisons and limits are checked. No arbitrary SQL, Cypher,
JavaScript, network access, commands or mutation. Natural-language support is
a small deterministic grammar, not an LLM. It rejects unsupported questions,
including claims about structural roof suitability or robot access. A future
authenticated Grace service can propose this JSON, but must use server-owned
tenant authorization and source scopes, rate/time limits, reviewed
cross-source registration, and execution receipts before answering clients.
The current workbench is not a live Grace integration.

`answer(graph, query)` returns the full bounded result, graph/query/result
SHA-256 digests, source metadata and reviewRequired. `verifyAnswer(inputs,
receipt)` rebuilds from exact source bytes and replays the query. Hashes
establish consistency, not authenticity, authorship, field validation,
physical safety or sign-off. Keep source bytes and independently trusted
receipt digests if provenance matters. A downloaded graph is not accepted
as proof of its source.

## Local operator CLI (Node 22)

    node scripts/world-knowledge/query.mjs --schema
    node scripts/world-knowledge/query.mjs --toronto --graph > graph.json
    node scripts/world-knowledge/query.mjs --toronto --question 'How many forms are taller than 20 m?' > answer.json
    node scripts/world-knowledge/query.mjs --toronto --verify answer.json
    node scripts/world-knowledge/query.mjs --world world.json --kind map-object --question 'List unknown regions'

For multiple sources, use --toronto --world world.json --query query.json
with the exact scope. CityGML metadata import is browser-only in this release.

## Qualification and next gates

The real Toronto source contracts independently check 168 forms, 115/53
height methods, five forms taller than 20 m, height range 2.9758–41.4 m,
and all 168 accessible-entrance and roof-type values unknown. Tests also
check real sampleWorld containment, no-go/unknown, generated flags, duplicate
IDs, coordinate/CRS errors, query injection refusal and tampered/stale
receipts. The dedicated workflow retains actual graph and answer artifacts,
and exercises Chromium and WebKit at desktop/phone widths using the real
Toronto data and authored CityGML 2/3 metadata fixtures. Inspect the exact
head's CI results before claiming qualification.

Next: pinned upstream pykci ingestion and Neo4j persistence with native
round-trip tests, source-specific CRS/geometry adapters, explicit reviewed
room/building registration, OSM enrichment with separate provenance and
licence, Cesium/3D Tiles, AuthentiCity benchmark, authenticated Grace and
engineering handoffs. City-scale performance, real CityGML datasets, live
model accuracy, GPU and physical validation are not claimed.

XIO AI Solutions' company-confirmed NVIDIA Inception membership is not
NVIDIA certification, endorsement or third-party software/data rights.
