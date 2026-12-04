"""Verify the operator XDMF exchange against meshio's real writer."""

from contextlib import chdir
from hashlib import sha256
from importlib import util
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase, main, skipUnless
import json
import subprocess
import sys


ROOT = Path(__file__).resolve().parents[2]
CONVERTER = ROOT / "scripts/world-impact/convert_xdmf.py"
SPEC = util.spec_from_file_location("impact_exchange", CONVERTER)
exchange = util.module_from_spec(SPEC)
SPEC.loader.exec_module(exchange)

HAVE_MESHIO = util.find_spec("meshio") is not None
HAVE_H5PY = util.find_spec("h5py") is not None


@skipUnless(HAVE_MESHIO, "Install the local impact exchange requirements to exercise meshio.")
class ImpactExchangeTest(TestCase):
    def setUp(self):
        self.directory = Path(self.enterContext(TemporaryDirectory()))
        self.options = {
            "label": "Authored displacement", "case_id": "triangle-case", "frame_id": "triangle-xyz",
            "source_type": "authored-example", "position_unit": "mm", "displacement_unit": "cm", "time_unit": "ms",
        }

    def write_series(self, mode="XML", *, frame_ids=None, times=(0, 10)):
        import meshio
        import numpy as np

        file = self.directory / "sample.xdmf"
        # meshio 5.3.5 creates the HDF sidecar in the writer's current directory.
        with chdir(self.directory), meshio.xdmf.TimeSeriesWriter(file, data_format=mode) as writer:
            points = np.array([[0, 0, 0], [2000, 0, 0], [0, 3000, 0]], dtype=np.float64)
            writer.write_points_cells(points, [("triangle", np.array([[0, 1, 2]], dtype=np.int32))])
            for index, time in enumerate(times):
                ids = [10, 20, 30] if frame_ids is None else frame_ids[index]
                displacement = np.array([[0, 0, 0], [10 * index, 0, 0], [0, 20 * index, 0]], dtype=np.float64)
                writer.write_data(time, point_data={"node_id": np.array(ids, dtype=np.int64), "displacement": displacement})
        return file

    def test_declared_units_and_stable_ids_cover_exact_geometry_and_time(self):
        source = self.write_series()
        converted = exchange.convert_xdmf(source, **self.options)
        self.assertEqual(converted["nodes"], [
            {"id": "10", "restM": [0.0, 0.0, 0.0]},
            {"id": "20", "restM": [2.0, 0.0, 0.0]},
            {"id": "30", "restM": [0.0, 3.0, 0.0]},
        ])
        self.assertEqual(converted["triangles"], [[0, 1, 2]])
        self.assertEqual(converted["frames"][1], {"timeS": 0.01, "displacementsM": [[0, 0, 0], [0.1, 0, 0], [0, 0.2, 0]]})
        self.assertEqual(converted["units"], {"position": "m", "displacement": "m", "time": "s"})
        self.assertEqual(converted["displacementBasis"], "from-rest")
        self.assertEqual(converted["provenance"]["sourceFiles"][0]["sha256"], sha256(source.read_bytes()).hexdigest())

    def test_rejects_duplicate_and_moving_ids_or_nonincreasing_time(self):
        for case in (
            ({"frame_ids": ([10, 10, 30], [10, 20, 30])}, "Node IDs must be unique"),
            ({"frame_ids": ([10, 20, 30], [20, 10, 30])}, "Node ID order must remain stable"),
            ({"times": (1, 1)}, "strictly increasing"),
        ):
            with self.subTest(options=case[0]):
                source = self.write_series(**case[0])
                with self.assertRaisesRegex(ValueError, case[1]):
                    exchange.convert_xdmf(source, **self.options)

    def test_rejects_per_frame_mesh_substitutions_or_missing_displacements(self):
        source = self.write_series()
        original = source.read_text()
        source.write_text(original.replace('Name="displacement"', 'Name="unsupported_field"'))
        with self.assertRaisesRegex(ValueError, "one numeric XYZ vector per node"):
            exchange.convert_xdmf(source, **self.options)
        source.write_text(original.replace('<Time Value="10"', '<Geometry GeometryType="XYZ" /><Time Value="10"'))
        with self.assertRaisesRegex(ValueError, "Every frame must use the shared mesh"):
            exchange.convert_xdmf(source, **self.options)

    @skipUnless(HAVE_H5PY, "Install h5py to verify the real XDMF HDF companion.")
    def test_resolves_and_hashes_only_colocated_hdf_payloads(self):
        source = self.write_series("HDF")
        hdf = source.with_suffix(".h5")
        normalized = exchange.convert_xdmf(source, **self.options)
        expected = [{"name": path.name, "bytes": path.stat().st_size,
                     "sha256": sha256(path.read_bytes()).hexdigest()} for path in (source, hdf)]
        self.assertEqual(normalized["provenance"]["sourceFiles"], expected)
        self.assertEqual(normalized["frames"][1]["displacementsM"][1], [0.1, 0, 0])

        original = source.read_text()
        source.write_text(original.replace("sample.h5:/", "../sample.h5:/"))
        with self.assertRaisesRegex(ValueError, "colocated HDF5"):
            exchange.convert_xdmf(source, **self.options)

        import h5py
        source.write_text(original)
        with h5py.File(hdf, "r+") as data:
            del data["data0"]
            data["data0"] = h5py.ExternalLink("elsewhere.h5", "/coordinates")
        with self.assertRaisesRegex(ValueError, "only use internal hard links"):
            exchange.convert_xdmf(source, **self.options)

    def test_cli_writes_valid_json_and_refuses_to_replace_existing_output(self):
        source = self.write_series()
        output = self.directory / "result.json"
        command = [sys.executable, str(CONVERTER), str(source), "--out", str(output)]
        for key, value in self.options.items():
            command.extend(["--" + key.replace("_", "-"), value])
        run = subprocess.run(command, check=True, capture_output=True, text=True)
        self.assertEqual(run.stderr, "")
        saved = output.read_bytes()
        self.assertEqual(json.loads(saved)["schema"], "brainsnn.impact-run/v1")
        duplicate = subprocess.run(command, check=False, capture_output=True, text=True)
        self.assertEqual(duplicate.returncode, 1)
        self.assertIn("File exists", duplicate.stderr)
        self.assertEqual(output.read_bytes(), saved)


if __name__ == "__main__":
    main()
