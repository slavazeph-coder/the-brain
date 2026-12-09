---
type: project
description: Preserve both Ask the Space APIs and integrate the additional source-comparison panel into the existing page.
---

PR #385 and merged #389 independently defined incompatible `spatial-knowledge.mjs` APIs. A direct overwrite would lose released semantic-advice and source-bundle consumers. Preserve the original module/UI; port #385's multi-source graph, typed questions, CityGML 2/3 metadata, source envelopes, record evidence and answer replay to `spatial-knowledge-multisource.mjs` and a namespaced panel on the same page. The operator CLI imports that added module.

The earlier `ask-the-space` slug aliases the existing `spatial-knowledge` activity. Graph inputs and received receipts are copied before asynchronous work. Both sets of Node tests and the full original+extended browser acceptance remain mandatory. Local checks passed 36 Node tests and the real Toronto CLI answer/replay (5 matching forms of 168). Browser download returned HTTP 403 and the installed Chromium wrapper lacks its binary; fresh CI must provide browser evidence.
