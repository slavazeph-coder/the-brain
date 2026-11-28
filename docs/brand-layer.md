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
