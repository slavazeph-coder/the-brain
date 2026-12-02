---
type: project
description: Native trade coordination from the Chaseway reference and release blocker fixes
---

# Trade coordination, December 2

Owner asked to use https://lnkd.in/p/eTUhzpxY and build all outstanding work. The
reference is Chaseway's shared-model trade routing, clash review and IFC/BCF
handoff. Public run requires sign-in; performance/code compliance not verified.
Existing authorization to finish and merge remains active.

Native tool: `/world/?open=trade-coordination`, in Renovation and world layer tools.
See `docs/world-trade-coordination.md` for exact geometry/search/export limits.
Uses original source hashes, conservative envelopes, bounded worker rerouting,
explicit acceptance, review history, user rates and IFC4/BCF2.1 exports. Code
compliance remains not-assessed. No invented AI trade conversation.

The source renderer's generated `public/arena/site-renderer.js` **is tracked**;
regenerate it after changing `src/arena/site-renderer.js`. Mesh sections and fitted
lighting now follow transforms; sections also clip the shadow pass. Real Chromium
desktop+phone scene workflow and authored pixel comparisons passed locally.

Previous main d859928 release was skipped because mobile browser_smoke asserted
innerText on a provenance badge inside the closed Map options disclosure. The
app's source state was correct; tests now open the visible disclosure and still
assert the exact badge. Never bypass release checks to make Railway deploy.

Native export validation uses IfcOpenShell0.9.0 and lxml6.1.1, with pinned official
buildingSMART schemas. It verifies actual IFC schema/tessellation and matching
BCF viewpoints/GlobalIds. Physical quality, automatic scan registration and
licensed engineering evaluation are not established by these authored tests.
