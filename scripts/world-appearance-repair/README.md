# Source-view appearance repair operators

These operators use the same deterministic RGB-D reprojection engine as the
**Repair a view from captured evidence** section in `/world/splat.html`.
They do not run the unreleased GeoFix learned model. Source geometry is retained
byte-for-byte; the output is an appearance preview and its evidence maps.

## Prepare an existing registered mesh capture

Use the existing `brainsnn.mesh-camera-views.v1` ledger from registered RGB-D
fusion. References need RGB, optical-axis depth and camera-to-world poses. The
target needs its camera and a supplied degraded render at that camera's exact
raster size. A target photograph can be retained separately for evaluation.

```sh
python -m pip install numpy==2.3.5 Pillow==12.0.0 trimesh==4.12.2
python scripts/world-appearance-repair/prepare.py \
  --mesh capture/fused.glb --views capture/camera-views.json \
  --target-id target-frame --render target-render.png \
  --reference-ids left-frame right-frame --edge 256 \
  --holdout --out prepared-view
node scripts/world-appearance-repair/run.mjs \
  --source prepared-view/source.glb --input prepared-view/input.json \
  --out repaired-view
python scripts/world-appearance-repair/qualify.py \
  --source prepared-view/source.glb --input prepared-view/input.json \
  --holdout prepared-view/holdout.json --out heldout-result.json
```

Each output directory/file must be new. `prepare.py` validates the source GLB
and camera ledger, verifies original RGB/depth hashes, adjusts intrinsics using
pixel-boundary resizing and preserves missing depth. It never interpolates an
unknown depth into a measurement. `preparation.json` binds the original camera,
image and depth records to the prepared input. The source's pose and scale
provenance remain declarations, not independently established calibration.

At most eight reference views, 1,048,576 total reference pixels and 262,144
target pixels are supported. The default longest edge is 256; lower it for a
large reference set. This is a bounded review preview, not a full-resolution
photorealistic production renderer. The bridge supports four-megapixel original
RGB/depth rasters; the existing native texture pipeline retains its own limits.

## Inspect the result

`run.mjs` writes original, reprojected and repaired PNGs; coverage, accepted,
conflict and support maps; the corresponding raw byte rasters; a recomputable review JSON;
and unchanged source/input files. `run.json` lists their byte identities.
Unknown or conflicting target pixels retain the original render. The PNG
reprojection is a diagnostic: use its coverage map to distinguish unsupported
black pixels from observed black surfaces. Coverage means enough geometric
support; the accepted mask additionally excludes color conflicts and is the
mask used for qualification metrics.

Open the original source in BrainSNN's 3D asset viewer, then import `input.json`
or the generated `review.json` in the appearance-repair section. The browser
repeats the computation locally. The separate 2D previews do not change the
source geometry, material parameters, collision model or source camera tour.

## Frozen held-out evaluation

`--holdout` takes the target photograph out of the source pool. Its image pixels
go into `holdout.json`, never into the repair input. Target/reference IDs,
camera poses and duplicate target rasters are checked. The evaluator binds the
exact input and source, reruns the shared engine, and reports MSE, MAE and PSNR
for all pixels, accepted evidence, conflicting evidence and unsupported areas
separately. It also verifies that every unaccepted pixel stayed unchanged.

PSNR is measured on sRGB8 channels with peak 255. Exact matches use
`exactMatch: true` and `psnrDb: null`, avoiding nonfinite JSON. The report never
promotes an authored fixture or a declared real photograph into independently
authenticated field evidence. A result on one view is not a dataset benchmark;
no LPIPS, perceptual superiority, trained-model performance or physical accuracy
is claimed by this evaluator.
