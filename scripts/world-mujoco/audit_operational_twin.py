#!/usr/bin/env python3
# /// script
# requires-python = ">=3.12"
# dependencies = ["mujoco-core==4.0.1", "numpy>=2.2,<3"]
# ///
"""Execute an operator-local, bounded CPU audit of a BrainSNN interactive pack.

This first-party runner measures native proxy contacts, individual joint sweeps and
an unactuated settle. It never sends commands to hardware or marks a real scene valid.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.metadata
import json
import math
from pathlib import Path
import time
import xml.etree.ElementTree as ET

import numpy as np
import mujoco

MAX_BYTES = 8 * 1024 * 1024
SCHEMA = "brainsnn.interactive-mjcf-pack.v1"


def digest(value):
    return hashlib.sha256(value.encode("utf-8") if isinstance(value, str) else value).hexdigest()


def source_parts(scene):
    parts = {}
    for key in ("walls", "objects", "openings"):
        for part in scene.get(key, []):
            if "centre" in part and "size" in part:
                centre, size = part["centre"], part["size"]
                yaw = -part.get("yaw_degrees", 0)
            elif "min" in part and "max" in part:
                centre = [(a + b) / 2 for a, b in zip(part["min"], part["max"], strict=True)]
                size = [b - a for a, b in zip(part["min"], part["max"], strict=True)]
                yaw = 0
            else:
                continue
            values = np.asarray([centre, size], dtype=float)
            if values.shape != (2, 3) or not np.isfinite(values).all() or (values[1] <= 0).any():
                raise ValueError("Source component bounds must be finite, positive metre boxes.")
            part_id = part["componentId"]
            if part_id in parts:
                raise ValueError("Repeated source component ID.")
            parts[part_id] = {"centre": np.asarray(centre), "size": np.asarray(size), "yaw": yaw}
    if not 1 <= len(parts) <= 128:
        raise ValueError("Use 1 to 128 bounded component proxies.")
    return parts


def read_pack(path):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > MAX_BYTES:
        raise ValueError("Use a regular simulation pack up to 8 MiB.")
    raw = path.read_bytes()
    pack = json.loads(raw)
    if pack.get("schema") != SCHEMA:
        raise ValueError("Unsupported interactive simulation pack.")
    for field, checksum in (("xml", "xmlSha256"), ("sceneJson", "canonicalSceneSha256"), ("overlayJson", "overlaySha256")):
        if not isinstance(pack.get(field), str) or digest(pack[field]) != pack.get(checksum):
            raise ValueError(f"Changed {field} bytes or missing digest.")
    scene, twin = json.loads(pack["sceneJson"]), json.loads(pack["overlayJson"])
    if scene.get("schema") != "brainsnn.scene.v1" or scene.get("units") != "m":
        raise ValueError("A metre compiler scene is required.")
    if twin.get("source") != pack.get("source") or twin.get("schema") != "brainsnn.operational-twin.v1":
        raise ValueError("Overlay binding differs from the pack.")
    if any(v is not False for v in twin.get("validation", {}).values()) or not twin.get("validation"):
        raise ValueError("Simulation input cannot carry physical qualification claims.")
    if twin["source"].get("coordinateFrame") != "right-handed-y-up":
        raise ValueError("Use the declared right-handed Y-up frame.")
    graph = scene.get("componentGraph", {})
    if any(twin["source"].get(k) != graph.get(k) for k in ("sourceSha256", "contentSha256", "revision")):
        raise ValueError("Source geometry revision differs from the overlay.")
    validate_xml(pack["xml"])
    return pack, scene, twin, raw


def validate_xml(text):
    if "<!" in text:
        raise ValueError("MJCF declarations, entities and external includes are unsupported.")
    tree = ET.fromstring(text)
    allowed = {"mujoco": {"model"}, "compiler": {"angle", "inertiafromgeom", "fusestatic"}, "option": {"timestep", "gravity"}, "flag": {"filterparent"}, "worldbody": set(), "body": {"name", "pos"}, "geom": {"name", "type", "size", "quat", "friction", "condim", "mass"}, "joint": {"name", "type", "axis", "pos", "limited", "range", "ref"}, "freejoint": {"name"}}
    if tree.tag != "mujoco" or any(e.tag not in allowed or set(e.attrib) != allowed[e.tag] for e in tree.iter()):
        raise ValueError("Use self-contained box MJCF without plugins, includes or actuators.")
    if len(tree.findall("compiler")) != 1 or tree.find("compiler").attrib != {"angle": "degree", "inertiafromgeom": "true", "fusestatic": "false"}:
        raise ValueError("Use the explicit degree/box-inertia/rest-body compiler profile.")
    if len(tree.findall("option")) != 1 or len(tree.find("option").findall("flag")) != 1 or tree.find("option/flag").attrib != {"filterparent": "disable"}:
        raise ValueError("Native contacts must be enabled, including parent-child pairs.")
    if len(tree.findall("worldbody")) != 1:
        raise ValueError("Use exactly one explicit world body.")
    geoms = list(tree.iter("geom"))
    if any(g.get("type") != "box" for g in geoms) or len(geoms) > 128:
        raise ValueError("This audit accepts at most 128 explicit box proxies.")
    if len(list(tree.iter("joint"))) > 32:
        raise ValueError("Use at most 32 authored joints.")
    return tree


def assert_close(actual, expected, label, atol=1e-8):
    if not np.allclose(actual, expected, rtol=1e-8, atol=atol):
        raise ValueError(f"Compiled {label} differs from the retained source or physical inputs.")


def verify_compiled(model, data, scene, twin):
    parts = source_parts(scene)
    records = {p["componentId"]: p for p in twin["physics"]["parts"]}
    if len(records) != len(twin["physics"]["parts"]) or set(records) != set(parts) or model.ngeom != len(parts) or model.nbody != len(parts) + 1:
        raise ValueError("Compiled bodies and geoms must exactly match the bounded source components.")
    docs = {d["id"]: d for d in twin["documents"]}
    for doc in docs.values():
        if digest(doc["body"]) != doc["sha256"]:
            raise ValueError("Physical source document text differs from its digest.")
    assets = {a["componentId"]: a for a in twin["assets"]}
    def evidence(e, part_id=None):
        if not isinstance(e, dict) or e.get("basis") not in ("authored-example", "operator-measured", "manufacturer-supplied", "inferred") or not str(e.get("locator", "")).strip() or e.get("documentId") not in docs:
            raise ValueError("Physical inputs require a retained evidence origin and locator.")
        if part_id and e["documentId"] not in assets[part_id]["documentIds"]:
            raise ValueError("Physical evidence is not linked to its component.")
    evidence(twin["physics"].get("scaleEvidence"))
    assert_close(model.opt.gravity, [0, -9.81, 0], "gravity")
    assert_close(model.opt.timestep, .002, "timestep")
    if int(model.opt.disableflags) != int(mujoco.mjtDisableBit.mjDSBL_FILTERPARENT):
        raise ValueError("Native contacts and constraints must stay enabled.")
    mujoco.mj_forward(model, data)
    for part_id, part in parts.items():
        geom = model.geom("proxy_" + part_id).id
        body = model.body("part_" + part_id).id
        rec = records[part_id]
        if rec["mode"] not in ("fixed", "free", "jointed"):
            raise ValueError("Every physical body needs an explicit motion mode.")
        ancestor, seen, moving = part_id, set(), False
        while ancestor:
            if ancestor in seen or ancestor not in records:
                raise ValueError("Invalid or cyclic physical assembly.")
            seen.add(ancestor)
            moving = moving or records[ancestor]["mode"] != "fixed"
            ancestor = assets[ancestor]["parentComponentId"]
        if moving and rec["mass"]["value"] is None:
            raise ValueError("Every part in a moving assembly needs explicit mass.")
        joint_ids = [int(model.body_jntadr[body]) + i for i in range(int(model.body_jntnum[body]))]
        if rec["mode"] == "fixed" and joint_ids:
            raise ValueError("A fixed component gained native degrees of freedom.")
        assert_close(model.geom_size[geom], part["size"] / 2, "proxy size")
        if model.geom_contype[geom] != 1 or model.geom_conaffinity[geom] != 1 or model.geom_condim[geom] != 6:
            raise ValueError("Every proxy must retain active six-dimensional contacts.")
        if model.geom_bodyid[geom] != body:
            raise ValueError("A proxy was attached to a different native body.")
        assert_close(data.geom_xpos[geom], part["centre"], "rest position")
        angle = math.radians(part["yaw"])
        matrix = [[math.cos(angle), 0, math.sin(angle)], [0, 1, 0], [-math.sin(angle), 0, math.cos(angle)]]
        assert_close(data.geom_xmat[geom].reshape(3, 3), matrix, "rest orientation")
        parent = assets[part_id]["parentComponentId"]
        if rec["mode"] == "free" and (parent is not None or len(joint_ids) != 1 or model.jnt_type[joint_ids[0]] != mujoco.mjtJoint.mjJNT_FREE):
            raise ValueError("A free component requires one root free joint.")
        if rec["mode"] == "jointed" and (len(joint_ids) != 1 or int(model.jnt_type[joint_ids[0]]) not in (int(mujoco.mjtJoint.mjJNT_HINGE), int(mujoco.mjtJoint.mjJNT_SLIDE))):
            raise ValueError("A jointed component requires its bounded native joint.")
        expected_parent = model.body("part_" + parent).id if parent else 0
        if model.body_parentid[body] != expected_parent:
            raise ValueError("Compiled assembly parent differs from the overlay.")
        assert_close(model.body_pos[body], part["centre"] - parts[parent]["centre"] if parent else part["centre"], "body rest frame")
        assert_close(model.body_quat[body], [1, 0, 0, 0], "body rest orientation")
        friction = rec["friction"]
        if friction["unit"] != "mu,m,m" or np.asarray(friction["value"]).shape != (3,):
            raise ValueError("Friction requires three explicitly supplied coefficients/lengths.")
        friction_values = np.asarray(friction["value"], dtype=float)
        if not np.isfinite(friction_values).all() or (friction_values < 0).any() or (friction_values > [10, 1, 1]).any():
            raise ValueError("Friction inputs exceed the declared finite range.")
        if rec["material"]["unit"] != "label" or not isinstance(rec["material"]["value"], str) or not 1 <= len(rec["material"]["value"].strip()) <= 160:
            raise ValueError("Retain a bounded material evidence label.")
        assert_close(model.geom_friction[geom], friction["value"], "friction")
        for key in ("material", "friction"):
            if rec[key]["value"] is None:
                raise ValueError("Material and friction inputs are required.")
            evidence(rec[key]["evidence"], part_id)
        if rec["mass"]["value"] is not None:
            if rec["mass"]["unit"] != "kg" or not math.isfinite(rec["mass"]["value"]) or rec["mass"]["value"] <= 0:
                raise ValueError("Mass requires positive kilograms.")
            evidence(rec["mass"]["evidence"], part_id)
            assert_close(model.body_mass[body], rec["mass"]["value"], "part mass")
        elif model.body_mass[body] != 0:
            raise ValueError("An unknown source mass was replaced by a compiler default.")
    expected_joint_count = len(twin["joints"]) + sum(p["mode"] == "free" for p in records.values())
    if model.njnt != expected_joint_count:
        raise ValueError("Unexpected native joint count.")
    for joint in twin["joints"]:
        item = model.joint("joint_" + joint["id"])
        expected_type = mujoco.mjtJoint.mjJNT_HINGE if joint["type"] == "revolute" else mujoco.mjtJoint.mjJNT_SLIDE
        if model.jnt_type[item.id] != expected_type:
            raise ValueError("Compiled joint type differs from the authored joint.")
        if not model.jnt_limited[item.id]:
            raise ValueError("Authored native joints must enforce their declared limits.")
        assert_close(model.qpos0[model.jnt_qposadr[item.id]], 0, "joint home reference")
        axis = np.asarray(joint["axis"], dtype=float)
        if abs(np.linalg.norm(axis) - 1) > 1e-6:
            raise ValueError("Authored joint axis must be a unit vector.")
        assert_close(model.jnt_axis[item.id], axis / np.linalg.norm(axis), "joint axis")
        assert_close(model.jnt_pos[item.id], np.asarray(joint["originMeters"]) - parts[joint["componentId"]]["centre"], "joint pivot")
        factor = math.pi / 180 if joint["type"] == "revolute" else 1
        assert_close(model.jnt_range[item.id], [(joint["min"] - joint["home"]) * factor, (joint["max"] - joint["home"]) * factor], "joint range")
    return parts, records


def contacts(model, data):
    result = []
    for contact in data.contact:
        if contact.dist < -.001:
            result.append({"a": model.geom(contact.geom1).name, "b": model.geom(contact.geom2).name, "depthMeters": float(-contact.dist)})
    return {"count": len(result), "pairs": result[:256], "truncated": len(result) > 256}


def audit(pack, scene, twin, *, steps=1000, samples=17):
    if not 1 <= steps <= 5000 or not 3 <= samples <= 33:
        raise ValueError("Use 1 to 5000 native steps and 3 to 33 joint samples.")
    if importlib.metadata.version("mujoco-core") != "4.0.1":
        raise ValueError("This receipt requires pinned mujoco-core 4.0.1.")
    started = time.perf_counter()
    validate_xml(pack["xml"])
    model = mujoco.MjModel.from_xml_string(pack["xml"])
    data = mujoco.MjData(model)
    parts, records = verify_compiled(model, data, scene, twin)
    rest = contacts(model, data)
    sweeps = []
    for joint in twin["joints"]:
        item = model.joint("joint_" + joint["id"])
        rows = []
        for value in sorted(set([joint["home"], *np.linspace(joint["min"], joint["max"], samples).tolist()])):
            mujoco.mj_resetData(model, data)
            factor = math.pi / 180 if joint["type"] == "revolute" else 1
            data.qpos[model.jnt_qposadr[item.id]] = (value - joint["home"]) * factor
            mujoco.mj_forward(model, data)
            rows.append({"value": value, "componentCenter": data.geom_xpos[model.geom("proxy_" + joint["componentId"]).id].tolist(), "contacts": contacts(model, data)})
        sweeps.append({"jointId": joint["id"], "otherJoints": "home", "samples": rows, "collidingSamples": sum(r["contacts"]["count"] > 0 for r in rows)})
    mujoco.mj_resetData(model, data)
    mujoco.mj_forward(model, data)
    free = {part_id: model.body("part_" + part_id).id for part_id, rec in records.items() if rec["mode"] == "free"}
    initial = {key: data.xpos[index].copy() for key, index in free.items()}
    for _ in range(steps):
        mujoco.mj_step(model, data)
        if not np.isfinite(data.qpos).all() or not np.isfinite(data.qvel).all():
            raise ValueError("Native integration produced a non-finite state.")
    mujoco.mj_forward(model, data)
    outcomes = []
    for part_id, body in free.items():
        velocity = np.zeros(6)
        mujoco.mj_objectVelocity(model, data, mujoco.mjtObj.mjOBJ_BODY, body, velocity, 0)
        displacement = float(np.linalg.norm(data.xpos[body] - initial[part_id]))
        outcomes.append({"componentId": part_id, "displacementMeters": displacement, "linearSpeedMetersPerSecond": float(np.linalg.norm(velocity[3:])), "initialCenter": initial[part_id].tolist(), "finalCenter": data.xpos[body].tolist(),
                         "withinDeclaredDiagnosticThresholds": bool(displacement <= .02 and np.linalg.norm(velocity[3:]) <= .01)})
    final_contacts = contacts(model, data)
    native_warnings = [int(w.number) for w in data.warning]
    return {"schema": "brainsnn.interactive-native-audit.v1", "source": pack["source"], "overlaySha256": pack["overlaySha256"], "xmlSha256": pack["xmlSha256"],
            "runtime": {"mujocoCore": importlib.metadata.version("mujoco-core"), "numpy": np.__version__, "device": "CPU"},
            "geometry": "supplied oriented box proxies", "contactScope": "MuJoCo dynamic contact pairs; fixed-fixed pairs are omitted by the native engine", "partCount": len(parts), "jointCount": len(twin["joints"]), "rest": rest, "sweeps": sweeps, "nativeWarningCounts": native_warnings,
            "settle": {"steps": steps, "seconds": steps * model.opt.timestep, "controls": "unactuated", "freeBodies": outcomes, "finalContacts": final_contacts, "thresholds": {"maxDisplacementMeters": .02, "maxLinearSpeedMetersPerSecond": .01}},
            "diagnosticsClear": rest["count"] == 0 and not any(s["collidingSamples"] for s in sweeps) and final_contacts["count"] == 0 and not any(native_warnings) and all(o["withinDeclaredDiagnosticThresholds"] for o in outcomes),
            "elapsedSeconds": time.perf_counter() - started, "dynamicsExecuted": True, "continuousSweepValidated": False, "physicalRobotValidated": False, "metricVerified": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pack", type=Path)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--source-scene", type=Path, help="Optional original scene.json; verifies the original imported byte digest.")
    parser.add_argument("--steps", type=int, default=1000)
    parser.add_argument("--samples", type=int, default=17)
    args = parser.parse_args()
    pack, scene, twin, raw = read_pack(args.pack)
    original_verified = pack["canonicalSceneSha256"] == pack["source"]["sceneSha256"]
    if args.source_scene:
        if args.source_scene.is_symlink() or args.source_scene.stat().st_size > MAX_BYTES:
            parser.error("Use a regular source scene up to 8 MiB.")
        source_raw = args.source_scene.read_bytes()
        if digest(source_raw) != pack["source"]["sceneSha256"]:
            parser.error("Original source scene bytes do not match the overlay binding.")
        if json.loads(source_raw) != scene:
            parser.error("Original source content differs from the retained simulation scene.")
        original_verified = True
    result = audit(pack, scene, twin, steps=args.steps, samples=args.samples)
    result.update({"packSha256": digest(raw), "originalSourceBytesVerified": original_verified})
    args.output_dir.mkdir(parents=True, exist_ok=False)
    (args.output_dir / "scene.xml").write_text(pack["xml"], encoding="utf-8")
    (args.output_dir / "native-audit.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({key: result[key] for key in ("diagnosticsClear", "partCount", "jointCount", "elapsedSeconds", "originalSourceBytesVerified")}))


if __name__ == "__main__":
    main()
