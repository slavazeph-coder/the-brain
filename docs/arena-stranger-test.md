# Robot arcade: stranger test and fixes (2026-12-08)

The test: open the robot arcade (`/arena/`) as someone who has never seen BrainSNN. Arrive from the homepage, try every
control and every menu, and do it on a desktop and a phone. Note what you can't reach and what you can't understand.
A scripted Chromium walk did the clicking. Its screenshots and JSON stayed out of the repo.

## What a stranger hit

Can't reach, or dead ends:

1. **The arm was below the fold.** The homepage's "Robot Arena" link opens the arcade inside the Workspace. A Rope strike
   banner, the hero and the robot and model pickers came first. On a phone the arm started 1,213 px down.
2. **The quick picks led to a wall.** Panda π₀.₅ and the other picks switch to "Connect worker". Nothing said what a
   worker is, and the unsupported-pair message read "This pair needs a matching execution profile".
3. **Locked run was disabled with no reason.**
4. **The More menu and footer went somewhere else.** Review, Evidence and Lab are the text-review tools, not robots.
   "More tasks" opened agent tasks (refund authority, bug hunt), not robot tasks.
5. **The body preview depends on live.mujoco.org.** Where that host is blocked, the frame stays blank with no
   explanation.
6. **The worker setup page opened with "BrainSNN authoritative LIBERO worker"** and 2,500 words of setup detail.

Hard to understand:

7. **Three names:** "Robot Arena" on the homepage, "Robot arcade" in the title and nav, and "Robot testing" under the
   logo.
8. **The hero said "Choose a robot and a model"**, but the demo arm needs neither, and it is the only thing that runs
   without setup.
9. **On a phone, "Scroll to zoom" doesn't apply.** There is no wheel, and the canvas had no pinch zoom.
10. **On a phone the model picker was cut off** ("Choose a mode").
11. **A ~290 px empty band sat under Run on desktop.** The viewport was fixed at 450 px and the inspector column is
    taller.
12. **A trail smeared behind the moving arm.** The canvas keeps its drawing buffer for evidence capture. A comment had
    swallowed the `gl.clear` call that wipes each frame, so every frame painted over the last.

## What changed

| # | Fix | Where |
|---|-----|-------|
| 1 | A **▶ Run the demo arm** hero button scrolls to the arm, starts it and focuses the canvas. Rope strike moves below the arcade. | `experiment.js`, `index.html` |
| 2 | Quick picks say "need a worker (your own simulator)". The worker panel opens with "What is a worker?". An unsupported pair says so plainly and offers **Keep practising**. | `arena-workspace.js` |
| 3 | The practice note and the button's title say locked runs need a connected worker. | `arena-workspace.js` |
| 4 | More: Robots & models, Rope strike, Run a ten-episode test, Set up a worker, Workspace, and Agent tasks (labelled "text tasks, not robots"). Footer: Set up a worker, Workspace. | `index.html`, selection browser test |
| 5 | The body preview names its host and links to it in a new tab. | `arena-workspace.js` |
| 6 | The worker guide opens with "Set up a physics worker" and one paragraph on what a worker is. The engineering title becomes an H2. The kit zip is unchanged. | `robotics/arena/scripts/build-worker-kit.py` |
| 7 | One name, **Robot arcade**: homepage link, home buttons, route meta, Workspace text and two page navs. | React app, `public/world/` |
| 8 | The hero says the demo works now with nothing to install, and what a real model needs. | `experiment.js` |
| 9 | Two-finger pinch zoom on the canvas. The hint reads "Pinch to zoom" on touch screens. | `arena-workspace.js`, CSS |
| 10 | Robot and model pickers take the full width under 480 px. | `experiment.css` |
| 11 | On desktop the viewport grows to fill the stage. A ResizeObserver redraws it while paused. | `arena-workspace.css`, `arena-workspace.js` |
| 12 | `gl.clear` restored. `tests/world/arena-3d-clear.test.mjs` runs the real renderer against a recording fake WebGL and checks every frame clears colour and depth before drawing. It fails on the old code. | `arena-3d.js` |

The Workspace service worker cache moves to `v91-arcade-name`, since `showcase-features.mjs` and the Workspace page
changed.

## Checked

- Every Arena CI suite passed locally: `check-arena.cjs`, 91 Python tests, the worker contract, and the inspector,
  selection, campaign, pricing, analysis and deformable browser suites. The regenerated worker kit matches its source.
- `node --test tests/world/*.test.mjs` (1,239), `npm test` (73) and lint all pass.
- The showcase, layers, autonomy and fleet-learning smokes pass.
- axe WCAG A/AA found 0 violations on the arcade, both pair states, the homepage and the Workspace, at 1440 and 390 px.
- Browser checks:
  - The desktop band under Run is 0 px.
  - The phone model picker is 324 px wide.
  - A CDP two-finger pinch zooms without orbiting.
  - The hero button runs the arm on a phone, on desktop and inside the Workspace frame.

## Left open

- **Pricing.** The pricing page shows a "Gross margin (% of price)" input to visitors. Whether customers should see it,
  and which pack to default to, are owner decisions. The code is unchanged.
- **Black square.** In headless Chromium a black square shows at the top right of the viewport. It isn't in the canvas
  pixels, and it goes away when the small sensor canvas is hidden, so it looks like a software-renderer compositing
  artifact. Nobody has checked on a real GPU.
- **Footer text** is 9 px and low contrast.
- **The page has two Run buttons**: one in the stage header and one in the transport bar.
