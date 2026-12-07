# One product: look and clarity audit

Status: 30 November 2026. Measured with a headless browser on the production build: 18 public surfaces at 1440 px,
the changed ones also at 390 px. Before/after screenshots are in the session that produced this change.

## What the audit found

| # | Finding | Evidence | Fixed here? |
| --- | --- | --- | --- |
| 1 | **Two colour schemes.** The homepage, developer platform, API guide, trust and status pages were light; the Workspace, Walk, Labs, Arena, Agent Lab and every tool page were dark. The main path (Home → Workspace → Developers) flipped three times. | Page background luminance per surface | **Yes**: every page now uses the one dark register (`docs/brand-layer.md`, "One register"). The platform keeps an optional light theme behind its theme button. Two tool pages were still light (Robot handshake lab and Refill bay) and moved to the dark register on 7 December. |
| 2 | **Header drift on the static pages.** API guide and trust headers measured 89 px against the site header's 78 px; the status page had its own shorter link list. | Header height and link text per surface | **Yes**: one header markup and spacing (81 px, within the border of the React header), and the More menu lists Security and trust and Status. |
| 3 | **Off-brand primary actions.** Agent Lab used mint `#a4ede5` with 4 px corners; Walk used orange. | Computed style of each page's primary button | **Yes**: both use the brand cyan pill. Rule written down: page actions are cyan pills, tool controls are rounded rectangles. |
| 4 | **Two names for one place.** Navigation says Workspace; inside it, "Back to playground", "Try this part in the playground", "Playground video tour", "How to play" and the frame titles said playground. | Visible strings | **Yes**: Workspace throughout ("How it works" for the help button). Recorded video transcripts keep what the film says. |
| 5 | **No first step in the Workspace.** The title said what it is, not what to do first. | First screen at 1440 px | **Yes**: three numbered steps under the title (Capture, Check, Use it). |
| 6 | **Each app has its own top bar.** Walk, the developer platform, Arena, Agent Lab, the Creative Engine, saved projects and the tool pages keep their own bars. They share the mark and a way back to the Workspace, but not one structure. | Header element per surface (8 kinds) | **Yes (7 Dec)**: every standalone tool page and the three React apps (Agent Lab, Creative Engine, photo and video studio) open with the same thin bar: brand mark, where you are, and the way back to the Workspace (`docs/one-space.md`). Each app keeps its own controls in a second row; Agent Lab no longer draws a second brand. Walk, the developer platform and Arena keep their own bars: each is a full app with its own navigation and already leads back. |
| 7 | **The Workspace front is dense.** Before the 3D world: hero actions, the area bar, the studio header with two selects and Run a route, then six tabs. "Save & share" is both an area and a tab. | First screen at 1440 px | **Yes (7 Dec)**: on screens 1400 px and wider, the robot and world pickers, Run a route and the tool tabs share one row, so the world starts 65 px higher at 1440 px (507 px, was 572 px). Keyboard order is unchanged. Narrower screens, larger text and an open picker keep the two rows. The tab is now **Download**; Save & share stays the area name. |
| 8 | **Labs sits inside the product.** 23 of the 80 tools are research and toys, reachable from the same Workspace as the paid applications. | `docs/product-structure.md` | No: owner decision 1 in that document (spin out the Creative Engine). |
| 9 | **The homepage headline speaks to robot teams only** ("Test a robot in it"). | Homepage | No: owner decision 3 in `docs/product-structure.md`. |
| 10 | **Small leftovers.** Page backgrounds differ slightly between the React pages (`#06060a`) and the static pages (`#0b0f15`); static pages fall back to the system sans when Inter is not installed. | Computed styles | **Yes (7 Dec)**: every page sits on `#06060a` (`--b-dark-bg`), and its `theme-color` matches. The first pass moved the site pages, the developer platform and Arena; a sweep of all 48 pages then found 20 tool pages on their own navy grounds (`#05070b` to `#101722`), the homepage at `#0a0e13` and Agent Lab at `#090f13`. Those moved too. Nine tool pages did not load the brand layer at all and six loaded it before their own stylesheet; all now load it last, and `tests/world/brand-coverage.test.mjs` fails if a page drifts. Inter is self-hosted with the brand layer (`/brand/fonts/inter-latin-wght-normal.woff2`, one variable file, 48 KB), so the static pages get it too, and the React app no longer fetches it from Google. |

## The guided tour (added the same day)

The owner asked for "all features in one playground like a game, or an interactive demo with access to all features".
A game with 80 tools is still 80 tools, so the demo is a guided path through the product's loop instead:
`public/world/tour.mjs` opens six real tools in order (capture, digital twin, plans, renovation check, robot route,
save and API) with a "Show me" button, progress dots and a finish screen that hands over Find a tool. It adds no
features of its own; every step opens the tool a customer would use. Start it from "Take the tour" on the homepage
or the Workspace, or link `/world/?tour=1`. Tests: `tests/world/tour.test.mjs` and the playground smoke.

## Plain words (added the same day)

The owner asked that "a 6 to 90 year old would understand the moment they open the website". The first screens now
say what BrainSNN is in a child's words: "Film a room. See it in 3D." with three picture steps (Film it, See it in 3D,
Use it) and one big "Try it now" button that starts the tour. Business detail moved below the first screen.
`tests/world/plain-language.test.mjs` scores the homepage first screen, the Workspace intro and every tour step:
Flesch-Kincaid grade at most 6 and no industry words (digital twin, DXF, IFC, API, metric, pipeline...). The homepage
first screen went from grade 4.9 with four jargon words to grade 1.2 with none.

## The room in real 3D (added the same day)

The owner did not like the flat boxes in "Change your space" and asked for a real 3D environment. The Workspace map
is now a lit three.js room (`src/world/room-renderer.js`): floor, low cut-away walls, shadows, and furniture that
looks like what its name says. Shelves hold boxes; equipment cabinets have doors and status lights; sofas, beds,
tables, chairs, kitchen units, appliances, baths, screens and stairs each have their own shape. These are the
names RoomPlan and BrainSNN maps use. A robot drives the route, which is drawn as a flat ribbon through every route
point: dim ahead of the robot, bright behind it. The old smoothed tube cut corners on long cleaning routes and drew
shortcuts the robot never took. The camera fits the whole room to any screen.

What it is not: a physics simulation. It draws exactly the planning map, and every visible part stays inside the
object's footprint and height (`tests/world/room-renderer.test.mjs` checks that for every shape). MuJoCo already runs
where physics matters (the robot task views and the Arena's deformable scenes); adding it here would make the map heavier without changing a
single route. Moving scenes over time ("4D") are in Labs (`open4dgs`). "5D" has no meaning we could build.

The owner then asked for Genesis World. It runs in Python, not in a browser, so it cannot draw this room. It now
does the job it is good at: the Download tab offers **Download a physics test for Genesis World**, one Python file that
rebuilds the reviewed room and drives the robot along the route with mass and contacts, then reports what it touched.
Verified in Genesis World 1.5.0; see `docs/genesis-world-export.md`.

Cost: the bundle is about 200 KB compressed (197 KB gzip). It is cached by the service worker with the rest of the Workspace and
works offline. Without WebGL, or with `/world/?view=map`, the Workspace keeps the flat map.

## One game and one page for companies (1 December)

The research the owner asked for found the game already existed in pieces. `docs/robot-game.md` describes the result:
- **The game:** "Can the robot get through?" is now the homepage's first screen and Play is the main button.
- **For companies:** one page for the API, the pilot, the sandbox, security and status.
- **Labs:** out of the menus, one footer link away as Research.

## One space (7 December)

One map is now shared by the game, the Workspace and every tool page (`docs/one-space.md`). The robot game's rooms open
in the Workspace. All 32 standalone tool pages show the same thin space bar, with a way back. Six floor-map tools read
the space on their own pages: autonomy, shelf inventory, factory line, fleet learning, the developer platform's planner
toy and the Arena site test.

## The global bar and the Workspace front (7 December)

- **One bar for the apps.** Agent Lab, the Creative Engine and the photo and video studio now open with the tool pages'
  bar in app mode (`docs/one-space.md`). The photo and video studio dropped its old site header and "World Engine" back
  link. It had been called "Capture studio" in some menus and "photo and video studio" in others; it is now "Photo and
  video studio" everywhere.
- **One row before the world.** At 1440 px the Workspace showed the room name, then the pickers and Run a route, then
  the six tabs, each on its own row. They now share one row under the room name. It is CSS only
  (`workspace-surface.css`), so the order of controls for keyboards and screen readers is unchanged.
- **Download, not Save & share.** The tab that downloads the map, drawings and route evidence is called Download. Save &
  share remains the area that also holds saved projects, team access and the trust page.

## Next, in order

1. **The two owner decisions** above (Labs, homepage headline).
2. **Walk, the developer platform and Arena** could take the app bar too. They are full apps with their own navigation
   that already lead back, so it would add a second bar on top. Revisit only if visitors get lost there.

## How this is checked

- `node --test tests/world/*.test.mjs`, `npm test` and lint.
- axe WCAG 2.1 AA: 0 violations on the homepage, Workspace, developer platform, API guide, trust, status, Walk and Agent
  Lab at 1440 and 390 px, with no horizontal overflow and no console warnings.
- Browser smokes: playground, studio, layers, Walk, showcase, World shell (offline reload on cache v67) and platform.
- Since 7 December: the one-space smoke checks the app bar on the three React apps. The studio smoke checks the one-row
  front at 1440 px and its two-row fallbacks (open picker, larger text); the robot setup and unified Workspace smokes run
  below 1400 px and check the two-row front.
- Since 7 December: `tests/world/brand-coverage.test.mjs` checks that every page loads the brand layer last and that
  every `theme-color` is `#06060a`. A sweep of the computed page ground on 48 pages finds `#06060a` everywhere except
  the street export template, which is transparent by design.
