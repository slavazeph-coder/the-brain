# Factory line handoff

In World Builder, open **Robot → Rehearse a packaging line**. Use the active Workspace map or import a World v1 JSON export. For observed geometry the map needs the existing scale and layout review. The download is a native Open Industry Project project. Open it from that simulator's project menu.

The handoff preserves the X/Z map coordinates in metres and Y-up. Obstacle envelopes become solid proxies. The map boundary, unknowns, no-go areas and obstacles too thin for an OIP primitive appear as visual markers. The receipt records exact map and project hashes, object-to-part IDs and which parts have simulated collision. It also keeps the original polygon where the input supplies one. Keep the receipt alongside the project and the original map. The OIP boundary markers do not constrain motion. The reference has no PLC program or real equipment interfaces.

**Download example** provides a separate authored conveyor, simulated carton feeder and counter. The OIP program runs the conveyor while an operator input pauses the feeder. Project tests compare nominal flow with a pause from 2.5 to 8.5 seconds. At 11.5 simulated seconds, the upstream engine counted 5 cartons in the nominal test and 2 in the pause test. An independent simulation probe also saw at least 4 cartons cross the approach zone before the discharge counter in the nominal case. These results use authored dimensions and controls. Site dimensions, throughput, contact settings and commissioning require site evidence.

## Reproduce in Open Industry Project

Use Node.js and npm. Install dependencies in a separate upstream checkout. There is no third-party runtime dependency in BrainSNN's export tool.

```sh
git clone https://github.com/Open-Industry-Project/Open-Industry-Project.git /tmp/brainsnn-open-industry
git -C /tmp/brainsnn-open-industry checkout 69f40e81fa2327f6e209cb395a0c84cacce7e199
npm --prefix /tmp/brainsnn-open-industry ci --ignore-scripts
node scripts/world-factory/verify-oip.mjs /tmp/brainsnn-open-industry
```

This runs the upstream strict validator on both downloaded project formats, then runs the authored tests in its headless simulation. The browser app runs its own simulated PLC. The project documents external PLC connections through the separate desktop application. [Open Industry Project source](https://github.com/Open-Industry-Project/Open-Industry-Project/tree/69f40e81fa2327f6e209cb395a0c84cacce7e199) · [Project format](https://github.com/Open-Industry-Project/Open-Industry-Project/blob/69f40e81fa2327f6e209cb395a0c84cacce7e199/docs/projects.md) · [CLI](https://github.com/Open-Industry-Project/Open-Industry-Project/blob/69f40e81fa2327f6e209cb395a0c84cacce7e199/docs/cli.md)

FabKit is an optional source of industrial models for use in the external editor. Its asset licence is CC BY 4.0. Retain each model's attribution and review its dimensions and moving parts before using it in a facility model. The BrainSNN downloads refer to Open Industry Project catalog parts and contain no FabKit files. [FabKit formats and licence](https://fabkit.web.app/about.html)

## Industrial layout planning

Use [Industrial Planning](world-industrial-planning.md) to compare block-layout alternatives, independently evaluate material travel and finite order streams, and export CSV/DXF. It preserves the original map and keeps an authored or operator-declared planning study separate from the reviewed Open Industry Project handoff.
