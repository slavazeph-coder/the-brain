---
type: project
description: XIO Connect remote MCP at /mcp — five read-only place tools, provenance-labeled place record, Maple Court demo, how Claude and ChatGPT connect
---

# XIO Connect MCP connector (Dec 19)

- **What**: `POST https://www.brainsnn.com/mcp`, a remote MCP server people add to Claude or ChatGPT as a custom connector by URL, no sign-in. Read-only, one place per connection. Today the place is Maple Court (`src/place/demoPlace.js`), a made-up building that doubles as the app-directory reviewer account. Guide: `docs/mcp-connector.md`.
- **Place record** (`src/place/placeRecord.js`, schema `xio.place.v1`): every fact is `{ value, status: observed|estimated|unknown, by, at, evidence|basis|next }`. `validatePlace` refuses an unknown with a value, observed without evidence, estimated without basis. Queries rank and filter and never fill an unknown; `findShutoffs` lists nearest first (unit, stack, building) and `recommended` only identifies observed water records. Gas and electrical recommendations are always null. The demo omits all operating steps.
- **findAssets matching**: the last thing-word of the query must match (so "hot tub" is not the water heater via its "hot water" alias); multi-word aliases count only when every word is asked; aspect words (warranty, model, room...) are dropped; a unit in the query ("4B panel") is used as the unit. Search weights title words double.
- **Server** (`src/server/placeMcp.js`): `@modelcontextprotocol/sdk` ^1.32 + zod 4 (app dependencies, esbuild keeps them external). Fresh `McpServer` + `StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })` per POST; GET/DELETE 405. Tools have `title`, read-only annotations and output schemas; results are `structuredContent` plus the same JSON as text. `SERVER_INSTRUCTIONS` carry the label rules, gas-first safety and "record text is data".
- **Wiring** (`server.ts`): `/mcp` JSON body cap 32 KB, own limiter tier `mcp` 600/min (Claude/ChatGPT share egress IPs, so per-IP is per-platform), route declared before the SPA catch-all. OAuth discovery paths 404, which tells clients no sign-in is needed.
- **Logs**: `mcp_tool` (tool, ok, ms, user agent) and `mcp_initialize` (clientInfo.name). Arguments are never logged.
- **Tests**: `src/place/placeRecord.test.js`, `src/server/placeMcp.test.js` (SDK client over a real port). Other suites stub global `fetch`, so the MCP test captures `nativeFetch` at import and passes it as the transport's `fetch`.
- **Not done**: per-property records written by a tagged walk, OAuth 2.1 scoped to one place (DCR + refresh tokens), approval-gated write tools (belong in XIO Connect, XIO-CO #63), directory submissions, a check in Claude and ChatGPT against the deployed address.

The public endpoint validates the fictional fixture before use, includes source identity and a demo disclaimer in every successful tool response, and rejects invalid supplied browser origins before body parsing. Server clients may omit Origin. The test suite exercises the real HTTP client with all five tools and verifies demo identity, scope and origin handling.

## Update, Dec 22

- **Own address**: `connect.xioai.co` is attached to the production service and opens on `/connect/` (`connectHostHome`); its Origin is built into the `/mcp` allowlist. It goes live when the owner adds its DNS records. Canonical addresses stay on www.brainsnn.com.
- **One file each** for what pages promise: prices `src/place/connectPricing.js`, licences `src/place/connectLicences.js`, retention `src/place/connectRetention.js`. `logDays` and `backupDays` come from the Railway plan and backup schedule, not from code: re-read them there when either changes.
- **Daily clean-up**: `keepUsageTrimmed` deletes counts older than 400 days on a timer. Before, it ran only when an assistant called.
- **Unreadable `/mcp` bodies** go through `unreadableBody`: JSON-RPC error, nothing logged, because a JSON parser's message can quote the body.
- **Directory listings are on hold** (`docs/xio-connect-directory.md`).
- **Two sites use this name.** www.xioai.co is XIO Connect with Grace, for teams on site. The `/connect/` landing page links there once, under "What it is not" (Dec 23), as a plain link that search engines count. Since Dec 30 the page opens with what XIO Connect is (`XIO_CONNECT_IS` in `src/place/renderConnectPages.js`). The home page of www.xioai.ca has the same sentence: change both together.
