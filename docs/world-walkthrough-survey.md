# Walkthrough mapping and survey review

Open **Measure a walkthrough** from the World Builder tools or use `/world/?open=survey-review`. Try the authored room to explore the workflow. Use a registered point cloud or your own scale-referenced capture to assess a site.

## From capture to points

1. Select the overlapping walkthrough or calibrated capture in World Builder and approve processing on your connected worker. Source uploads transfer two files at a time, retain input order, and report total acknowledged bytes. On a lost chunk response the client checks the worker's saved offset before sending bytes again. Keep the same files selected to resume in this session.
2. Open the capture report after sparse reconstruction. On repeated parts of the walk, the worker compares features across two camera pairs and reports consistent, conflicting, or insufficient evidence. Conflicting windows list the source frames for inspection. Endpoint separation alone cannot establish drift. The [reconstruction checks](world-reconstruction-validation.md#walkthrough-revisit-checks) describe the thresholds and limits.
3. For a private worker with the registered visual mesh adapter and a configured depth model, process the scale-referenced camera reconstruction into a visual mesh. The adapter publishes `observed-points.ply` with its frame and pixel references. The SHA-256 and scale/depth basis are in `mesh-quality.json`. Open the point cloud in Survey review from the completed result. Phone-model depth remains an estimate constrained by the registered photos.
4. Alternatively open a local XYZ/RGB PLY or a BrainSNN metric cloud JSON. For PLY, specify axis and units. Files encoded in large global coordinates may need rebasing to maintain precision. Source and ordered-point hashes, original vertex indices, and unit conversion accompany the review.

Capture’s **Process capture** options include **Open completed worker results automatically in this tab**. Clear it to keep working on the capture while processing finishes. Completed artifacts remain in **Your files and results**. The setting is on by default and lasts for the browser tab’s session.

## Measuring and drafting

- Tap cloud points or enter their retained row numbers. Save a two-point distance or a planar polygon. The polygon check rejects crossings and excessive departures from its plane. The review retains the source point coordinates for each measurement.
- Use the optional local denoising preview to examine isolated returns. Adjust radius and neighbour count, compare with the raw cloud, and download the removal record. Measurement, sections and CAD output always use the original retained rows.
- For a section, select its axis, coordinate, thickness and pixel size. Empty pixels are transparent. The DXF separates cut coverage, adjacent surface samples, picked measurements and candidate wall runs. Wall candidates use vertically distributed observations and split at gaps. Review them before tracing construction drawings.
- For floor support, enter floor elevation, band and cell size. The map distinguishes unseen cells, returns only outside the band, limited support, and distributed returns consistent with a floor. It describes sampling evidence at that elevation. Occupancy, traversability and survey accuracy need their own checks.
- Export the section PNG and accompanying world file together. Vertical sections use local section axes. Horizontal plans can also be placed in a named site grid by assigning easting and northing in metres to two retained marks. The fit preserves scale. A span mismatch beyond the stated endpoint tolerance blocks that export. Keep the PNG and matching PGW together, assign the supplied grid in CAD/GIS, and use another known mark to independently check the placement. The placement JSON records both controls, residuals, source identity and pixel transform.

## What the benchmarks establish

For planes, circular edges, bores and tolerance review, use the new
[dimensional inspection workflow](world-dimensional-inspection.md). Its native
job fits selected regions from the original source and binds each decision to a
frozen reference and supplied uncertainty. The authored inspection example is
available in this same Survey review tool. It does not establish field accuracy.

The pinned Redwood test uses four RGB-D frames for reconstruction and withholds the fifth. On the 14,438 rays hit by both meshes, adaptive fusion reduced P95 absolute depth error from 42.19 mm to 21.13 mm. Overall coverage grew from 14,954 to 15,709 hits across 16,786 valid reference pixels. At sharp depth changes, hits decreased from 1,506 to 1,392 of 1,956. The [fusion benchmark and reproduction command](../scripts/world-mesh-fusion/README.md#surface-detail-for-a-registered-walkthrough) include edge errors, sampling and scale provenance.

The same 18,570-point Redwood PLY was opened in Chromium with WebGL2. The distance between retained rows 932 and 12,401 was 1.190675807 m, matching an independent read of the PLY bytes. A horizontal cut at Y = 0.56769 m, 0.12 m thick, contained 1,549 points. Its DXF reopened in ezdxf and its 76 × 130 PNG aligned with the exported world file.

An ordinary monocular phone capture still needs a reference dimension, independently measured check dimensions and sufficient texture and view overlap. A metric coordinate label, fitted grid transform, visually plausible wall or small image reprojection residual cannot on its own establish room accuracy. Use the existing measured-capture qualification flow for that decision.

Product reference: [NavLive 3.0 release](https://navlive.ai/news/introducing-navlive-3-0/).
