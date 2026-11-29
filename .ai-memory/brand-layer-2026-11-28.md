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
