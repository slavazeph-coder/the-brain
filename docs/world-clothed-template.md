# Clothed templates in the BrainSNN Workspace

Open **Labs → Review a clothed template**, or `/world/?open=clothed-template`.
The tool compares an explicitly indexed body template with a matching field of
canonical clothing offsets. It preserves point identities while changing the
clothing amount or trying a supplied skeletal pose, and exports the original
files, static reviewed meshes and a source-bound geometry report.

Everything runs on the user's device. Selecting files does not upload them or
start a model. A terminable worker handles bounded JSON parsing, hashing,
skinning, mesh statistics and export; the existing Workspace mesh viewer handles
the display. Changing inputs or clearing the review cancels pending work and
invalidates its export. The same tool is available on desktop and phone layouts.

## What we use from Proteus

The supplied [LinkedIn reference](https://www.linkedin.com/posts/anton-zubekhin-791550212_computervision-3dvision-digitalhumans-activity-7533548228227661824-8P1-)
announces **Proteus: A Scalable Data Engine for Template-Aligned Clothed Humans**.
The [paper](https://arxiv.org/abs/2611.40830) and
[project page](https://vcai.mpi-inf.mpg.de/projects/proteus/full/) describe a
shared SMPL-X-D topology with canonical displacements, dense correspondence,
semantic labels and animatable surfaces. The author schedules code and data for
early 2027; no usable upstream package, weights or dataset was available in the
reviewed project links on December 2, 2026.

BrainSNN implements an independent template/displacement contract and review
workflow. No Proteus code, generated dataset, SMPL-X template or model weights
are included. The example is an original block mannequin. The import path is
useful now for authorized assets prepared to this contract; compatibility with
future Proteus exports remains unverified until that format is released.

This representation does not implement text-to-human generation, image or
point-cloud reconstruction, nonrigid registration, anatomical fitting, semantic
inference or cloth physics. A single body surface also cannot represent every
garment topology. The paper specifically excludes skirts, dresses, long open
coats, accessories and shoes from its target representation.

## Review and save

1. Choose **Try the clothed mannequin**, or choose both a template JSON and its
   matching surface JSON under **Open your own template and surface**.
2. Compare the base body and clothing. The clothing amount is 0–200% of the
   supplied offsets; 100% is the original supplied surface.
3. Choose corresponding-point colours, offset magnitude or supplied semantic
   labels. Correspondence colours are fixed to the canonical template, so they
   remain consistent while the shape and pose change.
4. If a rig is present, select a joint and edit its X/Y/Z angles. Offsets are
   applied in canonical space before the same skinning used for the body.
5. Inspect the measurements and face warnings, then choose **Save clothing
   surface and review**. A collapsed triangle blocks export until the shape or
   pose is changed.

The ZIP contains exact `template.json` and `surface.json` source bytes,
`reviewed-surface.obj`, `reviewed-surface.glb`, `review.json` and a README.
It exports the displaced clothing surface in the reviewed pose, including when
the base-body display checkbox is selected. The report records that display
choice separately. Mesh exports are static snapshots; the original JSON keeps
the rig and correspondence data for another review.

The OBJ preserves vertex order, stable vertex identifiers in comments and
optional per-corner UV indices. The GLB preserves indexed vertices and the
chosen review colours with no external resources. Texture images and an
animated skeletal GLB are not emitted. Both exported mesh hashes and lengths
are recorded in `review.json`. Reopen the two original JSON files together to
verify the source pair again.

## Source contract

See the complete authored pair:

- [authored-template.json](../examples/clothed-template/authored-template.json)
- [authored-clothing.json](../examples/clothed-template/authored-clothing.json)

Both files must be UTF-8 JSON objects. Unknown fields are rejected. The parser
does not use file-supplied values to promote a model, accuracy or execution
claim. Source text is displayed using text nodes.

The template uses schema `brainsnn.clothed-template.v1`:

| Field | Meaning |
| --- | --- |
| `template` | `{id, revision, restBasis}`; `restBasis` is `mean` or `shaped` |
| `units` | Exactly `metres`; declared units, not independent calibration |
| `coordinateFrame` | Exactly `right-handed-y-up` |
| `vertices` | Canonical rest positions, one finite XYZ vector per point |
| `vertexIds` | Unique stable identifiers in the exact vertex order |
| `faces` | Indexed triangles in the exact required order and winding |
| `name` | Optional bounded display name |
| `labels` | Optional bounded semantic class name per vertex |
| `uv` | Optional `{coordinates, faces}` with separate per-corner UV indices |
| `rig` | Optional canonical-pivot skeleton and per-vertex weights, described below |

The surface uses schema `brainsnn.clothed-surface.v1`:

| Field | Meaning |
| --- | --- |
| `templateSha256` | SHA-256 of the exact template file bytes |
| `topologySha256` | SHA-256 of the ordered topology representation below |
| `units`, `coordinateFrame`, `restBasis` | Must exactly match the provided template |
| `offsets` | One canonical XYZ displacement per template vertex |
| `name`, `labels` | Optional surface name and per-vertex labels |

The separate topology hash is SHA-256 of UTF-8 `JSON.stringify` of this exact
object, in this property order:

```js
{
  schema: 'brainsnn.clothed-topology.v1',
  vertexIds: template.vertexIds,
  faces: template.faces
}
```

`computeTopologySha256(template)` in `clothed-template-data.mjs` implements this
contract. The original-file hash additionally binds vertex coordinates, units,
rest basis, UVs and rig. Matching vertex counts alone never establish
correspondence. Reordering points, faces or winding requires a new binding.
Reformatting the template JSON also changes its source hash.

`mean` and `shaped` describe the supplied canonical reference. BrainSNN does
not silently convert offsets between these bases or evaluate body shape
parameters. An adapter must provide offsets against the exact included rest
vertices. Posed-space offsets are not accepted as canonical offsets.

## Optional rig

`rig.bones` is an ordered list of `{id, parent, pivot}`. The first bone has a
null parent; every later parent must already appear. Pivots are in the supplied
canonical frame. `rig.weights` contains 1–4 `[boneIndex, weight]` pairs per
vertex, with unique valid bone indices and positive weights summing to one
within 1e-6. The small accepted sum error is normalized for evaluation.

Pose settings map bone IDs to `[x, y, z]` angles in degrees. Local rotation is
`Rz * Ry * Rx` for column vectors. Hierarchical transforms rotate about the
supplied canonical pivots, and linear blend skinning uses the same palette for
the base and displaced meshes. Rotation is bounded to ±180 degrees per axis.

This is an independent canonical-pivot rig, with at most 64 bones. It does not
evaluate the SMPL-X body model, model-specific pose correctives, arbitrary bind
orientations, SOMA retargeting or biomechanical muscle geometry. The existing
SOMA and OpenSim tools retain their own input contracts. Do not truncate an
incompatible rig's influences or relabel it as compatible without an explicit
conversion and comparison.

## Bounds and measurements

| Resource | Limit |
| --- | --- |
| Template file | 32 MiB |
| Surface file | 64 MiB |
| Vertices / triangle faces | 200,000 / 400,000 |
| Coordinate component magnitude | 100 declared metres |
| Original displacement magnitude | 2 declared metres |
| Semantic classes | 256 |
| Export bundle contents | 192 MiB total |
| Worker operation | 90 seconds before termination |

The validator rejects invalid indices, repeated IDs, duplicate triangles,
nonfinite values, unsupported fields, canonical degenerate triangles and
triangles that collapse at browser Float32 precision. Larger assets can still
exceed a particular phone's available memory; limits are ceilings, not a
performance guarantee.

Statistics include maximum and 95th-percentile offset magnitude, median and
95th-percentile absolute log edge-length ratio over unique edges, largest edge
stretch, collapsed edges, canonical face-normal reversals and collapsed faces
after posing. Canonical edge deformation and posed triangle collapse are
separate measurements. Infinite collapsed-edge quantiles are represented by
`null`, with explicit collapse counts.

These are geometry-derived checks. No target scan, calibration, reprojection
data or independent measurements are supplied, so registration error and
physical scale are not measured. The checks do not prove absence of
self-intersection, valid garment fit, anatomical accuracy, safe collision
geometry or stable cloth simulation. Hashes establish file consistency, not
publisher authenticity or rights to use an asset.

## Validation

The data tests independently check byte and topology bindings, pose mathematics,
UV seams, invalid rigs and precision collapse. GLB tests reopen exports through
the actual Three.js loader. The browser test exercises the actual worker and
renderer, a pose, source/mesh ZIP round trip, tampered template rejection,
cancellation and zero file uploads at desktop and phone widths.

```sh
node --test tests/world/clothed-template-*.test.mjs
python tests/world/clothed_template_browser_smoke.py
```

An additional authored grid smoke test loaded 167,281 vertices and 332,928 faces
with a rig within the input limits. This validates bounded CPU data handling;
it is not a Proteus inference run or RTX 4090 qualification.
