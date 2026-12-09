---
type: project
description: Live mapping and site fusion share the Workspace bar on standalone pages.
---

Both capture pages need `space-bar.mjs` in `own` mode because they bring their own sensor evidence. The shared bar is suppressed by its existing frame detection when a tool is inside the Workspace.

Local qualification on December 9: 32 Node contracts passed, including the all-tool shared-space and brand assertions, and 6 native Python checks passed (actual OpenCV phone mapping, Gaussian pack/extract and output validation). Browser regression now checks standalone visibility and embedded absence. Local browser execution was blocked because the Playwright browser CDN returned HTTP 403; use the unchanged mandatory CI browser gate for that evidence.
