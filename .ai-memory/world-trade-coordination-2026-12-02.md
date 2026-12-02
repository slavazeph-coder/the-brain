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

Release follow-up: PR #362 was opened at head 9682b044. The complete local World
suite passed 973 tests; the app suite passed 1,135 tests plus 73 paid-analysis
tests, the production build, engine smoke and all 11 Arena HTTP checks. The
independent native interchange tests and Chromium desktop/phone flows also passed.
The final UI audit reproduced and fixed superseded file-read errors overwriting
a newer source's status. Real replay-video testing also fixed cancellation showing
an old canvas and completion retaining old replay labels. After the fixes,
Chromium recorded a playable 1280×800 VP9 WebM with two distinct saved states;
ffprobe/ffmpeg decoded it, and cancel/finish restored the current canvas exactly
without changing the saved model.
WebKit revision 2336 downloaded, but this host lacks GTK4/Graphene libraries and
the normal package manager cannot install them without privileges; its browser
result must remain pending until the existing CI job runs.

At 17:25 UTC on December 2, GitHub had created no workflow runs/check suites for
PR #362. The official Actions/Webhooks incident began at 16:26 UTC and reports
delayed or missing workflow creation. One close/reopen retry had no effect.
Do not weaken the release checks: verify the final PR head after GitHub recovers,
then merge and follow the main release workflow and exact Railway web commit
through live verification. The then-current healthy website was still commit
39f2f31a, while main d859928's previous release remained skipped.
