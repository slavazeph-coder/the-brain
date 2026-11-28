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
