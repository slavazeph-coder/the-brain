---
type: project
description: Native multi-view workflow YAML must quote pip arguments containing a colon followed by whitespace.
---

Both multi-view workflows failed before creating any jobs because an unquoted `run` scalar contained `--only-binary=:all:`. The install steps now use YAML block scalars. Always inspect push runs as well as pull-request runs: a malformed workflow can appear as a failed push run while every discovered pull-request workflow succeeds.

Local qualification on December 9: both YAML files parse; 7 Node multi-view contracts and all 8 native tests passed with the exact pinned NumPy, OpenCV, PyAV, SciPy and plyfile versions. These native tests exercise codec PTS/hash checks, ArUco/PnP holdouts, depth-gated textures, moving GLB topology, pose assembly and local authored Grace protocol. They do not execute SAM/RTMW weights, GPU rendering or actual Grace/Nemotron services. Local browser download was blocked by Playwright CDN HTTP 403; mandatory Chromium/WebKit CI still must pass.
