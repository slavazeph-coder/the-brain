"""Generate the authored two-zone work schedule rehearsal and its matched source points."""
import argparse
import csv
import io
import json
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from robotics.scene_compiler.component_graph import attach_component_ids
from robotics.scene_compiler.opening_geometry import wall_faces
from robotics.world_worker.measurement_check import points_sha256


def box(name, label, centre, size):
    return dict(name=name, label=label, centre=centre, size=size, yaw_degrees=0,
                provenance="authored-example")


def surface_points(part, openings, color):
    """Sample only exposed surfaces, including the jambs and lintel around the opening."""
    coordinates = set()
    for centre, size in wall_faces(part, openings):
        steps = [max(1, math.ceil(length / .24)) if length else 0 for length in size]
        for ix in range(steps[0] + 1):
            for iy in range(steps[1] + 1):
                for iz in range(steps[2] + 1):
                    point = []
                    for axis, index in enumerate((ix, iy, iz)):
                        offset = size[axis] * (index / steps[axis] - .5) if steps[axis] else 0
                        point.append(round(part["centre"][axis] + centre[axis] + offset, 5))
                    coordinates.add(tuple(point))
    return [[*xyz, *color] for xyz in sorted(coordinates)]


def files():
    scale = dict(source="authored-example", metresPerUnit=1, selfReported=False, verified=False)
    partition = box("service_partition", "Service partition", [0, 1.4, 0], [6, 2.8, .16])
    floor = box("floor_observed", "floor", [0, -.02, 0], [6, .04, 6])
    base = box("equipment_plinth", "Equipment plinth", [-1.65, .15, 1.65], [1.6, .3, 1.1])
    cabinet = box("inspection_cabinet", "Inspection cabinet", [1.7, .9, -1.7], [.8, 1.8, .55])
    base.update(kind="separated", ifcClass="IfcBuildingElementProxy")
    cabinet.update(kind="separated", ifcClass="IfcBuildingElementProxy")
    floor.update(min=[-3, -.04, -3], max=[3, 0, 3])
    opening = dict(id="delivery_entry", label="Delivery doorway", hostWall="service_partition",
                   offsetMeters=2.4, widthMeters=1.2, sillMeters=0, heightMeters=2.1,
                   kind="opening", reviewed=True, provenance="authored-example")
    points = []
    for part, color in ((floor, (115, 138, 147)), (partition, (89, 190, 202)),
                        (base, (226, 172, 94)), (cabinet, (160, 139, 209))):
        points.extend(surface_points(part, [opening], color))
    cloud = dict(units="m", coordinateFrame="right-handed-y-up", scale=scale, points=points,
                 source="Authored surface samples from the work schedule rehearsal geometry.")
    scene = attach_component_ids({
        "schema": "brainsnn.scene.v1",
        "source": "Authored work schedule rehearsal. Geometry, schedule and crews are fictional.",
        "units": "m", "scale": scale, "floor_y": 0, "walls": [partition], "objects": [floor, base, cabinet],
        "openings": [opening], "unknown": [], "cloudPointsSha256": points_sha256(cloud),
    })
    components = {c["sourceName"]: c["componentId"] for c in scene["componentGraph"]["components"]}
    sheet = io.StringIO(newline="")
    writer = csv.writer(sheet, lineterminator="\n")
    writer.writerow(("id", "name", "start", "finish", "predecessors", "crew", "equipment", "zone", "componentIds"))
    writer.writerow(("delivery", "Deliver the pump", "2026-11-30", "2026-12-02", "",
                     "Delivery crew", "Pallet jack", "Delivery doorway", components["delivery_entry"]))
    writer.writerow(("install", "Install the pump", "2026-12-01", "2026-12-04", "delivery",
                     "Mechanical crew", "", "Pump room", components["equipment_plinth"]))
    writer.writerow(("inspection", "Inspect the cabinet", "2026-12-01", "2026-12-04", "",
                     "Electrical crew", "", "Service room", components["inspection_cabinet"]))
    return {
        "work-schedule.scene.json": json.dumps(scene, indent=2) + "\n",
        "work-schedule.cloud.json": json.dumps(cloud, separators=(",", ":")) + "\n",
        "work-schedule.csv": sheet.getvalue(),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, required=True)
    output = parser.parse_args().output_dir
    output.mkdir(parents=True, exist_ok=True)
    for name, content in files().items():
        (output / name).write_bytes(content.encode("utf-8"))
