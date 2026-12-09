# Building-scale coordination study — 2026-12-08

Owner asked for the detail of a shared post (`https://lnkd.in/p/g9p8Yjw6`: five AI agents and one reviewer
coordinated an 8-storey MEP model). The owner chose: inside the Workspace trades tool, the engineering loop plus
a detailed 3D view, and rule-based specialists by default with optional AI review.

- Engine: `brainsnn-r3f-app/public/world/building-coordination.mjs`. A synthetic 8-storey office, 5 rule-based
  specialists, a box-envelope reviewer and a priority loop (drainage > ductwork > sprinklers > cold > hot > power > data).
  Default result: 2,780 clashes resolved in 3 rounds, 19,887 components, 13.8 km, all 5 rule checks pass. ~1 s.
- `runParts()` is the single source for the counts and the 3D instances. Keep it that way: the UI claims
  "components drawn and counted", and the smoke checks `data-drawn` on the stage against a Node run.
- 3D: `src/world/building-view.js` takes THREE as an argument (like `src/lib/brand3d.js`), so it is not a three
  importer. `twin-renderer.js` exports `createBuilding`. Putting a three import in it trips `check-three-imports`.
- UI: `building-coordination-ui.mjs` (+ worker), mounted by `trade-coordination-ui.mjs`. Styles live at the end of
  `trade-coordination.css`. Service-worker cache `v92-building-study`.
- AI: `POST /api/world/trade-review/building` with exactly `{consent:true}`. The server reruns the study (memoized),
  and three reviewers comment on the ~3 KB summary. It shares the trade team's limits (`chargeRun`) and the abort
  helper (`settle`). Answers are validated by `validateBuildingCritique` and can never change counts.
- Honesty labels are part of the feature. Synthetic building, rule-based specialists, no hydraulic or code
  calculation, round pipes tested as squares. The reference post's numbers are its own claims, not verified.
- Docs: `docs/building-coordination.md`. CI: "Building-scale coordination study" step in world-builder-checks.
