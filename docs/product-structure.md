# BrainSNN product structure: one platform, two applications

Status: implemented in PR #343. The code is the source of truth: `brainsnn-r3f-app/public/world/playground-catalog.mjs`
holds the areas, every tool's classification and the deep links. The classification table below is generated
from it.

## Decision

**BrainSNN is one spatial platform with two commercial applications: Renovation and Robotics.** Customers
work in one **Workspace**, organised by application.

- **Developers** build on the same platform through the API.
- **Labs** holds research and experiments, including the Creative Engine. It stays reachable but sits outside the
  commercial navigation.

| Before (PR #343 as first opened) | Now |
| --- | --- |
| "Playground" | **Workspace** |
| Showcase chapters plus a 25-tool "More tools" drawer | **Seven areas, in buyer order:** Renovation · Robotics · Capture · World · Save & share · Developers · Labs |
| Nav: Playground · Creative Engine · API · Lab | **Nav:** Workspace · Renovation · Robotics · Developers, with Labs and the Creative Engine under More |

## The four kinds of tool

| Kind | What it is | Where it lives | Count |
| --- | --- | --- | --- |
| Core platform capability | Capture a real space, build and edit its 3D world, keep results and evidence, govern access | Capture, World, Save & share | 32 |
| Commercial application | Work a buyer pays for, built on the platform | Renovation, Robotics | 18 |
| Developer tool | Build on the platform: API sandbox and explorer, client review, worker kits, exports | Developers | 7 |
| Experimental research | Movement studies, the content engine, brain models, toys, previews | Labs (and two Robotics previews marked "Preview") | 23 |

80 tools in all: World Builder's 53 activities and 27 BrainSNN tools outside it. Every one stays reachable in
three ways:
- from its area in the Workspace bar;
- from Find a tool;
- at its own URL.

Rules for edge cases:
- **Map editing and localization are platform capabilities.** They sit under Robotics because that is where they are
  used, but they are classified as platform.
- **Robot task and pancake previews are research.** They stay under Robotics, labelled "Preview".
- **The processing API guide and the Omniverse export are developer tools.**
- **Rope strike physics is research.**

## Single product versus shared platform with application areas

| | One unified product (everything in one drawer) | Shared platform, distinct application areas (chosen) |
| --- | --- | --- |
| First visit | A renovation buyer meets robots, ad-copy checks and toys | Each buyer starts in their own application area |
| Sales and pricing | One undifferentiated offer | A per-application offer (renovation review, robot site-to-sim) on one platform price |
| Investor story | Many features, unclear market | One engine with two markets: platform leverage you can see in the product |
| Cross-application work | Easy | Equally easy: one workspace, one world, one workbench, one search |
| Cost | Lowest | Low: one catalogue re-grouped; no separate apps or logins |
| Risk | Reads as a junk drawer; the Creative Engine dilutes the spatial thesis | More names to keep consistent (one glossary, below) |

**Why the shared platform wins.** It keeps the one real advantage of a single product: one world shared by every
tool, so a walk feeds renovation and robotics alike. It also gives buyers and investors a market they can name.
The content engine moves to Labs. It is a different product line, and showing it beside renovation and robotics
blurs both stories.

## Naming

| Name | Means | Do not use for |
| --- | --- | --- |
| BrainSNN | The company and the platform | A single tool |
| Workspace | The one place customers work: `/world/`, the bar, the workbench | Marketing pages |
| World Builder | The capability that builds and edits the 3D world (the World area and its pages) | The whole product |
| Renovation | The application for renovation teams, building owners and AEC reviewers: model against scan, as-built change, equipment, project review | Robotics features |
| Robotics | The application for robot teams: routes, capabilities, autonomy and fleet trials, Arena challenges, test pricing | Building review |
| Developers | The API, its sandbox, client review and worker kits | Consumer tools |
| Labs | Research and experiments, including the Creative Engine and the toys | Anything sold today |

## Navigation

**Every site link leads into the Workspace.** Each nav entry, homepage door and footer link opens its tool or area
there. A plain click on a link inside a tool page that leads to another tool does too (`src/app/workspaceLinks.js`).
The standalone URLs still work for bookmarks, new tabs, sharing and search.

**Site header:**
- Brand
- Workspace → `/world/`
- Renovation → `/world/?area=renovation`
- Robotics → `/world/?area=robotics`
- Developers → `/world/?open=developer-platform`
- More, which holds:
  - Labs → `/world/?area=labs`
  - Creative Engine → `/world/?open=creative-engine`
  - Agent Lab → `/world/?open=agent-lab`
  - Robot arcade → `/world/?open=move-blocks-with-a-robot-arm`
  - Photo and video studio → `/world/?open=photo-video-studio`
  - Robot test pricing → `/world/?open=robot-test-pricing`
  - Review → `/world/?open=review-office`
  - Evidence → `/world/?open=held-out-evidence`
- The call to action, **Walk a space** → `/world/?open=walk`

**Inside the Workspace,** a site link from a tool's page (its nav, a door, a call to action) switches the workbench
to that tool instead of loading the whole Workspace again inside the frame (`openSiteLink` in
`src/app/navigation.js`, `window.brainsnnWorkspace.open` in `public/world/app.mjs`).

**Homepage doors:**
1. Walk a space → `/world/?open=walk`
2. The workspace → `/world/`: "One verified 3D model of your space, with renovation and robotics tools on top."
3. Developers → `/world/?open=developer-platform`

The lead copy names both applications.

**Workspace bar:** the order is Renovation, Robotics, Capture, World, Save & share, Developers, Labs.
- Each area opens on two or three core tools, and "More tools" expands the rest.
- Cards from outside World Builder show their family: Content engine, Lab or Toys.
- Phones have no area row; Find a tool searches every tool there, and area links still open their panel.

**Deep links:**
- `/world/?area=renovation|robotics|capture|world|share|developers|labs` opens that area.
- `/world/?open=<slug>` opens a tool in the workbench.

Both are allow-listed in `src/world/worldRoute.js`. Unknown values open nothing.

**Workspace page:**
- Title: "BrainSNN | Workspace".
- Heading: "BrainSNN Workspace".
- Lead: "One verified model of a space for renovation and robotics."
- Back links on tool pages read "← Workspace".
- Page kickers that name the World Builder capability stay.

**Labs page:** "Labs: research and experiments, separate from the renovation and robotics products."

## What did not change

- Every standalone URL (`/app`, `/agent-lab`, `/walk/`, `/platform/`, `/arena/…`, `/world/*.html`) and every earlier
  `?open=` slug.
- The six showcase chapters and the video tour.
- The Creative Engine itself. It is one click further away: More → Creative Engine, or Workspace → Labs.

## Implementation

One map is shared across the game, the Workspace and every tool page: see `docs/one-space.md`.

| Piece | Files |
| --- | --- |
| Areas, classification, composition, deep links | `public/world/playground-catalog.mjs` (`AREAS`, `siteTools`, `classifyTools`, `workspaceChapters`, `areaFromQuery`) |
| Bar names and icons | `public/world/studio.mjs` (`CHAPTER_SHORT`, `CHAPTER_ICONS`), `studio.css` |
| Wiring and `?area=` | `public/world/app.mjs`, `src/world/worldRoute.js` |
| Site nav, homepage, footer, 404, Labs page, in-page tool links | `src/app/navigation.js` (routes, `openSiteLink`), `workspaceLinks.js`, `FrontDoor.jsx`, `PublicNav.jsx`, `AppShell.jsx`, `AnalyzerApp.jsx`, `LabIndex.jsx` |
| Doorway: a deep link starts its tool before the 3D world | `public/world/doorway.mjs`, `studio.mjs` (`frame.dataset.doorway`) |
| API guide in the developer platform's register | `public/world/api.html`, `api-guide.css` |
| Names and release markers | `public/world/index.html`, `src/world/WorldHome.jsx`, `src/lib/routeMeta.js`, `.github/workflows/brainsnn-app-deploy.yml`, `brainsnn-live-verify.yml` |

## Acceptance checks

| Check | What it covers |
| --- | --- |
| `tests/world/studio.test.mjs` | Area order and kinds; every tool in exactly one area (80); the content engine and toys only in Labs, never in an application area; slugs, deep links and area aliases |
| `tests/world/sandbox-route.test.mjs` | `?area=` and `?open=` forwarding and rejection |
| `tests/world/site-links.test.mjs` | Every routed link in the site opens a real tool or area; the click router matches the catalogue |
| `tests/world/playground_browser_smoke.py` | Built server, 1440/1280/390 px: the bar shows the seven areas in order on one row at 1440 px; Labs opens the Creative Engine without its site chrome; `?area=renovation` and `?area=robotics` open their tools (phones too); unknown areas and slugs open nothing |
| `tests/world/studio_browser_smoke.py` | Each area opens on its core tools and expands to the rest |
| `tests/world/browser_smoke.py` | The site nav reads Workspace, Renovation, Robotics, Developers |
| `tests/world/layers_browser_smoke.py` | All site routes, including Labs |

## Open decisions for the owner

1. **Spin out the Creative Engine?** The alternative is a separate brand or domain instead of Labs. Labs is the
   reversible step.
2. **Pricing:** one platform subscription plus per-application packages (Renovation review, Robotics site-to-sim
   pilot), matching the existing pilot offer.
3. ~~**Homepage headline**~~ Decided 30 Nov 2026: the owner set the core promise as rapid video capture to a digital
   twin and plans, used by companies in any industry through the API. The headline is now "Film a space. Get its
   digital twin and plans." and names renovation, real estate and robotics. Replaced 22 Dec 2026 by the
   [north star](north-star.md): video capture is how a building gets its record, not the promise itself.
4. **Real estate as a third application area?** It is named in the copy, but the Workspace bar still has two
   application areas. Adding one moves tested layout (seven areas fit one row at 1440 px).

### Positioning since 30 Nov 2026

One core capability, many buyers: **video in, measured digital twin and plans out** (scaled with one tape
measurement; DXF and IFC plans; USD/glTF scenes), in the Workspace or through one API. Renovation, real estate and
robotics are the named starting points; every other industry comes in through the API. The copy claims no speed: the
time from upload to twin has not been measured end to end on production hardware.

## Classification of every tool

### Commercial application (18)

| Tool | Workspace area | Opens | Access |
| --- | --- | --- | --- |
| Test your robot’s capabilities | Robotics | `layer:robotcapability` | Has an example |
| Run a practice route | Robotics | `section:robot-setup` | Has an example |
| Explore a street | Robotics | `section:robot-setup` | Has an example |
| Compare routes and robots | Robotics | `tab:test` | Needs a map |
| Watch simulated sensors and steering | Robotics | `/world/autonomy.html#view` | Has an example |
| Compare routes between robots | Robotics | `/world/fleet-learning.html#record` | Has an example |
| Find a cart with five senses | Robotics | `/world/sense-trial.html` | Simulated example |
| Move blocks with a robot arm | Robotics | `/arena/index.html` | Has an example |
| Review a batch of route tests | Robotics | `/world/fleet-evaluation.html#sample` | Has an example |
| Manage scan-to-BIM projects | Renovation | `layer:bimworkbench` | Needs processing |
| Make a building model | Renovation | `section:unified-workspace` | Needs processing |
| Compare a model with its source | Renovation | `/world/facility.html#facility-example` | Has an example |
| Review what changed in a building | Renovation | `/world/asbuilt.html#asbuilt-example` | Has an example |
| Review moving equipment | Renovation | `/world/twin.html#twin-example` | Has an example |
| Prepare a project review | Renovation | `project:review` | Needs a model |
| Request a site pilot | Robotics | `/world/api.html#site-pilot` | Pilot offer |
| Plan a gym floor | Robotics | `/arena/gym-pilot.html` | Has an example |
| Robot test pricing | Robotics | `/arena/index.html#campaigns` | On this device |

### Core platform (32)

| Tool | Workspace area | Opens | Access |
| --- | --- | --- | --- |
| Change the map | Robotics | `tab:world` | On this device |
| Review robot position | Robotics | `layer:localization` | Needs setup |
| Prepare a map from LiDAR | Robotics | `layer:localization` | Needs processing |
| Inspect photo and video depth | Capture | `layer:depth` | Has an example |
| Explore the showroom | Capture | `#showroom` | Has an example |
| Add photos or a walkthrough | Capture | `tab:capture` | On this device |
| Explore one photo in 3D | Capture | `tab:capture` | Needs a photo |
| Find things in a photo | Capture | `tab:capture` | Needs a photo |
| See depth with two photos | Capture | `layer:stereo` | Preview · Has an example |
| Open a StereoSplat export | Capture | `layer:stereo` | Preview · Needs files |
| Build 3D from overlapping views | Capture | `studio:processing` | Needs processing |
| Check the scale and camera views | Capture | `tab:capture` | Needs a result |
| Find where a photo was taken | Capture | `tab:test` | Needs processing |
| Pick and move objects | World | `layer:scanedit` | Preview · Has an example |
| Reuse an object in another room | World | `layer:scanedit` | Preview · Has an example |
| Try a preview lamp | World | `layer:scanedit` | Preview · Has an example |
| Inspect points, splats or meshes | World | `/world/splat.html#asset` | Needs files |
| Try different layouts | World | `layer:scanedit` | Preview · Has an example |
| Repair a selected area | World | `layer:repair` | Needs processing |
| Find your results | Save & share | `section:unified-workspace` | On this device |
| Team, access and audit log | Save & share | `/platform/#/team` | No key needed |
| Security and trust | Save & share | `/trust/` | Public page |
| Review notes and observations | Save & share | `tab:understand` | On this device |
| Open saved projects | Save & share | `/world/projects.html` | Needs a workspace key |
| Save a map and its route evidence | Save & share | `tab:evidence` | Needs a map |
| Save drawings and building files | Save & share | `section:unified-workspace` | Needs a result |
| Make a share video of a map | Save & share | `tab:evidence` | Needs a map |
| Record a walk through the scene | Save & share | `/world/splat.html#camera-tour` | Has an example |
| Replay the original camera path | Save & share | `tab:evidence` | Needs processing |
| Browse all tools and models | Save & share | `section:systems` | On this device |
| Walk a space with your phone | Capture | `/walk/` | On this device |
| Photo and video studio | Capture | `/scan` | On this device |

### Developer tool (7)

| Tool | Workspace area | Opens | Access |
| --- | --- | --- | --- |
| Prepare an Omniverse package | Save & share | `section:unified-workspace` | Needs processing |
| Read the processing API guide | Developers | `/world/api.html` | On this device |
| Developer platform | Developers | `/platform/` | No key needed |
| API explorer | Developers | `/platform/#/explorer` | No key needed |
| Client review | Developers | `/platform/#/projects` | No key needed |
| Run a ten-episode evaluation | Developers | `/arena/evaluation-setup.html` | Needs setup |
| Connect a site scan worker | Developers | `/arena/site-scan-worker.html` | Needs setup |

### Experimental research (23)

| Tool | Workspace area | Opens | Access |
| --- | --- | --- | --- |
| Make a robot task | Robotics | `layer:robottask` | Preview · on this device |
| Cook a pancake | Robotics | `layer:robottask` | Preview · on this device |
| Watch a moving 3D scene | Labs | `layer:open4dgs` | Has an example |
| Line up your camera clips | Labs | `layer:open4dgs` | Needs files |
| Check a camera setup | Labs | `layer:biomechanics` | Has an example |
| Review human movement in video | Labs | `/world/movement.html#trial-demo` | Has an example |
| Compare human and robot motion | Labs | `layer:motion` | Needs files |
| Analyse an OpenSim model | Labs | `layer:biomechanics` | Needs processing |
| Agent Lab | Labs | `/agent-lab` | Has an example |
| Check a draft before publishing | Labs | `/app` | On this device |
| Compare two drafts | Labs | `/app/compare` | On this device |
| Review office | Labs | `/office` | On this device |
| Held-out evidence | Labs | `/evidence` | Has an example |
| All lab experiments | Labs | `/lab` | On this device |
| Poke the brain | Labs | `/play` | Simulated example |
| Experiment arcade | Labs | `/arcade` | Simulated example |
| Powder lab | Labs | `/lab/powder` | Simulated example |
| Rendering lab | Labs | `/lab/meshlets/` | Preview · on this device |
| Rope strike physics | Labs | `/arena/deformable/` | Has an example |
| Video research | Labs | `/coherence` | Has an example |
| Fool the detector | Labs | `/toys/fool-the-detector` | Simulated example |
| Draft duel | Labs | `/toys/draft-duel` | Simulated example |
| Defend the brain | Labs | `/toys/defend-the-brain` | Simulated example |
