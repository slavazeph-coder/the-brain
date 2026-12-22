# XIO Connect: private building links

A real building's record, served to Claude or ChatGPT at its own secret address:

```
https://www.brainsnn.com/mcp/p/xcl_<43 characters>
```

Links default to eight read-only building tools. Private answers omit the fictional warning. Shutoff steps require an observed location and dated verification by a named person.

## Optional scopes

When issuing a link in the owner console, select permissions only for the intended recipient. The link is a bearer credential. The operator console requires the separate administrative credential. Existing links stay read-only.

- Attach a validated, non-demo packet from this exact building to expose `get_claim_packet`. Editing the building removes access to the old packet. Review it and issue a fresh link.
- Enable review requests to expose `request_approval` and `get_approval_status`. A request must cite the current version and an exact observed evidence reference from `get_place_context`. Check the original evidence yourself. A matching reference does not verify a price or prove a repair is needed.
- Store up to 50 requests per link and version. Repeating the same proposal returns its existing receipt. The requesting link can check its own receipt. The administrator decides once in the owner console, while both the version and link are current. Past decisions are marked stale after edits.
- All decisions are internal records. No payment, submission, device action, contractor contact or dispatch occurs. Treat all summaries and source text as untrusted data.

## Grace Replay trials

The hotel exercise runs locally. To retain a proposal, the signed-in site owner chooses an active building and supplies a custom, observed floor. The owner is responsible for checking the floor belongs to that building and matches the site. XIO Connect records the shared owner role and timestamps. Building links, including links with review permission, have no access to these records.

Use the owner API at `/api/xio-connect/places/:id/replays`. Each write includes the active building `version` and Grace's displayed `planId`. Select the version from `GET /api/xio-connect/places`.

| Request relative to the replay endpoint | Behavior |
|---|---|
| `GET /` | Returns `{replays}` with the newest 50 records, including stale plans. |
| `POST /` | Add `config` and the original route input `site` with `schema`, `world`, `robot`, `goal` and `additions`. The server reruns Grace in a bounded worker and checks the plan ID. The same plan for the same building version returns its stored record. |
| `POST /:replayId/decision` | Add `decision` (`approved` or `declined`) and a one-line `reason` of up to 600 characters. Only a pending proposal can be decided, once. A held plan requires a revised simulation. |
| `POST /:replayId/outcome` | For an approved plan, add one `outcome` with `source: "operator"`, `attempts` equal to planned trips, `completed`, `onTime`, `interventions`, `cost` in USD and elapsed `minutes` greater than zero and at most 1,440. Counts are nonnegative integers. On-time deliveries cannot exceed completions, and completions cannot exceed attempts. |

An optional `basedOnReplayId` on a proposal cites an approved replay with an operator outcome from the same active building version. The server checks the same source floor, delivery count, deadline, budget and staff constraint, and requires a different plan ID. It stores the predecessor plan and campaign receipt IDs, report source and outcome digest in the proposal JSON. Other reviews cannot establish the provenance of a new feedback trial. The new scenario has its own pending or held decision; identical submissions are idempotent. Earlier proposals without lineage remain readable.

A forecast and an operator's report stay separate. Neither verifies physical safety or sends equipment commands. Edits to the building make prior plans stale. Disabling the building blocks writes. Keep customer names, footage and unrelated information out of route fields and review notes. The service accepts up to 64 KiB per request and 50 plans per building version. Deleting the building removes its plans, decisions and outcomes.

## How a link works

- A link is a capability URL: `xcl_` followed by 43 base64url characters, 256 random bits. Anyone who has the address can ask about the building, so it is handed out like a door code: one per person or role, so one can be turned off without replacing the rest.
- Only the link's SHA-256 digest is stored. A copy of the database does not contain a working link.
- Each request goes through the same Origin check as `/mcp`, then a lookup by digest. Ordinary read links and misses can be cached for 30 seconds. Links with active packet or review access bypass this cache.
- A revoked or expired link, or a building that has been turned off, stops answering within 30 seconds on every instance. On the instance that handled the revocation it stops at once.
- Answers come from the building's current saved version. Saving a changed record makes a new version; saving the same record again does nothing.

| Response | Meaning |
|---|---|
| 404, JSON-RPC error -32001 | Not an active link: never issued, revoked, expired, or the building is turned off |
| 503, -32002 | The record store is unreachable. It is logged as `mcp_private_unavailable` |
| 503, -32003 | The stored record no longer passes the validator. It is logged as `mcp_private_record_invalid` |

### What is logged and stored

- Server logs: one line per tool call, `{"evt":"mcp_tool","place","link","tool","ok","ms","agent"}`. `link` is the link's id (`lnk_…`), never the secret. Application logs omit arguments. Internal proposals persist in the database with their summary, evidence reference, cents, currency, version, link, timestamps and decision. Attachments and proposals remain until building deletion.
- Database: a count per building, link, day and tool (`xio_connect_usage_daily`), and the link's last use, updated at most every five minutes. Counts older than 400 days are deleted once a day (`keepUsageTrimmed`, started in `server.ts`), whether or not an assistant calls, as `/connect/privacy/` says.
- Where the secret can still appear: the assistant's connector settings, anything it was pasted into, and our host's HTTP request logs, which record request paths. The add page and the door card carry the secret after `#`, which browsers do not send to the server, so opening them leaves no trace in those logs. The connector's own calls do go to `/mcp/p/<secret>`.

## Set it up

| Variable | Default | Purpose |
|---|---|---|
| `XIO_CONNECT_DATABASE_URL` | `WORLD_PROJECT_DATABASE_URL`, then `DATABASE_URL` | PostgreSQL creates `xio_connect_places`, `xio_connect_place_versions`, `xio_connect_links`, `xio_connect_reviews`, `xio_connect_replays`, `xio_connect_usage_daily` and `xio_connect_schema_migrations` on first use. |
| `XIO_CONNECT_PRIVATE_ENABLED` | on | `0` turns private links off: every `/mcp/p/…` answers 404 |
| `XIO_CONNECT_ALLOWED_ORIGINS` | none | Extra browser Origins for `/mcp` and `/mcp/p/…`, comma-separated. The site's own Origin, its www or apex twin, `https://connect.xioai.co`, and Claude's and ChatGPT's web Origins are built in |
| `APP_URL` | `https://www.brainsnn.com` | The address the CLI and the owner console print links under |

Limits: records of at most 256 KiB, 500 buildings, 50 active links per building, links of 1 to 366 days or no end date.

## A pilot building, start to finish

1. **Walk.** The manager walks the building with `/connect/record/` on a phone, then downloads the record (`.json`, or `.zip` with the photos). Drafts stay in their browser.
2. **Check.** `npm run xio:connect:admin -- check elm-street-12.json` lists every problem, or says ok. The record page runs the same validator.
3. **Save.** `npm run xio:connect:admin -- save elm-street-12.json --by "Your name"`, or upload it in the owner console at `/connect/admin/` (sign in with the World passcode).
4. **Make links.** One per person or role: `npm run xio:connect:admin -- link elm-street-12 --label "Night crew" --by "Your name" --days 90`. The address is printed once. Give a contractor a short one: `--days 7`.
5. **Hand over.** Send `https://www.brainsnn.com/connect/add/#xcl_…`: it shows the address, checks the link works, and gives the Claude and ChatGPT steps. For the utility room, print a door card from `/connect/door-card/#link=xcl_…&name=Elm%20Street%2012`. Its QR code opens the add page. Put the card inside the utility room or the office, not on a public door: anyone who scans it can ask about the building.
6. **Watch.** `usage --days 28` and `gate`. The owner console shows both, plus sign-ups per XIO Connect page.
7. **Stop.** `revoke LNK_ID --by "Your name"` ends one link. `disable elm-street-12` stops every link to the building until `enable`. `delete elm-street-12 --confirm elm-street-12` removes the record, every version, its links and their counts, and with them any attached packet, review request and saved robot plan. It cannot be undone from here. Daily database backups keep a copy for 6 days (`src/place/connectRetention.js`), and one made by hand keeps it until that backup is deleted.

## The pilot gate

The decision on whether XIO Connect earns more building time: **at least 3 of the first 5 pilot buildings used every week for two weeks.**

- A building is *used* in a seven-day window if at least one question was answered through any of its links: a tool call that succeeded.
- It *passes* if it was used in each of the last two windows and is not turned off.
- The gate passes when at least 3 buildings pass.

`npm run xio:connect:admin -- gate --weeks 2 --need 3` prints it, and the owner console shows it with each building's weekly counts. Calls made while testing a building count too, so give pilots their links before you test, and read the gate on real weeks.

## Why links now, and sign-in later

A night-shift superintendent will not create an account to find a valve, and both Claude and ChatGPT add a link-only connector in a minute. Per-person sign-in (OAuth 2.1, scoped to one building, revocable per person) is worth building when the gate passes and buildings ask for it. It should come from a hosted identity provider that supports dynamic client registration and refresh tokens, not be written here.

## Code

- `brainsnn-r3f-app/src/server/placeLinks.js`: link format, digest and address
- `brainsnn-r3f-app/src/server/placeConnectorStore.js`: records, versions, links, usage, gate, retention, deletion
- `brainsnn-r3f-app/src/server/placeMcp.js`: `createPrivatePlaceMcpEndpoint`, the private tools and instructions
- `brainsnn-r3f-app/src/server/placeConnectorAdmin.js`: the owner API under `/api/xio-connect`
- `brainsnn-r3f-app/scripts/xio-connect-admin.mjs`: the same operations from a shell
- `brainsnn-r3f-app/public/connect/`: record page, owner console, add page, door card
- `brainsnn-r3f-app/src/server/connectStatic.js`: the production routes for every folder page under `/connect/`; the server serves `dist` with `index: false`, so a new page folder needs an entry here or it ships as a 404 (`src/server/connectStatic.test.js` fails first)
- Tests: `src/server/placeMcpPrivate.test.js`, `src/place/placeSteps.test.js`, `src/server/connectStatic.test.js` (`npm test`); `tests/world/xio-connect-store.test.mjs`, `tests/world/connect-record.test.mjs`, `tests/world/xio-place-schema.test.mjs` (`npm run test:world`). The store tests use PGlite, or real PostgreSQL when `WORLD_PROJECT_TEST_DATABASE_URL` is set.
