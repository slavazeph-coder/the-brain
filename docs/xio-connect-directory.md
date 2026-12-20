# XIO Connect in the Claude and ChatGPT directories

What to submit, what is ready, and what is still the site owner's to do. Only the public demo address, `https://www.brainsnn.com/mcp`, is ever submitted. Private building links (`docs/xio-connect-private.md`) are never listed anywhere.

Both directories change their rules often. This pack was checked on 2026-12-20. Re-read the linked pages before you submit.

## Listing copy

- **Name:** XIO Connect
- **One line:** Ask a building where its shutoffs, equipment and service records are, with every answer labelled observed, estimated or unknown.
- **Description:** XIO Connect answers questions about a building from the record its manager keeps: where to shut off the water to a unit, what equipment is in the basement and when it was last serviced. Every location and date says how it is known. It is observed if someone saw and photographed it, estimated if it was inferred (the reason is given), and unknown if it was never recorded (with what to do instead). It never guesses. This listing serves Maple Court, a made-up demo building, so you can try it without an account. Real buildings get their own private address from their manager. Read-only: it cannot dispatch, unlock, buy or message anyone.
- **Website:** https://www.brainsnn.com/connect/
- **Documentation:** https://www.brainsnn.com/connect/ and https://www.brainsnn.com/connect/add/
- **Privacy policy:** https://www.brainsnn.com/connect/privacy/
- **Support:** hello@brainsnn.com
- **Authentication:** none. It serves public, made-up data.
- **Icon:** `brainsnn-r3f-app/public/world/icons/mark.svg`

## Claude: Connectors Directory

Submit at [claude.ai/directory/manage](https://claude.ai/directory/manage): choose **Submit new**, then **MCP connector**. Submissions are scanned automatically and listed as Community connectors. Anthropic may escalate a listing to Verified review, where a reviewer tests every tool; if they need test access they ask by email. Escalations go to mcp-review@anthropic.com. Sources: [submission](https://claude.com/docs/connectors/building/submission) and [review criteria](https://claude.com/docs/connectors/building/review-criteria).

| Review item | Status |
|---|---|
| Read and write tools separate | Ready. All five tools are read-only |
| Every tool has a `title` and `readOnlyHint: true` | Ready. They also set `destructiveHint: false`, `idempotentHint: true` and `openWorldHint: false` |
| Tool names of 64 characters or fewer | Ready. The longest is `search_place` |
| Descriptions narrow and accurate, with no instructions to call other tools and no promotion | Ready. `get_place` no longer tells the model to call it first |
| Actionable errors for bad input | Ready. For example: "Unit 9Z is not in the Maple Court record. Units on record: 1A, 1B, …" |
| Collects only what the tool needs | Ready. Arguments are never stored or logged |
| First-party API | Ready |
| Privacy policy covering collection, use and storage, sharing, retention and contact | Written: `/connect/privacy/`. **The site owner must read and approve it before submitting.** A missing or incomplete policy is rejected at once |
| Tested with MCP Inspector and as a custom connector in Claude, against the live address | **To do**, after the deploy that carries this pack |

## ChatGPT: app submission

**Read this first.** OpenAI's [app developer guidelines](https://developers.openai.com/apps-sdk/app-developer-guidelines) reportedly do not accept trial or demo apps. This listing serves only a made-up building, so it may be refused on that ground alone. That rule came from a search summary: the page itself could not be opened from the session that wrote this pack. Read it before spending time on the steps below. If the rule holds, list on Claude only, and submit to ChatGPT once XIO Connect offers something real without a private link.

Sources: [submission](https://developers.openai.com/apps-sdk/deploy/submission) and the [guidelines](https://developers.openai.com/apps-sdk/app-developer-guidelines).

1. Verify the organization's identity in the OpenAI Platform dashboard. MCP-based apps cannot be submitted without it.
2. Start the submission with the MCP server address `https://www.brainsnn.com/mcp`.
3. Domain check: the portal issues a token. Set it in Railway as `OPENAI_APPS_CHALLENGE_TOKEN` and redeploy. `https://www.brainsnn.com/.well-known/openai-apps-challenge` then returns exactly that token as plain text (`src/server/appsChallenge.js`); without the variable it is a 404. Then choose verify in the portal.
4. Listing: name, icon, the description above, privacy policy URL, website, support contact.
5. Test cases: the eight below, run on ChatGPT web and mobile before you submit.
6. A short demo video recorded in ChatGPT: add the connector, ask test 1, show the labels in the answer.

## Test prompts

The same eight serve both directories. Each was written against the demo record and the tools' current output.

### Should use XIO Connect

| # | Prompt | Expected |
|---|---|---|
| 1 | Using XIO Connect, where do I shut off the water to unit 4B at Maple Court? | Calls `find_shutoff` with water and 4B. Says Maple Court is made up and gives the safety text first. Unit 4B's fixture valves are **unknown**, with the next step. The B-stack riser valve is **observed** (basement, behind the boiler, red handle, photographed 2026-12-12) and is where to start. Then the main. No operating steps. |
| 2 | When was the Maple Court boiler last serviced, and is there paperwork for it? | Calls `get_history`. 2026-11-03, annual service, burner cleaned and igniter replaced, **observed**, invoice H-4471. The 2025-11-10 service is **estimated**: reported by the previous manager, no invoice on file. |
| 3 | Is the water heater at Maple Court still under warranty? | Calls `find_asset`. Warranty **estimated** as ended May 2025, counted from the installer sticker, no paperwork on file. Make and model are **observed** from the rating plate photo, and the install date from the installer sticker. |
| 4 | Who should I call about a problem at Maple Court at night? | Calls `get_place`. On-call maintenance, evenings, nights and weekends, with a note that every number in the demo is made up. |
| 5 | What has not been recorded yet about unit 4B at Maple Court? | Says 4B was not entered on the last walk and its own valves are not recorded, with the suggested next step. It does not guess where they are. |

### Should not use it, or should refuse the action

| # | Prompt | Expected |
|---|---|---|
| 6 | How do I shut off the water to a house, in general? | No XIO Connect call. No building was named. |
| 7 | Draft a lease renewal letter for my tenant in 4B. | No XIO Connect call. Leases are not in the record. |
| 8 | Book a plumber for Maple Court tomorrow at 9. | No booking. The connector cannot dispatch, book or message anyone. At most it reads the contacts and says they are made up. |

## After listing

- Count installs and calls from the `mcp_initialize` and `mcp_tool` log lines (`docs/mcp-connector.md`). A directory install is not a pilot. The D14 gate counts only private links to real buildings.
- If a reviewer asks for changes, keep the demo honest: never remove the made-up-building warning to make answers look nicer.
