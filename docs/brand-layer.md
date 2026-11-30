# BrainSNN brand layer

`brainsnn-r3f-app/public/brand/brand.css` is loaded last by every page: the React app (`index.html`) and every
static page under `public/`. It holds only what must match whichever door a visitor uses. Page layouts, sizes and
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

- **World and Walk service workers precache this file and its fonts.** Bump `CACHE` in `public/world/sw.js` (and
  the version the offline test pins in `tests/world/offline-reconstruction-audit.test.mjs`) and in
  `public/walk/sw.js`, or installed copies keep the old one.
- **Rules that must beat a page's own stylesheet use `!important`.** Each one says why. New rules should use
  `:where()` (zero specificity) unless they must win.
- **A new static page** links `<link rel="stylesheet" href="/brand/brand.css">` as the last element in `<head>`.

## Deliberate exceptions

- **Walk keeps its orange primary action.** It is built for one hand, gloves and sunlight (see `public/walk/walk.css`).
- **The developer guide (`/world/api.html`) stays dark for now.** Its stylesheet hard-codes dark-only colours, so
  moving it to the light register beside `/platform/` needs its own pass.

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
- **Data colours are not brand colours.** Region palettes such as `brainRegions.js` stay as they are, because
  legends and tests depend on them.

`tests/world/brand-3d.test.mjs` keeps this enforceable:
- the public copy matches the source;
- the accent and violet match `brand.css`;
- the pixel-ratio cap and the visibility rule behave as described;
- no bundled renderer has a private background colour, and `arena-3d.js` (a classic script) clears to the brand
  background.
