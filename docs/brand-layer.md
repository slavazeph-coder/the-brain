# BrainSNN brand layer

`brainsnn-r3f-app/public/brand/brand.css` is loaded last by every page: the React app (`index.html`) and every
static page under `public/` (`tests/world/brand-coverage.test.mjs` checks this; the street export template is exempt). It holds only what must match whichever door a visitor uses. Page layouts, sizes and
panel styles stay with each surface.

| Rule | What it does | Why |
| --- | --- | --- |
| Display face | Every `h1`, and any element with `.b-display`, uses Newsreader 400 (self-hosted in `public/brand/fonts/`) | Page titles were set in four families; the homepage's serif now carries through every tool |
| One mark | `.bh-mark`, `.brand-mark`, `.pf-mark` and `.original-brand-mark` draw the same cyan-to-violet "B" tile | Eight headers drew four different marks, and some drew none |
| One accent | Stylesheets use the calm cyan `#68eaff` on dark grounds and teal `#0b6b7d` on light ones | The electric `#00f5ff` read as a different product next to the calm homepage |
| Focus ring | `:focus-visible` is a 2px ring in the accent on every page | Some surfaces had removed outlines |
| File picker | `input[type=file]` shows a pill button | The browser default looked unfinished on every tool page |
| Header targets | Links and menus in a page's top header are at least 40px tall (zero specificity) | Tool-page header links measured 17-20px on phones |
| Motion | `prefers-reduced-motion` stops CSS animation and transitions everywhere | One setting should cover the whole site |

Tokens are available to any page as `--b-*` (light and dark sets).

## When you change it

- **World and Walk service workers precache this file and its fonts** (Newsreader 300 and 400, Inter). Bump `CACHE` in `public/world/sw.js` (and
  the version the offline test pins in `tests/world/offline-reconstruction-audit.test.mjs`) and in
  `public/walk/sw.js`, or installed copies keep the old one.
- **Rules that must beat a page's own stylesheet use `!important`.** Each one says why. New rules should use
  `:where()` (zero specificity) unless they must win.
- **A new static page** links `<link rel="stylesheet" href="/brand/brand.css">` as the last element in `<head>`.

## One register (since 30 November 2026)

Every page uses the calm dark set (`--b-dark-*`): the homepage, the Workspace and its tools, Walk, Labs, the developer
platform, the API guide, the trust page and the status page. Light pages beside dark ones read as separate products,
and the Workspace and its 3D scenes are tuned for dark (see "3D views"). The developer platform keeps a light theme
behind its theme button for people who choose it; nothing else switches.

| Element | Rule |
| --- | --- |
| Page action (start, open, analyze, issue) | Cyan `#68eaff` pill (`border-radius: 999px`), text `#04141a` |
| Tool control (inside a workbench, toolbar or form) | Rounded rectangle (8-12px), dark surface, cyan only when it is the primary step |
| Site header | Brand mark, Workspace · Renovation · Robotics · Developers · More, and the Walk a space action; 78px tall on every page that shows it. Tool pages and the React apps (Agent Lab, Creative Engine, photo and video studio) open with the thin space bar instead (`docs/one-space.md`). Walk, the developer platform and Arena keep their own bar with the same mark and a way back to the Workspace |
| Page background | `#06060a` (`--b-dark-bg`) on every page: the React app, the Workspace, tool pages, Walk, the site pages, the developer platform and Arena. `theme-color` matches. Panels sit on top in each page's own surface colour; a few tools keep a soft glow over the ground |
| Interface face | Inter, self-hosted by this file (one variable woff2, weights 100-900). Pages name it in their own font stacks; Walk, the developer platform and Arena use the system face for body text |
| Name | "Workspace" for the place customers work. "Playground" survives only in recorded video and the Labs toy "Sapient Playground" |

## Deliberate exceptions

- **Walk used to keep an orange primary action** for sunlight. It now uses the brand cyan: cyan with dark text
  contrasts about 13:1, against about 10:1 for the orange, so the sunlight argument favours cyan.

## 3D views

Every BrainSNN 3D view takes its look from one module: `src/lib/brand3d.js`. Raw-WebGL pages use the
byte-identical copy at `public/brand/brand-3d.mjs`. Colours come from `brand.css`:

| Token | Value | Used for |
| --- | --- | --- |
| `dark.background` | `#0b1119` | Scene background and fog (twin, robot cells, task view, Rendering lab, splat and Arena viewers) |
| `dark.ground` | `#243245` | Building slabs under the shared light rig (twin, facility, as-built) |
| `dark.floor` | `#0f1925` | The infinite floor of a robot cell under its own brighter rig |
| `dark.grid` / `gridMajor` | `#1b2633` / `#2b3b4f` | Ground grids |
| `accent` / `violet` | `#68eaff` / `#947cff` | Highlights and accent lights (`--b-dark-accent`, `--b-violet`) |
| `parts` | six accent-family colours | Categorical parts and layers |

Rules:
- **Renderer policy.** Use `styleRenderer`: sRGB output, ACES tone mapping at exposure 1.1, and `pixelRatio()`.
  The pixel ratio is capped at 2 on desktop and 1.5 on touch devices.
  - Renderers with a tuned rig keep their own exposure and lights: the Arena cells (1.35) and the robot task view
    (1.2). They still use the shared background, floor, grid, accents and pixel-ratio cap.
- **Light rig.** Use `addLightRig`: a sky/ground fill, a warm key with optional soft shadows, and a cyan rim.
  - The twin, facility and as-built views use it with shadows.
  - Studio reflections (`addStudioEnvironment`) are optional. They are off in the twin: matte architecture gains
    little, and the cost was large in software WebGL.
- **Stop drawing when unseen.** Use `whenVisible(element, onChange)` when a view animates continuously.
  Draw-on-demand views already stop.
- **Empty stages.** Use `.b3d-empty` in `brand.css` for a "nothing drawn yet" panel inside a 3D stage. The splat
  viewer and the Rendering lab use it.
- **The Workspace room** (`src/world/room-renderer.js`, bundled to `public/world/room-renderer.js`) is the 3D view
  of "Change your space". It uses the shared renderer policy, the light rig with shadows, `dark.ground` for the floor
  and `parts` for furniture. Furniture is drawn from the object's name (shelves, cabinets, tables, sofas, beds,
  appliances, stairs) and always stays inside the object's planning footprint and height. Routes are flat ribbons:
  the whole route in dim cyan, the part already driven in `accent`.
- **Data colours are not brand colours.** Region palettes such as `brainRegions.js` stay as they are, because
  legends and tests depend on them.

`tests/world/brand-3d.test.mjs` keeps this enforceable:
- the public copy matches the source;
- the accent and violet match `brand.css`;
- the pixel-ratio cap and the visibility rule behave as described;
- no bundled renderer has a private background colour, and `arena-3d.js` (a classic script) clears to the brand
  background.
