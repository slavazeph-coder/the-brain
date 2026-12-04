# Convert a solver displacement time series

Run the converter in a separate operator Python environment. It reads a shared
mesh and samples exported by a solver or prediction model. It does not execute
the solver, infer material properties, or validate the source's physical accuracy.

```sh
python -m pip install -r scripts/world-impact/requirements.txt
python scripts/world-impact/convert_xdmf.py reference.xdmf \
  --out reference.impact.json --label 'Reference displacement' \
  --case-id cart-bumper-01 --frame-id fixture-xyz \
  --source-type external-fem --position-unit mm --displacement-unit mm --time-unit ms
```

Use the [meshio shared-mesh XDMF time-series writer](https://github.com/nschloe/meshio#time-series)
or its corresponding XDMF 3 layout. Supply one fixed XYZ rest geometry and,
if available, its oriented triangle surface. Export three-component node
displacement **from that rest geometry** and persistent integer node IDs at
every step. The default attributes are `displacement` and `node_id`; the CLI
can name other fields. Internal node order must be constant over time. Positions
at each step, incremental displacements, quad or volume connectivity, moving
topology, and cell stress fields are outside this input contract. Extract an
oriented triangle surface first when working from a volumetric mesh.

Provide a UTF-8 `.xdmf` or `.xmf` with inline XML data or HDF5 companions in
the same directory. The converter preserves original source byte sizes and
SHA-256 digests in the output's `provenance` field. Keep the original solver
files alongside the review. They are not embedded in the converted JSON.

Convert the second run with the same case and frame IDs. World Builder matches
nodes by persistent ID and requires identical rest geometry, oriented topology,
and sample times. It does not align geometry or interpolate frames. Choose
`external-model` for a supplied prediction or `authored-example` for authored
samples. The converted displacement and position units are metres and time is
in seconds. The program does not infer source units from the file.

Input XDMF is limited to 16 MiB, HDF5 companions to 128 MiB in total, and the
resulting JSON to 16 MiB. The review bounds are 20,000 nodes, 40,000 triangles,
500 frames, and 100,000 node samples across all frames. To verify the exchange:

```sh
python tests/world/test_impact_exchange.py -v
```
