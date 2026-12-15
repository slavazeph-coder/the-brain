---
type: project
description: Wire a robot brain game at /world/wire.html; the player's wiring is a spiking controller exported to Python, Arduino and ROS 2
---

# Wire a robot brain (Dec 15)

- Page `/world/wire.html`; core `public/world/wire-core.mjs`, exporters `wire-export.mjs`, doc `docs/wire-brain.md`, tests `tests/world/wire-brain.test.mjs`.
- Why it exists: every other BrainSNN game changes the room while the BrainSNN planner drives, so nothing the player makes runs on a robot. Here the wiring is the controller.
- Keep the neuron step to + - * / on literal constants. That is what makes CPython and g++ match the browser bit for bit. Any `Math.exp` in the step breaks parity across languages.
- Level answers, the lessons (uncrossed eyes fail, eyes alone hit the box) and `CHAMPION` are all pinned by tests. Retune levels with the test, not by eye.
- Robot-ready = 8/10 seeded rooms and at most 3 bumps, with sense noise and one weaker wheel. The ROS 2 node is stub-checked only; nothing has driven hardware.
- Events: wire_brain_viewed/run/level_completed/tested/exported. `wire_brain_exported` is the number that says whether anyone takes a brain to a real robot.
- Shared links use `+` in the code: read `location.hash` by hand, never with URLSearchParams.
