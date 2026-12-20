---
type: project
description: Nav2 site package export in the Workspace, real 404s, llms.txt, sitemap order, pilot questions; prompted by a Kinematic Trees teardown
---

# Nav2 package and site hygiene (Dec 15)

- Prompted by a teardown of kinematictrees.com (KT Store: versioned, SHA-checked robot packages; real 404s; llms.txt). No copying was found: 84 shared five-word phrases, all generic.
- **Nav2 package**: `public/world/nav2-export.mjs`, Workspace Download tab `data-action="nav2-export"`, tests `tests/world/nav2-export.test.mjs`. One Python file (stdlib only) writes `nav2-map.pgm/yaml`, `route-poses.json`, `bt/navigate-route.{jazzy,humble}.xml`, `nav2-params-override.yaml`, `run_route.py`, `README.txt`, `manifest.json` (SHA-256 per file, version `1.0.0+<12 hex>`), and `--verify DIR` checks a folder later.
- Map: 5 cm cells, one-cell occupied border, ROS y = -BrainSNN z, origin `[-0.05, -(nz+1)*0.05, 0]`. Unknown and no-go objects are written occupied on purpose: Nav2 planners pass unknown cells by default.
- Behaviour trees are Nav2's stock `navigate_through_poses_w_replanning_and_recovery.xml` for Humble (BT.CPP 3) and Jazzy (BT.CPP 4), byte-identical except `RemovePassedGoals radius` (half the closest pose spacing, 0.25 to 0.7 m). Poses are thinned to 0.5 m apart so a tiny radius never makes Nav2 turn back.
- `run_route.py` is a dry run unless `--execute`. Real Nav2 run (ROS 2 Jazzy via RoboStack conda, `nav2_bringup tb3_loopback_simulation`, no physics): SUCCEEDED in 84 to 91 s on the sample room's goal route, three runs. Reproduce with `ROS_ENV=<env> tests/world/nav2_loopback_run.sh` (not in CI, about 5 GB). Not run on Humble, on a robot, or with a coverage route end to end. Keep `FORMAT_TESTED` in nav2-export.mjs and the public wording in step with what was actually run; `claims.nav2Executed` stays false because it is about the customer's own export.
- The real run found one bug the stubs could not: BasicNavigator publishes the start pose once and only retries for AMCL, so with any other localizer it was lost and Nav2 aborted bringup after 60 s. `send_start_pose` waits for a subscriber and sends it three times. packages.ros.org has a mismatched HTTPS certificate, so install ROS from RoboStack (conda.anaconda.org) in these containers.
- Manifest `checks.tightestPoint`: the route's minimum clearance beyond the corner circle, using core.mjs `blockers` (square box growth, so it errs tight).
- **Real 404s**: `src/lib/pageStatus.js` reuses the client's `resolveRoute` (moved to `src/app/shellRoutes.js`), `appRoute` and `legacyRedirect`, so the status and the NotFound view cannot drift. Add a standalone router (like `/arena`, `/lab/meshlets`) to `DEDICATED_APPS` or it 404s.
- Sitemap leads with `/`, `/world`, `/world/game.html`, then static pages (`STATIC_PAGES`), then React routes.
- Pilot form: `/world/api.html` shows five pilot questions when "A site pilot" is chosen; `pilotDetails()` folds them into the existing `details` field. No server or schema change.
- Shell cache is `world-shell-front-door-workbenches-v116-nav2-package`.

## Pre-merge qualification and fixes

- A cached planning result now has to match a fresh plan for the current reviewed map and validated robot. A stale route cannot bypass current footprint validation or be bundled with a different site.
- `--verify` compares the entire folder manifest with the original downloaded manifest, then checks its files. Previously an empty or rewritten manifest could declare a changed folder valid.
- `run_route.py` embeds the original navigation-input hashes and checks them before importing ROS. Rewriting a route and its folder-manifest hash cannot bypass that binding. The export contains the complete Apache-2.0 license and upstream/change attribution in `LICENSE.nav2.txt` (9 payload files total).
- `--timeout` is finite and positive and bounds a supervised ROS child process from startup through execution. A timeout requests cancellation and stops that runner after bounded cleanup; it does not prove that an external Nav2 server or physical robot stopped. The report says `TIMED_OUT`, even if startup never became active.
- The loopback recipe cleans up only its own process groups; no broad `pkill` or fallback PID 0. Existing native Jazzy results at commit `accfaa2dfcc638518c660bf14c6cd366bc4c67a8` predate the new guard. `FORMAT_TESTED` records that boundary explicitly; do not describe stand-in tests as a new native Nav2 run.
- Five new failure cases were reproduced against the original code before fixing them. The revised Nav2 suite passed 20/20; application tests 1,185/1,185 plus 73 analysis tests, lint and production build passed. Production HTTP checks passed for real pages, llms.txt and 404/noindex responses.
- `tests/world/nav2-browser-smoke.mjs` exercises production HTTP, desktop/phone pilot fields, actual download, Python verification and dry run. This environment has a Chromium launcher without its binary and the official Playwright browser download returns 403. Run the smoke in CI with its real Chromium fixture before merging; no browser pass is claimed locally.
