# Review the public PalletYard benchmark with Grace

Use this optional reader for the separate realvirtual example. The planner already runs locally without CONNECT. A recorded route, fleet prices and operator timings stay in the planner. The reader accepts no project file, endpoint or credentials.

## Capture a benchmark

1. On a **separate simulation PC** with Node 22 or newer, use [realvirtual CONNECT](https://realvirtual.io/doc/web/connect/development/ai-clients/) with controller interfaces disconnected. Keep MCP access local and write access off. The vendor requires one-time registration. Close other viewer tabs.
2. Open the [public PalletYard demo](https://web.realvirtual.io/demo/?doc=doc_palletyard_hzmdb6&mode=des). Keep the default layout and settings. In **Experiments**, choose **Run all** and wait until the results are current. The [documented setup](https://realvirtual.io/doc/web/des/forklift-demo/) has five eight-hour replications per column, three trucks at baseline, two and four trucks as variants, and an additional failure-free comparison. The public demo includes the experiment manager. Self-hosted use of that feature requires the vendor's commercial edition.
3. Enable AI control for that viewer tab following the [AI Bridge instructions](https://realvirtual.io/doc/web/connect/development/ai-bridge/). Run the following from the directory containing the reader on the same computer. Redirect to a new filename.

   ```sh
   node realvirtual.mjs --read-pallet-yard > yard.json
   ```

4. Turn AI control off. On a successful exit, choose **Check a realvirtual benchmark → Open benchmark JSON** in the pallet study and select the saved file. Check the values against the vendor's experiment matrix. A failed command writes diagnostics to stderr and may leave an empty file.

## What the reader checks

The Node client uses [MCP Streamable HTTP](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports) over IPv4 loopback on port 5100. It refuses redirects and environment-proxy mode. It does not run a model, send signals, change a scene or start a batch. CONNECT can switch active viewer tabs between requests, so the operator starts the simulation directly. The only tool calls are the following reads.

- `web_status` verifies the open document ID and DES mode before and after the reads.
- `web_query` reads `variant.list` and `variant.diff` to check the prepared names and the actual two, three and four vehicle counts. The reader requires a viewer that reports [open document identity](https://github.com/game4automation/realvirtual-WEB/blob/main/src/plugins/mcp-bridge-plugin.ts) and [variant differences](https://github.com/game4automation/realvirtual-WEB/blob/main/src/plugins/variants/variant-commands.ts).
- `web_query` reads [experiment.results](https://realvirtual.io/doc/web/des/ai/). It keeps only the throughput rows. An unavailable command, unsupported response, an explicit stale flag, ambiguous columns or missing intervals stops the export. It never retries via a write tool.

The resulting `grace.realvirtual.palletyard.v1` JSON carries the demo ID, mode and three rows in ascending fleet order. Each row contains `size`, `mean` in pallets per hour, `ci95` as the half-width of the 95% interval, and `n` as the valid replication count. The reader excludes the failure-free comparison. It cannot certify untouched demo settings, authenticate a saved JSON file or establish accuracy for another warehouse. Benchmark results have no effect on the fleet ranking or cost projections.

Run `node --test realvirtual.test.mjs` for an offline test using mock JSON and event-stream responses. This test requires no realvirtual installation. Verify compatibility against the installed viewer before relying on a benchmark.
