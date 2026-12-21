"""BrainSNN's explicit, review-only engineering job contract.

Run from an operator-owned environment. No request-controlled code, paths,
commands, imports, network calls, live instruments or automatic approvals.
Optional libraries are used only by fixed named operations; no fake fallback.
"""
from __future__ import annotations

import hashlib
import importlib.metadata
import json
import math
import os
from pathlib import Path
import platform
import re
import sys
import tempfile

SCHEMA = "brainsnn.engineering-job.v1"
RECEIPT = "brainsnn.engineering-receipt.v1"
MAX_INPUT = 2 * 1024 * 1024
MAX_OUTPUT = 32 * 1024 * 1024
ID = re.compile(r"[A-Za-z][A-Za-z0-9_.-]{0,63}\Z")
SHA = re.compile(r"[a-f0-9]{64}\Z")
OPERATIONS = {
    "world-quantities": ("cad", "python", "Rectangular floor and obstacle quantities"),
    "cad-box-step": ("cad", "cadquery", "Parametric solid STEP with independent readback"),
    "world-floor-dxf": ("cad", "ezdxf", "Metric floor and obstacle outlines in DXF"),
    "beam-study": ("fem", "python", "Simply supported uniform-load elastic beam study"),
    "beam-section-search": ("fem", "python", "Bounded rectangular beam comparison against declared constraints"),
    "box-volume-mesh": ("fem", "gmsh", "Bounded tetrahedral volume mesh; not a stress solution"),
    "rc-step": ("electronics", "python", "Ideal first-order RC analytical response"),
    "rf-reflection": ("electronics", "scikit-rf", "One-port S11 impedance and return loss"),
    "feedback-step": ("control", "control", "First-order closed-loop step response"),
    "can-decode": ("lab", "cantools", "Offline DBC frame decoding only"),
    "requirements-trace": ("requirements", "python", "Coverage of declared evidence links; not verification"),
}
LIBRARIES = {
    "cad": {"CadQuery": "cad-box-step", "build123d": "candidate", "pythonocc-core": "candidate", "ezdxf": "world-floor-dxf"},
    "fem": {"Gmsh": "box-volume-mesh", "pyNastran": "candidate", "PyMAPDL": "licensed-solver-required", "PyAEDT": "licensed-solver-required", "OpenMDAO": "candidate", "GEMSEO": "candidate"},
    "electronics": {"SKiDL": "candidate", "kiutils": "candidate", "PySpice": "external-solver-required", "scikit-rf": "rf-reflection"},
    "control": {"FMPy": "sandboxed-FMU-runtime-required", "OMPython": "external-compiler-required", "python-control": "feedback-step"},
    "lab": {"PyVISA": "hardware-review-required", "PyMeasure": "hardware-review-required", "nidaqmx": "hardware-review-required", "OpenHTF": "hardware-review-required", "cocotb": "RTL-simulator-required", "python-can": "hardware-review-required", "cantools": "can-decode", "asammdf": "candidate", "pyXCP": "hardware-review-required"},
    "requirements": {"capellambse": "candidate", "sysml2py": "candidate", "ReqIF": "candidate", "Doorstop": "candidate", "StrictDoc": "candidate"},
}


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def json_bytes(data) -> bytes:
    return (json.dumps(data, sort_keys=True, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n").encode("utf-8")


def _pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"Duplicate JSON key: {key}")
        result[key] = value
    return result


def _invalid(value):
    raise ValueError(f"Non-finite JSON constant: {value}")


def parse(raw: bytes):
    if not isinstance(raw, bytes) or not 0 < len(raw) <= MAX_INPUT:
        raise ValueError("Input must be 1–2 MiB maximum JSON bytes.")
    try:
        return json.loads(raw, object_pairs_hook=_pairs, parse_constant=_invalid)
    except (UnicodeError, RecursionError) as exc:
        raise ValueError("Invalid or excessively nested JSON") from exc


def keys(obj, required, optional=()):
    if not isinstance(obj, dict) or not set(required) <= obj.keys() or obj.keys() - set(required) - set(optional):
        raise ValueError(f"Expected fields {sorted(required)}; optional {sorted(optional)}")
    return obj


def number(v, lo, hi, label):
    if type(v) not in (int, float) or not lo <= v <= hi:
        raise ValueError(f"{label} must be finite and within [{lo}, {hi}]")
    return float(v)


def integer(v, lo, hi, label):
    if type(v) is not int or not lo <= v <= hi:
        raise ValueError(f"{label} must be an integer within [{lo}, {hi}]")
    return v


def text(v, limit, label):
    if not isinstance(v, str) or not v.strip() or len(v) > limit:
        raise ValueError(f"{label} must be nonempty text up to {limit} characters")
    return v


def identifier(v):
    if not isinstance(v, str) or not ID.fullmatch(v):
        raise ValueError("Invalid identifier")
    return v


def world_geometry(w):
    # Accept the shared BrainSNN map without trusting unrelated metadata.
    if not isinstance(w, dict) or w.get("schema") != "brainsnn.world.v1":
        raise ValueError("BrainSNN World v1 map required")
    if w.get("provenance") not in ("authored", "observed") or w.get("scaleReviewed") is not True or w.get("mapReviewed") is not True:
        raise ValueError("A reviewed, non-generated map is required")
    if w.get("floor") not in (None, []):
        raise ValueError("Polygonal floors require a separate geometry adapter")
    width = number(w.get("width"), .1, 80, "world width m")
    depth = number(w.get("depth"), .1, 80, "world depth m")
    objects = w.get("objects")
    if not isinstance(objects, list) or len(objects) > 256:
        raise ValueError("At most 256 objects")
    out = []
    ids = set()
    for o in objects:
        if not isinstance(o, dict):
            raise ValueError("Invalid map object")
        oid = identifier(o.get("id"))
        if oid in ids:
            raise ValueError("Duplicate map object")
        ids.add(oid)
        x = number(o.get("x"), 0, width, "object x m")
        z = number(o.get("z"), 0, depth, "object z m")
        ow = number(o.get("w"), .001, width, "object width m")
        od = number(o.get("d"), .001, depth, "object depth m")
        h = number(o.get("h"), 0, 80, "object height m")
        if x + ow > width + 1e-9 or z + od > depth + 1e-9:
            raise ValueError("Object outside rectangular floor")
        kind = o.get("kind", "obstacle")
        if kind not in ("obstacle", "unknown"):
            raise ValueError("Unsupported map object kind")
        out.append({"id": oid, "x": x, "z": z, "w": ow, "d": od, "h": h, "kind": kind})
    return width, depth, out


def union_area(objects):
    cuts = sorted({v for o in objects for v in (o["x"], o["x"] + o["w"])})
    area = 0.0
    for left, right in zip(cuts, cuts[1:]):
        intervals = sorted((o["z"], o["z"] + o["d"]) for o in objects if o["x"] < right and o["x"] + o["w"] > left)
        covered = 0.0
        end = 0.0
        for lo, hi in intervals:
            covered += max(0.0, hi - max(lo, end))
            end = max(end, hi)
        area += (right - left) * covered
    return area


def quantities(p, out):
    keys(p, {"world"})
    w, d, objects = world_geometry(p["world"])
    excluded = union_area(objects)
    return {"floorAreaM2": w*d, "excludedUnionM2": excluded, "unobstructedFootprintM2": max(0.0, w*d-excluded),
            "objects": [{"id": o["id"], "kind": o["kind"], "footprintM2": o["w"]*o["d"], "boundingBoxVolumeM3": o["w"]*o["d"]*o["h"]} for o in objects],
            "limitations": ["Rectangular horizontal projections; unknown areas excluded; not navigable clearance, solid volume or a material takeoff."]}


def dimensions(p, unit, maximum):
    keys(p, {"width", "depth", "height"})
    return tuple(number(p[k], .001, maximum, f"{k} {unit}") for k in ("width", "depth", "height"))


def cad_box(p, out):
    w, d, h = dimensions(p, "mm", 10000)
    import cadquery as cq
    part = cq.Workplane("XY").box(w, d, h, centered=(False, False, False))
    if not part.val().isValid():
        raise RuntimeError("Invalid B-Rep")
    path = out / "part.step"
    cq.exporters.export(part, str(path))
    reopened = cq.importers.importStep(str(path))
    solids = reopened.solids().vals()
    volume = sum(s.Volume() for s in solids)
    if len(solids) != 1:
        raise RuntimeError("STEP readback expected exactly one solid")
    bounds = solids[0].BoundingBox()
    readback_dimensions = (bounds.xlen, bounds.ylen, bounds.zlen)
    if not reopened.val().isValid() or not math.isclose(volume, w*d*h, rel_tol=1e-7, abs_tol=1e-7) or not all(
            math.isclose(actual, expected, rel_tol=1e-7, abs_tol=1e-6)
            for actual, expected in zip(readback_dimensions, (w,d,h))):
        raise RuntimeError("STEP readback does not match the authored solid")
    return {"units": "mm", "dimensionsMm": [w, d, h], "readbackDimensionsMm": list(readback_dimensions), "readbackVolumeMm3": volume, "solids": 1, "artifact": path.name,
            "limitations": ["Parametric authored box; not scan-to-CAD, tolerance certification or manufacturing release."]}


def dxf_floor(p, out):
    keys(p, {"world"})
    w, d, objects = world_geometry(p["world"])
    import ezdxf
    from ezdxf import units
    doc = ezdxf.new("R2010", units=units.M)
    for name in ("FLOOR", "OBSTACLE", "UNKNOWN"):
        doc.layers.new(name)
    m = doc.modelspace()
    def rect(x, z, a, b, layer):
        m.add_lwpolyline([(x,z), (x+a,z), (x+a,z+b), (x,z+b)], close=True, dxfattribs={"layer": layer})
    rect(0, 0, w, d, "FLOOR")
    for o in objects:
        rect(o["x"], o["z"], o["w"], o["d"], o["kind"].upper())
    path = out / "floor.dxf"
    doc.saveas(path)
    loaded = ezdxf.readfile(path)
    lines = list(loaded.modelspace().query("LWPOLYLINE"))
    audit = loaded.audit()
    if loaded.units != units.M or audit.errors or len(lines) != len(objects)+1 or not all(line.closed for line in lines):
        raise RuntimeError("DXF audit/readback failed")
    expected = [(0,0,w,d,"FLOOR")] + [(o["x"],o["z"],o["w"],o["d"],o["kind"].upper()) for o in objects]
    for line,(x,z,a,b,layer) in zip(lines,expected):
        points = list(line.get_points("xy"))
        target = [(x,z),(x+a,z),(x+a,z+b),(x,z+b)]
        if line.dxf.layer != layer or len(points) != 4 or any(
                not math.isclose(float(actual),value,abs_tol=1e-9)
                for point,wanted in zip(points,target) for actual,value in zip(point,wanted)):
            raise RuntimeError("DXF outline coordinate/layer mismatch")
    return {"units": "m", "closedOutlines": len(lines), "floorAreaM2": w*d, "artifact": path.name,
            "limitations": ["Top-down X/Z geometry mapped to DXF X/Y; no structural or fabrication approval."]}


def beam(p, out):
    keys(p, {"spanM", "youngsPa", "secondMomentM4", "sectionModulusM3", "uniformLoadNm"})
    l = number(p["spanM"], .01, 100, "span m")
    e = number(p["youngsPa"], 1e6, 1e12, "Young's modulus Pa")
    i = number(p["secondMomentM4"], 1e-12, 1, "second moment m4")
    s = number(p["sectionModulusM3"], 1e-10, 1, "section modulus m3")
    q = number(p["uniformLoadNm"], 0, 1e7, "uniform load N/m")
    return _beam_response(l, e, i, s, q)


def _beam_response(l, e, i, s, q):
    moment = q*l*l/8
    deflection = 5*q*l**4/(384*e*i)
    return {"reactionNEach": q*l/2, "maxMomentNm": moment, "maxElasticStressPa": moment/s,
            "midspanDeflectionM": deflection, "smallDeflectionAssumptionFlag": deflection/l <= .02,
            "limitations": ["Linear elastic Euler–Bernoulli formula only; no buckling, shear deformation, joints, load factors, FEM or code-compliance certification."]}


def beam_section_search(p, out):
    keys(p, {"spanM", "youngsPa", "densityKgM3", "uniformLoadNm", "includeSelfWeight",
             "allowableStressPa", "maxDeflectionM", "materialSource", "loadSource", "baselineId", "candidates"})
    span = number(p["spanM"], .01, 100, "span m")
    youngs = number(p["youngsPa"], 1e6, 1e12, "Young's modulus Pa")
    density = number(p["densityKgM3"], 1, 30000, "density kg/m3")
    external_load = number(p["uniformLoadNm"], 0, 1e7, "external uniform load N/m")
    stress_limit = number(p["allowableStressPa"], 1, 1e12, "declared stress limit Pa")
    deflection_limit = number(p["maxDeflectionM"], 1e-9, 10, "declared deflection limit m")
    if type(p["includeSelfWeight"]) is not bool:
        raise ValueError("includeSelfWeight must be an explicit boolean")
    material_source = text(p["materialSource"], 500, "material source declaration")
    load_source = text(p["loadSource"], 500, "load source declaration")
    baseline_id = identifier(p["baselineId"])
    candidates = p["candidates"]
    if not isinstance(candidates, list) or not 1 <= len(candidates) <= 128:
        raise ValueError("Provide 1–128 rectangular beam candidates")
    rows, ids = [], set()
    for candidate in candidates:
        keys(candidate, {"id", "widthM", "heightM"})
        cid = identifier(candidate["id"])
        if cid in ids:
            raise ValueError("Duplicate beam candidate ID")
        ids.add(cid)
        width = number(candidate["widthM"], .001, 2, "section width m")
        height = number(candidate["heightM"], .001, 2, "vertical section height m")
        area = width*height
        inertia = width*height**3/12
        modulus = width*height**2/6
        self_weight = density*area*9.80665 if p["includeSelfWeight"] else 0.0
        load = external_load+self_weight
        response = _beam_response(span, youngs, inertia, modulus, load)
        failures = []
        if response["maxElasticStressPa"] > stress_limit:
            failures.append("stress-limit")
        if response["midspanDeflectionM"] > deflection_limit:
            failures.append("deflection-limit")
        if span/max(width, height) < 10:
            failures.append("beam-slenderness-screen")
        if not response["smallDeflectionAssumptionFlag"]:
            failures.append("small-deflection-screen")
        rows.append({"id": cid, "widthM": width, "heightM": height, "sectionAreaM2": area,
                     "secondMomentM4": inertia, "sectionModulusM3": modulus,
                     "massKg": density*area*span, "selfWeightNm": self_weight,
                     "totalUniformLoadNm": load, "spanDepthRatio": span/height,
                     "spanSectionRatio": span/max(width, height),
                     "reactionNEach": response["reactionNEach"], "maxMomentNm": response["maxMomentNm"],
                     "maxElasticStressPa": response["maxElasticStressPa"],
                     "midspanDeflectionM": response["midspanDeflectionM"],
                     "stressUtilization": response["maxElasticStressPa"]/stress_limit,
                     "deflectionUtilization": response["midspanDeflectionM"]/deflection_limit,
                     "feasible": not failures, "constraintFailures": failures})
    if baseline_id not in ids:
        raise ValueError("baselineId must identify a supplied candidate")
    baseline = next(row for row in rows if row["id"] == baseline_id)
    feasible = sorted((row for row in rows if row["feasible"]), key=lambda row: (row["massKg"], row["id"]))
    selected = feasible[0] if feasible else None
    return {"schema": "brainsnn.beam-section-search.v1", "objective": "minimum-mass-in-supplied-feasible-set",
            "baselineId": baseline_id, "baselineFeasible": baseline["feasible"],
            "selectedId": selected["id"] if selected else None,
            "candidateCount": len(rows), "feasibleCount": len(feasible),
            "massReductionVsBaselinePercent": 100*(1-selected["massKg"]/baseline["massKg"]) if selected else None,
            "materialSource": material_source, "loadSource": load_source,
            "includeSelfWeight": p["includeSelfWeight"], "gravityMs2": 9.80665,
            "modelScreens": {"minimumSpanSectionRatio": 10, "maximumDeflectionSpanRatio": .02},
            "candidates": rows,
            "limitations": ["Simply supported, prismatic rectangular, linear elastic Euler–Bernoulli beam under uniform load only.",
                            "Exhaustive comparison of the supplied finite set; not a global or topology optimization.",
                            "Feasible means declared stress/deflection limits and numerical model screens pass; it is not engineering approval.",
                            "Source labels and allowable stress are operator declarations, not independently verified material evidence.",
                            "Self-weight is included only when explicitly requested; joints, buckling, shear deformation, fatigue and wear are not analyzed.",
                            "No FEM, structural code compliance, fabrication approval or physical validation."]}


def mesh(p, out):
    keys(p, {"widthM", "depthM", "heightM", "targetSizeM"})
    w,d,h = (number(p[k], .02, 5, k) for k in ("widthM", "depthM", "heightM"))
    size = number(p["targetSizeM"], max(w,d,h)/20, min(w,d,h)*2, "target size m")
    import gmsh
    path = out / "volume.msh"
    gmsh.initialize([], readConfigFiles=False)
    try:
        gmsh.option.setNumber("General.NumThreads", 1)
        gmsh.option.setNumber("General.Terminal", 0)
        gmsh.model.add("brainsnn-engineering-box")
        tag = gmsh.model.occ.addBox(0,0,0,w,d,h)
        gmsh.model.occ.synchronize()
        gmsh.option.setNumber("Mesh.MeshSizeMin", size)
        gmsh.option.setNumber("Mesh.MeshSizeMax", size)
        gmsh.model.mesh.generate(3)
        volume = gmsh.model.occ.getMass(3, tag)
        tags, coordinates, _ = gmsh.model.mesh.getNodes()
        types, elements, _ = gmsh.model.mesh.getElements(3)
        count = sum(len(row) for row in elements)
        if count <= 0 or count > 500000 or len(tags) <= 0 or len(tags) > 200000 or not all(math.isfinite(float(v)) for v in coordinates) or not math.isclose(volume,w*d*h,rel_tol=1e-7):
            raise RuntimeError("Native volume mesh failed bounded checks")
        if any(int(t) != 4 for t in types):
            raise RuntimeError("Expected linear tetrahedra")
        gmsh.write(str(path))
        gmsh.clear()
        gmsh.open(str(path))
        reread = sum(len(row) for row in gmsh.model.mesh.getElements(3)[1])
        if reread != count:
            raise RuntimeError("Mesh readback element count mismatch")
        return {"units": "m", "nodes": len(tags), "tetrahedra": count, "geometryVolumeM3": volume, "artifact": path.name,
                "limitations": ["Mesh generation and readback only; no material properties, boundary conditions, convergence or stress solution."]}
    finally:
        gmsh.finalize()


def rc(p, out):
    keys(p, {"resistanceOhm", "capacitanceF", "voltageV", "durationS", "samples"})
    r = number(p["resistanceOhm"], .001, 1e9, "resistance")
    c = number(p["capacitanceF"], 1e-12, 10, "capacitance")
    v = number(p["voltageV"], -1000, 1000, "voltage")
    duration = number(p["durationS"], 1e-9, 1e6, "duration")
    n = integer(p["samples"], 2, 1000, "samples")
    tau = r*c
    times = [duration*k/(n-1) for k in range(n)]
    return {"timeConstantS": tau, "timeS": times, "capacitorV": [-v*math.expm1(-t/tau) for t in times],
            "limitations": ["Ideal resistor, capacitor and voltage source; no SPICE, component tolerance, switching or hardware."]}


def rf(p, out):
    keys(p, {"frequencyHz", "referenceOhm", "s11Real", "s11Imag"})
    f = number(p["frequencyHz"], 1, 1e12, "frequency")
    z0 = number(p["referenceOhm"], .1, 10000, "reference impedance")
    gamma = complex(number(p["s11Real"], -1, 1, "S11 real"), number(p["s11Imag"], -1, 1, "S11 imag"))
    if abs(gamma) >= 1 or abs(gamma) == 0:
        raise ValueError("Require 0 < |S11| < 1 for finite passive mismatch metrics")
    import skrf
    net = skrf.Network(frequency=skrf.Frequency.from_f([f], unit="hz"), s=[[[gamma]]], z0=z0)
    z = complex(net.z[0,0,0])
    expected = z0*(1+gamma)/(1-gamma)
    if not all(math.isclose(a,b,rel_tol=1e-8,abs_tol=1e-8) for a,b in ((z.real,expected.real),(z.imag,expected.imag))):
        raise RuntimeError("RF impedance independent check failed")
    return {"frequencyHz": f, "inputResistanceOhm": z.real, "inputReactanceOhm": z.imag,
            "returnLossDb": -20*math.log10(abs(gamma)), "vswr": (1+abs(gamma))/(1-abs(gamma)),
            "limitations": ["One supplied frequency/sample; no antenna, EM field solver or calibrated measurement."]}


def feedback(p, out):
    keys(p, {"plantGain", "timeConstantS", "proportionalGain", "durationS", "samples"})
    g = number(p["plantGain"], .001, 100, "plant gain")
    tau = number(p["timeConstantS"], .001, 1000, "time constant")
    kp = number(p["proportionalGain"], .001, 100, "proportional gain")
    duration = number(p["durationS"], .001, 10000, "duration")
    n = integer(p["samples"], 2, 1000, "samples")
    import control
    loop = control.feedback(kp*control.tf([g], [tau, 1]), 1)
    t = [duration*k/(n-1) for k in range(n)]
    times, y = control.step_response(loop, T=t)
    times, y = [float(v) for v in times], [float(v) for v in y]
    steady = kp*g/(1+kp*g)
    expected = steady*(-math.expm1(-duration*(1+kp*g)/tau))
    if len(y) != n or not all(math.isfinite(v) for v in y) or not math.isclose(y[-1], expected, rel_tol=1e-5, abs_tol=1e-7):
        raise RuntimeError("Control response independent check failed")
    return {"timeS": times, "response": y, "dcGain": steady, "closedLoopPolePerS": -(1+kp*g)/tau,
            "limitations": ["First-order linear model; no saturation, nonlinear plant, tracking controller deployment or actuator access."]}


def decode(p, out):
    keys(p, {"dbc", "frameId", "hexPayload"})
    dbc = text(p["dbc"], 65536, "DBC")
    frame_id = integer(p["frameId"], 0, 0x1fffffff, "CAN identifier")
    hx = p["hexPayload"]
    if not isinstance(hx, str) or not re.fullmatch(r"(?:[0-9A-Fa-f]{2}){1,64}", hx):
        raise ValueError("Require 1–64 bytes of hex without whitespace")
    data = bytes.fromhex(hx)
    import cantools
    db = cantools.database.load_string(dbc, database_format="dbc", strict=True)
    if len(db.messages) > 256 or sum(len(m.signals) for m in db.messages) > 1024:
        raise ValueError("DBC complexity limit exceeded")
    msg = db.get_message_by_frame_id(frame_id)
    if len(data) != msg.length:
        raise ValueError("CAN payload length does not match DBC")
    signals = msg.decode(data, decode_choices=False, scaling=True, allow_truncated=False, allow_excess=False)
    if any(type(v) not in (int, float) or not math.isfinite(v) for v in signals.values()):
        raise RuntimeError("Non-finite or non-numeric decoded signal")
    return {"frameId": frame_id, "message": msg.name, "decodedSignals": signals,
            "limitations": ["Offline interpretation using supplied DBC, not verified ECU identity; no bus access, transmission or calibration."]}


def trace(p, out):
    keys(p, {"requirements", "evidence"})
    requirements, evidence = p["requirements"], p["evidence"]
    if not isinstance(requirements, list) or not 1 <= len(requirements) <= 256 or not isinstance(evidence, list) or len(evidence) > 512:
        raise ValueError("Bounded requirement/evidence lists required")
    known = {}
    for row in evidence:
        keys(row, {"id","sha256"})
        name = identifier(row["id"])
        if name in known or not isinstance(row["sha256"],str) or not SHA.fullmatch(row["sha256"]):
            raise ValueError("Duplicate evidence or invalid hash")
        known[name] = row["sha256"]
    seen = set()
    rows = []
    for row in requirements:
        keys(row, {"id","statement","evidenceIds"})
        rid = identifier(row["id"])
        if rid in seen:
            raise ValueError("Duplicate requirement")
        seen.add(rid)
        statement = text(row["statement"], 1000, "requirement")
        refs = row["evidenceIds"]
        if not isinstance(refs,list) or len(refs)>32:
            raise ValueError("Bounded evidence references required")
        refs = [identifier(ref) for ref in refs]
        if len(set(refs)) != len(refs):
            raise ValueError("Duplicate evidence link")
        missing = sorted(set(refs)-known.keys())
        rows.append({"id": rid, "statement": statement, "linked": [{"id": ref,"sha256":known[ref]} for ref in refs if ref in known],
                     "missing": missing, "status": "linked-unverified" if refs and not missing else "missing-evidence"})
    return {"requirements": rows, "linkedCount": sum(row["status"]=="linked-unverified" for row in rows),
            "limitations": ["Declared links only; a hash string does not prove content, authorship, execution or acceptance."]}


HANDLERS = {"world-quantities": quantities, "cad-box-step": cad_box, "world-floor-dxf": dxf_floor,
            "beam-study": beam, "beam-section-search": beam_section_search, "box-volume-mesh": mesh, "rc-step": rc, "rf-reflection": rf,
            "feedback-step": feedback, "can-decode": decode, "requirements-trace": trace}


def catalog():
    return {"schema": "brainsnn.engineering-catalog.v1", "operations": [
        {"operation": name, "domain": domain, "runtime": runtime, "description": description,
         "reviewOnly": True, "hardwareCommandsAllowed": False}
        for name,(domain,runtime,description) in OPERATIONS.items()],
        "libraryRoadmap": LIBRARIES, "automaticApproval": False}


def bounded_read(path, limit=MAX_OUTPUT):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > limit:
        raise ValueError(f"Invalid or oversized regular file: {path.name}")
    with path.open("rb") as stream:
        data = stream.read(limit+1)
    if len(data) > limit:
        raise ValueError("File exceeded read limit")
    return data


def run(raw: bytes, destination: Path):
    request = keys(parse(raw), {"schema","operation","params"})
    op = request["operation"]
    if request["schema"] != SCHEMA or not isinstance(op,str) or op not in HANDLERS:
        raise ValueError("Unsupported engineering operation")
    destination = Path(destination).absolute()
    if destination.exists() or destination.is_symlink():
        raise FileExistsError("Use a new output directory")
    runtime = OPERATIONS[op][1]
    version = platform.python_version() if runtime == "python" else importlib.metadata.version(runtime)
    destination.parent.mkdir(parents=True, exist_ok=True)
    # Run in a fresh staging directory and publish only complete verified evidence.
    with tempfile.TemporaryDirectory(prefix=".engineering-", dir=destination.parent) as temp:
        stage = Path(temp)/"receipt"
        stage.mkdir()
        result = HANDLERS[op](request["params"], stage)
        (stage/"request.json").write_bytes(raw)
        (stage/"result.json").write_bytes(json_bytes(result))
        artifacts = []
        total = 0
        for path in sorted(stage.iterdir()):
            data = bounded_read(path)
            total += len(data)
            if total > MAX_OUTPUT:
                raise ValueError("Engineering artifact budget exceeded")
            artifacts.append({"name": path.name, "bytes": len(data), "sha256": digest(data)})
        receipt = {"schema": RECEIPT, "operation": op, "sourceSha256": digest(raw), "runtime": runtime,
                   "runtimeVersion": version, "artifacts": artifacts, "reviewRequired": True,
                   "hardwareCommandsIssued": False, "physicalValidated": False, "automaticApproval": False}
        (stage/"receipt.json").write_bytes(json_bytes(receipt))
        verify(stage)
        if destination.exists() or destination.is_symlink():
            raise FileExistsError("Output appeared during execution")
        os.rename(stage, destination)
    return receipt


def verify(directory: Path, expected_receipt_sha256=None):
    root = Path(directory)
    if root.is_symlink() or not root.is_dir():
        raise ValueError("Receipt must be a directory")
    raw = bounded_read(root/"receipt.json", MAX_INPUT)
    if expected_receipt_sha256 is not None and digest(raw) != expected_receipt_sha256:
        raise ValueError("Receipt SHA-256 mismatch")
    receipt = keys(parse(raw), {"schema","operation","sourceSha256","runtime","runtimeVersion","artifacts",
                               "reviewRequired","hardwareCommandsIssued","physicalValidated","automaticApproval"})
    op = receipt["operation"]
    if not isinstance(op,str) or op not in HANDLERS or receipt["schema"] != RECEIPT or receipt["runtime"] != OPERATIONS[op][1]:
        raise ValueError("Unknown receipt operation/runtime")
    if receipt["reviewRequired"] is not True or any(receipt[key] is not False for key in ("hardwareCommandsIssued","physicalValidated","automaticApproval")):
        raise ValueError("Invalid safety claims")
    expected = {"request.json","result.json"}
    extra = {"cad-box-step":"part.step","world-floor-dxf":"floor.dxf","box-volume-mesh":"volume.msh"}.get(op)
    if extra:
        expected.add(extra)
    artifacts = receipt["artifacts"]
    if not isinstance(artifacts,list) or len(artifacts) != len(expected):
        raise ValueError("Unexpected artifacts")
    names = set()
    total = 0
    for row in artifacts:
        keys(row, {"name","bytes","sha256"})
        name = row["name"]
        if not isinstance(name,str) or name not in expected or name in names:
            raise ValueError("Unexpected or duplicate artifact")
        names.add(name)
        data = bounded_read(root/name)
        total += len(data)
        if type(row["bytes"]) is not int or row["bytes"] != len(data) or row["sha256"] != digest(data) or total > MAX_OUTPUT:
            raise ValueError("Artifact integrity/budget mismatch")
    if names != expected or {p.name for p in root.iterdir()} != expected | {"receipt.json"}:
        raise ValueError("Incomplete or extra artifacts")
    request = keys(parse(bounded_read(root/"request.json", MAX_INPUT)), {"schema","operation","params"})
    if request["operation"] != op or request["schema"] != SCHEMA or digest(bounded_read(root/"request.json", MAX_INPUT)) != receipt["sourceSha256"]:
        raise ValueError("Source binding mismatch")
    parse(bounded_read(root/"result.json", MAX_INPUT))
    return {"integrityValid": True, "receiptSha256": digest(raw), "operation": op,
            "externallyPinnedReceipt": expected_receipt_sha256 is not None,
            "physicalValidated": False, "reviewRequired": True}
