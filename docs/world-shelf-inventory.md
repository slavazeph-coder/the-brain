# Review shelf inventory from a store walk

Open **Find a product on a shelf** from the World Builder Robotics area, or use `/world/?open=shelf-inventory`. The authored example opens with OAT-01 located on the dry goods shelf and TEA-02 awaiting review.

1. Start a plan with a name and its floor dimensions, open a World Builder map JSON, or use the current workspace map. Place shelf pins by entering X/Z in metres or tapping the plan. Map positions are operator annotations. Image positions alone cannot locate a shelf on the floor.
2. Open a browser-decodable photo or video. For an Insta360 recording, export a stitched image or video first. Pause at the product. For a stitched equirectangular frame, enable the panorama inspection and mark the product to see a perspective view with camera-relative yaw and pitch. Each mark remains tied to the original frame. Mark the label on the original frame and enter its SKU, or scan for a UPC/EAN suggestion. A mark on a high-resolution frame lets the reader examine that area before trying the downsized frame. Verify any suggested code against the printed label.
3. Save the sighting and open its frame to review it. Each record includes the source SHA-256, normalized original pixel location, video time, shelf ID, observer confidence and review decision. Multiple accepted displays stay visible in the lookup. Choose an explicit destination when the product is on several shelves.
4. To test a visit, use a map with reviewed geometry and scale. Select an aisle point within two metres of the chosen shelf. The existing planner routes a 35 cm cart with a 10 cm margin from the map's robot start. It blocks obstacles, no-go areas and unknown floor. The two-metre setting bounds the inspection area. Physical reach, line of sight and picking success require a separate test.
5. Export the inventory JSON. Keep the original media with it. On reimport, use the original files to open the recorded frames. A file with the same name and a different digest fails the source check.

The walkthrough media, shelf marks and map stay in the browser. Uploaded inventory records retain their stated review decisions. SHA-256 identifies the source bytes. The operator supplies the product placement and review.

## Reproduce the checks

Run `node --test tests/world/shelf-*.test.mjs` and `python tests/world/shelf_inventory_browser_smoke.py` from the repository root. The browser checks use a drawn label and a real video file. To test photographed EAN-13 labels, use a local checkout of the public ZXing test resources and run the browser benchmark. It prints the decoder fingerprint, corpus fingerprint, expected reads, misses, unexpected candidates and individual mismatches.

```sh
python scripts/world-shelf/benchmark.py --fallback \
  /path/to/zxing/core/src/test/resources/blackbox/ean13-1 \
  /path/to/zxing/core/src/test/resources/blackbox/ean13-2
```

Using Chromium with the native reader disabled, the local decoder found the supplied reference code in 33 of 34 photos in `ean13-1` and 26 of 28 in `ean13-2`. Of those 59 reads, 55 returned only the reference code and four also returned another visible barcode. Three reference labels were missed. These are per-photo results on two labeled collections. A store walk can include small, occluded or unreadable labels. [Pinned ZXing test inputs](https://github.com/zxing/zxing/tree/c89b958f4c6efb92bfa033fd4ee8126a5621e5e8/core/src/test/resources/blackbox)

The synthetic training-floor check places OAT-01 at rack B (8.4, 2.45 m) and visits the aisle point (8.4, 1.25 m) from (1, 1 m). The planned route is 8.06 m. A floor-spanning no-go strip across that aisle makes the same destination unreachable.
