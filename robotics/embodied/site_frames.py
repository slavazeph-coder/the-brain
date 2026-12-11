"""Bind body-relative observations to a declared, current metric site frame.

This module consumes poses; it does not estimate them or attest their source.
Transforms follow the existing localization contract: row-major 4x4 matrices,
column vectors, proper SE(3), and translations/points in metres.
"""
from __future__ import annotations

import re

from robotics.localization.contracts import IDENTITY, compose, frame, rigid, transform, vector

BINDING_SCHEMA = "brainsnn.site-binding.v1"
OBSERVATION_SCHEMA = "brainsnn.site-observation.v1"
MAX_POINTS = 4096
MAX_EXTRINSICS = 16
MAX_AGE_NS = 10_000_000_000
_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}\Z")
_STAMP = re.compile(r"(?:0|[1-9][0-9]{0,19})\Z")


def _object(value, keys, label):
    if not isinstance(value, dict) or set(value) != set(keys):
        raise ValueError(f"{label} requires exactly: {', '.join(sorted(keys))}")
    return value


def _id(value, label):
    if not isinstance(value, str) or not _ID.fullmatch(value):
        raise ValueError(f"Invalid {label}")
    return value


def _stamp(value, label):
    # Python callers may pass integers. JSON receipts use strings so epoch
    # nanoseconds survive a JavaScript round trip without precision loss.
    if type(value) is int:
        result = value
    elif isinstance(value, str) and _STAMP.fullmatch(value):
        result = int(value)
    else:
        raise ValueError(f"{label} must be an integer or canonical decimal string")
    if not 0 <= result <= (1 << 64) - 1:
        raise ValueError(f"{label} is outside the unsigned 64-bit clock range")
    return result


def _scale(value):
    _object(value, {"units", "basis", "referenceId"}, "Metric scale")
    if (value["units"] != "m" or not isinstance(value["basis"], str)
            or value["basis"] not in {"measured", "calibrated", "inferred", "unknown"}):
        raise ValueError("Declare metre units and measured/calibrated/inferred/unknown scale")
    reference = value["referenceId"]
    if reference is not None:
        _id(reference, "scale reference")
    if value["basis"] in {"measured", "calibrated"} and reference is None:
        raise ValueError("Measured/calibrated scale requires a retained reference ID")
    return dict(value)


def validate_site(value):
    """Validate the current target site; declarations are not verification."""
    _object(value, {"siteId", "mapId", "revision", "frameId", "scale"}, "Site")
    return {"siteId": _id(value["siteId"], "site ID"),
            "mapId": _id(value["mapId"], "map ID"),
            "revision": _id(value["revision"], "map revision"),
            "frameId": frame(value["frameId"]), "scale": _scale(value["scale"])}


def _inverse(matrix):
    """Inverse of an already validated rigid transform."""
    result = [[matrix[j][i] for j in range(3)] + [0.] for i in range(3)]
    for i in range(3):
        result[i][3] = -sum(result[i][j] * matrix[j][3] for j in range(3))
    return result + [[0., 0., 0., 1.]]


def validate_binding(value):
    """Return a bounded normalized copy, rejecting malformed input.

    Lost/stale poses and unanchored scale are well-formed evidence states; they
    are refused for site placement by ``bind_points`` rather than rewritten.
    Extrinsics are explicitly static calibrations. Time-varying deformation
    belongs in each observation's body-relative coordinates.
    """
    _object(value, {"schema", "site", "pose", "extrinsics", "maxAgeNs"}, "Site binding")
    if value["schema"] != BINDING_SCHEMA:
        raise ValueError("Unknown site binding schema")
    site = validate_site(value["site"])
    p = _object(value["pose"], {"mapId", "revision", "frameId", "clockId", "timestampNs", "status",
                               "siteFromFrame", "scale", "source"}, "Pose")
    if not isinstance(p["status"], str) or p["status"] not in {"localized", "lost", "unlocalized"}:
        raise ValueError("Pose status must be localized, lost or unlocalized")
    source = _object(p["source"], {"method", "referenceId"}, "Pose source")
    matrix = None if p["status"] != "localized" and p["siteFromFrame"] is None else rigid(p["siteFromFrame"])
    pose = {"mapId": _id(p["mapId"], "pose map ID"), "revision": _id(p["revision"], "pose revision"),
            "frameId": frame(p["frameId"]), "clockId": _id(p["clockId"], "pose clock ID"),
            "timestampNs": str(_stamp(p["timestampNs"], "pose timestamp")), "status": p["status"],
            "siteFromFrame": matrix, "scale": _scale(p["scale"]),
            "source": {"method": _id(source["method"], "pose method"),
                       "referenceId": _id(source["referenceId"], "pose source reference")}}
    if pose["frameId"] == site["frameId"] and matrix is not None and matrix != IDENTITY:
        raise ValueError("A frame-to-itself transform must be identity")
    max_age = _stamp(value["maxAgeNs"], "maximum pose age")
    if not 1 <= max_age <= MAX_AGE_NS:
        raise ValueError("Maximum pose age must be between 1 ns and 10 seconds")
    entries = value["extrinsics"]
    if not isinstance(entries, list) or len(entries) > MAX_EXTRINSICS:
        raise ValueError(f"Extrinsics must contain at most {MAX_EXTRINSICS} calibrations")
    # Refuse cycles even if they numerically agree today: an ambiguous authority
    # must not silently choose one calibration path when another is updated.
    components = {}

    def root(name):
        components.setdefault(name, name)
        while components[name] != name:
            name = components[name]
        return name

    extrinsics = []
    for entry in entries:
        _object(entry, {"parentFrame", "childFrame", "parentFromChild", "calibrationId"}, "Extrinsic")
        parent, child = frame(entry["parentFrame"]), frame(entry["childFrame"])
        if parent == child or site["frameId"] in {parent, child}:
            raise ValueError("Extrinsics must connect distinct local frames, not override the site pose")
        a, b = root(parent), root(child)
        if a == b:
            raise ValueError("Extrinsic tree contains a duplicate or cyclic calibration path")
        components[a] = b
        extrinsics.append({"parentFrame": parent, "childFrame": child,
                           "parentFromChild": rigid(entry["parentFromChild"]),
                           "calibrationId": _id(entry["calibrationId"], "calibration ID")})
    return {"schema": BINDING_SCHEMA, "site": site, "pose": pose,
            "extrinsics": extrinsics, "maxAgeNs": str(max_age)}


def _path(binding, observation_frame):
    """Return poseFrameFromObservation along the unique declared frame path."""
    graph = {}
    for item in binding["extrinsics"]:
        a, b, matrix = item["parentFrame"], item["childFrame"], item["parentFromChild"]
        graph.setdefault(a, []).append((b, matrix, item["calibrationId"]))
        graph.setdefault(b, []).append((a, _inverse(matrix), item["calibrationId"]))
    start = binding["pose"]["frameId"]
    pending = [(start, IDENTITY, [start], [])]
    seen = set()
    while pending:
        current, matrix, names, calibrations = pending.pop()
        if current == observation_frame:
            return matrix, names, calibrations
        seen.add(current)
        for neighbor, edge, calibration in graph.get(current, []):
            if neighbor not in seen:
                pending.append((neighbor, compose(matrix, edge), names + [neighbor], calibrations + [calibration]))
    return None


def bind_points(points_m, *, observation_frame, observation_timestamp_ns,
                observation_clock_id, site_binding, expected_site=None):
    """Bind finite local points without changing body-relative sensor input.

    Ordinary qualification failures return ``body-relative-only`` with no site
    coordinates or transform. Malformed schemas, matrices and arrays raise
    ``ValueError``. ``site_binding.site`` is the current declared target map;
    callers with a separately retained site manifest should pass ``expected_site``.
    This function does not assert pose accuracy, authentic device execution, or
    that measured/calibrated provenance has been independently checked.
    """
    frame_id = frame(observation_frame)
    clock_id = _id(observation_clock_id, "observation clock ID")
    stamp = _stamp(observation_timestamp_ns, "observation timestamp")
    if not isinstance(points_m, list) or not 1 <= len(points_m) <= MAX_POINTS:
        raise ValueError(f"Observations require 1 to {MAX_POINTS} local points")
    points = [vector(point, 3, "local point") for point in points_m]
    binding = validate_binding(site_binding)
    site, pose = binding["site"], binding["pose"]
    expected = validate_site(expected_site) if expected_site is not None else site
    age = stamp - int(pose["timestampNs"])
    result = {"schema": OBSERVATION_SCHEMA, "state": "body-relative-only", "reason": None,
              "siteId": site["siteId"], "mapId": site["mapId"], "revision": site["revision"],
              "siteFrame": site["frameId"], "observationFrame": frame_id,
              "observationTimestampNs": str(stamp), "observationClockId": clock_id,
              "poseTimestampNs": pose["timestampNs"], "poseAgeNs": str(age),
              "pointsSiteM": None, "siteFromObservation": None, "transformPath": [], "calibrationIds": [],
              "scale": {"site": site["scale"], "pose": pose["scale"]}, "source": pose["source"],
              "bodyRelativePreserved": True, "accuracyVerified": False, "sourceProvenanceVerified": False}

    def refuse(code, message):
        result["reason"] = {"code": code, "message": message}
        return result

    if site != expected:
        return refuse("site-mismatch", "Binding differs from the retained current site manifest.")
    if pose["mapId"] != site["mapId"] or pose["revision"] != site["revision"]:
        return refuse("map-revision-mismatch", "Pose belongs to another map or revision.")
    if pose["status"] != "localized":
        return refuse("pose-unavailable", "The pose producer did not report a localized observation.")
    if clock_id != pose["clockId"]:
        # A numeric age has no meaning across unrelated clocks.
        result["poseAgeNs"] = None
        return refuse("clock-mismatch", "Pose and observation clocks differ; no clock conversion was supplied.")
    if age < 0:
        return refuse("future-pose", "Pose is newer than the observation; future samples cannot locate past evidence.")
    if age > int(binding["maxAgeNs"]):
        return refuse("stale-pose", "Pose exceeds the declared freshness window.")
    if any(s["basis"] not in {"measured", "calibrated"} for s in (site["scale"], pose["scale"])):
        return refuse("unanchored-scale", "Site placement requires declared measured or calibrated metric scale.")
    resolved = _path(binding, frame_id)
    if resolved is None:
        return refuse("frame-disconnected", "No calibrated transform chain connects this observation to the pose frame.")
    local, names, calibrations = resolved
    world = rigid(compose(pose["siteFromFrame"], local))
    placed = [vector(transform(world, point), 3, "site point") for point in points]
    result.update(state="site-bound", pointsSiteM=placed, siteFromObservation=world,
                  transformPath=[site["frameId"]] + names, calibrationIds=calibrations)
    return result
