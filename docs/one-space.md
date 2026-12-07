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
| Tools that take a floor map | Autonomy ("My space"), shelf inventory and factory line ("Use my space") read the space on their own pages too, not only inside the frame. The bar's "Use it here" runs the same control. Autonomy still asks the person to confirm scale and geometry. |
| Own tab | "Open in its own tab" leaves the space in `localStorage` for at most a minute, addressed to that page's path. That page takes it once and deletes it. |

## Rules it keeps

- **A person's own map is never dropped silently.** A game room replaces an example map without asking. If the
  Workspace holds the person's own map, it asks first.
- **Review stays where it was.** The tab's own space reopens as the person left it. A saved map still opens unreviewed
  through Restore. Autonomy marks any non-example map unreviewed until the person confirms it.
- **The URL carries no geometry.** A `room` code names a level and moves. The shell forwards it only if it matches a
  strict shape (`src/world/worldRoute.js`), then removes it from the address. A reload then keeps the person's edits.

## What is still separate, and why

- **31 of the 34 standalone tools use their own examples or files** (pancake, handshake, skill training, movement
  review, mesh and impact files, and others). The bar says so ("This tool uses its own example"). Making each one read
  a floor map is new functionality, not wiring. Fleet learning and gym floor are the next candidates: their examples
  are floor maps already.
- **The developer platform's sandbox keeps its own toy map.** Sending the person's space to the API sandbox would be an
  upload. That needs a labelled, explicit button, so it was left out here.
- **Labs (13 React routes) stays outside the space.** They are text and brain-model tools, not floor-map tools. Whether
  Labs stays in the product is owner decision 1 in `docs/product-structure.md`.

## How it is checked

- `tests/world/space.test.mjs` covers the read order, the size limit, frame-live reads, single-use path-bound
  handoffs, change events and the bar's wording. It also checks that every standalone catalog page carries the bar and
  that exactly the three map tools say they can use the space, and it round-trips the game's room code.
- `tests/world/sandbox-route.test.mjs` checks that the shell forwards only well-formed room codes.
- In a real browser (Chromium), the end-to-end flow passes 17 of 17 checks: game room → Workspace → autonomy, shelf
  and factory pages → back to the Workspace → own tab → game inside the Workspace → a fresh tab. Separately, all 32 bar
  pages were checked at 1440 px and on a phone: the bar is on top and styled, with no sideways scroll and no page
  errors.
