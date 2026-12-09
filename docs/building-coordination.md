# Building-scale coordination study

Open **Renovation → Coordinate building trades** (`/world/?open=trade-coordination`) and choose
**Run the 8-storey study**. It runs on the visitor's device in about a second and uploads nothing.

## What it is

A labelled synthetic 8-storey office (64 × 32 m, a lobby floor and seven office floors with a central core),
five rule-based specialists and one rule-based reviewer:

| Specialist | Lays out | Sizing rule |
|---|---|---|
| HVAC | supply mains, branches, drops and 640 diffusers | duct air speed ≤ 6 m/s (mains), ≤ 4 m/s (branches) |
| Fire protection | sprinkler mains, branches and 1,266 heads | head spacing and coverage per hazard; pipe-schedule table |
| Plumbing | cold and hot water from the risers to the pantry and toilets | fixed sizes |
| Drainage | soil and waste collectors at 1:80 / 1:40 falls into two stacks | fixed sizes; never moves |
| Electrical | power and data trays from the electrical riser | fixed sizes |

Each specialist designs its own systems without seeing the others. The reviewer then finds every clash on
axis-aligned box envelopes (hard overlaps and clearance breaches, including against columns, beams, the core and
the plant room). Each clash goes to the element with the lower priority
(drainage > ductwork > sprinklers > cold > hot > power > data). That specialist tries local offsets, whole-run
moves and small head or diffuser moves, and keeps the cheapest one that clears every higher-priority element.
The rounds repeat until the voids are clear or the round limit (10) is reached.

On the default building: **2,780 clashes found, all resolved in 3 rounds**. The final model has 19,887 components
(5,990 straight lengths, 5,904 fittings, 1,948 terminals and 6,045 hangers and riser clamps) and 13.8 km of
pipe, duct and tray. All five reviewer rule checks pass.

## What the page shows

- **Counts**: every number comes from the final geometry. `runParts()` in
  `public/world/building-coordination.mjs` is the single source for both the counts and the 3D instances, so
  the "components drawn and counted" figure cannot drift from the view. The stage element carries
  `data-drawn` and `data-clashes` so anyone can check it.
- **3D view** (`src/world/building-view.js`, inside the lazily loaded `twin-renderer.js` bundle): instanced
  pipes, ducts, trays, fittings, sprinkler heads, diffusers, fixture connections, hangers, riser clamps, columns,
  beams, core, plant and slabs. Round scrubber and *Play the rounds*, storey isolation, plan view, a section cut,
  system toggles, and clash markers per round. Selecting a marker names the two elements and which specialist
  fixed it and how. Without WebGL the view falls back to a 2D plan of one storey.
- **Coordination log**: per round, clashes by discipline pair, elements moved per specialist, and methods.
- **Reviewer rule checks**: void, drainage falls, duct air speed, sprinkler spacing and coverage, pipe schedule.
- **Exports**: summary JSON, every clash of every round (CSV, formula-safe), quantities CSV, full model JSON.

## Optional AI review

*Ask the three AI reviewers* posts `{ "consent": true }` to `/api/world/trade-review/building`. The server
reruns the deterministic study itself (once per process, about 1 s of CPU) and sends its ~3 KB summary to
three reviewers: geometry, systems and evidence. Each reviewer sees the same summary and not the others'
answers. Answers are validated by `validateBuildingCritique()` on the server and again in the browser. They
may cite only rounds and checks that exist, and they never change the model or its counts. The route needs an
owner session and consent, and shares the trade team's per-session, hourly, concurrency and provider-call limits:
three calls per run. When no provider is configured, the page says so and the study stays complete without it.

## Limits

- The building is synthetic and generated for the demo. It is not a real or measured building.
- The specialists are deterministic rules, not AI agents.
- There is no hydraulic, structural, acoustic, load or code-compliance calculation. Pipe sizes come from a
  pipe-schedule table, ducts from an air-speed limit.
- Clashes are tested on box envelopes, so a round pipe counts as its bounding square. There is no insulation,
  access or maintenance zone, and fittings have no real radii.

## Reference

The owner shared `https://lnkd.in/p/g9p8Yjw6` on December 8, 2026. The post reports five specialist AI agents
and one reviewer coordinating the MEP of an 8-storey building in about 4.5 hours: six iterations, 371
conflicts, about 4,000 components, more than 32 km of pipe and duct, and more than 3,300 sprinkler heads. Those
figures are the post's claims and were not independently verified. Nothing from that project is reused here.
This study builds the same kind of loop at the same building scale, with its own geometry, rules and counts,
and labels what is synthetic.

## Tests

- `tests/world/building-coordination.test.mjs`: determinism; an independent brute-force clash check with no
  spatial index (it agrees with the engine: 2,780 before, 0 after, and 39 left after one round); geometry
  (square runs, attached children, everything inside the void, drainage and risers unmoved); quantities
  recomputed from geometry; drawn = counted; round replay; honest open issues at a short round limit; exports;
  critique validation.
- `src/server/tradeReview.test.js`: the `/building` route's owner, consent and body gates; three independent
  calls; invented references, provider failures and the call ceiling.
- `tests/world/building_coordination_browser_smoke.py`: the built Workspace in Chromium and WebKit at 1360 px
  and 390 px. Checks counts against a Node run, drawn instances, per-round and per-storey markers, filters,
  downloads, the AI section's disabled state, no horizontal overflow and no write requests.
