# XIO Connect: the MCP connector

A remote MCP server that lets Claude or ChatGPT answer questions about one building from its walk record: where to shut off the water, what the water heater is and when it was last serviced, and which of those answers are confirmed.

- Address: `https://www.brainsnn.com/mcp`
- Transport: Streamable HTTP, stateless, JSON responses. `GET` and `DELETE` answer 405.
- Sign-in: none. It serves one public demo building, Maple Court, which is made up.
- Access: read-only. No tool dispatches, unlocks, buys or messages anyone.

Every successful tool response carries the same `source` block in structured and text output. It identifies the fictional demo and warns against applying its records to real incidents. The public endpoint rejects non-demo records. The server validates a supplied HTTP Origin against its configured site origin before parsing the request. Server clients may omit the header.

## The labels

Every location, date and detail in a place record carries one of three labels. The server never fills in an unknown, and its instructions tell the model not to either.

| Label | Means | Carries |
|---|---|---|
| observed | Seen and photographed on a walk | who, when, the photo |
| estimated | Inferred, not confirmed | who, when, the basis |
| unknown | Not recorded | no value, a next step |

## Tools

All five carry a `title`, `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`, and an output schema. Results come back as `structuredContent` and as the same JSON in a text block.

| Tool | Answers | Arguments |
|---|---|---|
| `get_place` | Units, contacts, emergency guidance, last walk and what it missed, label counts | none |
| `find_shutoff` | Example locations and safety text. Only an observed water location can be returned as the matching `recommended` record. Gas and electrical results always return null there. No operating steps are provided. | `utility`, optional `unit` |
| `find_asset` | Equipment with location, make, model, serial, install date, warranty, last service | `query`, optional `unit` |
| `get_history` | Service and inspection history, newest first | optional `asset_id`, `unit`, `limit` |
| `search_place` | Units, shutoffs, equipment and history in one search | `query` |

The demo is uneven on purpose. The basement and unit 3B were walked; 4B was not entered. So "water is coming through the ceiling in 4B, where's the shutoff?" gets the B-stack riser valve (observed, photographed) and an honest "4B's own valves are not recorded yet".

## Connect it

### Claude (web, desktop and mobile)

1. Settings, then Connectors, then **Add custom connector**.
2. Name: `XIO Connect`. URL: `https://www.brainsnn.com/mcp`. Leave the OAuth fields empty.
3. In a chat, turn the connector on from the tools menu and ask about Maple Court.

The free plan allows one custom connector. On Team and Enterprise plans an Owner adds it for the organization first. Anthropic's guide: [custom connectors with remote MCP](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).

### ChatGPT

1. Settings, then Apps, then Advanced settings, and turn on **Developer mode**.
2. Create an app. MCP server URL: `https://www.brainsnn.com/mcp`. Authentication: **No authentication**.
3. In a chat, pick the app from the tools menu.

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

## App directory listings

Both directories list connectors that pass review. Neither is needed to use the connector by URL.

Anthropic ([submission guide](https://claude.com/docs/connectors/building/submission)):

- [x] Served over HTTPS
- [x] Every tool has a title and a read-only or destructive hint
- [x] Tested over HTTP with the MCP SDK's own client, in CI (`src/server/placeMcp.test.js`)
- [ ] Tested as a custom connector in Claude and with MCP Inspector against the live address, after deploy
- [ ] OAuth, once a connector serves anything private
- [ ] Privacy policy and support contact for the listing

OpenAI ([submission guide](https://developers.openai.com/apps-sdk/deploy/submission)):

- [x] Public server, no tunnel
- [x] A reviewer account that needs no setup: Maple Court
- [ ] Domain token at `/.well-known/openai-apps-challenge` (issued at submission)
- [ ] Verified organization or identity
- [ ] Five prompts that should use it and three that should not, plus a demo video
- [ ] Checked on web and mobile

## Operations

- One log line per tool call, `{"evt":"mcp_tool","place","tool","ok","ms","agent"}`, and one per connection, `{"evt":"mcp_initialize","place","client","agent"}`. Arguments are never logged: what someone asks about their building is theirs. Count these to see weekly use.
- Rate limit: 600 requests a minute per source address. Claude and ChatGPT call from their own servers, so one address is a whole platform.
- Body cap: 32 KB.
- Stateless: any instance answers any request; nothing to keep in sync.

## Not yet

- Real buildings. The place record and its validator are in; storing records per property and writing them from a tagged walk are next.
- Sign-in. Private places need OAuth 2.1 scoped to one place, from a provider that supports dynamic client registration and refresh tokens. The demo stays open.
- Actions. Requests, approvals and dispatch arrive as separate write tools behind a person's approval, through XIO Connect, not here.

## Code

- `brainsnn-r3f-app/src/place/placeRecord.js`: labels, validator, queries
- `brainsnn-r3f-app/src/place/demoPlace.js`: Maple Court
- `brainsnn-r3f-app/src/server/placeMcp.js`: tools, server instructions, the HTTP handler
- `brainsnn-r3f-app/server.ts`: `/mcp` body cap, rate limit tier and route
- Tests: `src/place/placeRecord.test.js`, `src/server/placeMcp.test.js` (run by `npm test`)
