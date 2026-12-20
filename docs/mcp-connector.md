# XIO Connect: the MCP connector

A remote MCP server that lets Claude or ChatGPT answer questions about one building from its walk record: where to shut off the water, what the water heater is and when it was last serviced, and which of those answers are confirmed.

- Address: `https://www.brainsnn.com/mcp`
- Transport: Streamable HTTP, stateless, JSON responses. `GET` and `DELETE` answer 405.
- Sign-in: none. It serves one public demo building, Maple Court, which is made up. Real buildings are served only at private links, `/mcp/p/xcl_…`: see `docs/xio-connect-private.md`.
- Version: 0.2.0.
- Access: read-only. No tool dispatches, unlocks, buys or messages anyone.

Every successful tool response carries the same `source` block in structured and text output. It identifies the fictional demo and warns against applying its records to real incidents. The public endpoint rejects non-demo records.

Before parsing a request, the server checks any HTTP Origin it carries against an allowlist. The list holds the site's own Origin, its www or apex twin, Claude's and ChatGPT's web Origins (`claude.ai`, `claude.com`, `www.claude.com`, `chatgpt.com`, `chat.openai.com`), and any in `XIO_CONNECT_ALLOWED_ORIGINS`. Server clients may omit the header. A refused Origin gets a 403 and one log line, `{"evt":"mcp_origin_refused","origin","agent"}`, so a platform that changes its Origin shows up in the logs the same day.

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

## App directory listings

Neither directory is needed to use the connector by URL. The submission pack, with listing copy, each directory's review items, the domain check route and eight test prompts, is `docs/xio-connect-directory.md`.

## Operations

- One log line per tool call, `{"evt":"mcp_tool","place","tool","ok","ms","agent"}`, and one per connection, `{"evt":"mcp_initialize","place","client","agent"}`. Arguments are never logged: what someone asks about their building is theirs. Count these to see weekly use.
- Rate limit: 600 requests a minute per source address. Claude and ChatGPT call from their own servers, so one address is a whole platform.
- Body cap: 32 KB.
- Stateless: any instance answers any request; nothing to keep in sync.
- Refused Origins: `mcp_origin_refused` lines, described above.
- Private links add the link id to each line, and count calls per day in the database: `docs/xio-connect-private.md`.

## Not yet

- Sign-in. Private buildings use secret links for now (`docs/xio-connect-private.md`). Per-person OAuth 2.1, scoped to one building, comes after the pilot gate, from a hosted identity provider that supports dynamic client registration and refresh tokens.
- Property-management software. XIO Connect does not read AppFolio, Yardi, Buildium, Rent Manager or any other system. The pages at `/connect/<system>/<assistant>/` count who asks for that.
- Actions. Requests, approvals and dispatch would arrive as separate write tools behind a person's approval, not here.

## Code

- `brainsnn-r3f-app/public/connect/place-record.mjs`: labels, validator, queries. The same file runs in the browser, on the record page. `src/place/placeRecord.js` re-exports it
- `brainsnn-r3f-app/public/schemas/xio.place.v1.json`: the record format as JSON Schema, checked against the validator by `tests/world/xio-place-schema.test.mjs`
- `brainsnn-r3f-app/src/place/demoPlace.js`: Maple Court
- `brainsnn-r3f-app/src/server/placeMcp.js`: tools, server instructions, the HTTP handler
- `brainsnn-r3f-app/server.ts`: `/mcp` body cap, rate limit tier and route
- Tests: `src/place/placeRecord.test.js`, `src/server/placeMcp.test.js` (run by `npm test`)
