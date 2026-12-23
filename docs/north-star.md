# North star

> **Ask the building. Get an answer you can check.**

BrainSNN keeps one checked record of a building: what is there, how we know, and what is still missing.

Status: 22 December 2026.

## The number: records relied on

Count a building record when all three are true:

1. A customer paid for it.
2. Someone made a decision with it. An estimator priced the job, a hotel let the robot start, a manager sent the right
   contractor.
3. Nobody had to come back to us first for a missing photo, reading or measurement.

A packet for a job that is already closed cannot change a decision, so it does not count.

Do not count visits, sign-ups, game stars, demo runs, downloads, tools shipped, or records of made-up buildings.

The early sign is the [pilot gate](xio-connect-private.md#the-pilot-gate): at least 3 of the first 5 pilot buildings used
every week for two weeks. This repository is public, so keep the running count somewhere else.

## Three questions, one record

| The question | Who pays for the answer | Where to try it, on a made-up example |
| --- | --- | --- |
| Can the robot get through? | Hotels and robot teams | [The hotel with Grace](https://www.brainsnn.com/connect/replay/) |
| What is this claim still missing? | Restoration companies | [A water-damage packet](https://www.brainsnn.com/connect/restoration/) |
| When was the boiler last serviced? | Building owners and managers | [Maple Court](https://www.brainsnn.com/connect/) |

In a private pilot, the claim packet and the robot trial are both tied to one version of the building's record. When the
building changes, the old packet is withdrawn and the old robot plan is marked out of date
([private buildings](xio-connect-private.md)). Protect that: an answer must not outlive the facts behind it.

It is not one file yet. Robot routes are planned on a World map, while equipment and service history sit in
`xio.place.v1`.

## How to use it

- **Choosing work:** do the work that gets the next record relied on sooner.
- **The front page:** the line above comes first, then the three questions. New tools, games and demos go below them.
- **Free things:** the game, the connector, the schemas and the prompts are free because they bring people to a record.
- **Words:** say observed, estimated or unknown. Do not say verified until a record can meet the
  [verified record criteria](xio-verified.md).
- **Names:** one product faces the public, and it is Grace. BrainSNN is the engine behind her ([naming](NAMING.md)).

## Where the line appears

| Place | File |
| --- | --- |
| Homepage first screen | `brainsnn-r3f-app/src/app/FrontDoor.jsx` |
| Page title and search description | `brainsnn-r3f-app/index.html`, `HOME` in `src/lib/routeMeta.js` |
| Picture on a shared link | `brainsnn-r3f-app/public/og-image.png`, made by `scripts/build-og.mjs` |
| Footer | `src/app/PublicNav.jsx` |
| Installed-app card | `public/site.webmanifest`, `metadata.json` |
| README and llms.txt | `README.md`, `brainsnn-r3f-app/public/llms.txt` |

The words live in `src/lib/northStar.js`. A test fails when one of these places says something else:
`src/lib/northStar.test.js` for the app, and `tests/world/north-star.test.mjs` for the README, this file and the two
workflows, because production tests the app folder on its own. No test reads the picture: run
`node scripts/build-og.mjs` after changing the words. The deploy check and the live check look for the page title and the
marker `building-record-v1`, so change those two workflows in the same pull request.

Still telling an older story: the headline on `/companies/` ("Real spaces. One spatial intelligence API.") and the main
button in the menu ("Play the robot game").
