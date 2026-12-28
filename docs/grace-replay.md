# BrainSNN Replay with Grace

[Try the hotel with Grace](https://www.brainsnn.com/connect/replay/) · [Review a file in XIO Connect](https://www.xioai.co/#hotel-replay)

Can a hotel make 24 one-way linen deliveries in 35 minutes without calling an employee to move a cart? Grace takes the goal, runs both routes in the same conditions, and shows the difference. A manager can then decide whether to try it on site and compare one reported shift with the forecast.

## Teach a humanoid in Room 101

[Open Room 101](https://www.brainsnn.com/connect/replay/#room-101) and choose **Play lesson**. Grace rehearses five actions with the dexterous hand profile and leaves a guest's phone untouched. Try a simple gripper or an occupied room. Choose a step or drag the timeline to inspect the result. The default instructor and hotel are animated examples.

1. With permission, record one to six distinct actions in a vacant room. Keep the iPhone still, pause between actions and avoid identifying details. Use **Record on iPhone** or **Open video** for a browser-readable recording of 2–180 seconds up to 128 MiB. Try H.264 if a MOV cannot be decoded.
2. Choose the action count. Grace proposes boundaries near pauses. Check the times, label each step, confirm and select **Teach Grace this sequence**. The video plays alongside a humanoid in the example room. Its prebuilt movements follow the reviewed order and timing.
3. Choose **Try another take** from the same camera angle, with the actions in a different order. Grace compares changes in a 4 × 4 grid over time against the first take. Check every suggestion. Camera motion can mislead the matcher and uncertain actions stay blank. Editing or replacing a clip invalidates its review.
4. Switch between **Dexterous** and **Simple gripper** at the same point on the timeline. The two fictional humanoids use different hand geometry and handling assumptions. With WebGL unavailable, the same decisions appear in plan view. Choose **Hear guide** if your browser offers a local English voice. Grace’s written prompts are always available.
5. Choose **Estimate savings** and replace the illustrative CAD assumptions for the demonstrated routine. For a new recording the initial duration comes from the clip. Held tasks stay with staff. The time estimate uses the supported share of the clip and subtracts review time. Only the portion of freed hours that reduces payroll offsets extra staff time, average remote help and the monthly fee. The throughput cap assumes 24 hours with no travel, charging or downtime. Check real volume and overhead in a trial.
6. **Download XIO review** and [open the JSON in XIO Connect](https://www.xioai.co/replay#room-lesson). It contains the step names, timing, coarse pace curves, conditions and simulation results. Both apps recompute each hold and keep hardware authorization off. The cost scenario stays in BrainSNN. The lesson ID does not authenticate the author. A supervised trial is needed to measure real staff time, interventions and cost.

Video and spatial templates stay in the current tab. Clearing or leaving the lesson discards them. The comparison learns reviewed motion examples locally. It does not identify objects independently, train a robot control policy or verify that a surface is clean. The separate worksite exercise requires its own demonstration for staging bricks, sorting packaging and clearing light debris. Unknown materials go to staff.

The read-only `replay_hotel` tool accepts a fictional scenario such as `{"roomLesson":{"profile":"limited","condition":"blocked"}}`. It accepts no recording. Keep `room-study.mjs` identical in BrainSNN and XIO Connect.

## Try the decision in a minute

1. Start in the fictional hotel. Select **Wait for clearance** and watch what the cart does to the direct route. Pick **Let Grace choose**. Follow the detour in 3D or plan view.
2. Try **30 min**. Only 69 of 128 simulated shifts on the detour meet that deadline. The sample trial goes on hold. Restore **35 min** and select **Lost sight**. Grace waits for a confirmed condition even if the earlier plan met its target.
3. Choose **Cart in the way**. Approve the sample trial, fill a fictional shift and compare the result. One intervention on 24 attempts is 4.17 per 100, above the detour forecast of zero. Grace flags the gap when that plan is revisited.
4. Select **Test missing evidence** from Grace’s follow-up. A new simulation holds while obstruction evidence is unconfirmed, keeping the original delivery goal, deadline, budget and staff constraint. The earlier result remains in history. Choose another reviewed condition and get a fresh approval for that scenario.
5. Download the XIO review. Open it in XIO Connect for a read-only comparison. To test a real location, check its floor, robot, start and destination in Site Rehearsal and select **Test this route with Grace**. A site pilot is the next step before acting on an estimate.

## Transfer a CRUMB session with Grace

[Open the handoff exercise](https://www.brainsnn.com/connect/replay/#continuity) with the original 24 deliveries in 35 minutes. A fictional OpenAI and Pudu pairing sees a clear corridor in revision 12. A cart appears during an interruption. Grace checks the saved CRUMB against the revision 13 floor record, rejects the old route and replans with the selected robot width.

1. Pick **Anthropic** and **Keenon** and select **Try the old shortcut**. Even a proposal that echoes the new evidence fails if it follows the old direct route.
2. Choose **Test handoff**. Grace compares the ordered steps, identity, scope, evidence, decision rule and reason with the current scenario. The replacement must support the task and stay within a fictional 650 mm width limit. The hotel planner separately checks geometry and the shift forecast.
3. Choose **Save .crumb** and recheck the file in [XIO Connect](https://www.xioai.co/#hotel-replay). The file carries the current task facts and restrictions for 15 minutes. It carries no approval, model credentials or robot commands.
4. Switch to **Gausium**. That fixture is too wide and lacks the linen handoff capability. Try a stop signal or lose sight of the cart to withhold the exercise. A retained camera hold also prevents CRUMB generation. A new check is required after restoring the demo.

The three provider adapters consume synthetic JSON responses. All robot names label fictional profiles for testing. The dimensions and capabilities are invented for this exercise. A successful check is limited to the proposal under review. The exercise has no effect on the trial, billing or hardware. Private floors and changed goals cannot produce this demo handoff.

## Compare a shift with return trips

Select **Compare staffing** in [Replay](https://www.brainsnn.com/connect/replay/#workforce). Try the suggested fleet, then switch between **Staff only** and **With robots**. Drag the clock or jump to the first queue. Change the staff count, guest traffic, robot count, station, traffic seed or walking speed. A site from Phone to Room can enter through Site Rehearsal after its floor and route are reviewed. A route hold, lost observation, signal failure or route requiring cart removal prevents playback. A missed one-way deadline can still be examined without clearing that hold.

### The example

Two staff, 10 guest crossings a minute, 1.2 m/s walking, 0.5 m/s robot travel, traffic seed 7. The same 28.97 m detour stays in use throughout. The shift requires 24 deliveries by minute 35. In this example the manual team finishes fastest. The benefit to check on site is time released for other work.

| Scenario | By deadline | Final drop | Active staff time | Active cost |
| --- | ---: | ---: | ---: | ---: |
| Two staff, manual | 24 | 14.4 min | 29.35 min | US$14.67 |
| One robot at pickup | 15 | 55.1 min | 4.8 min | US$13.61 |
| Two robots at pickup | 24 | 27.2 min | 4.8 min | US$13.62 |

The two-robot shift frees about 24.6 active staff minutes relative to manual delivery. Active costs exceed the original US$10 budget even though the deadline is met. The difference in cost uses unrounded totals and excludes hardware, taxes, fixed wages, charging, infrastructure, standby and training. It does not establish savings on payroll.

### How Grace schedules the comparison

- The entire active path must be reversible by assumption. The original forecast remains a separate one-way study of 128 shifts with occasional obstruction and turn delays. This comparison uses one fixed path, constant speed, 12 seconds for loading and 12 seconds per drop. No turn delay or intervention is assumed. The deadline counts handoffs. Costs include each return, even after the final delivery.
- Staff load at pickup. For a service relay, a worker carries the bundle 20% of the route and returns to the start. Robot drop-off is assumed unattended. The first available worker serves each load, with a minimum four seconds between starts. Manual workers carry and return themselves. Labour sums busy seconds across workers. Robot cost covers loading through return. Staff and robot time use the plan's hourly rates.
- A repeatable minute of guest arrivals reserves a 1.8 m crossing at 76% of path length. Guests arrive during the first 52 seconds. Units wait for a free window of up to two seconds. Delays count legs that queue, including waits behind other units. The crossing is an assumed scheduling constraint. The planner does not establish reciprocal clearance, multi-agent collision avoidance, passing room or feasible staffing on a real floor.
- Grace tests one to six robots at both stations. The recommendation prioritizes the fewest robots meeting the deadline, then the lowest active cost. It makes no approval, purchasing or dispatch decision. Staff time for normal handling is separate from a request for staff to clear an obstruction.

### Motion, review and model handoffs

**Try a synthetic walk** opens the supplied 31-frame [Blender crossing](world-human-render.md). Play it at quarter speed or move the slider to compare the rendered wrists with the joint track. The labels are geometric visibility references, not model detections. Use [the offline bridge](world-human-native.md) for local BREATH, SCORE and MOTOR files. Scrub the joints and explicitly apply an available walking speed in the 0.5–2.5 m/s range. In-place clips keep the manual setting. The [pose benchmark](world-pose-benchmark.md) separately evaluates synthetic labels, visibility and recovery. The OpenSim worker described in [movement analysis](world-biomechanics.md) remains independent. No muscle estimate controls a staffing decision.

The public MCP tool `replay_hotel` accepts an optional `workforce` object, for example `{"workforce":{"robots":2,"staff":2,"guests":10,"station":"pickup","walkSpeed":1.2,"seed":7}}`. It returns the round-trip comparison separately from the original one-way status and any successor check. It accepts no motion, site data or commands.

**Save XIO workforce review** exports a 15-minute JSON file only for the original hotel route and goal. In XIO Connect, use **Review a Replay file**. The browser recomputes the shift and both CRUMBs before checking the replacement. One CRUMB fixes the hotel route and the other includes the workforce settings and timing verdict. The demo does not authenticate the author. Replacing a simulated profile checks capability and continuity, without recalculating brand-specific physical performance. No source floor, clip, joints, activation data, credentials or approval enter this file.

Keep the shared `workforce.mjs` module in sync with XIO Connect. Tests from the repository root follow.

```sh
node --test tests/world/hotel-workforce.test.mjs tests/world/hotel-continuity.test.mjs
python3 scripts/world_human_bridge_test.py
python3 scripts/world_pose_benchmark_test.py
cd brainsnn-r3f-app
npm run test:run
npx playwright test tests/e2e/grace-workforce.spec.ts tests/e2e/grace-continuity.spec.ts
```

## Use reported outcomes for the next decision

An approved report can show a missed delivery target, a budget overrun, extra staff interventions or higher cost per completion. Grace prompts for evidence before the next trial. An unexpected staff intervention offers an explicit missing-observation test; it holds the simulation without asserting that a real cart actually disappeared. A time or cost discrepancy prompts review of the delivery timestamps, handoff delays, staff time and cost entries before choosing updated assumptions. Aggregate totals alone do not identify the cause or measure an obstacle probability, speed or waiting time. Matching forecasts prompt another condition and review before expansion.

The original decision, outcome and campaign remain intact. A feedback scenario carries the original plan ID, campaign receipt ID, report source and outcome hash. The delivery count, deadline, budget and staff constraint remain the same for linked feedback scenarios. Changing the business goal starts a separate plan. Each changed scenario requires its own review. An older sample history entry can restore inputs and reported lineage, with a new sample decision required. A sample hold stays in the current tab until exported. Private feedback proposals are accepted only from an approved operator report on the same active building version and source floor; duplicate and conflicting plan IDs cannot create a second approval. The server checks the source report and computes the lineage itself. These checks support a bounded business feedback loop using explicit reports and repeat simulations; the platform does not learn new physical parameters from aggregate totals or automatically operate a device.

## Test what stops the robot

Choose **Cart cleared**, start the replay, then select **Stop signal** while the robot is moving. The animation freezes at the last displayed position, the planner withholds the route and the trial cannot be approved. Try the other buttons to simulate losing every camera, disagreement between two position readings, a timeout without handoff or a path that omits the last point of the chosen route. Each test injects one simulated failure. The check compares the proposed coordinates with the route in the campaign receipt.

Download the held XIO review to see the reason in XIO Connect. To try again, select **Restore signals and recheck**. Grace evaluates the original goal again. The animation waits at pickup until you press Play. A missing cart location or an unachievable deadline still holds the trial. These are simulated conditions on the fictional floor. No vehicle model, camera array or physical stop controller is connected.

## Test sensor-driven navigation on the hotel floor

Select **Test the route with simulated sensors** and then **Run both sensor trials**. The engineering check uses the selected hotel body, starting pose, destination, margin and cart condition. It runs two seeded closed-loop trips on the same fictional floor using the [World autonomy loop](world-autonomy-trial.md). One run begins with the reviewed obstacle map; the other begins with known floor limits and keep-outs and acquires its obstacle map from simulated rays. Both use a known start pose and goal, a roof lidar, front and rear depth cameras, A* route updates and an MPPI planar controller. The temporary cart is present in ground-truth geometry but initially absent from either robot's obstacle map.

On the default hotel (seed 7, 10 cm occupancy cells, 48 controller samples), the reviewed-map run reached the handoff in 59.0 simulated seconds with 0.376 m minimum clearance and one blocked-path replan. The run without a prior obstacle map reached in 58.5 s with 0.447 m minimum clearance and 33 blocked-path replans. Select **Drop a new crate during each trip** to add an obstacle ahead at 4.2 simulated seconds: both received the first front-depth return at 4.2 s and replanned at 4.3 s; the reviewed-map run stopped with no route, while the other reached the handoff in 61.8 s. The results are specific to the illustrated floor and seeded simulation.

Both measured trajectories, outcomes, clearance, replans and crate events are shown and downloadable as `brainsnn.grace.hotel-sensor-trial.v1`, tied to the current Grace plan and campaign receipt. Changing the plan or injecting a held signal discards the result and stops the background worker. These are single-trip engineering simulations, independent of shift forecasts and sample approval. Sensor mounting height, ray noise, planar motion and initial pose are assumptions. This exercise does not perform visual identity recognition, GNSS-free localization or real vehicle qualification.

## Test identity when two carts look alike

Select **Test cart identity** and step through seven authored detection frames. A simulated pan camera predicts the next position of the marked cart, limits its pan change, and ranks candidates by position and two appearance features. Per-frame labels change. The matcher retains the marked cart beside a similar one, holds on occlusion, and declines to choose between ambiguous matches. Two consecutive unique sightings and an explicit confirmation are required to restore identity after loss. This exercise uses authored detections and simulated camera angles. The separate sensor trial measures robot motion on the hotel floor. Neither exercise changes the shift forecast or sample approval.

## Review camera evidence and continue across models and robot brands

Open **Test multi-camera tracking**. Three overlapping virtual cameras observe two crossing assets with synchronized timestamps and calibrated floor contacts. The controlled handoff records one traversal in 57.96 simulated seconds, with 122 of 122 reference samples matched and no identity switches. The dropout test loses the original identity and cannot establish a handoff. Select **Review camera evidence with Grace** to retain the source plan and campaign receipt. An unresolved handoff holds a revised simulation with the same delivery goal, deadline, budget and assistance constraint. A confirmed single traversal is separate from the operator-entered whole-shift result. Trial approval is always reviewed independently. Download the original camera report and the XIO review together to compare the reported lineage in XIO Connect.

The external warehouse benchmark uses archived camera contacts from the published synthetic dataset and an independent causal tracker. The final two-view run achieved 69.79% identity F1, 28 identity switches and 0.258 m matched position RMSE. It remains on hold against the 80% identity gate. The [validation evidence and reproducible commands](grace-multicam-validation.md) describe the different conditions and limitations.

Open **Test model and robot continuity**. The same immutable mission, prior reviewed outcome and camera evidence pass through model-independent checks. The recorded local Qwen3 and Gemma3 evaluations preserve both the staff-intervention and camera-dropout review contexts and reject attempts to change the evidence, goal or approval. The browser also compares current JSON and tool-call adapters. Compare actual planning envelopes for KEENON W3 and PUDU FlashBot Max, including an authored tight passage that holds the PUDU profile while the KEENON profile remains viable. Each brand scenario has its own plan and receipt and requires fresh review. See [continuity tests and sources](grace-continuity.md). The public MCP tools `test_hotel_multicam` and `test_hotel_continuity` return the same bounded evidence to the ChatGPT and Claude connector addresses.

## How Grace makes the decision

```mermaid
flowchart TD
    G["Grace receives the delivery goal"] --> S["Sales and service"]
    G --> V["Vision and inspection"]
    G --> O["Operations"]
    S --> E["Engineering and simulation"]
    V --> E
    O --> E
    E --> F["Finance checks shift cost"]
    F --> R{"Does the route meet the goal?"}
    R -->|No or uncertain| H["Hold and explain"]
    H -->|Updated evidence| G
    R -->|Yes| D{"Owner review"}
    D -->|Decline| M["XIO Connect building history"]
    D -->|Approve| A["Record one operator shift"]
    A --> C["Compare forecast and outcome"]
    C --> M
    M -. Reported outcome and next review .-> G
```

The five functions share a single plan. Grace is the principal agent and applies deterministic local rules. The site campaign provides the route geometry, time distribution and receipt. The planner prioritizes a feasible, independent detour, checks the 95th percentile against the deadline and flags spending above the budget for owner review. The cost model counts robot time and expected staff clearance time. Each setting, source floor and receipt contributes to the plan ID. A changed plan needs its own review.

| Matched hotel assumptions | Wait for staff | Detour when blocked |
| --- | ---: | ---: |
| On-time shifts out of 128 at 35 min | 20 | 128 |
| Staff clearances expected per 100 trips | 35 | 0 |
| Distance on the illustrated trip | 17.79 m | 28.97 m |

These are repeatable simulations. The hotel assumes a cart on 35% of trips, a 90-second average clearance, 0.5 m/s travel, a 0.15 m margin, handling time and turns. The loop excludes the return trip. No claims about actual hotel performance, fleet safety or savings follow from this example.

## Interfaces and limits

- The website is the full planner. XIO Connect offers four saved campaign examples and links to matching goals. The [public connector](mcp-connector.md) runs the same fictional scenario with bounded inputs. Use the tool `replay_hotel` or prompt `hotel_linen_run`. It cannot access private trials.
- Typed goals and optional browser dictation support delivery counts, deadlines, budgets, help, route and cart status. Review a transcript before testing. A browser speech provider may process audio. A local clip can track a manually selected cart in a fixed view. A person checks the result before applying it. Losing sight triggers a hold. A clip does not produce metric clearance or control a device.
- Sample decisions stay in the current tab. The XIO review omits layout and notes. A saved simulation includes geometry and can reopen the plan, never its approval. Keep that file private.
- [Private reviews](xio-connect-private.md) require a configured database and owner session. The owner selects a building and checks the observed source. The server recalculates the forecast and checks the building version at every write. Editing the building makes old records stale. The shared owner role does not verify an individual operator. A field result is self-reported. A follow-up proposal can cite its approved source report on the same building version and original goal, with a separately computed simulation and decision.
- Replay does not purchase equipment, dispatch work, issue robot commands or invoke metered inference. Run a supervised trial with a site operator to measure staff interventions, completions, time and cost. Keep the observed result separate from the fictional hotel.

## Regression checks

Run from `brainsnn-r3f-app` with dependencies and Playwright Chromium available.

```sh
npm run build
npm test
npm run test:world
npx playwright test tests/e2e/grace-continuity.spec.ts tests/e2e/grace-model-robot-continuity.spec.ts tests/e2e/grace-multicam-feedback.spec.ts tests/e2e/grace-replay.spec.ts tests/e2e/grace-owner.spec.mjs tests/e2e/grace-cart-lock.spec.ts tests/e2e/replay-entry.spec.ts --workers=1
cd ..
python tests/world/grace_replay_clip_browser_smoke.py
```

## Compare a recorded hotel task

Open [Grace’s hotel task study](https://www.brainsnn.com/connect/replay/#task-trial). Grace is the principal for both the recorded-time comparison and the existing route decision. The local planner uses deterministic rules. No account, model call, device connection or payment is needed.

1. Start with **Try a 2-minute example**. Change the passage to **Narrow passage** to see how the planner treats the two footprints. Switch between the routes and scrub the round trip. The longer staffing simulation below has its own synthetic walking baseline and rates.
2. On an iPhone, select **Record a task** or **Choose video**. Use a continuous 2–180 second clip up to 128 MiB, with permission, showing pickup, handoff and return on a comparable floor. Keep faces, guest details and room numbers out of frame. Choose an H.264 MOV or MP4 if the browser cannot decode your original.
3. Grace compares sampled frames and suggests a handoff when movement surrounds a sustained pause. A moving camera can trigger the same signal. Inspect all three times, choose the task, and confirm. Timing applies to one load. The operator identifies the action and confirms the return. There is no automatic recognition of items, contacts, weight or physical measurements.
4. Adjust deliveries, deadline, budget and staff wage in the main job controls. Enter staffing and robot quotes in the task study. Each brand has separate per-robot hourly, monthly and upfront costs. Do not charge the same fee twice. Zero remote seconds represents autonomous transit. The no-help rule excludes en-route assistance and still allows endpoint loading and receiving.
5. **Download comparison (JSON)** records the current plan, robot-specific receipts, simulated paths, reviewed marks, image-change intervals, video SHA-256 when supplied and cost inputs. Video bytes, audio and filenames stay out of the report. Treat the fingerprint and operating costs as private. **Remove video**, changing sites, reset or leaving the page drops the in-memory recording. Editing a time or task invalidates the study until confirmation. The JSON carries no approval or hardware command.

### What the numbers mean

The staff baseline repeats the reviewed cycle for the requested loads. Workers can carry independent loads in parallel. The last handoff determines on-time delivery. Staff hours and robot runtime include the last return. The fleet model schedules one receiving bay, pickup workers, a separately staffed receiving end, guest crossing delays and remote-help seconds per delivery. Handling time is split equally between pickup and receipt. The model assumes the path is reversible.

| Default sample input or result | Value |
| --- | ---: |
| Deliveries in 35 minutes, per shift | 24 |
| Shifts each month | 90 |
| Staff round trip / handoff | 120 s / 70 s |
| Staff cost at USD 30/h | USD 2,160/month |
| Staff hours freed after handling | 57.6/month |
| Recoverable payroll at 50% | USD 864/month |
| Two robots at USD 3 per active hour, excluding fixed fees | USD 252.28/month |
| Estimated monthly savings | USD 611.72 |
| Extra monthly cost if payroll stays fixed | USD 252.28 |

Both prices are illustrative and equal. The sample assumes zero setup, lease, support and remote fees. Monthly net equals recoverable payroll less robot runtime, lease, support and remote assistance. Additional worker time is charged in full. Year one subtracts fleet setup from twelve months of net. Payback uses positive monthly net. The shift budget compares active work and allocated recurring costs. Grace excludes held, late, over-budget and nonpositive first-year alternatives from the recommendation. The earlier one-way forecast keeps its own hourly rate.

### Evidence and limits

Both profiles reuse the hotel planner with the [KEENON BUTLERBOT W3](https://www.keenon.com/en/product/W3) and [Pudu FlashBot Max](https://www.pudurobotics.com/en/products/flashbot-new) envelopes. The same speed cap applies. The 1.37 m opening is an authored stress test. Map resolution, planner margin and footprint can cause a conservative hold. This does not establish the minimum opening for either robot. The optional pure-pursuit diagnostic uses a bounded unicycle model and checks the rotated footprint at 4 cm intervals. Its trace is illustrative. Real doors, lifts, payload, staff availability, charging, braking and OEM behavior need field checks. No simulated clearance certifies a real route.

The multi-camera hotel experiment and [offline MimicNow comparison](grace-mimicnow.md) remain separate evidence. The phone clip supplies no tactile readings, synchronized wrist data, inferred 3D surfaces or robot policy. No Primatix hardware, proprietary datasets or Apple FLiTo weights are bundled. [Apple’s model terms](https://github.com/apple-aiml-research/ml-flito/blob/main/LICENSE_MODEL) exclude product development.

The public MCP tool `replay_hotel` accepts `taskStudy: "standard"` or `"tight-passage"` for the two-minute example. It returns a summary and a link to the corresponding public controls. It cannot receive a task video, user marks, prices or approval. Local trial IDs bind to review history. The browser recomputes the study before export. The digest supports reproducibility, without authenticating who made a recording.

### Reproduce the checks

From the checkout run `node --test tests/world/grace-task-*.test.mjs tests/world/hotel-*.test.mjs` and `python3 -B scripts/grace_mimicnow_test.py`. In `brainsnn-r3f-app` run `npm test`, `npm run lint`, `npm run build` and `npx playwright test grace-phone-task.spec.ts grace-workforce.spec.ts`. The phone test creates a temporary portrait QuickTime input using FFmpeg with libx264. Browser emulation does not qualify a physical iPhone or a hotel deployment.
