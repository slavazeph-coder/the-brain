# Site geometry and Gaussian material review — December 3, 2026

## Owner request and source boundary

Continue the existing BrainSNN work for `https://lnkd.in/p/gs-KVdcW` and `https://lnkd.in/p/gi5muecb` (“build all next”). The owner's standing finish/merge/release authorization continues. Prefer the existing RTX 4090 if accessible; ignore GB10. This editing environment has no accessible CUDA device. Do not turn public hardware benchmarks or CPU/browser tests into a 4090 qualification claim.

The first post is Daniel Smith's December 2 cuGeo/GeoUI and LiDAR/footprint visibility demonstration. NVIDIA's official repository is https://github.com/NVIDIA/cugeo, reviewed at `d0a34a048af674127f75e24915722771f4b40e98`. cuGeo v0.1 is a source-only developer preview. Its planar geometry APIs do not establish a released 3D LiDAR raytracer. The post's embedded links lead to the repository/announcement, not source for either demonstration.

The second is Matthias Niessner's Reason2Relight post, activity `7533905136637657088`; primary project https://jonathsch.github.io/reason2relight/ and paper https://arxiv.org/abs/2612.02417. The project still advertises code as coming soon. No released official checkpoint or material sidecar format was available. BrainSNN's material interface is our explicit local schema, not an upstream implementation. Baked Gaussian DC colour must never silently become recovered albedo; covariance-derived axes must never become verified normals.

## Implemented workspace surfaces

- `/world/?open=site-geometry`: map or local GeoJSON/JSON intake, explicit local-metre declaration/WGS84 projection, selection, buffers, polygon clipping and union, sampled visibility with known/unknown heights, source-bound ZIP.
- `/world/?open=gaussian-materials`: existing Gaussian viewer with a material review panel, authored 598-row room, explicit normal/albedo/roughness/metallicity provenance, per-part diagnostics, selected proposal fusion, conflict withholding, Lambert/GGX direct light and original restoration.
- Both belong to the existing workspace/tool catalog. Core tools and existing feature routes stay intact. Offline shell version is v79.

## Spatial contracts

`spatial-review-data.mjs` runs in a cancellable module worker. Its geometry kernel is a reproducible, locally bundled JSTS 2.12.1 EDL-1.0 distribution; `npm run build`/`predev` rebuild it from the lockfile. Preserve the accompanying license. CPU execution is explicitly recorded; no cuGeo/CUDA execution is claimed.

Original source bytes and stable feature IDs are retained. Geographic input cannot run metre operations before projection. Projection uses WGS84 ECEF positions at zero altitude into a chosen east/north tangent plane, bounded to 5 km from its origin; supplied Z is not a vertical-datum transformation. Explicit origins support small sites crossing the dateline. Local scale, survey accuracy and vertical datum remain supplied/unverified.

Polygon holes, MultiPolygons, boundary contact and dissolved area are handled by the topology kernel. Result areas sum features and therefore count overlaps unless the operation is union. Visibility is sampled against selected footprint prisms using both `baseM` and `heightM`; unknown heights precede farther known blockers. Range/distance/length are horizontal XY values. Terrain, missing buildings and sparse LiDAR gaps remain unobserved. These outputs do not qualify free space, routes or physical clearance.

Bounds: 16 MiB source, 256 features, 20,000 input coordinates, 100,000 output coordinates, 256 rays, 128 visibility footprints and a 90-second worker deadline. Source changes, cancel, navigation during work and map edits invalidate pending/exportable results. Workspace handoff preserves concave floor boundaries and the full original map hash; unknown/restricted objects retain unknown height. `source.json`, `layer.json`, `result.json`, `review.json` and `README.txt` form the saved ZIP, with byte/hash binding.

## Material contracts

`gaussian-material-data.mjs` validates the full source and material document, including undisplayed rows, before mapping to at most 100,000 rendered rows. Source bound: 200,000 rows and 64 MiB; material file bound: 64 MiB. Exact source bytes, count, retained row IDs and retained geometry must agree. Estimated proposals require explicit selection, and repeated views cannot inflate confidence. Compatible observations fuse; conflicting rows retain baseline or stay unknown. Saved reviews are recomputed on import and cannot upgrade estimated provenance.

Renderer material attributes follow the same depth-sort permutation as Gaussian geometry. Supplied normals, linear albedo, perceptual roughness and metallicity drive a one-sided Lambert/GGX BRDF with Schlick Fresnel and separable Smith visibility. Numerical roughness floor is 0.045; ambient fill is an explicit simple display setting. No inferred normals, albedo recovery, AI model, shadows, path tracing or indirect-light solver runs here.

Original colour and material diagnostics are separate. Source/axis/object/staged-variant changes clear material state. The prior preview lamp and material lighting are mutually exclusive. Source-bound camera capture is blocked while modified appearance or its last rendered frame remains present; returning to original appearance renders restoration before capture is released. Parsing, proposal review and source ZIP creation use a cancellable worker. ZIP output retains original source and sidecar plus reviewed materials, settings and evidence.

## Verification and operating notes

- Local TypeScript check and production build pass.
- Focused geometry tests cover holes, overlapping area, malformed/large input, projection/dateline, vertical ray interpolation, source hashes and map provenance.
- Material tests independently derive GGX values, validate full/hidden rows, source mismatch, review tampering and conflicts. Renderer tests validate packed attribute rows and bounded display settings.
- `spatial-material-contracts` is an early required workflow job inherited by the full main release. It checks reproducible kernel bytes and runs actual Chromium/WebKit desktop/phone flows with source ZIP/hash verification, WebGL pixels/sort/restoration, cancellation and capture restrictions.
- The complete existing World Builder, project platform and production build gates remain in place. Live deploy verification also compares the new public asset bytes against the deployed commit.
- The first hosted spatial smoke exposed a native number-input step mismatch: a 0.1 m minimum and 0.5 m step reject both the default and example range on rerun. The range now accepts valid decimal metres within the existing bounds. The keyboard smoke checks the newly inserted spatial tab before continuing through existing tabs.
- Recheck workspace-map identity after each async worker reply before enabling a review or emitting a ZIP. The browser smoke exercises both a map changed before export and one changed while the old bundle is in flight.
- Local Playwright binary installation was blocked by a 403; actual browser evidence comes from hosted CI, not a substituted static or mocked test.
- `~/.ai-memory/memory-sync.sh` is absent in this environment. This note/index are synchronized in the same reviewed Git commit as the implementation.

Details: [spatial review](../docs/world-spatial-review.md), [Gaussian materials](../docs/world-gaussian-materials.md). Keep actual hardware/model qualification separate from these local geometry and material-review capabilities.
