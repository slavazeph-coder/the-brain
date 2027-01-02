# @brainsnn/sdk

Zero-dependency JavaScript & TypeScript SDK for **BrainSNN** and **XIO Connect**:

1. **`xio.packet.v0` Evidence Packet Engine (MIT)** — create and validate water-loss evidence packets, ingest loose field files (`job.txt`, `rooms.csv`, `readings.csv`, `equipment.csv`), detect documentation gaps (including moisture-reading gaps over 48 hours), and generate Markdown, JSON, and print-to-PDF HTML audit reports.
2. **BrainSNN MCP HTTP Client** — talk to `https://www.brainsnn.com/mcp` (or a private `/mcp/p/<token>` building connector) using the official MCP Streamable HTTP (JSON-RPC 2.0) protocol.

> **Disclaimer:** Packets and reports produced by this SDK are documentation aids only — not estimates, quotes, appraisals, inspections, or legal or insurance advice. Dimensions are as entered and are unverified unless checked against a known length. This SDK does not perform video-to-BIM conversion or Xactimate/ESX export.

## Install

From the packaged tarball:

```bash
npm install ./brainsnn-sdk-0.1.0.tgz
```

Or directly from a local checkout of `packages/brainsnn-sdk`:

```bash
npm install ./packages/brainsnn-sdk
```

Requires **Node.js 20+** (uses native `fetch`, zero external runtime dependencies).

## Quickstart: Water-Loss Evidence Packet

```js
import {
  ingestLooseInputs,
  listDocumentationGaps,
  generateReport,
} from '@brainsnn/sdk';

const { packet, validation, issues } = ingestLooseInputs({
  jobTxt: `
    id: loss-2027-01
    title: Unit 4B kitchen supply-line leak
    placeId: building-4b
    units: 4B
    source: Braided supply line under kitchen sink
    source_status: observed
    source_by: Tech A
    source_at: 2027-01-01
    source_evidence: photo-001.jpg
  `,
  roomsCsv: `id,unit,name,size,size_method,materials
kitchen,4B,Kitchen,140 sq ft,tape,drywall;vinyl plank`,
  readingsCsv: `roomId,spot,at,value,dryStandard,material,meter,scale,by,evidence,status
kitchen,Baseboard N,2027-01-01T09:00Z,28,12,drywall,Protimeter,%,Tech A,m-01.jpg,observed
kitchen,Baseboard N,2027-01-04T15:00Z,19,12,drywall,Protimeter,%,Tech A,m-02.jpg,observed`,
});

console.log('Valid:', validation.valid, 'Intake issues:', issues.length);

const gaps = listDocumentationGaps(packet, { maxGapHours: 48 });
console.log('Open items:', gaps.total);
console.log('Moisture reading gaps (>48h):', gaps.moistureReadingGaps);

const report = generateReport(packet);
console.log(report.markdown);
```

### Node directory intake

```js
import { ingestDirectory, generateReport } from '@brainsnn/sdk/node';

const { packet, validation } = ingestDirectory('./raw-job-folder');
if (validation.valid) {
  const { summary, markdown, html } = generateReport(packet);
  console.log(summary.openItemsTotal, 'open items');
}
```

## Quickstart: BrainSNN MCP Client

```js
import { createMcpClient } from '@brainsnn/sdk';

// Defaults to https://www.brainsnn.com/mcp (fictional Maple Court demo)
// Pass { endpoint: 'https://www.brainsnn.com/mcp/p/<token>' } for a private building link.
const client = createMcpClient({
  endpoint: 'https://www.brainsnn.com/mcp',
});

await client.initialize();
const tools = await client.listTools();
console.log('Tools:', tools.map((t) => t.name));

const place = await client.callTool('get_place', {});
console.log(place.structuredContent);
```

## API Reference

### Packet & Place Engine
- `createPacket(options?)` — create a `xio.packet.v0` packet with `unknown` defaults preserved.
- `validatePacketRecord(packet, place?)` — returns `{ valid, schema, errors }`.
- `listDocumentationGaps(packet, { maxGapHours = 48 }?)` — returns `{ total, items, moistureReadingGaps, bySection }`.
- `findMoistureReadingGaps(packet, { maxGapHours = 48 }?)` — returns consecutive reading gaps at the same `(roomId, spot)` exceeding `maxGapHours`.
- `ingestLooseInputs(inputs)` — pure JS parser for `jobTxt`, `roomsCsv`, `readingsCsv`, `equipmentCsv` (or structured arrays). Preserves `observed` / `estimated` / `unknown` provenance.
- `ingestDirectory(dirPath)` *(from `@brainsnn/sdk/node`)* — reads a folder of loose files from disk.
- `generateReport(packet, { allowInvalid, maxGapHours, generatedAt }?)` — fails closed on invalid packets; outputs `{ summary, markdown, html }`.
- Engine re-exports: `validatePacket`, `openItems`, `describePacket`, `blankPacket`, `validatePlace`, `describePlace`, `findShutoffs`, `findAssets`, `getHistory`, `searchPlace`, `coverage`.

### MCP HTTP Client
- `createMcpClient({ endpoint, headers, timeoutMs, fetch, clientInfo }?)` / `new BrainSnnMcpClient(options?)`
- `client.initialize()` — MCP Streamable HTTP handshake.
- `client.listTools()` — list available tools.
- `client.callTool(name, args?)` — call any MCP tool, returning `{ content, structuredContent, isError, raw }`.
- Convenience shortcuts: `getPlace()`, `findShutoff()`, `findAsset()`, `getHistory()`, `searchPlace()`, `getClaimPacket()`, `getPlaceContext()`, `prepareVisit()`, `compareVisits()`.

## Running Examples & Tests

```bash
npm test
npm run example:packet
npm run example:mcp
```

## Licensing: MIT Core + Commercial / Pro Tier

The `@brainsnn/sdk` core — including the `xio.packet.v0` engine, ingest pipeline, report generator, and MCP client — is **MIT-licensed** (Copyright 2026 XIO AI Solutions). Core MIT code is never gated behind payment.

For teams deploying BrainSNN in commercial restoration, property-management, or vendor-reviewed environments, **BrainSNN SDK Pro** adds:
- The packaged @brainsnn/sdk tarball, with TypeScript types, a quickstart lesson and runnable examples
- Email setup help from the XIO / BrainSNN team, with replies within 2 business days
- MIT license and provenance note (PDF)
- Priority onboarding if and when hosted tiers open

[Buy BrainSNN SDK Pro on Whop](https://whop.com/checkout/plan_h98zMAFejoziE)

See [brainsnn.com/sdk](https://www.brainsnn.com/sdk/) for details.
