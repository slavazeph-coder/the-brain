# Make editable meshes from a local scan

In [Object Studio](https://www.brainsnn.com/world/objects.html), choose **Open a file**. Use a right-handed Y-up PLY point cloud, Gaussian PLY or SPLAT. From **Arrange a room**, **Open Object Studio** can pass the original scan directly to a new tab. To carry over one corrected selection instead, review its boundaries there, download its `.brainobject` file and open that file here.

1. Set **Metres per unit** from a known distance. A 2 m segment spanning 200 scan units needs 0.01. The accepted range is 0.001 to 1,000. The default of 1 is an assumption.
2. Start with the **Grouping gap** at 0.08 m. Lower it if objects merge and raise it if a single surface fragments. Values from 0.005 to 2 m control neighbourhood size. They do not guarantee a particular physical clearance.
3. Choose **Open scene** and inspect each region with **Isolate**. Check dimensions, unwanted connections, holes and overlap warnings. For more control over touching objects, use a reviewed selection or [registered multiview masks](world-object-scene-capture.md).
4. **Keep** moves a copy onto the tab's shelf. Switch rooms, select the intended support, then choose **Place here**. Use **Save scene** to retain edits. Keep the original scan too.

## How proposals work

The browser runs the existing visual parser locally, sampling at most 100,000 centres per scan. The file limits are 64 MiB for binary scans and 16 MiB for ASCII PLY. Triangles stored in a PLY, Gaussian covariance and view-dependent colour are ignored. Samples with opacity below 0.04 are excluded. The portable reader checks the manifest, payload digest, source indices and coordinates. Its remaining selection stays one object even if disconnected.

For a whole scan, a deterministic fit checks for a broad, low, nearly horizontal plane. The plane must have support in at least 24 of 64 footprint tiles and objects above it. When accepted, the scan rotates upright and the plane becomes the simulation ground. Otherwise the lowest retained region establishes the base. The horizontal origin is the centre of the retained bounds. These local coordinates do not preserve survey registration.

The grouping grid uses cells 1.55 times the requested gap, with up to four colour seeds per cell. Neighbours must agree in display RGB both locally and with the starting seed to limit drift through gradual shades. A region needs at least six distinct centres with visible spread in two directions. The largest 160 passing regions by sample count can enter the scene. Names are placeholders. Texture, shadows and occlusion can split a single object or join neighbouring ones.

Each mesh contains the exposed triangles of occupied cells, with shared corners, colour averaging and slight edge smoothing. Grid resolution adapts to sample density and the 18,000-cell scene budget. Thin axes receive at least 5 mm of proxy thickness. The mesh can have gaps, isolated islands and non-manifold edges. Captured lighting remains in its colours. Material and contact parameters are editable estimates. Objects spanning more than 2 m on any axis start fixed. Physics uses bounding boxes. No measurement, collision or physical robot approval follows from an import.

## Reproduce the checks

Run this at the repository root using Node 22.6 or later.

```sh
node --test tests/world/object-decompose.test.mjs tests/world/portable-object.test.mjs
```

At the default scale and gap, the authored reading room produces eight regions. The chair mesh covers 1.13 × 1.63 × 0.96 local metres. The [recorded Depth Anything 3 SOH reconstruction](../brainsnn-r3f-app/public/world/examples/depth-anything3/README.md) produces 13 proposals using 14,731 of 14,736 samples. These counts describe coverage on specific inputs. They provide no ground truth for either instance identity or physical scale.

The browser and local photo workflow call `decomposeScan(file, {metresPerUnit, gap, onReport})`. The optional callback reports source SHA-256, total and retained samples, floor samples, filtered samples, mesh samples, largest region size, candidate and output counts, scale and gap. Each object's source binds the file digest, grouping parameters, lowest contributing sample index and support count. For a portable object that index refers to the package's ordered rows.
