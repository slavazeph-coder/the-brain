# One space

Status: 7 December 2026. One map is shared by the robot game, the Workspace and every tool page. A person no longer
exports a map from one tool and imports it into the next.

## What the review measured first

The Workspace lists 99 tools. Before this change:

| Where the tool runs | Tools | Shares the Workspace map |
| --- | --- | --- |
| Inside the Workspace page (tabs, layers, panels) | 44 | Yes, the page's own map |
| Its own page, opened in the Workspace frame | 41 | 3 could ask the Workspace for its map, and only inside the frame (shelf inventory, factory line, and autonomy through the explicit save) |
| React routes (Labs, photo and video studio) | 14 | No |

The robot game, which is the homepage, was not in the Workspace list, and its rooms could not reach the Workspace.
36 tool pages carried their own top bar, and once a tool was open in its own tab, nothing led back to the Workspace.

## How it works now

`public/world/space.mjs` holds the contract. The space is a BrainSNN World v1 map, read in this order:

1. **Inside the Workspace tool frame:** the Workspace's map, read live (`window.brainsnnWorkspace.exportFactoryMap`).
2. **This browser tab:** `sessionStorage` key `brainsnn.space.v1`. The Workspace writes it whenever its map changes
   (`apply()` in `app.mjs`), and every page and frame in the tab reads it. It ends when the tab closes.
3. **The explicit save:** "Save map in this browser" (`localStorage` key `brainsnn.world.v1`). It is read here, never
   written.

Only the map is shared: floor size, objects and robot start. Photos, videos, worker tokens and project credentials never
go into the space. Nothing about the space is uploaded.

| Piece | What it does |
| --- | --- |
| Workspace | Publishes its map as the space. On arrival it reopens the space this tab already had. It does not do this for the guided tour, which starts from the example. |
| Robot game | "Open this room in the Workspace" (under *For work: the numbers*) sends `/world/?room=<code>`. The code is the game's own challenge code, so only its authored rooms and legal moves can arrive this way. Inside the Workspace frame the room opens in place. The game is now in the Workspace list, under Robotics. |
| Space bar (`space-bar.mjs`, `space-bar.css`) | One thin line on all 32 standalone tool pages. It shows the space name, size, object count and where it came from, says whether this tool can use it, and links back to the Workspace. It is hidden inside the Workspace frame, which has its own bar. |
| App bar (`mode: 'app'`) | The same bar opens the Agent Lab, the Creative Engine and the photo and video studio: brand mark, "Workspace / <app name>" and "Back to the Workspace". Each app keeps its own controls in the row below it. The React apps mount it with `useWorkspaceBar('<name>')` (`src/app/useWorkspaceBar.js`), which loads this same file at run time and removes the bar when the person leaves the app. Inside the Workspace frame it stays out, like every site header there. An app has no floor map, so this bar never reads or offers the space. |
| Tools that take a floor map | Six tools read the space on their own pages, not only inside the frame. The bar's "Use it here" runs each tool's own control. See the next table. |
| Own tab | "Open in its own tab" leaves the space in `localStorage` for at most a minute, addressed to that page's path. That page takes it once and deletes it. |

### The six tools that use the space

| Tool | Control | What it does with the space |
| --- | --- | --- |
| Autonomy | "My space" | Loads the map, then asks the person to confirm scale and geometry. |
| Shelf inventory | "Use my space" | Reads the shelves from the map. |
| Factory line | "Use my space" | Exports the layout and a source receipt. |
| Fleet learning | "Use my space" / "Use the example" | Turns the map into its teacher and follower grid. Robot A records a route, Robot B gets the transfer, and the page says where B no longer fits. |
| Developer platform, planner toy (Home) | "Use my space" / "Example aisle" | Plans both toy robots on the map. "Drop a crate on the route" puts a crate on Robot A's path, so the re-route shows. The bar's button on any other platform view opens Home first. Nothing is sent to the API. |
| Arena site test | "Use my space: name" (Capture) | Turns the map into a site scene. Every object blocks, including unknown and no-go areas. The scene always opens unconfirmed, so the person confirms scale here before a route runs. The bar's button on the arcade opens the site test first. |

`public/world/space-grid.mjs` is the shared converter. It turns the map into cells, with a wall ring and walls outside
a non-rectangular floor. A cell that only partly lies on the floor counts as wall, so the grid never claims floor past
the real edge. It picks a start where each robot fits and, as the goal, the reachable floor farthest from the start in
a straight line. For the Arena (`arenaScene`), the Arena's own planner has the last word. The Arena plans on a coarser
grid, which can close a passage the fine grid leaves open, so candidate goals are tried farthest first until the
Arena's planner finds a route.

## Rules it keeps

- **A person's own map is never dropped silently.** A game room replaces an example map without asking. If the
  Workspace holds the person's own map, it asks first.
- **Review stays where it was.** The tab's own space reopens as the person left it. A saved map still opens unreviewed
  through Restore. Autonomy marks any non-example map unreviewed until the person confirms it.
- **The URL carries no geometry.** A `room` code names a level and moves. The shell forwards it only if it matches a
  strict shape (`src/world/worldRoute.js`), then removes it from the address. A reload then keeps the person's edits.

## What is still separate, and why

- **26 standalone pages use their own examples or files** (pancake, handshake, skill training, movement review,
  mesh and impact files, and others). The bar says so ("This tool uses its own example"). They are not floor-map tools:
  making one of them read a map would be new functionality, not wiring.
- **Gym floor** is a landing page. Its button opens the Arena site test, which uses the space.
- **Nothing sends the space to the API.** The platform's planner toy and its sandbox both run in the browser. A
  project's map reaches the API only as an uploaded source, through the person's own explicit upload. The API guide
  documents that; the Workspace's "Download map" makes the file.
- **Labs (13 React routes) stays outside the space.** They are text and brain-model tools, not floor-map tools. Whether
  Labs stays in the product is owner decision 1 in `docs/product-structure.md`.

## How it is checked

- `tests/world/space.test.mjs` covers the read order, the size limit, frame-live reads, single-use path-bound
  handoffs, change events and the bar's wording. It also checks that every standalone catalog page carries the bar and
  that exactly the six floor-map tools say they can use the space, and it round-trips the game's room code.
- `tests/world/space-grid.test.mjs` covers the grid: wall ring, unknown cells, polygon floors, clearance, start and
  goal picks. It also runs the Arena's own planner on the scene made from every game room, for every mobile robot
  preset, and expects a real route each time.
- `tests/world/sandbox-route.test.mjs` checks that the shell forwards only well-formed room codes.
- In a real browser (Chromium), the end-to-end flow passes 23 of 23 checks: game room → Workspace → autonomy, shelf,
  factory, fleet learning (record and transfer), the platform toy (from another platform view, crate re-route, back
  to the aisle) and the Arena (from the arcade, unconfirmed, then a 14.3 m route once confirmed) → back to the
  Workspace → own tab → game inside the Workspace → a fresh tab. Separately, all 32 bar
  pages were checked at 1440 px and on a phone: the bar is on top and styled, with no sideways scroll and no page
  errors.
- `tests/world/one_space_browser_smoke.py` also opens the three React apps (34 checks in all). Each one shows exactly
  one bar, first on the page, in app mode, with its own name and the way back. Agent Lab's duplicate brand is hidden
  and its own action stays. The Creative Engine's sidebar starts under the bar and still ends at the bottom of the
  screen. The bar leaves when the person goes from an app to Labs. Agent Lab inside the Workspace frame shows no bar.
