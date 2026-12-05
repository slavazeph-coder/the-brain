# Forma fixtures for World Builder

The [service-bay comparison](../../brainsnn-r3f-app/public/world/cabinet-placement.html) uses a Forma-authored equipment cabinet. The [phone capture kit](../../brainsnn-r3f-app/public/world/forma/capture-kit.html) includes two printable parts and a stationary room target. On the website, open `/world/cabinet-placement.html` or `/world/forma/capture-kit.html`.

## Build and check the assets

Run from the repository root with Node.js 18 or newer.

```sh
npm ci --prefix scripts/world-forma --ignore-scripts
npm --prefix scripts/world-forma run build
npm --prefix scripts/world-forma run check
```

The tool has its own lockfile for Forma 0.4.5. Edit the millimetre-based sources in `models/`, rebuild, and review changes under `brainsnn-r3f-app/public/world/forma/`. The website serves the exported files. GLB uses metres and Y-up. For printing, use the 3MF with its embedded millimetre unit and check the dimensions in the slicer.

For a faceted STEP reference or an STL for a slicer, run the locked CLI from the repository root. Read this STL as millimetres. The cradle's bounding box is 194 × 78 × 40 mm.

```sh
scripts/world-forma/node_modules/.bin/forma eval --strict --out cradle.step scripts/world-forma/models/landscape-cradle.forma
scripts/world-forma/node_modules/.bin/forma eval --strict --out cradle.stl scripts/world-forma/models/landscape-cradle.forma
```

The visual cabinet and its planner footprint serve different purposes. If you change the cabinet's outer dimensions or origin, review both placements and rerun the cart comparison. Use the [rig assembly and capture guide](../../docs/world-forma-scan-rig.md) for fitting the phone and measuring the room.

## Use a coding agent to edit a part

After installing the locked dependencies, point an MCP client at the local stdio server. In a client that accepts JSON MCP configuration, replace the path with the absolute path of this tool directory.

```json
{
  "mcpServers": {
    "forma": {
      "command": "npm",
      "args": ["--silent", "--prefix", "/absolute/path/to/the-brain/scripts/world-forma", "run", "mcp"]
    }
  }
}
```

With Codex CLI, run this from the repository root to register the same server for your local client.

```sh
codex mcp add forma -- npm --silent --prefix "$PWD/scripts/world-forma" run mcp
```

Use `eval` with `strict: true` on a source file's contents. Use `inspect` to check the resulting dimensions and topology. Export a preview to a temporary path while iterating, then update the source file and regenerate the tracked outputs. Forma's MCP server also exposes `tx` for checkpoints and undo. [Upstream agent documentation](https://github.com/wrong-nebula/forma/blob/main/docs/how-to/connect-ai-agents.md)
