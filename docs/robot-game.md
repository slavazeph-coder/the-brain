# The robot game: "Can the robot get through?"

Status: 1 December 2026. Page: `/world/game.html` (short link `/game`). Homepage button: **Play**.

## Why it exists

The owner asked for BrainSNN as one game a 6- to 90-year-old understands at once, plus one API to sell. The research
behind this (private report, 30 November) found that the game already existed in pieces (Robot Missions, "Let it
try", the tour) under about 80 tools. This page reassembles those pieces into one loop. It adds no new product claims.

**The loop:** pick a room, change one thing, send the robot, earn up to three stars. Then share it, or see it for work.

Every star is a number the BrainSNN planner (`core.mjs` `routeWorld`) computed in the browser: whether the robot
reached the goal, how long the route was, how much floor it can reach. Nothing is a physics or safety result, and the
page says so in its footer.

## Levels: one product feature each

| Level | What the player does | What it teaches | Stars |
| --- | --- | --- | --- |
| 1. First run | Press Go | A robot route on a checked map | Reach the kitchen; route under 9.5 m and 8.5 m. The first press wins all three. |
| 2. Make room | Move the moving boxes out of the doorway | When the room changes, the route changes | Route 1, 5 and 9 m shorter than at the start (17.1 m). Four presses win three stars. |
| 3. Will it fit? | Move the rolling shelf so a wide delivery robot fits | A route made for this robot's size | Reach the back door; route under 14 m and 11 m. Four presses win three stars. |
| 4. Before and after | Rearrange furniture so the robot can clean more floor | Compare a room before and after a change | +0.5, +1.5 and +2.5 m² of floor the robot can reach. Three presses win two stars. |
| 5. Your own room | Film a room or add photos | Capture | None: it opens Walk or the capture tools. The room stays a preview until one length is checked. |
| 6. Do it for real | See what companies get | The API and the pilot | None: it shows the two real API calls that save this room to a project, the sandbox, and "Ask us to check a site". |

Each level opens when the one before is done. Progress stays in the browser (localStorage).

## How it is built

- **`public/world/game-core.mjs`:** the rules, with no DOM. It covers:
  - the rooms and levels;
  - moving objects (on the floor, never overlapping, start and goal kept clear, fixed things stay put);
  - scoring from planner numbers;
  - progress;
  - challenge links;
  - the API recipe.
- **`public/world/game.mjs` and `game.html`:** the page.
  - **Room drawing:** the three.js room (`room-renderer.js`) where WebGL works, and the flat map elsewhere or with
    `?view=map`.
  - **Moving things:** tap something, then use four large arrows (or the keyboard). The arrows move it the way it looks
    on screen, whichever way the view is turned. Both renderers expose `screenPoint()` for this.
- **Challenge links** (`#c=…`): these carry only the level, the moves and the route length. A friend opens the level's
  starting room with the record to beat, and can choose to see the sender's room.
- **Events** go to `/api/events`:
  - names: `robot_game_viewed`, `_run`, `_level_completed`, `_level_opened`, `_reset`, `_challenge_shared`,
    `_challenge_opened`, `_for_work_opened`, `_link_opened`;
  - both allowlists list them (`src/lib/eventSink.js`, `src/lib/analytics.js`);
  - nothing about the room leaves the browser;
  - in a frame, every event also carries `embed`: `huggingface` or `frame`.
- **On Hugging Face** ([docs/huggingface.md](huggingface.md)): a static Space frames this page, the one page the server
  lets another site frame. Inside a frame, links to the rest of the site open in a new tab.

## The rest of the change

- **Homepage:** "Can the robot get through?" with **Play** and **For companies**. Three picture steps: Move things,
  Send the robot, Win stars. The rest of the homepage is unchanged. The title and description changed to match
  (`routeMeta.js`, `index.html`). Since 22 December 2026 the homepage opens with the [north star](north-star.md) and
  the game is its second section.
- **For companies** (`/companies/`, and `/business` redirects to it): one page covering:
  - one site and its five outputs;
  - a recipe for each industry (robotics, renovation, real estate);
  - the fixed-fee pilot, with no price published;
  - the developer sandbox and guide;
  - security and status;
  - what a checked site is not.
- **Menus:** Play is the main button and For companies is in the bar. Labs, Creative Engine, Agent Lab, Robot Arena,
  Robot test pricing, Review and Evidence are out of the menus and out of the command palette. Their pages keep their
  addresses, and the footer links to them as **Research**. The static pages (API guide, trust, status) carry the same
  header.

## Tests

- **`tests/world/robot-game.test.mjs`:**
  - every level starts where its story says;
  - every scored level can be won by moves a player can make (searched over every placement);
  - forged outcomes score nothing;
  - the movement rules hold;
  - challenge links round-trip, and tampered ones are refused;
  - progress is sanitised;
  - the API recipe matches the OpenAPI paths;
  - the page wiring, the menus and the companies page (with no prices) are checked.
- **`tests/world/robot_game_browser_smoke.py`** plays every level by clicking and tapping, on desktop and phone sizes:
  - it picks furniture on the canvas;
  - it checks each arrow moves things the way they look;
  - it opens a challenge link in a new page;
  - it checks levels 5 and 6, that progress survives a reload, no sideways scrolling, and the companies page;
  - against the real server, in Chromium, it checks that a Hugging Face page can frame the game and other sites cannot.
- **`tests/world/huggingface.test.mjs`** keeps the Hugging Face dataset in step with the game and checks the Space.
- **`tests/world/plain-language.test.mjs`** now scores the six level texts too (grade 6 at most, no industry words).

## Not done here

- **Accounts, leaderboards, daily rooms, voting:** these wait until about 1,000 game starts a week justify them
  (report).
- **Hallway tests:** five children and five people over 65 still need to play it.
- **Moving the unrelated services out:** GT3, the mission market and brand-brain still run in this web service. That
  is a Railway change for the owner.
- **"Find a tool" in the Workspace** still lists Labs tools, and the Workspace area bar still has Labs.

## Follow the robot

Open [the practice room](https://www.brainsnn.com/world/game.html?practice=make-room&camera=follow)
and press **Go**. Select **Follow** before or during a run to switch between
the room and a low view behind the robot. Use **Pause** to inspect a turn,
**Resume** to continue or **Finish** to see the score. Choosing **Turn** or
**From above** leaves Follow. Starting again cancels the active animation.

The [speed cues described by Daniel Davis](https://lnkd.in/p/gwH-VfEE)
informed the view. A second camera trails the path, widens its field of view
and banks slightly. The tapered tracks and lines near the frame edges fade
on braking. The map fallback follows the same points. Reduced motion skips
the animation, and hiding the tab pauses it.

The clock compresses the route into the existing game duration. The robot
travels along the exact planned line segments. Only its heading is smoothed.
The distance readout is route progress. Planning, room dimensions, clearances
and star thresholds are independent of playback. For timestamped observations
use [Fleet History](https://www.brainsnn.com/world/fleet-history.html).
