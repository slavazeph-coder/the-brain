# XIO Verified and the physical context ontology (drafts)

Two drafts and one lookup, all public:

- **The ontology, version 0.1**: the eight kinds of record an agent reads about a building, how they connect, and where each one lives in the record formats that exist today. Page: `https://www.brainsnn.com/connect/ontology/`. File: `https://www.brainsnn.com/schemas/xio.ontology.v0.json`.
- **XIO Verified, criteria version 0.1**: what a water-loss packet must show before the registry may call it verified. Page: `https://www.brainsnn.com/connect/verified/`. The check runs in the browser and on the server: `https://www.brainsnn.com/connect/verified-record.mjs`.
- **The registry**: `GET /api/registry/{id}` answers a record's status, which criteria it meets and why.

**No record is verified, and none can be yet.** The last criterion, photos signed at capture, needs XIO to read and check each photo's Content Credentials (C2PA). That is not built. Until it is, the best a real, complete, reviewed packet can be is unverified with that one gap, and `src/place/verifiedRecord.test.js` holds the check to that.

## The ontology

```
Property → Room → System → Asset → Issue → Evidence → Approval → Action
```

It is a map of what XIO records, not a new format. Each kind lists the fields of `xio.place.v1` or `xio.packet.v0` that hold it today, as JSON pointers, and `src/place/ontology.test.js` fails if a pointer stops resolving in the published schemas. Each kind has a status:

| Kind | Status | Lives in today |
| --- | --- | --- |
| Property | live | `xio.place.v1` |
| Room | partial | rooms of a water-loss packet; the place record has units, not rooms |
| System | partial | shutoffs in the place record; no system record of its own |
| Asset | live | `xio.place.v1` assets and their history |
| Issue | partial | the packet's loss, and history events |
| Evidence | partial | labelled facts, measures, readings and evidence lines; photos are named, not checked |
| Approval | partial | packet approvals, internal owner decisions and the estimator review |
| Action | planned | internal proposals only. No external execution |

The mappings to IFC 4, Brick, IICRC S500, W3C PROV-O, C2PA, schema.org and MCP tool annotations are informative: each names the nearest term, and none is a claim of conformance. The Brick terms were checked against the Brick ontology; Brick has no `Domestic_Water_System`, so the mapping names `Water_System`.

Four rules hold for every kind: every fact has a label; records are labelled, never people; private by default; and no verified context, no agent action. The last one says what actions must cite once they exist. Today it holds because nothing acts.

The source is `brainsnn-r3f-app/src/place/ontology.js`. `npm run build:connect` writes the page and the JSON file, and a test fails if either is out of date.

## The criteria

Checked in order, by `checkPacket(packet, place?)` in `brainsnn-r3f-app/public/connect/verified-record.mjs`:

1. **Passes the full check**: the packet validator, and the building checks when the building record is given. When it is not given, the criterion says the building checks did not run.
2. **About a real loss**: a made-up record, like the Maple Court demo, is never verified.
3. **Nothing open**: every loss fact and size recorded, every spot dry, all equipment out, every approval decided, every evidence line documented.
4. **Reviewed by an estimator**: a named estimator, on a stated date.
5. **Photos signed at capture**: not checkable yet, as above.

Statuses: verified, unverified, revoked and demo; a lookup for an id the registry does not list answers "not listed". A status describes a record and the evidence behind it. It does not say an estimate is right, that a loss is covered, or that anyone is honest, and a test keeps words that judge people out of the status and criteria text.

## The registry

`GET /api/registry/{id}`, no sign-in, `Cache-Control: no-cache`, limited by the general API floor (120 requests a minute per source address).

- `200` with the entry. A packet's entry carries its status, each criterion with `met` and `detail`, fact label counts, approvals by status, the estimator review and `revocation` (always `null` until revocation is built). A building's entry carries its fact label counts and says that criteria version 0.1 verify packets, not buildings.
- `404` with `"listed": false` for any id it does not list.
- `400` for an id that is not 1 to 100 letters, digits, dots, dashes or underscores, or does not start with a letter or digit. The lookup form checks the same rule and sends nothing when it fails.

The form tells the three ways a lookup can fail apart: an answer that is not the registry's (a company filter, a Wi-Fi sign-in page), a registry that is down, and too many lookups. None of them ever reads as "Not listed".

It lists only the records `server.ts` gives it, the made-up Maple Court building and its packet, because no real owner has published a record. It never reads the private building store: an id that only a private link reaches answers exactly like an id that does not exist, and `src/place/registry.test.js` checks the module imports nothing that could reach the store.

```bash
curl -s https://www.brainsnn.com/api/registry/demo-maple-court-loss-2026-12-15
```

## Licences

`brainsnn-r3f-app/src/place/connectLicences.js` holds them, and the pages, the ontology file and the code headers follow it.

- **The ontology and the criteria text**: [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), with credit to XIO AI Solutions (BrainSNN) and a note of what was changed.
- **The check**, `verified-record.mjs`: [Apache 2.0](https://www.apache.org/licenses/LICENSE-2.0).
- **Everything else here**, including `packet-record.mjs` and `place-record.mjs`: MIT, as the repository's README says.

None of them covers the names XIO and XIO Verified. Anyone may run a copy of the check; passing it does not make a record verified, only the registry says that. A copy someone already has keeps its licence if this file changes later.

## Not built

- Reading Content Credentials (C2PA) from photos, so no packet can be verified.
- Publishing a real record to the registry. It needs the owner's consent and a way to withdraw it.
- Revocation. The field exists and is always `null`.
- Rates. The page says so instead of printing a number: there are no verifications to count, so there are no accuracy or false-positive rates.
- Anything that acts. Action is a planned kind with no fields.

## Code

- `brainsnn-r3f-app/src/place/ontology.js`: the kinds, rules, JSON document and a JSON pointer resolver
- `brainsnn-r3f-app/public/connect/verified-record.mjs`: criteria, statuses and the check. `src/place/verifiedRecord.js` re-exports it
- `brainsnn-r3f-app/src/place/registry.js`: the lookup and its Express handler; `server.ts` mounts it at `/api/registry/:id`
- `brainsnn-r3f-app/src/place/renderConnectPages.js`: the Verified and ontology pages; the Verified page prints the registry's real answer for the demo packet
- `brainsnn-r3f-app/public/connect/connect-page.mjs`: the lookup form
- `brainsnn-r3f-app/src/place/testPacket.js`: a real, closed, reviewed packet for tests, filed against `testBuilding.js`
- Tests: `src/place/ontology.test.js`, `src/place/verifiedRecord.test.js`, `src/place/registry.test.js`, `src/place/connectPages.test.js` (run by `npm test`)
