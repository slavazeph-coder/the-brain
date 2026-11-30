# Site-wide visual pass and brand layer (Nov 28, "in-depth visual and UI improvement, boil the ocean")

- **Diagnosis:** BrainSNN looked like several products. There were about eight header implementations (34–152 px tall)
  and four brand marks. Some pages had no mark. Titles used five families, and there were three visual registers:
  the calm light homepage and platform, electric-cyan neon everywhere else, and one-off page accents.
- **Fix:** `public/brand/brand.css` is loaded last by every page (`index.html` and all 23 static pages). It sets:
  - Newsreader (self-hosted) for every `h1` and `.b-display`;
  - one gradient "B" tile;
  - one focus ring;
  - styled file pickers;
  - 40 px header tap targets at zero specificity;
  - reduced motion.

  `#00f5ff` became `#68eaff` in every stylesheet; 3D renderers keep their own colours. Rules are in `docs/brand-layer.md`.
- **Service workers precache the brand files.** On any brand change, bump `CACHE` in `public/world/sw.js` (the offline
  test pins the version) and in `public/walk/sw.js`.
- **Real bugs found by the audit:**
  - `/toys/defend-the-brain` never loaded the arcade CSS. The canvas then drove its own height and grew to 67M px at
    2× density, which crashed phones. Fixed: `BrainGameLab.jsx` imports its CSS, and the canvas size is clamped.
  - Layout shift from auto-mounted panels pushing footers: As-built 0.35, Review 0.08, Twin 0.07–0.18, Arena 0.04.
    Fixed with `#host:empty { min-height: 100vh }` or a main min-height.
  - The Creative Engine phone top bar was empty.
  - The homepage's 300-weight hero must stay 300: `.fd-calm h1` is exempt in `brand.css`, or it loads a second font
    file late and re-wraps the hero.
- **Audit tooling (scratchpad, not committed):** `vis/visual-audit.mjs` (47 routes × desktop/phone/dark: metrics, axe,
  CLS/LCP, contact sheets) and `vis/smokes.sh`.
- **Running smokes locally:** Python smokes need `PLAYWRIGHT_CHROMIUM_PATH=/opt/pw-browsers/chromium`, or a
  `PLAYWRIGHT_BROWSERS_PATH` folder of symlinks naming build 1248. Node smokes need `PLAYWRIGHT_CHROMIUM_PATH` and no
  `PLAYWRIGHT_BROWSERS_PATH`. Studio, Showcase and Splat start their own static server, so leave `WORLD_URL` unset.
  `splat_lamp` fails locally on the base too (pixel compare).
- **Not done:** the developer guide `/world/api.html` stays dark; it needs its own pass to match the light
  `/platform/`. Walk keeps its sunlight orange on purpose.

## One playground for every tool (same day, "all tools usable in a playground rather than separately")

- **What changed:** `/world/` is the product's front door; the nav item and the homepage door are now "Playground".
  The studio bar gained a seventh chapter, More tools. It comes from `public/world/playground-catalog.mjs` and holds
  25 tools outside World Builder: Walk, scan, the Arena pages, the platform, the Creative Engine, Office, Agent Lab,
  Evidence, the lab and the toys. They all open in the existing workbench.
- **Deep links:** `/world/?open=<slug>`.
- **The six showcase chapters are untouched:** they drive the video tour, and their test pins six.
- **Embedded mode:** the workbench sets `html[data-embedded]` (React pages set it before first paint with an inline
  script in `index.html`). `brand.css` then hides `.public-nav`, `.world-footer`, `.al-header`, `.al-footer`,
  `.sidebar-site-link` and `.app-mobile-brand`. The platform and the Arena keep their headers. A link to `/` closes
  the workbench.
- **Bar width:** seven chapters overflowed the width-capped bar, and six with icons already overflowed at 1920 px.
  Chapter icons and counts are now hidden on desktop, so all seven fit from 1280 px up.
- **Phones have no chapter row by design.** Find a tool is their way in; the catalogue is searchable there.
- **Tests:** `playground_browser_smoke.py` runs in the World Builder CI step against the built server. Updated
  expectations: `browser_smoke.py` (nav label "Playground"; `/lab` opens in the workbench, not a new tab) and
  `studio_browser_smoke.py` (seven chapters). Rules are in `docs/playground.md`.
- **Product tension, flagged to the owner:** the Creative Engine and toys are a different product line from
  spatial/robot tools. They sit in their own groups so the playground does not read as a junk drawer.

## Product structure (Nov 29, owner: "one coherent business: renovation, spatial intelligence, robotics")

- **Workspace, not Playground.** The nav reads Workspace · Renovation · Robotics · Developers, with Labs and the
  Creative Engine under More. The page is "BrainSNN | Workspace"; the release markers in the deploy and live-verify
  workflows say so too.
- **Seven bar areas** from `AREAS` in `playground-catalog.mjs`: Renovation, Robotics, Capture, World, Save & share,
  Developers, Labs. `workspaceChapters(showcase)` re-groups the 53 activities and 24 site tools. The six showcase
  chapters (video tour) are unchanged.
- **Every tool has a kind:** platform 30, application 17, developer 7, research 23. Tests prove nothing is lost or
  doubled, and that the content engine and toys never appear in Renovation or Robotics.
- **Deep links:** `/world/?area=renovation|robotics|…` (allow-listed in `worldRoute.js`, and works on phones) and
  `?open=<slug>`.
- **Spec:** `docs/product-structure.md`. Open owner decisions: spin the Creative Engine out, per-application pricing,
  a renovation line on the homepage.
- **Shipped:** PR #343 merged Nov 29 (merge 7af22823).

## Doorway, routed links, API guide (Nov 29, owner: "every site link routed into the playground", "fix the API")

- **Every site link leads into the Workspace.** Nav, More, homepage doors, footer and the API guide's header use
  `/world/?open=<slug>` or `?area=<area>` (`navigation.js`). Standalone URLs still work. New slug `site-pilot`
  (`/world/api.html#site-pilot`), so 78 tools (application 18).
- **In-page tool links** (about 50, such as Agent Lab → `/evidence`) keep real hrefs. A plain click goes through
  `src/app/workspaceLinks.js` (`WORKSPACE_TOOL_LINKS`, installed in `AppShell`) to `/world/?open=<slug>`. Skipped:
  inside the workbench, modifier clicks, `target`, a query, an unknown hash and the same section.
  `tests/world/site-links.test.mjs` scans `src` and `public` for every `/world/?open|area=` and checks the table
  against the catalogue.
- **Doorway:** `public/world/doorway.mjs` is the module script before `app.mjs`. For `?open=` with a same-origin
  page, it points the workbench frame at the tool at once and sets `window.brainsnnDoorway`, a promise that resolves
  on frame load + 50 ms or after 2.5 s. `app.mjs` top-level-awaits it, and only for deep links. Without a deep link
  the world boots before DOMContentLoaded, as before. The workbench adopts the frame through
  `frame.dataset.doorway`, so the tool loads exactly once (the playground smoke counts frame navigations). Measured
  to the live Agent Lab app (`.al-hero`, not the SSR h1, which is crawler content): about 710 ms via the Workspace
  against about 860 ms direct.
- **Do not load app.mjs with import():** WebKit raises "Importing a module script failed." as a page error when a
  navigation interrupts it (browser_smoke route checks). It also moves the boot after DOMContentLoaded, and smokes
  that reload with `wait_until='domcontentloaded'` then race the boot (the studio smoke's mission stars).
- **No Workspace inside the Workspace:** inside the workbench, a `/world/?open|area=` link switches tools in place
  (`studio.mjs` `onOpenLink`). React pages call `openSiteLink(href)`, which asks `window.parent.brainsnnWorkspace`.
- **Frames allow camera, microphone, geolocation, clipboard and fullscreen** at both levels (the `WorldHome` iframe
  and the workbench frame). Walk needs geolocation.
- **API guide** (`/world/api.html`) no longer loads `world.css`. It has its own light sheet, `api-guide.css`, which
  goes dark with the system setting. axe finds 0 violations in light, dark and phone. World SW is now v60 (main was v59).
- **Sponsor live verification** (`sponsorship/tests/retirement-live.mjs`) failed on every deploy from #338 to #343.
  It still expected `/` to frame the World Builder, the old nav labels and Labs at `/lab`. It now checks the three-door
  homepage, `/world/` (the Workspace frame) and the classic lobby. It reads the expected nav from
  `src/app/navigation.js` of the deployed commit, and `SPONSOR_LIVE_BASE` points it at a local build.
- **`/play` "8.6 s"** is a headless artifact. Its heading is server-rendered (~450 ms), and the 3D canvas shows at
  ~0.6 s (CPU 4x) or ~3.5 s (CPU 4x + 1.6 Mbps). It is followed by a ~3 s main-thread task that is almost all native
  `(program)` time: SwiftShader software WebGL. Turning off `gl.debug.checkShaderErrors` did not change it, so it was
  reverted. Measure on a real phone GPU before optimizing.

## 3D views unified (Nov 29, owner: "unify and improve graphics and 3d lab")

- **12 render paths:**
  - 3 React Three Fiber scenes (Brain, Game, Poke);
  - 6 bundled three.js renderers (twin, rope, Arena site, robot task, street, Rendering lab);
  - 3 raw-WebGL viewers (visual/splat, Arena 3D, the lab runtime).
- **Before:** 8 different backgrounds, exposure 1.08-1.35 or none, pixel-ratio caps 1.5/1.75/2, pause-when-hidden in
  about half.
- **Shared module:** `src/lib/brand3d.js`, plus a byte-identical copy at `public/brand/brand-3d.mjs` for module
  pages. It is pure and takes the 3D library as an argument, so it passes the three.js import guard.
- **Twin, facility and as-built:** these Renovation pages carry the biggest visual gain. They now use the shared rig
  with soft shadows, brand parts, a visible ground slab and stronger edges.
  - PMREM studio reflections were tried and removed: they cost about 8 s in SwiftShader (as-built 1.1 s → 8.7 s)
    and washed out matte parts.
  - Load time ended faster than before (twin 0.54 → 0.27 s).
- **Robot cells keep their tuned rigs.** Making them share the twin's ground colour turned the rope floor light blue,
  so there is a separate `floor` token (#0f1925) for robot cells.
- **Empty stages:** `.b3d-empty` in `brand.css` drives the splat viewer's "Nothing loaded yet" (wired through
  `loaded()` in `splat.mjs`) and the Rendering lab's in-stage start (which clicks `#start`; a MutationObserver hides
  it once a canvas exists).
- **Service workers:** World is at v64 (adds `../brand/brand-3d.mjs`; v62 was #346 and v63 was #348, both merged in: #348 had also moved to v63 with a different precache list, so the merge needed its own number), Walk at v6. The World SW must also *serve* `/brand/` from the cache: its fetch handler used to answer only `/world/` paths, so an offline `/brand/brand-3d.mjs` import failed the app (browser_smoke `check_app_shell`, offline reload). `brand.css` had the same gap unnoticed, because a missing stylesheet does not block rendering.
- **Build outputs:**
  - Tracked and committed: `public/arena/site-renderer.js`.
  - Gitignored, so rebuild locally (`node scripts/build-deformable.mjs`, `build-twin-renderer.mjs`,
    `build-meshlets.mjs`): the twin, rope, robot-task and Rendering lab runtime bundles.
- **Live check, link sweep:** `tests/world/live-site-check.mjs` now keeps each homepage link's query string. For
  `/world/?open=<slug>` it resolves the slug through the catalogue (`findToolBySlug(workspaceChapters(...))`) and
  fetches the tool's own page; for `?area=` it checks the area exists. Since #345, all links pointed at `/world/`,
  so the sweep had shrunk to 2 pages. It now covers 16 links and the 11 pages behind them.
