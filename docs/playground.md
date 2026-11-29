# One workspace for every BrainSNN tool

`/world/` is the BrainSNN Workspace, the product's front door. Every BrainSNN tool opens there, beside the world.

The bar groups tools into seven areas: Renovation, Robotics, Capture, World, Save & share, Developers and Labs. The
structure and the classification of every tool are in `docs/product-structure.md`. World Builder's six showcase
chapters (the video tour) are unchanged; the bar re-groups the same activities with the rest of BrainSNN.

Standalone URLs (`/app`, `/walk/`, `/platform/` and so on) keep working for bookmarks, sharing and search.

| Piece | File |
| --- | --- |
| Areas, the classification of every tool, the catalogue of tools outside World Builder (with slugs) | `public/world/playground-catalog.mjs` |
| Studio bar, Find a tool and the workbench that hosts a tool beside the world | `public/world/studio.mjs` |
| Wiring, plus deep links | `public/world/app.mjs` |
| `?open=<slug>` forwarded from `/world/` to the playground document | `src/world/worldRoute.js` |
| Tool chrome hidden inside the workbench (`html[data-embedded]`) | `public/brand/brand.css`, and an inline script in `index.html` that marks React pages before first paint |

## Deep links

`/world/?area=renovation` (or `robotics`, `capture`, `world`, `share`, `developers`, `labs`) opens that area's tools.
The site nav's Renovation and Robotics links use this.


`/world/?open=<slug>` opens the playground with that tool already in the workbench. Examples:
- `/world/?open=agent-lab`
- `/world/?open=developer-platform`
- `/world/?open=walk`

For World Builder's own activities, the slug comes from the label: `review-what-changed-in-a-building`. Unknown or
malformed slugs open nothing.

## Rules

- **Only registered pages load in the workbench.** These are World Builder's `/world/*.html` pages, the scanner,
  and the exact targets in the catalogue.
- **Links inside a tool stay in the workbench when they lead to another BrainSNN tool.** For example, the Creative
  Engine's Improve or History views.
- **A link to `/` closes the workbench.** It returns to the world instead of loading the homepage inside the frame.
- **Other sites open in a new tab.**
- **Each tool drops its own site header, footer and "back to BrainSNN" links inside the workbench.** The
  playground bar is the navigation there.
- **Two tools keep their own header.** The Arena keeps its section nav, and the developer platform keeps its
  sandbox, key and theme controls.
- **Closing the workbench unloads the tool,** so its media, workers and animation loops stop.

## Adding a tool

1. Add an entry to `siteTools` in `playground-catalog.mjs`, with a unique `slug`, its `area` and a same-origin target.
   Its kind follows from the area (see `docs/product-structure.md`).
2. If the tool has its own site header, check that `siteHeader()` finds it (it is the first header that links
   home), or add its class to the `html[data-embedded]` rule in `brand.css`.
3. Add `playground-catalog.mjs` changes to the offline shell. Bump `CACHE` in `public/world/sw.js` and the version
   that `tests/world/offline-reconstruction-audit.test.mjs` pins.

## Checks

| Check | What it covers |
| --- | --- |
| `tests/world/studio.test.mjs` | Catalogue, workbench rules, deep-link slugs |
| `tests/world/sandbox-route.test.mjs` | `?open=` forwarding |
| `tests/world/playground_browser_smoke.py` | Against the built server at 1440, 1280 and 390 px: a deep link, More tools, Find a tool, Walk, the platform, closing, unknown slugs, and seven chapters on one row |
