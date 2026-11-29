# One workspace for every BrainSNN tool

`/world/` is the BrainSNN Workspace, the product's front door. Every BrainSNN tool opens there, beside the world.

The bar groups tools into seven areas: Renovation, Robotics, Capture, World, Save & share, Developers and Labs. The
structure and the classification of every tool are in `docs/product-structure.md`. World Builder's six showcase
chapters (the video tour) are unchanged; the bar re-groups the same activities with the rest of BrainSNN.

Every site link leads here:
- **Site chrome.** The nav, the homepage doors, the footer and the API guide's header link to `/world/?open=<slug>`
  or `?area=<area>` (`src/app/navigation.js`).
- **Links inside tool pages,** such as Agent Lab's link to the evidence page, keep their real hrefs. A plain click
  opens that tool in the Workspace (`src/app/workspaceLinks.js`, installed by `AppShell`). Links within the same
  tool, links with a query and unknown pages are followed as written.

Standalone URLs (`/app`, `/walk/`, `/platform/` and so on) keep working for bookmarks, new tabs, sharing and search.

## The Workspace is a doorway, not a wait

Routing every link through the Workspace must not make a tool slower than its own URL. The world (`app.mjs`, the 3D
app) is the heavy part, so a deep link does not wait for it:

1. `doorway.mjs` is the module script before `app.mjs`, and it imports only the small catalogue. For `?open=<slug>`
   with a same-origin page, it points the workbench frame at the tool at once and fills in its title.
2. `app.mjs` then waits for the tool's page to load, at most 2.5 s, through a top-level `await` on
   `window.brainsnnDoorway`, because a same-origin tool shares the page's main thread. Without a deep link nothing
   waits, and the world boots before `DOMContentLoaded` as a plain module script does.
3. When the world is ready, the workbench adopts the frame that is already loading (`frame.dataset.doorway` in
   `studio.mjs`), so the tool never loads twice.

In-world activities (`tab:`, `layer:`, `section:` and so on) still wait for the world, which they need.

Measured on the local production build, Agent Lab's live app (`.al-hero`) shows in about 710 ms through
`/world/?open=agent-lab` against about 860 ms at `/agent-lab` directly. Before the doorway the Workspace route took
1,192 ms.

`app.mjs` stays a static module script on purpose. Loading it with `import()` broke two things in CI: WebKit reports
an `import()` cut short by leaving the page as a page error, and the world no longer booted before `DOMContentLoaded`,
which the browser smokes rely on.

| Piece | File |
| --- | --- |
| Areas, the classification of every tool, the catalogue of tools outside World Builder (with slugs) | `public/world/playground-catalog.mjs` |
| Studio bar, Find a tool and the workbench that hosts a tool beside the world | `public/world/studio.mjs` |
| The doorway: a deep link loads its tool before the world | `public/world/doorway.mjs` |
| Wiring, plus deep links and `window.brainsnnWorkspace.open` | `public/world/app.mjs` |
| Site links that lead into the Workspace, and `openSiteLink` | `src/app/navigation.js` |
| Plain clicks on links to other tools open them in the Workspace | `src/app/workspaceLinks.js` |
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
- **A link to a Workspace deep link switches tools in place.** Inside the workbench, `/world/?open=…` or
  `/world/?area=…` (a tool's site nav, a door, the API guide's "Open the developer platform") opens that tool or area
  in the same workbench instead of loading a second Workspace inside the frame.
- **Tools may use the camera, microphone and location.** The workbench frame allows them, so Walk and the capture
  studio work there as they do standalone.
- **A link to `/` closes the workbench.** It returns to the world instead of loading the homepage inside the frame.
- **Other sites open in a new tab.**
- **Each tool drops its own site header, footer and "back to BrainSNN" links inside the workbench.** The
  playground bar is the navigation there.
- **Two tools keep their own header.** The Arena keeps its section nav, and the developer platform keeps its
  sandbox, key and theme controls.
- **Closing the workbench unloads the tool,** so its media, workers and animation loops stop.

## Adding a tool

1. Add an entry to `siteTools` in `playground-catalog.mjs`, with a unique `slug`, its `area` and a same-origin target.
   Its kind follows from the area (see `docs/product-structure.md`). If React pages link to it, add its URL to
   `WORKSPACE_TOOL_LINKS` in `src/app/workspaceLinks.js`; `site-links.test.mjs` checks the two agree.
2. If the tool has its own site header, check that `siteHeader()` finds it (it is the first header that links
   home), or add its class to the `html[data-embedded]` rule in `brand.css`.
3. Add `playground-catalog.mjs` changes to the offline shell. Bump `CACHE` in `public/world/sw.js` and the version
   that `tests/world/offline-reconstruction-audit.test.mjs` pins.

## Checks

| Check | What it covers |
| --- | --- |
| `tests/world/studio.test.mjs` | Catalogue, workbench rules, deep-link slugs |
| `tests/world/site-links.test.mjs` | Every `/world/?open=` and `?area=` written in the site opens something; the click router's table matches the catalogue |
| `tests/world/sandbox-route.test.mjs` | `?open=` forwarding |
| `tests/world/playground_browser_smoke.py` | Against the built server at 1440, 1280 and 390 px: a deep link loads its tool exactly once, More tools, Find a tool, Walk, the platform, a Workspace link switching tools in place, a standalone tool's link leading into the Workspace, closing, unknown slugs, and seven chapters on one row |
| `tests/world/browser_smoke.py`, `tests/world/live-site-check.mjs` | Homepage doors and calls to action lead into the Workspace |
