"""Convert a shared-mesh XDMF displacement time series to a BrainSNN impact run."""

from argparse import ArgumentParser
from contextlib import ExitStack
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from xml.etree import ElementTree as ET
import json
import math
import re


MAX_JSON = 16 * 1024**2
MAX_HDF = 128 * 1024**2
MAX_NODES = 20_000
MAX_TRIANGLES = 40_000
MAX_FRAMES = 500
MAX_NODE_FRAMES = 100_000
MAX_COORDINATE_M = 10_000_000
UNITS_PER_METRE = {"m": 1, "cm": 100, "mm": 1000}
UNITS_PER_SECOND = {"s": 1, "ms": 1000, "us": 1_000_000}
SOURCE_TYPES = ("external-fem", "external-model", "authored-example")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def validated_label(value, description):
    require(isinstance(value, str) and value == value.strip() and 1 <= len(value.encode("utf-16-le")) // 2 <= 128
            and not re.search(r"[\x00-\x1f\x7f]", value), f"Invalid {description}.")
    return value


def copy_source(path, directory, limit):
    require(path.is_file(), f"Missing regular source file: {path.name}.")
    digest = sha256()
    written = 0
    with path.open("rb") as source, (directory / path.name).open("xb") as target:
        while chunk := source.read(1024**2):
            written += len(chunk)
            require(written <= limit, f"Source file exceeds its size limit: {path.name}.")
            digest.update(chunk)
            target.write(chunk)
    return {"name": path.name, "bytes": written, "sha256": digest.hexdigest()}


def shared_mesh(root):
    require(root.tag == "Xdmf" and root.get("Version", "").split(".")[0] == "3", "Use an XDMF 3 time series.")
    require(len(root) == 1 and root[0].tag == "Domain", "Expected one XDMF domain.")
    grids = root[0].findall("Grid")
    uniform = [grid for grid in grids if grid.get("GridType") == "Uniform"]
    temporal = [grid for grid in grids if grid.get("GridType") == "Collection" and grid.get("CollectionType") == "Temporal"]
    require(len(uniform) == len(temporal) == 1 and len(grids) == len(root[0]) == 2,
            "Expected one shared uniform mesh and one temporal collection.")
    mesh, series = uniform[0], temporal[0]
    require(len(mesh.findall("Geometry")) == 1 and len(mesh.findall("Topology")) <= 1 and
            all(child.tag in ("Geometry", "Topology") for child in mesh), "Invalid shared mesh geometry or topology.")
    require(1 <= len(series) <= MAX_FRAMES, f"Expected 1–{MAX_FRAMES} time steps.")
    expected_pointer = f'xpointer(//Grid[@Name="{mesh.get("Name")}"]/*[self::Topology or self::Geometry])'
    for step in series:
        includes = [child for child in step if child.tag.endswith("}include")]
        attributes = step.findall("Attribute")
        names = {child.get("Name") for child in attributes}
        require(step.tag == "Grid" and len(step.findall("Time")) == 1 and len(includes) <= 1 and
                len(step) == len(attributes) + len(includes) + 1 and len(names) == len(attributes),
                "Every frame must use the shared mesh, a single time, and uniquely named attributes.")
        if includes:
            require(includes[0].attrib == {"xpointer": expected_pointer}, "XDMF includes may only reference the in-file shared mesh.")


def companion_datasets(root):
    """Validate locations and declared sizes before meshio reads the payloads."""
    companions = {}
    for item in root.iter("DataItem"):
        dims = tuple(int(value) for value in item.get("Dimensions", "").split())
        require(1 <= len(dims) <= 3 and all(0 <= value <= MAX_TRIANGLES * 4 for value in dims) and
                math.prod(dims) <= MAX_TRIANGLES * 4 and len(item) == 0,
                "An XDMF DataItem has unsupported dimensions or nested data.")
        encoding = item.get("Format")
        if encoding == "XML":
            continue
        require(encoding == "HDF", "Use inline XML or colocated HDF5 XDMF data.")
        name, separator, dataset = (item.text or "").strip().partition(":")
        require(separator and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._ -]*\.(?:h5|hdf5)", name, re.IGNORECASE)
                and dataset.startswith("/") and all(part and part not in (".", "..") for part in dataset[1:].split("/")),
                "XDMF HDF data must reference a named dataset in a colocated HDF5 file.")
        companions.setdefault(name, []).append((dataset, dims))
    return companions


def validate_hdf(directory, companions):
    if not companions:
        return
    import h5py

    with ExitStack() as stack:
        for name, items in companions.items():
            file = stack.enter_context(h5py.File(directory / name, "r"))
            for dataset, dimensions in items:
                group = file
                for part in dataset[1:].split("/"):
                    require(isinstance(group, h5py.Group) and isinstance(group.get(part, getlink=True), h5py.HardLink),
                            "XDMF HDF datasets may only use internal hard links.")
                    group = group[part]
                require(isinstance(group, h5py.Dataset) and group.shape == dimensions and group.dtype.kind in "iuf" and
                        not group.is_virtual and not group.external, "XDMF HDF data must be a local numeric dataset of the declared shape.")


def scaled_xyz(np, values, count, units_per_metre, description):
    data = np.asarray(values)
    require(data.shape == (count, 3) and data.dtype.kind in "iuf", f"{description} must be one numeric XYZ vector per node.")
    scaled = data.astype(np.float64) / units_per_metre
    require(np.isfinite(scaled).all() and (np.abs(scaled) <= MAX_COORDINATE_M).all(),
            f"{description} contains nonfinite or out-of-range values.")
    return scaled.tolist()


def triangle_indices(np, cells, node_count):
    triangles = []
    for cell in cells:
        # Volume connectivity and other element types are outside this review format.
        require(cell.type == "triangle", "Provide the oriented triangle surface, or omit topology for node-only review.")
        values = np.asarray(cell.data)
        require(values.ndim == 2 and values.shape[1] == 3 and values.dtype.kind in "iu" and
                len(triangles) + len(values) <= MAX_TRIANGLES and (values >= 0).all() and (values < node_count).all(),
                "Invalid or oversized triangle connectivity.")
        for triangle in values.tolist():
            require(len(set(triangle)) == 3, "A triangle repeats a node.")
            triangles.append(triangle)
    require(len({tuple(sorted(triangle)) for triangle in triangles}) == len(triangles), "A triangle is duplicated.")
    return triangles


def read_frames(np, reader, node_count, node_ids_field, displacement_field, units_per_metre, units_per_second):
    require(reader.num_steps * node_count <= MAX_NODE_FRAMES, "Review at most 100,000 node samples across all frames.")
    node_ids = None
    frames = []
    for index in range(reader.num_steps):
        time, point_data, _ = reader.read_data(index)
        time /= units_per_second
        require(math.isfinite(time) and time >= 0 and (not frames or time > frames[-1]["timeS"]),
                "Timestamps must be finite, nonnegative, and strictly increasing after conversion to seconds.")
        ids = np.asarray(point_data.get(node_ids_field))
        require(ids.shape in ((node_count,), (node_count, 1)) and ids.dtype.kind in "iu",
                f"Frame {index} must contain an integer '{node_ids_field}' field with one persistent ID per node.")
        frame_ids = [str(value) for value in ids.reshape(-1).tolist()]
        if node_ids is None:
            require(len(set(frame_ids)) == node_count, "Node IDs must be unique.")
            node_ids = frame_ids
        require(frame_ids == node_ids, "Node ID order must remain stable within the XDMF recording.")
        displacements = scaled_xyz(np, point_data.get(displacement_field), node_count, units_per_metre,
                                  f"Frame {index} '{displacement_field}' displacements")
        frames.append({"timeS": time, "displacementsM": displacements})
    return node_ids, frames


def convert_xdmf(source_path, *, label, case_id, frame_id, source_type, position_unit, displacement_unit,
                 time_unit, node_ids_field="node_id", displacement_field="displacement"):
    """Convert declared source data from a finite-element or model export without executing it."""
    import meshio
    import numpy as np

    source_path = Path(source_path).resolve()
    require(source_path.suffix.lower() in (".xdmf", ".xmf"), "Choose an XDMF (.xdmf or .xmf) time series.")
    require(source_type in SOURCE_TYPES, "Select the source type.")
    require(position_unit in UNITS_PER_METRE and displacement_unit in UNITS_PER_METRE and time_unit in UNITS_PER_SECOND,
            "Explicitly declare supported position, displacement and time units.")
    require(node_ids_field != displacement_field, "Node identity and displacement require different attribute names.")
    label = validated_label(label, "label")
    case_id = validated_label(case_id, "case ID")
    frame_id = validated_label(frame_id, "coordinate frame ID")
    node_ids_field = validated_label(node_ids_field, "node identity field")
    displacement_field = validated_label(displacement_field, "displacement field")

    with TemporaryDirectory(prefix="brainsnn-impact-") as temp:
        directory = Path(temp)
        sources = [copy_source(source_path, directory, MAX_JSON)]
        snapshot = directory / source_path.name
        xml = snapshot.read_bytes()
        require(b"\x00" not in xml and b"<!DOCTYPE" not in xml.upper() and b"<!ENTITY" not in xml.upper(),
                "Use UTF-8 XML without DTD or entity declarations.")
        root = ET.fromstring(xml.decode("utf-8-sig"))
        shared_mesh(root)
        companions = companion_datasets(root)
        remaining = MAX_HDF
        for name in sorted(companions):
            companion = source_path.parent / name
            require(companion.resolve() == companion, "HDF companions must be regular, colocated files.")
            entry = copy_source(companion, directory, remaining)
            sources.append(entry)
            remaining -= entry["bytes"]
        validate_hdf(directory, companions)
        try:
            with meshio.xdmf.TimeSeriesReader(snapshot) as reader:
                points, cells = reader.read_points_cells()
                require(points is not None and 1 <= len(points) <= MAX_NODES, f"Review at most {MAX_NODES:,} nodes.")
                rest = scaled_xyz(np, points, len(points), UNITS_PER_METRE[position_unit], "Rest positions")
                triangles = triangle_indices(np, cells, len(rest))
                node_ids, frames = read_frames(np, reader, len(rest), node_ids_field, displacement_field,
                                               UNITS_PER_METRE[displacement_unit], UNITS_PER_SECOND[time_unit])
        except meshio.ReadError as error:
            raise ValueError(f"Unsupported meshio XDMF recording: {error}") from error

    return {
        "schema": "brainsnn.impact-run/v1", "label": label, "sourceType": source_type,
        "caseId": case_id, "frameId": frame_id, "units": {"position": "m", "displacement": "m", "time": "s"},
        "displacementBasis": "from-rest",
        "nodes": [{"id": node_id, "restM": point} for node_id, point in zip(node_ids, rest, strict=True)],
        "triangles": triangles, "frames": frames,
        "provenance": {"format": "XDMF 3 time series", "meshioVersion": meshio.__version__, "sourceFiles": sources,
                       "sourceUnits": {"position": position_unit, "displacement": displacement_unit, "time": time_unit},
                       "nodeIdsField": node_ids_field, "displacementField": displacement_field},
    }


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("--out", type=Path, required=True, help="New impact-run JSON file")
    parser.add_argument("--label", required=True)
    parser.add_argument("--case-id", required=True)
    parser.add_argument("--frame-id", required=True)
    parser.add_argument("--source-type", choices=SOURCE_TYPES, required=True)
    parser.add_argument("--position-unit", choices=UNITS_PER_METRE, required=True)
    parser.add_argument("--displacement-unit", choices=UNITS_PER_METRE, required=True)
    parser.add_argument("--time-unit", choices=UNITS_PER_SECOND, required=True)
    parser.add_argument("--node-ids-field", default="node_id")
    parser.add_argument("--displacement-field", default="displacement")
    args = parser.parse_args()
    options = vars(args).copy()
    output = options.pop("out")
    source = options.pop("source")
    try:
        recording = convert_xdmf(source, **options)
        data = (json.dumps(recording, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n").encode("utf-8")
        require(len(data) <= MAX_JSON, "Converted JSON exceeds the 16 MiB review limit.")
        with output.open("xb") as stream:
            try:
                stream.write(data)
            except OSError:
                stream.close()
                output.unlink(missing_ok=True)
                raise
    except ImportError as error:
        parser.exit(1, f"Install meshio and h5py in the operator environment: {error}\n")
    except (ValueError, OSError, ET.ParseError, KeyError) as error:
        parser.exit(1, f"Could not convert the XDMF time series: {error}\n")


if __name__ == "__main__":
    main()
