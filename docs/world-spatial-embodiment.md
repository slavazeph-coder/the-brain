# Site frames for embodied sensory episodes

`robotics/embodied/site_frames.py` attaches an episode's local sensor positions
to an explicitly declared site/map revision using an imported pose and calibrated
frame chain. The module consumes poses; it performs no localization inference,
registration, robot dispatch, or network request.

This extends the existing [measured-map localization](world-localization.md)
contracts. It reuses that runtime's proper SE(3) validation and matrix operations.
The existing ROS localizer, map packaging, timestamps, and source bindings are
unchanged. There is no second localization estimator.

## Research connection

The supplied [Asim Ahmed post](https://www.linkedin.com/posts/asimbahmed_earlier-this-week-at-niantic-spatial-inc-activity-7536907849633914881-v03b)
describes Niantic Spatial's Vega. Niantic's December 8, 2026
[localization announcement](https://www.nianticspatial.com/blog/vega-localization)
describes compact neural maps and camera relocalization across changed lighting,
viewpoints, and capture dates. Its [product page](https://nianticspatial.com/vega)
describes sharing a site map between simulation and localization, with custom
integrations available and general availability planned for January 2027.

This implementation adopts the shared site/frame boundary. It does not execute
Vega or reproduce its model, learned map representation, speed, or accuracy.
No public Vega weight licence or API contract was established during the source
review. A future provider must supply its real interface and retain its provenance.

## Transform convention

Matrices are row-major 4×4 arrays acting on column vectors. `parentFromChild`
maps a point expressed in `childFrame` into `parentFrame`; all translations and
points are metres. Rotation columns must be orthonormal and the determinant must
be +1. Scale, shear, reflections, nonfinite values and malformed homogeneous rows
are refused. There is no implicit Y-up/Z-up or camera-axis conversion.

A camera pose and two static calibrated extrinsics compose as:

`siteFromSensor = siteFromCamera × cameraFromBody × bodyFromSensor`

Either orientation of each extrinsic may be supplied; the module computes the
rigid inverse when traversing the other direction. The graph must be acyclic,
has at most 16 edges, and cannot override the site pose. Duplicate or competing
calibration paths are rejected rather than silently selecting one.

Extrinsics describe static calibrations. For a deforming body, each frame's
sensor positions must already reflect the deformation in the declared local
frame. A static calibration must not stand in for an articulated joint or a
moving/deforming sensor placement.

## Binding input

This is an **authored format example**, not a measured site or device result:

```json
{
  "schema": "brainsnn.site-binding.v1",
  "site": {
    "siteId": "example-bay",
    "mapId": "example-map",
    "revision": "example-r2",
    "frameId": "site",
    "scale": {"units": "m", "basis": "measured", "referenceId": "example-survey"}
  },
  "pose": {
    "mapId": "example-map",
    "revision": "example-r2",
    "frameId": "camera",
    "clockId": "embodied-sim-7",
    "timestampNs": "1000000000",
    "status": "localized",
    "siteFromFrame": [[1,0,0,2],[0,1,0,0],[0,0,1,0],[0,0,0,1]],
    "scale": {"units": "m", "basis": "calibrated", "referenceId": "example-scale"},
    "source": {"method": "authored-example", "referenceId": "example-pose"}
  },
  "extrinsics": [
    {
      "parentFrame": "camera",
      "childFrame": "body",
      "parentFromChild": [[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]],
      "calibrationId": "example-extrinsic"
    }
  ],
  "maxAgeNs": "100000000"
}
```

`site` identifies the current declared target. `pose.mapId` and `pose.revision`
must match it exactly. A caller holding a separate current site manifest can
also pass `expected_site` to prevent a self-consistent old binding from being
accepted for a newly revised site. IDs and references are retained declarations,
not authenticated producer attestations.

Both site and pose scale record metre units, a basis (`measured`, `calibrated`,
`inferred`, or `unknown`) and a reference ID. Measured/calibrated bases require
a reference. Inferred or unknown scale remains recorded but cannot authorize
site placement. Numerical metre output from a model does not establish an
independently measured scale.

## Episode integration

```python
from robotics.embodied.site_frames import bind_points

spatial = bind_points(
    observation["taxelPositionsM"],
    observation_frame=runtime["frameId"],
    observation_timestamp_ns=round(observation["tS"] * 1_000_000_000),
    observation_clock_id="embodied-sim-7",
    site_binding=binding,
)
```

Attach `spatial` beside the original observation. Do not replace body-relative
coordinates with its site coordinates. The function does not modify the input.
Positions are bounded to 4,096 points, three finite coordinates each, within
±1,000,000 m. Binding objects use exact field sets to catch misspelled or silently
ignored configuration.

The browser parity module is `public/world/embodied-site.mjs`. Its
`bindPoints(points, {observationFrame, observationTimestampNs,
observationClockId, siteBinding, expectedSite})` uses the same contract and
returns the same receipt. JavaScript callers must use decimal strings for times
outside the safe-integer range. `verifyEpisodeSpatial(episode)` recomputes every
frame receipt, including the initial frame, from the retained site binding,
taxel positions, runtime frame, simulation clock ID and frame time. It rejects
altered site coordinates, omitted receipts, and spatial output without its
binding. This is contract consistency verification, not source attestation.

Pose and observation clocks must match exactly. No clock synchronization or
offset is inferred. The pose cannot postdate the observation and must fall
within the declared `maxAgeNs` (1 ns to 10 s). Timestamps accept canonical decimal
strings or Python integers, including simulated time zero; receipts serialize
them as strings to preserve nanosecond precision in JavaScript. Different clocks
have no reported numeric age.

## Result and failure behavior

Successful `brainsnn.site-observation.v1` receipts have `state: "site-bound"`,
`pointsSiteM`, the composed `siteFromObservation`, the transform path and
calibration IDs. They also retain source, scale, map/revision and time identities.
`accuracyVerified` and `sourceProvenanceVerified` remain false: transforming
coordinates does not validate the imported pose's physical accuracy or origin.

Ordinary evidence failures return `state: "body-relative-only"`, a structured
reason, and null site positions/transform. Reasons cover site/map revision
mismatch, unavailable/lost pose, different clocks, future/stale pose, unanchored
scale, and a disconnected frame chain. Local observations remain usable by the
controller. Lost/unlocalized poses may have `siteFromFrame: null` so callers do
not invent coordinates during loss. Malformed input or invalid transforms raise
`ValueError`; validate configuration before beginning an episode.

This module does not extrapolate, interpolate, retain a last-good pose, or revive
an old localization result. A fresh accepted pose is needed after loss. The
consumer owns the current site revision and the timing of each new observation.

## Verification

```sh
python -m pytest tests/embodied/test_site_frames.py -q
node --test tests/world/embodied-site.test.mjs
```

The authored tests exercise translated/rotated camera–body–sensor chains and
reverse edges, precision-preserving timestamps, freshness boundaries, loss,
unknown scale, wrong clocks/maps/revisions, cyclic authorities, malformed
matrices, and bounded observations. They establish transformation and rejection
behavior. Physical localization qualification requires independent reference
poses, real revisits, calibrated clocks/extrinsics, and held-out accuracy tests.
The Node checks also execute the Python binder on representative shared inputs
and compare browser receipts, failure states and nanosecond rounding behavior.
