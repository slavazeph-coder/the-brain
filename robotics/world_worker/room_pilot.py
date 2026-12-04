"""Read exported IFC opening solids in metres against held-out field measurements."""
import math

from . import reconstruction_comparison as rc
from .measurement_check import comparison_evidence


def opening_checks(path, evidence, point_hash, marks, bindings, *, scale_basis='model-estimated',
                   absolute_tolerance_m=None, approach_section=None):
    """Score the native IFC Body in element-local coordinates and SI metres."""
    import ifcopenshell
    import ifcopenshell.geom
    from ifcopenshell.util.element import get_psets
    from ifcopenshell.util.shape import get_vertices

    if absolute_tolerance_m is not None and (type(absolute_tolerance_m) not in (int, float)
            or not math.isfinite(absolute_tolerance_m) or absolute_tolerance_m <= 0):
        raise ValueError('Use a positive finite absolute tolerance in metres.')
    path = rc.regular_source(path, 128 * 1024**2)
    ifc_hash = rc.sha(path)
    model = ifcopenshell.open(str(path))
    projects = model.by_type('IfcProject')
    if len(projects) != 1:
        raise ValueError('Expected one BrainSNN IFC project.')
    props = get_psets(projects[0]).get('Pset_BrainSNN', {})
    if scale_basis not in ('model-estimated', 'user-measured'):
        raise ValueError('Expected a native model or user-measured scale basis.')
    expected_lineage = comparison_evidence(evidence or None) or {}
    lineage_keys = ('captureReceiptSha256', 'sourceVideoSha256', 'fusionPlySha256')
    if (props.get('SourceSha256') != point_hash or props.get('MetricVerified') is not False
            or props.get('ScaleSource') != scale_basis or any(
                props.get(k[0].upper() + k[1:]) != expected_lineage.get(k) for k in lineage_keys)):
        raise ValueError('IFC source points, capture hashes or native scale differ from the comparison.')
    openings = {}
    for opening in model.by_type('IfcOpeningElement'):
        key = get_psets(opening).get('Pset_BrainSNN', {}).get('OpeningKey')
        if key in openings:
            raise ValueError('IFC opening keys are ambiguous.')
        openings[key] = opening
    readings = {span['id']: span for span in marks['spans'] if span['role'] == 'held-out'}
    if (not isinstance(bindings, dict) or not bindings or not bindings.keys() <= readings.keys()):
        raise ValueError('Bind one or more distinct held-out readings to opening dimensions.')
    rows, used = [], set()
    for name, binding in bindings.items():
        if (not isinstance(binding, dict) or set(binding) != {'openingKey', 'axis'}
                or not isinstance(binding['openingKey'], str) or not binding['openingKey']
                or binding['axis'] not in ('width', 'height')):
            raise ValueError('Each binding requires an openingKey and width or height axis.')
        pair = binding['openingKey'], binding['axis']
        if pair in used:
            raise ValueError('A single opening dimension cannot count twice.')
        used.add(pair)
        span = readings[name]
        tolerance = absolute_tolerance_m if absolute_tolerance_m is not None else max(.05, .02 * span['distanceMeters'])
        row = {'spanId': name, **binding, 'referenceMeters': span['distanceMeters'],
               'toleranceMeters': tolerance, 'uncertaintyMeters': span['uncertaintyMeters'],
               'instrument': span['instrument'], 'method': span['method'], 'measuredOn': span['measuredOn']}
        opening = openings.get(pair[0])
        if opening is None:
            row.update(status='unavailable', reason='No exported opening with this key.')
        else:
            try:
                shape = ifcopenshell.geom.create_shape(ifcopenshell.geom.settings(), opening)
                vertices = get_vertices(shape.geometry)
                axis = 0 if pair[1] == 'width' else 2
                extent = float(vertices[:, axis].max() - vertices[:, axis].min())
                if not math.isfinite(extent) or extent <= 0:
                    raise ValueError('Degenerate opening solid.')
                error = abs(extent - span['distanceMeters'])
                row.update(status='within-tolerance' if error <= tolerance or math.isclose(error, tolerance, rel_tol=0, abs_tol=1e-10) else 'outside-tolerance',
                           ifcGlobalId=opening.GlobalId, exportedMeters=extent, absoluteErrorMeters=error)
            except (RuntimeError, ValueError) as error:
                row.update(status='unavailable', reason=str(error)[:300])
        rows.append(row)
    approach = None
    if approach_section is not None:
        from . import ifc_approach
        span_id = approach_section['spanId']
        if span_id not in readings or span_id in bindings:
            raise ValueError('The approach needs a separate held-out reference.')
        span = readings[span_id]
        tolerance = absolute_tolerance_m if absolute_tolerance_m is not None else max(.05, .02 * span['distanceMeters'])
        approach = {'spanId': span_id, 'basis': 'exported-ifc-opposing-solids',
                    'referenceMeters': span['distanceMeters'], 'toleranceMeters': tolerance,
                    'uncertaintyMeters': span['uncertaintyMeters']}
        try:
            geometry = ifc_approach.width(model, approach_section['endpoints'])
        except (RuntimeError, ValueError) as error:
            approach.update(status='unavailable', reason=str(error)[:300])
        else:
            error = abs(geometry['exportedMeters'] - span['distanceMeters'])
            approach.update(geometry, absoluteErrorMeters=error,
                            status='within-tolerance' if error <= tolerance + 1e-10 else 'outside-tolerance')
    if rc.sha(path) != ifc_hash:
        raise ValueError('IFC changed during readback.')
    mapped = {*bindings, *([approach['spanId']] if approach is not None else [])}
    result = {'status': 'assessed', 'ifcSha256': ifc_hash, 'scaleBasis': 'native-' + scale_basis, 'checks': rows,
              'unmappedHeldOutSpanIds': sorted(readings.keys() - mapped),
              'referenceIndependenceVerified': False, 'surveyAccuracyValidated': False}
    if approach is not None:
        result['approach'] = approach
    return result
