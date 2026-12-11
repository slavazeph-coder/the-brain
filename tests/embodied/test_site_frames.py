"""Spatial-binding contracts; authored transforms are not localization evidence."""
import copy
import json

import pytest

from robotics.embodied.site_frames import BINDING_SCHEMA, MAX_POINTS, bind_points, validate_binding


def identity():
    return [[float(i == j) for j in range(4)] for i in range(4)]


def binding():
    return {
        "schema": BINDING_SCHEMA,
        "site": {"siteId": "test-bay", "mapId": "scan-map", "revision": "r2", "frameId": "site",
                 "scale": {"units": "m", "basis": "measured", "referenceId": "authored-reference"}},
        "pose": {"mapId": "scan-map", "revision": "r2", "frameId": "camera", "clockId": "test-clock",
                 "timestampNs": "1000000000", "status": "localized", "siteFromFrame": identity(),
                 "scale": {"units": "m", "basis": "calibrated", "referenceId": "authored-calibration"},
                 "source": {"method": "authored-contract-test", "referenceId": "pose-001"}},
        "extrinsics": [{"parentFrame": "camera", "childFrame": "body", "parentFromChild": identity(),
                        "calibrationId": "camera-to-body-test"}],
        "maxAgeNs": "100000000",
    }


def bind(value=None, points=None, **overrides):
    options = {"observation_frame": "body", "observation_timestamp_ns": "1050000000",
               "observation_clock_id": "test-clock", "site_binding": value if value is not None else binding()}
    options.update(overrides)
    return bind_points([[0., 0., 0.]] if points is None else points, **options)


def test_rotated_translated_camera_body_sensor_chain_and_unchanged_input():
    value = binding()
    value["pose"]["siteFromFrame"] = [[0., -1., 0., 10.], [1., 0., 0., 20.], [0., 0., 1., 30.], [0., 0., 0., 1.]]
    value["extrinsics"][0]["parentFromChild"][0][3] = 1.
    value["extrinsics"].append({"parentFrame": "body", "childFrame": "sensor", "calibrationId": "sensor-test",
        "parentFromChild": [[0., 1., 0., 0.], [-1., 0., 0., 2.], [0., 0., 1., 0.], [0., 0., 0., 1.]]})
    points = [[1., 0., 0.], [0., 0., 1.]]
    before = copy.deepcopy((value, points))
    result = bind(value, points, observation_frame="sensor")
    assert result["state"] == "site-bound"
    assert result["pointsSiteM"][0] == pytest.approx([9., 21., 30.])
    assert result["pointsSiteM"][1] == pytest.approx([8., 21., 31.])
    assert result["transformPath"] == ["site", "camera", "body", "sensor"]
    assert result["calibrationIds"] == ["camera-to-body-test", "sensor-test"]
    assert result["poseAgeNs"] == "50000000"
    assert result["accuracyVerified"] is False and result["sourceProvenanceVerified"] is False
    assert (value, points) == before
    result["scale"]["site"]["referenceId"] = "changed-copy"
    assert (value, points) == before


def test_reverse_extrinsic_direction_uses_rigid_inverse():
    value = binding()
    value["pose"]["siteFromFrame"] = [[0., -1., 0., 10.], [1., 0., 0., 20.], [0., 0., 1., 30.], [0., 0., 0., 1.]]
    value["extrinsics"][0].update(parentFrame="body", childFrame="camera")
    value["extrinsics"][0]["parentFromChild"][0][3] = -1.
    result = bind(value, [[0., 2., 0.]])
    assert result["pointsSiteM"][0] == pytest.approx([8., 21., 30.])


@pytest.mark.parametrize("change,code", [
    (lambda value: value["pose"].update(mapId="another-map"), "map-revision-mismatch"),
    (lambda value: value["pose"].update(revision="r1"), "map-revision-mismatch"),
    (lambda value: value["pose"].update(clockId="different-clock"), "clock-mismatch"),
    (lambda value: value["pose"].update(timestampNs="1"), "stale-pose"),
    (lambda value: value["pose"].update(timestampNs="2000000000"), "future-pose"),
    (lambda value: value["pose"].update(status="lost"), "pose-unavailable"),
    (lambda value: value["pose"].update(status="unlocalized"), "pose-unavailable"),
    (lambda value: value.update(extrinsics=[]), "frame-disconnected"),
])
def test_failed_binding_preserves_body_observations_without_site_coordinates(change, code):
    value, points = binding(), [[.01, .02, .03]]
    change(value)
    before = copy.deepcopy(points)
    result = bind(value, points)
    assert result["state"] == "body-relative-only"
    assert result["reason"]["code"] == code
    assert result["pointsSiteM"] is None and result["siteFromObservation"] is None
    assert result["bodyRelativePreserved"] is True and points == before
    if code == "clock-mismatch":
        assert result["poseAgeNs"] is None


@pytest.mark.parametrize("where", ["site", "pose"])
@pytest.mark.parametrize("basis", ["inferred", "unknown"])
def test_unknown_or_inferred_scale_never_places_points(where, basis):
    value = binding()
    value[where]["scale"].update(basis=basis, referenceId=None)
    result = bind(value)
    assert result["reason"]["code"] == "unanchored-scale"
    assert result["pointsSiteM"] is None
    assert result["scale"][where]["basis"] == basis


def test_exact_freshness_boundary_and_initial_simulation_timestamp():
    value = binding()
    assert bind(value, observation_timestamp_ns="1100000000")["state"] == "site-bound"
    assert bind(value, observation_timestamp_ns="1100000001")["reason"]["code"] == "stale-pose"
    value["pose"]["timestampNs"] = "0"
    assert bind(value, observation_timestamp_ns=0)["state"] == "site-bound"


def test_external_current_site_prevents_self_consistent_old_revision():
    value = binding()
    expected = copy.deepcopy(value["site"])
    expected["revision"] = "r3"
    result = bind(value, expected_site=expected)
    assert result["reason"]["code"] == "site-mismatch"
    assert result["pointsSiteM"] is None


def test_lost_pose_does_not_require_invented_coordinates():
    value = binding()
    value["pose"].update(status="lost", siteFromFrame=None)
    assert bind(value)["reason"]["code"] == "pose-unavailable"
    value["pose"]["status"] = "localized"
    with pytest.raises(ValueError):
        bind(value)


@pytest.mark.parametrize("where", ["pose", "extrinsic"])
@pytest.mark.parametrize("matrix", [
    [[-1., 0., 0., 0.], [0., 1., 0., 0.], [0., 0., 1., 0.], [0., 0., 0., 1.]],
    [[2., 0., 0., 0.], [0., 2., 0., 0.], [0., 0., 2., 0.], [0., 0., 0., 1.]],
    [[1., .1, 0., 0.], [0., 1., 0., 0.], [0., 0., 1., 0.], [0., 0., 0., 1.]],
    [[1., 0., 0., 0.], [0., 1., 0., 0.], [0., 0., 1., 0.], [.1, 0., 0., 1.]],
    [[1., 0., 0., float("nan")], [0., 1., 0., 0.], [0., 0., 1., 0.], [0., 0., 0., 1.]],
])
def test_reflection_scale_shear_and_invalid_homogeneous_transforms_rejected(where, matrix):
    value = binding()
    if where == "pose":
        value["pose"]["siteFromFrame"] = matrix
    else:
        value["extrinsics"][0]["parentFromChild"] = matrix
    with pytest.raises(ValueError):
        bind(value)


@pytest.mark.parametrize("points", [[], [[0., 1.]], [[0., 0., float("inf")]], [[True, 0., 0.]], [[0., 0., 0.]] * (MAX_POINTS + 1)])
def test_invalid_or_unbounded_observation_arrays_rejected(points):
    with pytest.raises(ValueError):
        bind(points=points)


@pytest.mark.parametrize("stamp", [True, 1.5, -1, "01", "1e3", "-1", 1 << 64])
def test_lossy_or_noncanonical_timestamps_rejected(stamp):
    with pytest.raises(ValueError):
        bind(observation_timestamp_ns=stamp)


def test_nanosecond_epoch_survives_json_roundtrip_without_numeric_precision_loss():
    value = binding()
    epoch = 1_796_955_123_123_456_789
    value["pose"]["timestampNs"] = str(epoch)
    result = bind(value, observation_timestamp_ns=epoch + 25)
    copied = json.loads(json.dumps(result, allow_nan=False))
    assert copied["observationTimestampNs"] == str(epoch + 25)
    assert copied["poseAgeNs"] == "25"


def test_cyclic_calibration_authorities_and_site_overrides_rejected():
    value = binding()
    value["extrinsics"].append(copy.deepcopy(value["extrinsics"][0]))
    with pytest.raises(ValueError, match="cyclic"):
        validate_binding(value)
    value = binding()
    value["extrinsics"][0]["parentFrame"] = "site"
    with pytest.raises(ValueError, match="override"):
        validate_binding(value)


@pytest.mark.parametrize("change", [
    lambda value: value["site"]["scale"].update(referenceId=None),
    lambda value: value["site"]["scale"].update(basis=[]),
    lambda value: value["pose"].update(status={}),
    lambda value: value.update(maxAgeNs="0"),
    lambda value: value.update(maxAgeNs="10000000001"),
    lambda value: value.update(unexpected="silently-ignored"),
])
def test_malformed_provenance_and_contracts_rejected(change):
    value = binding()
    change(value)
    with pytest.raises(ValueError):
        validate_binding(value)
