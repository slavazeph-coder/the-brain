# Pick an order in a 3D warehouse

Open **World Builder → Robotics → Pick an order in a 3D warehouse**, `/world/?open=warehouse-picking` or the **Warehouse picking** tab in Industrial planning. The built-in site is an example. Use **Data & export** for a snapshot, or install the optional authenticated Odoo view on a test database.

## Try the example

1. Open WH-1042. Six units at six locations across four zones travel 200 m in listed order and 115 m in the shortest order on this graph. Both totals include travel from Dispatch to Packing. Select **Follow picker** and **Replay** to inspect an aisle. Playback runs at 4.5 m/s for viewing. Scrubbing the timeline never records a pick.
2. Select **Plan** and **Test a closure**. Close **North · A–B**. The shortest route is now 120 m. Reopen the link. Closing the only link from Dispatch leaves no complete route. The interface refuses a partial itinerary.
3. Select **Over capacity** to inspect C-08. It has 29 units for 24 positions. Change the layer to **Pick frequency** or **Reservations**. The forklift states are separate observations. A down vehicle does not automatically close an aisle.
4. Select **Pick route** and **Picker view**. Enter A-03, then BS7002. A wrong location or product leaves progress unchanged. **Try sample scan** is available only in the built-in example. WH-1043 also exercises multiple units per location.
5. Select **Slotting**. For the sample, 75 visits to D-14 at 35 m less per trip yield 2,625 m of modeled travel reduction if the SKU moves to A-01. Each suggestion is a separate estimate. No transfer is created.

The example and implementation are original. The [warehouse demonstration](https://lnkd.in/p/gY-BuBwE) informed the feature set. Its reported distance describes a different site.

## What the distances mean

Coordinates are metres with +X east and +Z south. Aisles are a directed or undirected graph supplied by the site. Dijkstra gives shortest paths between stops. A subset dynamic program solves stop order for up to twelve distinct bin lines with fixed start and end. Unconnected crossings do not become shortcuts. The graph must include all required waypoints and legal turns. Review dimensions, obstructions, traffic policy and permitted directions separately. This tool does not calculate vehicle clearance, enforce traffic separation or authorize a robot mission.

A shelf face is drawn east or west of its labelled access node. The three tiers, package geometry, forklift shapes, walls and floor markings are illustrative. Bin fill uses the declared unit capacity. The route marks access points. Surveyed rack and pallet poses require independent site measurements. The site is independent of an open World map unless the operator has explicitly constructed a matching graph. A photograph or a reviewed SKU sighting does not establish on-hand quantity.

Slotting uses one dispatch-to-bin-to-pack trip per distinct outgoing transfer at that bin over the prior 30 days. Only empty bins in the same compatibility group with enough space qualify. The source must have no reservations or order lines. Positive savings are sorted, then non-overlapping pairs selected greedily. Account for joint picking, labor, congestion, shelf restrictions, stock rotations and relocation costs before acting.

## Data and mobile use

- **Snapshot.** Export the sample to see the complete `brainsnn.warehouse/v1` schema. Each bin contains a unique location code, a node, a zone, a side, a storage group, integer capacity, on-hand and reserved quantities, a current product with a barcode and a 30-day movement count. Quantities are in a consistent unit for each compatible storage group. Mixed SKU faces are unsupported. Use assigned orders with explicit bin, SKU and quantity. Bin and product codes are exact strings, including leading zeros. The viewer checks stock at the selected bins. Reservations for imported snapshots remain the provider's responsibility.
- **Screen and scanner.** Use a keyboard scanner with Enter, manual input, or an image containing one readable barcode. Image capture uses local detection where available, then the World shelf reader for retail EAN/UPC. Check a photo suggestion before submitting it. Support for other symbologies depends on the browser. The input expects the precise code used by the inventory system.
- **Transfer between devices.** **Save picker route** includes the entire snapshot, local test closures, route and scan history. Protect it like an inventory export. Open it on the receiving device to recompute and check the route and replay the codes. The SHA-256 check detects inconsistent edits. It does not authenticate the source. The maximum file size is 2 MiB. Separate copies do not synchronize.
- **Connected picker.** **Copy picker link** is available in the authenticated viewer without test closures. The recipient signs in to the same Odoo instance. The fragment carries order and route digests. The client recomputes the selected route using the recipient's visible inventory, refuses mismatches and starts a fresh local review. A scan does not reserve stock, fulfill an order or confirm that a robot stopped. Complete the real transfer in Odoo using the site's normal controls.

## Build the portable demo and Odoo add-on

From the repository root, install the locked app dependencies and run the package build.

```sh
cd brainsnn-r3f-app
npm ci
node scripts/package-warehouse.mjs
```

The default output is `brainsnn-r3f-app/build/warehouse/`. The package command builds the local 3D renderer and includes the same browser code in the standalone HTML and the Odoo viewer. It copies the optional module source and produces a layout template. The normal site build loads the renderer only when the warehouse mode opens. The plan and scanner work without WebGL.

### Odoo 20 test installation

Use an Odoo installation with support for custom Python add-ons. The optional module uses the existing signed-in Inventory session. No external API key, outbound inventory upload or writeback is required. The Odoo viewer is separate from the native Barcode client.

1. Copy the generated **brainsnn_warehouse** folder, including **viewer.html**, into a configured Odoo add-ons directory. Keep both the site mapping and telemetry outside web-accessible directories.
2. Copy **layout.example.json** to a private file. Set `database`, integer `company_id` and `warehouse_id`, a site name and a unique layout revision. Replace example nodes, edges, bins, capacity, sides, groups, start and finish with the reviewed site. Map every bin's `locationId` to a distinct internal Odoo location with a barcode. Use a fresh revision on any layout change. The nullable example IDs intentionally prevent connecting example locations.
3. Set the server environment variable `BRAINSNN_WAREHOUSE_LAYOUT` to the absolute file path. The module serves one configured database, company and warehouse per worker environment. For optional equipment status set `BRAINSNN_WAREHOUSE_EQUIPMENT` to the absolute path of a locally refreshed JSON file. Publish it by atomic replacement. Use the following shape, substituting a current UTC timestamp and the same mapping revision.

```json
{"warehouse_id":4,"revision":"site-7","as_of":"2026-12-15T12:00:00Z","equipment":[{"id":"FL-01","node":"Intake","status":"idle"}]}
```

4. Restart the test workers, update the Apps list and install **BrainSNN Warehouse Review**. Open **Inventory → BrainSNN Warehouse** or `/brainsnn/warehouse` while signed in as an inventory user. Verify that a user outside that group cannot fetch the viewer or snapshot.
5. Reconcile every mapped bin and outgoing line with Odoo, then compare the computed route with an independently measured walk. Use the same route on two devices. Verify a bad code, an unavailable aisle, a stale link, a lost connection and a changed reservation. Reconcile inventory again to verify no writes.

### Integration limits

The HTTP GET reads locations, quants, completed movement lines and assigned outgoing transfers in the current user's request with record rules intact. There is no elevated access. Ensure the user's visibility covers the intended inventory. Validate company isolation and custom rules against the actual database before a pilot. The module targets single-step outgoing transfers, untracked company-owned stock, one SKU per location, and whole units. It rejects the snapshot if an order is unsupported or partly picked. The default limits are 320 faces, 500 nodes, 1,200 links, 80 vehicles, 200 orders, 10,000 quants and 50,000 completed lines.

The viewer polls every 20 seconds while visible and on return to the tab. Failure hides the picking view. A changed order, its stock or its network invalidates local progress. An equipment-only change preserves scans. Equipment status can be busy, idle, down or unknown. An absent feed, mismatched revision, future timestamp or reading over 60 seconds old omits equipment. Fleet status comes from a site feed, never from an inferred forklift pose or stock movement.

The adapter tests use Python record doubles and an HTTP fixture. No live customer database, barcode hardware, forklift telemetry, surveyed floor or physical deployment was used.

## Rejected-scan review history

The pick panel retains up to 128 rejected attempts separately from accepted scan
codes. Each entry stores only its position in the accepted ledger and whether
the location or product did not match. Raw rejected input is never retained.
The displayed bin and product context are derived by replaying the accepted
prefix against the recomputed route. A rejected attempt never advances a pick.
Replay and scrubbing do not create attempts.

**Save picker route** includes this history in the existing route-review file.
Opening it checks the full packet digest and replays every incident's context,
including its ordering and pick phase. Extra incident fields, impossible steps,
out-of-order contexts and oversized histories are rejected. Legacy files without
the optional `incidents` field keep their original digest and open with an empty
history. The same 2 MiB UTF-8 file limit applies to the entire packet.

This check establishes consistency with the supplied snapshot and accepted
ledger. It does not authenticate a scanner, prove that a rejection occurred,
verify on-hand stock or establish a physical pick. Source authenticity remains
separate from matching hashes. The history remains local until explicitly
exported; it creates no external task or equipment instruction.

When the 128-entry limit is reached, new rejected attempts are refused for
retention with a visible message. Export before resetting if the record is
needed. Changing order or test closures asks before clearing local history.
An inventory or route change clears both histories with a visible notice.
An equipment-only refresh preserves them. Connected picker links continue to
start a fresh review and carry no incident history.

## Reproduce the checks

From the repository root after the package build, use a Node runtime supported by the app and Python Playwright with Chromium and WebKit installed.

```sh
node --test tests/world/operations-*.test.mjs tests/world/industrial-planning.test.mjs tests/world/shelf-*.test.mjs
python -B tests/world/operations_warehouse_odoo.py
python -B tests/world/warehouse_incidents_browser_smoke.py
WAREHOUSE_PACKAGE=brainsnn-r3f-app/build/warehouse python -B tests/world/operations_warehouse_browser_smoke.py
```

The route oracle uses independent all-pairs distances and exhaustive permutations. The browser check uses the integrated workbench, a portable mobile view and the packaged Odoo page with an HTTP test feed. Set `REQUIRE_GPU=1` to require WebGL for the desktop check.

The focused incident browser check uses the real warehouse UI with a local feed
fixture at desktop and phone widths. `WAREHOUSE_CHROMIUM_EXECUTABLE` optionally
selects an existing Chromium binary. `WAREHOUSE_CHROMIUM_ARGS` accepts a JSON
array of environment-specific launch arguments. It checks rejected inputs,
portable history, tamper refusal, equipment-only refresh and inventory reset.
