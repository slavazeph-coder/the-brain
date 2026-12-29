# Pallet moves with Grace

Open `/pallet-study.html` in BrainSNN or XIO Connect. Record one normal-speed cycle from outside the route, or open a video that plays on the device. Review pickup, completed drop and empty return. Confirm actual one-way distance and loaded pallet mass. Grace starts a local motion scan after the clip opens. Play the video or edit the marks to take over. Auto-label move starts another scan over the selected interval. The 3D warehouse and forklift meshes are illustrative. This is a planning tool, with no authority over a vehicle, controller or purchase.

Grace compares the full set locally. Try “260 moves in 8 hours”, “2 Seegrid”, “Try 350 moves with 3 AGILOX” or “best fleet”. Prices, shift assumptions and working speeds are editable. Confirm nominal ratings using the links in the methodology. One synchronized pause, one shared central zone and one charger are modeled. Work is available at the start, and all trucks begin charged. Each shift is independent. The model does not account for pedestrian traffic, surveyed travel paths, arrivals, turning envelopes or recovery between shifts.

Annual operating savings equal avoided payroll after manual fallback, supervision and the recoverable share of freed hours, less annual equipment running costs. Three-year net deducts setup and purchase once. Payback uses simple months at constant savings. Values are before financing, tax, resale and unentered site costs. Validate every assumption before relying on it. A partial fleet can free staff time, but Grace holds the recommendation when no fleet can meet demand or make a positive three-year net.

**Save study** writes a local `brainsnn.grace.pallet.v1` JSON file (v2 when a reviewed action timeline is attached) with the reviewed timings, numeric assumptions and selected fleet. **Open study** on either site recalculates every result. Treat imports as unverified. The study excludes the video, filename, free text and commands. See [read-only PalletYard benchmark](./realvirtual.md) for a separate optional cross-check.

From the app root with Node 22+, run `node --test scripts/pallet-study/*.test.mjs`. For browser coverage install Playwright, Chromium and ffmpeg. Point PALLET_URL at the running app and optionally PALLET_PEER at the second app. Set CAPTURE_BROWSER=1 and CHROMIUM_PATH for a custom browser. Run both directions with the same modules under public/pallet-study in both repositories.

## Label a move

Use a fixed side view of one dominant moving vehicle and include both stationary handling periods. For clips from three seconds to one hour, Grace samples up to 121 low-resolution frames. It estimates the foreground over time, tracks a moving region and proposes pickup, loaded travel, intermediate waits, drop and empty return from displacement and dwell. These scores describe the signal. They cannot verify an object class, contact, weight or physical safety. A short stop can disappear at low sample rates. Multiple vehicles, camera motion or an ambiguous turnaround may require manual marks.

Check the suggested times against the clip, add or remove waits, and confirm the distance and loaded mass. Use manual marks to discard the proposal. For an alternative model workflow, see [SAM 3.1 and Qwen 4](semantic.md). Only that separate command can send reduced images to a vendor with explicit opt-in. A matching digest establishes which video the imported proposals refer to. It does not authenticate the labeler's claims.

## Learn from field observations

Using a move in the planner does not store a training observation. Approve run requires a second confirmation for a real, normal-speed observation. The IndexedDB history is per browser and origin, with one record per clip fingerprint and a cap of 500. It stores the dates, route distance, mass, reviewed timings, original suggestions and a local content fingerprint. It contains no video, names, payroll, price or site text. Other people using the same browser profile can see or change this data. Use a separate browser profile for each site or customer.

Each approval updates the median manual cycle for exactly matching distance and load. After three observations, Use learned cycle copies that median into a new cost comparison. These snapshots stay fixed. The correction model is separate for each labeling method. For pickup end, drop start and drop end, it learns the median signed error as a fraction of cycle length. It discounts small samples by n/(n+2) and caps the adjustment at 8% of the cycle. It scores each later run using earlier observations only. A boundary adjustment requires two scored comparisons, mean improvement over 0.05 seconds, and preserved ordering. The same video is excluded when it is analyzed again. This is timing calibration, with no update to foundation model weights or physical controllers.

Remove mistaken approvals in Learning history or clear the entire local history. Future estimates rebuild from the remaining records. Export approved timings excludes local identifiers. Files already exported must be handled separately. Open study cannot grant approval. Synthetic simulations and the [Blender generator](blender.md) never feed the learner. Original Blender MP4s carry a marker that blocks use in financial comparisons and approval, but editing or transcoding can remove that marker. The operator remains responsible for identifying real observations.

## Replay paired synthetic shifts

Run 8, 100, 500 or 1,000 shifts per fleet or ask Grace “Run 100 synthetic shifts”. The same seed and same inputs reproduce the same batch. Explore shifts in 3D opens an independent replay. Worst case selects the largest manual shortfall, then the lowest three-year net. Export a complete cycle with Save Blender input. Equally weighted stress cases illustrate sensitivity, not incident probabilities. A time-compressed clip must never supply a payroll baseline.

## Additional checks

Run `python3 -B scripts/pallet-study/test_semantic.py -v` for the offline gateway contract. Set BLENDER_DATASET=1 for the actual Blender render, and run the motion and approval browser tests with MOTION_WEBKIT=1 for a WebKit pass. The suite uses generated fixtures in isolated browser contexts. Before making field claims, compare suggestions with independently marked real videos, including occlusions, loading failures and queues.
