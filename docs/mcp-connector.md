# XIO Connect: the MCP connector

A remote MCP server that lets Claude or ChatGPT answer questions about one building from its walk record: where to shut off the water, what the water heater is and when it was last serviced, and which of those answers are confirmed.

- Address: `https://www.brainsnn.com/mcp`. `connect.xioai.co` serves the same site with `/connect/` as its front page, so `https://connect.xioai.co/mcp` answers too once that name's DNS record exists. The same demo also answers at `/mcp/claude` and `/mcp/chatgpt`, client-specific aliases for testing; the path only labels the logs (`via`), so use per app can be counted.
- Transport: Streamable HTTP, stateless, JSON responses. `GET` and `DELETE` answer 405.
- Sign-in: none. It serves Maple Court, a water loss there and a separate hotel simulation. All three are fictional. Real buildings are served only at private links, `/mcp/p/xcl_…`: see `docs/xio-connect-private.md`.
- Version: 0.5.0.
- Public access is read-only. Private links can opt into internal proposal storage. No tool dispatches, unlocks, buys, approves or messages anyone.

Every successful tool response carries an identical `source` block in structured and text output. It identifies the fictional demo and warns against applying its records to real incidents. The public endpoint rejects non-demo records, and refuses to start with a packet that is not made up, not valid or not about the demo building.

Before parsing a request, the server checks any HTTP Origin it carries against an allowlist. The list holds the site's own Origin, its www or apex twin, `https://connect.xioai.co`, Claude's and ChatGPT's web Origins (`claude.ai`, `claude.com`, `www.claude.com`, `chatgpt.com`, `chat.openai.com`), and any in `XIO_CONNECT_ALLOWED_ORIGINS`. Server clients may omit the header. A refused Origin gets a 403 and one log line, `{"evt":"mcp_origin_refused","origin","agent"}`, so a platform that changes its Origin shows up in the logs the same day.

## The labels

Every location, date and detail in a place record carries one of three labels. The server never fills in an unknown, and its instructions tell the model not to either.

| Label | Means | Carries |
|---|---|---|
| observed | Seen and photographed on a walk | who, when, the photo |
| estimated | Inferred, not confirmed | who, when, the basis |
| unknown | Not recorded | no value, a next step |

## Tools

The thirteen public tools carry a `title`, `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`, and an output schema. Results come back as `structuredContent` and as the same JSON in a text block.

| Tool | Answers | Arguments |
|---|---|---|
| `get_place` | Units, contacts, emergency guidance, last walk and what it missed, label counts | none |
| `find_shutoff` | Example locations and safety text. Only an observed water location can be returned as the matching `recommended` record. Gas and electrical results always return null there. No operating steps are provided. | `utility`, optional `unit` |
| `find_asset` | Equipment with location, make, model, serial, install date, warranty, last service | `query`, optional `unit` |
| `get_history` | Service and inspection history, newest first | optional `asset_id`, `unit`, `limit` |
| `search_place` | Units, shutoffs, equipment and history in one search | `query` |
| `get_claim_packet` | The authorized water-loss packet with the loss, rooms with how each size and wet area was measured, moisture readings against the dry standard, equipment, timeline, approvals, the evidence behind each line an estimator will write, and `open`: everything still missing, each with its next step | optional `packet_id` |
| `get_place_context` | Equipment IDs, evidence gaps, references, current version and permissions | optional `offset` |
| `prepare_visit` | Draft service brief with up to three service entries and a checklist | `asset_id` |
| `compare_visits` | Last two entries for one asset, or unknown when they cannot be compared | `asset_id` |
| `replay_hotel` | Grace compares a detour and a wait for the fictional hotel linen run, with estimated staffing, cost and deadline results, plus a distinct CRUMB successor review exercise | Optional `trips`, `targetMinutes`, `cart`, `fault`, `withoutHelp`, `obstructionPercent`, `clearanceSeconds`, `budget`; optional `successor` with fixture `model`, `robot` and `route` |
| `test_hotel_multicam` | Tests a three-camera simulated handoff or dropout, returns bounded tracking metrics and one traversal outcome | Same hotel settings excluding `successor`, plus optional `scenario` (`handoff`, `dropout`) |
| `test_hotel_continuity` | Compares two robot planning profiles, two recorded local AI executions and current adapter checks with fresh review required | Same hotel settings excluding `successor`, plus optional `scenario` (`standard`, `tight-passage`) and `cameraDropout` (simulate a reviewed missing handoff first) |
| `compare_pallet_fleets` | Grace ranks twelve example forklift fleets by coverage and three-year net, with holds for overload, shortfalls and poor economics | Optional sample `moves` (1–500), `shiftHours`, `loadKg`, `distanceM`, `manualSec`, `recoverablePct`, `downtimePct`. Add `syntheticShifts` (8–100) and `seed` to replay paired disruptions. The baseline recommendation and hypothetical stress table stay separate. No video, approvals or training through MCP. |

All connections offer five building prompts, the `xio://building/context` resource and a display-only MCP Apps view with a text fallback. When a packet is available, `xio://building/packet` and the loss review prompt are included. The server checks access on each private request. Resource reads are counted under the corresponding tool.

Private links have eight reads by default. The owner can include a current-version packet and independently enable `request_approval` and `get_approval_status`. Only the request tool writes. See [private connections](xio-connect-private.md) for limits and revocation.

`get_claim_packet` is available for the fictional demo and for links carrying an owner-attached packet. A packet records evidence; it is not an estimate, sets no prices and does not decide coverage, and the server instructions say so. Its format is `xio.packet.v0`, a draft: `brainsnn-r3f-app/public/schemas/xio.packet.v0.json`, checked against the validator by `tests/world/xio-packet-schema.test.mjs`. The restoration page, `https://www.brainsnn.com/connect/restoration/`, shows its real answer, five prompts and the downloads.

The demo is uneven on purpose. The basement and unit 3B were walked; 4B was not entered. So "water is coming through the ceiling in 4B, where's the shutoff?" gets the B-stack riser valve (observed, photographed) and an honest "4B's own valves are not recorded yet".

The criteria a packet must meet before it is called verified, and the public lookup that checks it, are in `docs/xio-verified.md`. No packet is verified yet.

## Compare a pallet move

Use [Pallet moves](https://www.brainsnn.com/pallet-study.html) for a private iPhone recording. Reopen the saved study in [XIO Connect](https://www.xioai.co/pallet-study.html). The public tool accepts bounded hypothetical assumptions only. It never opens the video, reads a private building or connects to equipment. See the [simulation model and verification steps](../brainsnn-r3f-app/scripts/pallet-study/README.md).

## Ask Grace to replay a hotel shift

Use the same public connector in either client. Select the `hotel_linen_run` prompt or ask “For the fictional hotel, can Grace plan 24 one-way linen deliveries in 35 minutes without staff moving the cart? Compare waiting and taking the detour.” Then ask what changes if the cart is out of sight.

- The public-only hotel tools use the [interactive replay](https://www.brainsnn.com/connect/replay/) engine. They return the `demo-hotel-linen` source, separate from Maple Court, and no building record. They accept only bounded settings. A private connection has neither the hotel tools nor the hotel prompt. The camera and continuity panels retain reviewed sample evidence in the browser; public MCP calls do not access it or invoke paid models. The newer tools expose compact, reproducible results through the same ChatGPT and Claude connector addresses.
- Test a single failure with `fault` set to `blackout`, `drift`, `stop`, `timeout` or `mismatch`. Grace withholds the route even if the cart is clear. The demo URL preserves this condition.
- Each call runs a matched campaign of 128 simulated shifts per policy. Defaults use 24 deliveries in 35 minutes, a 35% chance of a cart per trip, a 90-second average wait and a US$10 shift budget. Costs and staff interventions are estimates. Trips include repositioning time with no separate return leg.
- With `cart` set to `blocked`, the campaign models intermittent blockage. `clear` models the direct route. `unknown` holds the recommendation. A ready plan never operates a device or authorizes work. The response includes a decision ID, a campaign receipt ID and a demo link that preserves the requested settings.
- The connector calls no paid model. A chat client may charge separately. No site uploads, free text, approvals or URLs are accepted by the tool.

## Connect it

The same steps, for people rather than developers, are on `https://www.brainsnn.com/connect/add/`.

### Claude (web, desktop and mobile)

1. Open [Customize, then Connectors](https://claude.ai/customize/connectors), choose **Add**, then **Add custom connector**.
2. Paste `https://www.brainsnn.com/mcp`, choose **Continue**, keep **No sign-in**, then **Add**.
3. In a chat, turn the connector on from the **+** button under Connectors and ask about Maple Court.

The free plan allows one custom connector. On Team and Enterprise plans an Owner adds it for the organization first. Anthropic's guide: [custom connectors with remote MCP](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).

### ChatGPT

1. Turn on **Developer mode** in Settings, under Security and login. Older accounts show it under Apps, then Advanced settings.
2. In a chat, choose **+**, then **Add custom MCP server**. Some accounts call it a connector, an app or a plugin.
3. URL: `https://www.brainsnn.com/mcp`. Authentication: none. Create it, start a new chat and pick it from the **+** menu.

Which plans can use developer mode, and whether they get full or read-only access, has changed several times; on Business, Enterprise and Edu a workspace admin has to allow it. OpenAI's guides: [developer mode](https://developers.openai.com/api/docs/guides/developer-mode) and [developer mode and MCP connectors](https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-connectors).

### Claude Code

```sh
claude mcp add --transport http xio-connect https://www.brainsnn.com/mcp
```

### Check it by hand

```sh
npx @modelcontextprotocol/inspector
```

Choose Streamable HTTP, paste the address, connect, then list and call the tools.

## Things to ask

- Which water locations are recorded for Maple Court unit 4B, and which are missing?
- When was the boiler last serviced, and is that confirmed?
- Is the water heater still under warranty?
- Which gas safety text is included in the fictional example?
- What hasn't been recorded about unit 4B yet?
- What is still missing from the Maple Court water-loss packet before it goes to the estimator?
- Has the 3B kitchen dried? Compare the latest reading at each spot with the dry standard.

## App directory listings

Neither directory is needed to use the connector by URL. The submission pack, with listing copy, each directory's review items, the domain check route and ten test prompts, is `docs/xio-connect-directory.md`.

## Operations

- One log line per tool call, `{"evt":"mcp_tool","place","tool","ok","ms","agent"}`, and one per connection, `{"evt":"mcp_initialize","place","client","agent"}`. Calls through `/mcp/claude` or `/mcp/chatgpt` add `"via":"claude"` or `"via":"chatgpt"`; `client` stays the name the app gives itself. Arguments are never logged: what someone asks about their building is theirs. Count these to see weekly use.
- Rate limit: 600 requests a minute per source address. Claude and ChatGPT call from their own servers, so one address is a whole platform.
- Body cap: 32 KB. A body that is too large or is not JSON gets a JSON-RPC error and no log line, because a parser's message can quote what was sent.
- Stateless: any instance answers any request; nothing to keep in sync.
- Refused Origins: `mcp_origin_refused` lines, described above.
- Private links add the link id to each line, and count calls per day in the database: `docs/xio-connect-private.md`.

## Not yet

- Sign-in. Private buildings use secret links for now (`docs/xio-connect-private.md`). Per-person OAuth 2.1, scoped to one building, comes after the pilot gate, from a hosted identity provider that supports dynamic client registration and refresh tokens.
- Property-management software. XIO Connect does not read AppFolio, Yardi, Buildium, Rent Manager or any other system. The pages at `/connect/<system>/<assistant>/` count who asks for that.
- External actions. An owner decision records an outcome only. No tool can send a message, release funds, submit a claim, operate equipment or dispatch a contractor.

## Code

- `brainsnn-r3f-app/public/connect/place-record.mjs`: labels, validator, queries. The same file runs in the browser, on the record page. `src/place/placeRecord.js` re-exports it
- `brainsnn-r3f-app/public/schemas/xio.place.v1.json`: the record format as JSON Schema, checked against the validator by `tests/world/xio-place-schema.test.mjs`
- `brainsnn-r3f-app/public/connect/packet-record.mjs`: the water-loss packet's validator, open items and blank packet. `src/place/packetRecord.js` re-exports it
- `brainsnn-r3f-app/scripts/build-packet-schema.mjs`: writes `public/schemas/xio.packet.v0.json`
- `brainsnn-r3f-app/src/place/demoPlace.js`: Maple Court; `src/place/demoPacket.js`: its made-up water loss
- `brainsnn-r3f-app/src/server/graceHotelReplay.js`: public hotel schema, forecast and prompt
- `brainsnn-r3f-app/src/server/placeMcp.js`: tools, server instructions, the HTTP handler
- `brainsnn-r3f-app/server.ts`: `/mcp` body cap, rate limit tier and routes
- Tests: `src/place/placeRecord.test.js`, `src/place/packetRecord.test.js`, `src/server/placeMcp.test.js` (run by `npm test`)
