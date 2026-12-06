# BrainSNN on Hugging Face

Two public repositories on the `slavazeph` account. Neither holds a model, a capture or anything from a customer.

| Repository | What it is | Source in this repo |
| --- | --- | --- |
| [datasets/slavazeph/brainsnn-practice-rooms](https://huggingface.co/datasets/slavazeph/brainsnn-practice-rooms) | Twelve authored rooms with a robot, a goal and BrainSNN's route (or the reason there is none), each with its Genesis World map, plus one Genesis runner for every row. | `huggingface/dataset/` |
| [spaces/slavazeph/brainsnn-robot-game](https://huggingface.co/spaces/slavazeph/brainsnn-robot-game) | A static Space that shows the robot game from brainsnn.com in a frame, with links to the dataset and to For companies. | `huggingface/space/` |

## Why these two, and nothing else

- **The game** is the one BrainSNN surface that works for a stranger in a minute, and Spaces are where people browse
  robotics demos. The Space frames the live page instead of copying it. It is always the current version, and its
  events carry `embed: "huggingface"`, so the funnel shows what Hugging Face brings.
- **The dataset** gives robotics people something to download and run: known answers for checking a planner, a
  simulator setup or a route-comparison tool, and a working Genesis World script per room.
- **Not the website, the API or models.** The site needs its server, database and storage; the API is the product;
  BrainSNN trains no models worth publishing. Real captures are not published: there is no face or number-plate
  blurring yet.

## The dataset

`scripts/huggingface/build-dataset.mjs` makes both data files from the code the site runs:

- the game's levels and rules (`public/world/game-core.mjs`);
- the planner (`core.mjs`);
- the Genesis exporter (`genesis-export.mjs`).

```bash
node scripts/huggingface/build-dataset.mjs           # rewrites huggingface/dataset/data and genesis
node scripts/huggingface/build-dataset.mjs --check   # exit 1 if the committed files are out of date
```

- **Rows.** The scored game levels each have a starting room. Where the player has to change something, they also
  have the room after the shortest winning moves (the ones the browser smoke plays). Then the Workspace sample room is
  driven to its far corner by each of the five robot sizes.
- **Reproducible.** `DATASET_DATE` fixes the export time, so the files are byte-for-byte the same on every run. Bump it
  only when the rooms change on purpose.
- **Kept current.** `tests/world/huggingface.test.mjs` fails if a change to the game, the planner or the exporter
  changes a row and the files were not regenerated.
- **The runner.** `genesis/run_room.py` is the Workspace's own Genesis download, with the embedded map swapped for a
  lookup of the row named on the command line. It was run in Genesis World 1.5 on CPU:
  - `game-first-start` finished its 7.8 m route in 26.5 s simulated, at most 0.08 m off the route, touching nothing;
  - `game-fit-solved` finished 10.2 m in 19.7 s, at most 0.22 m off, touching nothing;
  - a row without a route and an unknown id are refused with exit code 1.
- **Card.** `huggingface/dataset/README.md` is the dataset card. It says plainly that the rooms are authored, not
  captured, and that a pass is not a safety result.

## The Space

The Space is static: `huggingface/space/index.html` is one full-height frame of
`https://www.brainsnn.com/world/game.html?from=huggingface` with a short footer.

Hugging Face shows a static Space as its page on `huggingface.co`, framing the app on `*.hf.space`. The app then frames
the game, so the game's page must allow both as ancestors. The server makes exactly one exception to same-origin
framing (`src/server/securityHeaders.js`, `FRAMEABLE_PAGES`):

- **`/world/game.html`** drops `X-Frame-Options`, which cannot name another site, and sends
  `frame-ancestors 'self' https://huggingface.co https://*.hf.space` with the usual `base-uri` and `object-src` rules.
- **Every other path keeps the same-origin rule**, including the game's scripts, look-alike paths and `/game`. Only an
  exact path match counts.

Inside a frame, the game opens links to the rest of BrainSNN in a new tab. Those pages refuse to be framed, so in the
frame they would only show an error. Links within the game (levels, anchors) stay in the frame.

**Tests:**

- **`src/server/securityHeaders.test.js`:** the exception covers exactly that path and nothing else.
- **`tests/world/huggingface.test.mjs`:** the Space frames that exact page, and the policy allows both Hugging Face
  hosts.
- **`tests/world/robot_game_browser_smoke.py`, against the real server, in Chromium:**
  - a pretend Space page on an `hf.space` host frames the game, and it loads;
  - "For companies" opens in a new tab;
  - the view event carries `embed: "huggingface"`;
  - a stranger's page cannot frame the game;
  - the Space host cannot frame `/companies/`.
- **`tests/world/live-site-check.mjs`:** after a deploy, checks the same headers in production.

## Updating the Hugging Face copies

The repositories are not synced automatically. After changing the rooms, run the generator, then upload
`huggingface/dataset/data/rooms.jsonl`, `huggingface/dataset/genesis/run_room.py` and the README that changed, with the
Hugging Face CLI or the website. Then compare sizes, or download and compare hashes. The Space only changes if its own
page or card changes.

## Not done here

- **Real captures** stay off Hugging Face until face and number-plate blurring exists and the owner of each space has
  agreed.
- **A Space with its own copy of the game** (playable even if brainsnn.com is down) would need the room renderer bundle
  uploaded too. The frame is enough for now.
