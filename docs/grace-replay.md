# BrainSNN Replay with Grace

[Try the hotel with Grace](https://www.brainsnn.com/connect/replay/) · [Review a file in XIO Connect](https://www.xioai.co/#hotel-replay)

Can a hotel make 24 one-way linen deliveries in 35 minutes without calling an employee to move a cart? Grace takes the goal, runs both routes in the same conditions, and shows the difference. A manager can then decide whether to try it on site and compare one reported shift with the forecast.

## Try the decision in a minute

1. Start in the fictional hotel. Select **Wait for clearance** and watch what the cart does to the direct route. Pick **Let Grace choose**. Follow the detour in 3D or plan view.
2. Try **30 min**. Only 69 of 128 simulated shifts on the detour meet that deadline. The sample trial goes on hold. Restore **35 min** and select **Lost sight**. Grace waits for a confirmed condition even if the earlier plan met its target.
3. Choose **Cart in the way**. Approve the sample trial, fill a fictional shift and compare the result. One intervention on 24 attempts is 4.17 per 100, above the detour forecast of zero. Grace flags the gap when that plan is revisited.
4. Download the XIO review. Open it in XIO Connect for a read-only comparison. To test a real location, check its floor, robot, start and destination in Site Rehearsal and select **Test this route with Grace**. A site pilot is the next step before acting on an estimate.

## Test what stops the robot

Choose **Cart cleared**, start the replay, then select **Stop signal** while the robot is moving. The animation freezes at the last displayed position, the planner withholds the route and the trial cannot be approved. Try the other buttons to simulate losing every camera, disagreement between two position readings, a timeout without handoff or a path that omits the last point of the chosen route. Each test injects one simulated failure. The check compares the proposed coordinates with the route in the campaign receipt.

Download the held XIO review to see the reason in XIO Connect. To try again, select **Restore signals and recheck**. Grace evaluates the original goal again. The animation waits at pickup until you press Play. A missing cart location or an unachievable deadline still holds the trial. These are simulated conditions on the fictional floor. No vehicle model, camera array or physical stop controller is connected.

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
    M -. Prior result for this plan .-> G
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
- [Private reviews](xio-connect-private.md) require a configured database and owner session. The owner selects a building and checks the observed source. The server recalculates the forecast and checks the building version at every write. Editing the building makes old records stale. The shared owner role does not verify an individual operator. A field result is self-reported. It informs the next review without retraining a model.
- Replay does not purchase equipment, dispatch work, issue robot commands or invoke metered inference. Run a supervised trial with a site operator to measure staff interventions, completions, time and cost. Keep the observed result separate from the fictional hotel.

## Regression checks

Run from `brainsnn-r3f-app` with dependencies and Playwright Chromium available.

```sh
npm run build
npm test
npm run test:world
npx playwright test tests/e2e/grace-replay.spec.ts tests/e2e/grace-owner.spec.mjs tests/e2e/replay-entry.spec.ts --workers=1
cd ..
python tests/world/grace_replay_clip_browser_smoke.py
```
