# Grace and the hotel minibar rollout

Start at `/connect/installation/` via XIO Connect or the hotel linen replay. The browser runs the planner locally. No paid inference, model account, order, work request or robot connection is needed.

## Try a 100-room change

The example uses ten floors of a fictional hotel. Open any room to see its closest constraint, survey reference, competing options and model limits. The cabinet is an illustration. Its rendered clearances must never be used as survey data.

| Step | What to look for with the example inventory and rates |
| --- | --- |
| First pass | 74 standard units, 16 compact spares, six proposed changes and four missing views |
| Recheck | Room 304 needs its air gap, 604 its door travel, 904 its depth and 1204 its approach. These four rooms clear the standard model in the revised survey. |
| Decision | 16 moves at C$45 plus six changes at C$650 total C$4,620 and 26 additional crew hours. The comparison allows C$650 and three hours for each of the 22 exceptions. |
| Delivery | The assigned unit in 1208 is an M40. An M30 arrives. The first check leaves 99 simulated passes. |
| Recovery | The corrected unit, new example photo reference and inspector entry satisfy the review rules. Both attempts remain in the export. |

The C$9,680 difference is a modelled allowance comparison. A custom solution may need access changes beyond the quoted cabinet work. Equipment, standard installation costs, crew availability, taxes and lead times are excluded. The exercise makes no schedule or savings guarantee. Try a cap of C$4,619, or remove all spares, to see the approval hold.

### Independent fault tests

Expand **Try 100 fault tests**. Twenty cases per stage inject a bad input or situation into phone capture, clearance checks, allocation, approval or inspection. Each test exercises a specific rule again with corrected inputs. The JSON export includes the results after the tests run. Test numbers use the same room labels as the rollout to aid navigation. They are separate scenarios. A passing test does not establish physical suitability.

The demo-only read-only MCP tool `plan_hotel_installation` accepts optional `stage` (0–4), `room`, `stock` and `budget`. Compare room 1208 at stages 3 and 4. Private building links do not expose the tool. The tool cannot access the local survey tab.

## Work with a separate survey

1. Choose **My survey** and identify the room and source. Select a clearance before importing a BrainSNN two-pass phone span. For example, select the opening and import the original `brainsnn.phone-span.v1` file from the measurement tool. Supply a separate file for each span. The pilot accepts 0.20–5 m. Small gaps need independent measurement. Leave unknowns blank.
2. The existing phone validator checks tracking, camera separation, agreement between the two passes and applicable depth residuals. Accepted readings remain estimates. The form rounds down to integer millimetres. A manual edit drops the corresponding phone reference. Matching views cannot rule out common scale bias.
3. Enter the applicable stock, budget, project rates and seven minimum clearances for both models. M40 and M30 are aliases for a standard unit and a smaller spare. Replace all example specifications and retain the actual product documentation. Use a qualified site review for ventilation, serviceability, electrical requirements, transport and changes to the cabinet.
4. The planner first assigns standard fits. It prioritizes compact stock for rooms without an eligible cabinet alteration, then for rooms where a spare lowers cost or saves time at equal cost. Inventory is interchangeable and the change allowances are fixed in this pilot. Proposed modifications require site review. Missing inputs, inaccessible rooms and budget overruns block sign-off.
5. Record the independent survey review and existing manager approval. For each selected room enter the observed room, model, serial, inspector, completion photo and all checks. The register rejects mismatches, reused serials, repeated image fingerprints and incomplete checklists. It cannot inspect photo contents or authenticate a person.
6. Export before closing the tab. Keep the original files in approved storage. The local JSON holds names, timestamps, references, readings and file digests. It contains no photo bytes or raw camera poses. Loading the file rebuilds the plan and replays the recorded actions. Changing a reviewed plan requires a new review. File digests assist comparison and do not establish provenance or prevent forgery.

The site register is a local self-report. It cannot issue a work authorization, certify as-built conditions or verify code compliance. Its physical validation and hardware command flags remain false.

## Reproduce checks

From the repository root run `node --test tests/world/grace-installation-*.test.mjs tests/world/site-links.test.mjs`. From `brainsnn-r3f-app` run `npm run test:run`, `npm run lint` and `npm run build`. The generated Connect page comes from `src/place/renderConnectPages.js` through `npm run build:connect`.
