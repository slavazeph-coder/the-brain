"""Native inspection on authored geometry: numerical/software checks, never sensor qualification."""
from pathlib import Path
import copy
import hashlib
import json
import math
import shutil
import subprocess
import sys

import numpy as np
import pytest
from scipy.spatial.transform import Rotation

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'robotics' / 'world_worker'))
import dimensional_inspection as inspection  # noqa: E402


def write_json(path, value):
    path.write_text(json.dumps(value, allow_nan=False), encoding='utf-8')
    return hashlib.sha256(path.read_bytes()).hexdigest()


def circle(n=180, radius=.3, center=(0., 0., 0.), arc=360., rotation=None):
    angles = np.linspace(0, math.radians(arc), n, endpoint=arc < 360)
    result = np.c_[radius * np.cos(angles), radius * np.sin(angles), np.zeros(n)]
    if rotation is not None:
        result = result @ rotation.T
    return result + center


def cylinder(n=80, levels=15, radius=.25, length=1.2, center=(0., 0., 0.), arc=360., rotation=None):
    angles = np.linspace(0, math.radians(arc), n, endpoint=arc < 360)
    theta, height = np.meshgrid(angles, np.linspace(-length / 2, length / 2, levels))
    result = np.c_[radius * np.cos(theta.ravel()), radius * np.sin(theta.ravel()), height.ravel()]
    if rotation is not None:
        result = result @ rotation.T
    return result + center


def plane(center=(0., 0., 0.), rotation=None, n=15):
    xx, yy = np.meshgrid(np.linspace(-.6, .6, n), np.linspace(-.4, .4, n))
    result = np.c_[xx.ravel(), yy.ravel(), np.zeros(xx.size)]
    if rotation is not None:
        result = result @ rotation.T
    return result + center


def feature(points, kind='circle', name='feature', **settings):
    return {'id': name, 'kind': kind,
            'roi': {'min': (points.min(axis=0) - .00001).tolist(), 'max': (points.max(axis=0) + .00001).tolist()},
            'settings': {'maxRmsResidualMetres': .001, 'maxP95ResidualMetres': .002,
                         'minCoverageDegrees': 210., 'minAxialSpanMetres': .01, 'minSpanMetres': .001, **settings}}


def measurement(name='diameter', kind='diameter', features=None, nominal=.6, uncertainty=.0001, **extra):
    item = {'id': name, 'kind': kind, 'features': features or ['feature'], 'nominal': nominal,
            'tolerance': {'lower': -.001, 'upper': .001}, **extra}
    if uncertainty is not None:
        item['uncertainty'] = {'expanded': uncertainty, 'coverageFactor': 2.,
                               'basis': 'Explicit authored test budget, not calibrated equipment'}
    return item


def manifest(tmp_path, points=None, features=None, measurements=None, suffix='.json'):
    points = circle() if points is None else points
    path = tmp_path / ('cloud' + suffix)
    if suffix == '.json':
        sha = write_json(path, {'units': 'm', 'coordinateFrame': 'right-handed-y-up', 'points': points.tolist()})
    else:
        write_ply(path, points)
        sha = inspection.survey_cloud.file_sha256(path)
    reference = {'id': 'authored-reference', 'revision': '1', 'declaredDimension': .6}
    reference_sha = write_json(tmp_path / 'reference.json', reference)
    return {'schema': inspection.MANIFEST_SCHEMA,
            'source': {'path': path.name, 'sha256': sha, 'units': 'm', 'coordinateFrame': 'right-handed-y-up',
                       'inputUpAxis': 'y', 'metresPerUnit': 1., 'registered': True,
                       'evidenceBasis': 'authored-regression-fixture'},
            'reference': {'id': reference['id'], 'revision': '1', 'path': 'reference.json',
                          'sha256': reference_sha, 'frozen': True},
            'features': features or [feature(points)], 'measurements': measurements or [measurement()]}


def write_ply(path, points, layout='binary_little_endian'):
    header = (f'ply\nformat {layout} 1.0\nelement vertex {len(points)}\n'
              'property double x\nproperty double y\nproperty double z\nend_header\n')
    if layout == 'ascii':
        with path.open('w') as stream:
            stream.write(header)
            np.savetxt(stream, points, fmt='%.17g')
    else:
        endian = '<' if layout == 'binary_little_endian' else '>'
        path.write_bytes(header.encode() + points.astype(endian + 'f8').tobytes())


def test_circle_report_binds_original_rows_source_settings_reference_and_replays(tmp_path):
    declaration = manifest(tmp_path)
    report = inspection.inspect_manifest(declaration, base_dir=tmp_path)
    assert report['overallStatus'] == 'pass'
    assert report['measurements'][0]['measured'] == pytest.approx(.6, abs=1e-13)
    assert report['manifestSha256'] == inspection.digest(declaration)
    assert report['reference']['binding'] == 'verified-local-file-bytes'
    assert report['features'][0]['sourceRows']['ranges'] == [[0, 180]]
    assert report['features'][0]['sourceRows']['count'] == 180
    assert report['features'][0]['sourceRows']['sha256'] == hashlib.sha256(np.arange(180, dtype='<u8').tobytes()).hexdigest()
    assert len(report['features'][0]['preview']['points']) == inspection.PREVIEW_POINTS
    assert report['producer']['pointSelection'] == 'all-rows-in-roi'
    assert report['producer']['thinningApplied'] is False
    assert report['producer']['automaticAlignmentApplied'] is False
    assert report['physicalValidated'] is report['certified'] is False
    assert report['evidenceBasis'] == 'authored-regression-fixture'
    receipt = inspection.replay_report(report, base_dir=tmp_path)
    assert receipt['reproduced'] and receipt['originalSourceReopened']
    assert receipt['physicalValidated'] is receipt['certified'] is False


@pytest.mark.parametrize('kind,make', [('circle', circle), ('cylinder', cylinder), ('plane', plane)])
def test_rotated_translated_shapes_fit_in_source_frame(kind, make):
    rotation = Rotation.from_euler('xyz', [31., -24., 72.], degrees=True).as_matrix()
    center = np.array([100., -203., 89.])
    points = make(center=center, rotation=rotation)
    fit, quality = inspection.fit_feature(points, feature(points, kind))
    assert quality['accepted'], quality
    assert quality['rmsResidualMetres'] < 1e-12
    axis = np.array(fit.get('axis', fit.get('normal')))
    assert abs(np.dot(axis, rotation[:, 2])) == pytest.approx(1., abs=1e-10)
    assert np.linalg.norm(np.array(fit['center']) - center) < 1e-9
    if kind != 'plane':
        assert fit['radiusMetres'] == pytest.approx(.3 if kind == 'circle' else .25, abs=1e-10)


@pytest.mark.parametrize('length', [.08, 4.])
def test_cylinder_axis_handles_short_wide_and_long_thin_geometry(length):
    rotation = Rotation.from_euler('xyz', [48., 22., -64.], degrees=True).as_matrix()
    points = cylinder(length=length, radius=.25, rotation=rotation)
    fit, quality = inspection.fit_feature(points, feature(points, 'cylinder'))
    assert quality['accepted'], quality
    assert fit['radiusMetres'] == pytest.approx(.25, abs=1e-9)
    assert abs(np.dot(fit['axis'], rotation[:, 2])) > 1 - 1e-9
    assert quality['axialSpanMetres'] == pytest.approx(length, abs=1e-9)


@pytest.mark.parametrize('kind,make', [('circle', circle), ('cylinder', cylinder)])
def test_partial_coverage_is_indeterminate_even_with_tiny_residuals(tmp_path, kind, make):
    points = make(arc=120.)
    declaration = manifest(tmp_path, points=points, features=[feature(points, kind)],
                           measurements=[measurement(nominal=.6 if kind == 'circle' else .5)])
    report = inspection.inspect_manifest(declaration, base_dir=tmp_path)
    quality = report['features'][0]['quality']
    assert quality['rmsResidualMetres'] < 1e-9
    assert quality['accepted'] is False
    assert any('Angular coverage' in reason for reason in quality['reasons'])
    assert report['measurements'][0]['status'] == 'indeterminate'


def test_clustered_circle_support_cannot_claim_full_coverage():
    angles = np.concatenate([np.linspace(a, a + .03, 70) for a in (0., 2.1, 4.2)])
    points = np.c_[.3 * np.cos(angles), .3 * np.sin(angles), np.zeros(len(angles))]
    _fit, quality = inspection.fit_feature(points, feature(points))
    assert quality['angularCoverageDegrees'] > 210
    assert quality['accepted'] is False
    assert any('clustered' in reason for reason in quality['reasons'])


@pytest.mark.parametrize('kind', ['plane', 'circle', 'cylinder'])
def test_collinear_geometry_never_receives_accepted_fit(kind):
    direction = np.array([.3, .6, .9])
    points = np.linspace(-1., 1., 80)[:, None] * direction + [1., 2., 3.]
    _fit, quality = inspection.fit_feature(points, feature(points, kind))
    assert quality['accepted'] is False
    assert quality['reasons']


def test_plane_outliers_are_retained_and_fail_predeclared_residual_gates():
    points = plane()
    points[20, 2] += .4
    _fit, quality = inspection.fit_feature(points, feature(points, 'plane'))
    assert quality['pointCount'] == len(points)
    assert quality['rmsResidualMetres'] > .01
    assert quality['accepted'] is False
    assert any('RMS' in reason for reason in quality['reasons'])


@pytest.mark.parametrize('kind,make', [('circle', circle), ('cylinder', cylinder)])
def test_radial_outliers_are_counted_and_do_not_disappear_from_fit_quality(kind, make):
    points = make()
    points[::13] += [.04, .02, .03]
    _fit, quality = inspection.fit_feature(points, feature(points, kind))
    assert quality['pointCount'] == len(points)
    assert not quality['accepted']
    assert quality['rmsResidualMetres'] > .001


def test_single_ring_is_insufficient_axial_support_for_a_cylinder():
    points = circle()
    _fit, quality = inspection.fit_feature(points, feature(points, 'cylinder'))
    assert not quality['accepted']
    assert any('Axial coverage' in reason or 'ill-conditioned' in reason for reason in quality['reasons'])


@pytest.mark.parametrize('kind', ['plane', 'circle'])
@pytest.mark.parametrize('axis_scale', [1., .99])
def test_isotropic_and_nearly_isotropic_points_have_no_identifiable_plane_normal(tmp_path, kind, axis_scale):
    # Three circular levels have equal XYZ variance at this length. Shrinking Z by 1% gives
    # a unique algebraic normal with an unstable eigenvalue gap. Loose residual limits must
    # not turn either point volume into accepted angular or circular measurement evidence.
    points = cylinder(radius=1., length=math.sqrt(3.) * axis_scale, levels=3, n=96)
    points = points @ Rotation.from_euler('xyz', [17., 28., 39.], degrees=True).as_matrix().T
    selected = feature(points, kind, maxRmsResidualMetres=5., maxP95ResidualMetres=5.)
    features = [selected]
    readings = [measurement(nominal=2.)]
    cloud = points
    if kind == 'plane':
        other = plane(center=(0., 0., 6.))
        cloud = np.r_[points, other]
        features.append(feature(other, 'plane', 'other'))
        readings = [measurement('angle', 'axis-angle', ['feature', 'other'], nominal=0.)]
    declaration = manifest(tmp_path, points=cloud, features=features, measurements=readings)
    report = inspection.inspect_manifest(declaration, base_dir=tmp_path)
    quality = report['features'][0]['quality']
    assert quality['rmsResidualMetres'] < selected['settings']['maxRmsResidualMetres']
    assert quality['normalIdentifiabilityRatio'] < .1
    assert quality['normalConditionNumber'] is None or quality['normalConditionNumber'] > 10
    assert not quality['accepted']
    assert any('normal is not identifiable' in reason for reason in quality['reasons'])
    assert report['measurements'][0]['status'] == 'indeterminate'


def test_noisy_thin_plane_retains_an_identifiable_normal():
    rotation = Rotation.from_euler('xyz', [17., 28., 39.], degrees=True).as_matrix()
    points = plane(rotation=rotation, n=31)
    points += np.random.default_rng(71).normal(0., .003, points.shape)
    fit, quality = inspection.fit_feature(points, feature(points, 'plane', maxRmsResidualMetres=.005,
                                                          maxP95ResidualMetres=.01))
    assert quality['accepted'], quality
    assert 1 <= quality['normalConditionNumber'] < 1.01
    assert quality['normalIdentifiabilityRatio'] > .99
    assert abs(np.dot(fit['normal'], rotation[:, 2])) > .9999


def test_float64_preserves_small_features_at_high_world_coordinates(tmp_path):
    rotation = Rotation.from_euler('xyz', [20., 30., 40.], degrees=True).as_matrix()
    points = circle(radius=.0075, center=(1e8, -1e8, 1e8), rotation=rotation)
    declaration = manifest(tmp_path, points=points, suffix='.ply',
                           features=[feature(points, maxRmsResidualMetres=.00001, maxP95ResidualMetres=.00002)],
                           measurements=[measurement(nominal=.015, uncertainty=.00001)])
    report = inspection.inspect_manifest(declaration, base_dir=tmp_path)
    assert report['overallStatus'] == 'pass'
    assert report['measurements'][0]['measured'] == pytest.approx(.015, abs=3e-8)
    assert report['features'][0]['sourceRows']['count'] == 180


@pytest.mark.parametrize('layout', ['ascii', 'binary_little_endian', 'binary_big_endian'])
def test_declared_ply_units_and_up_axis_convert_without_floor_alignment(tmp_path, layout):
    canonical = circle(center=(.2, 7., -.4), rotation=Rotation.from_euler('x', 90., degrees=True).as_matrix())
    file_coordinates = np.c_[canonical[:, 0], -canonical[:, 2], canonical[:, 1]] * 1000
    declaration = manifest(tmp_path, points=canonical, suffix='.ply')
    path = tmp_path / 'cloud.ply'
    write_ply(path, file_coordinates, layout)
    declaration['source'].update(sha256=inspection.survey_cloud.file_sha256(path), inputUpAxis='z', metresPerUnit=.001)
    report = inspection.inspect_manifest(declaration, base_dir=tmp_path)
    assert report['overallStatus'] == 'pass'
    assert report['features'][0]['fit']['center'][1] == pytest.approx(7., abs=1e-10)
    assert np.allclose(report['features'][0]['preview']['points'][0], canonical[0], atol=1e-12)


def test_roi_has_exact_original_row_ranges_and_chunk_independent_hashes(tmp_path, monkeypatch):
    points = circle()
    combined = np.empty((len(points) * 2, 3))
    combined[::2] = points
    combined[1::2] = points + [20., 20., 20.]
    declaration = manifest(tmp_path, points=combined, features=[feature(points)], suffix='.ply')
    monkeypatch.setattr(inspection.survey_cloud, 'CHUNK', 17)
    first = inspection.inspect_manifest(declaration, base_dir=tmp_path)
    monkeypatch.setattr(inspection.survey_cloud, 'CHUNK', 43)
    second = inspection.inspect_manifest(declaration, base_dir=tmp_path)
    assert first == second
    assert first['features'][0]['sourceRows']['ranges'] == [[i, i + 1] for i in range(0, 360, 2)]
    assert first['source']['pointCount'] == 360


def test_nonfinite_scan_rows_are_counted_without_renumbering_selected_rows(tmp_path):
    points = circle()
    declaration = manifest(tmp_path, points=points, suffix='.ply')
    points[3, 0] = np.nan
    write_ply(tmp_path / 'cloud.ply', points)
    declaration['source']['sha256'] = inspection.survey_cloud.file_sha256(tmp_path / 'cloud.ply')
    report = inspection.inspect_manifest(declaration, base_dir=tmp_path)
    assert report['source']['pointCount'] == 180 and report['source']['nonFiniteRows'] == 1
    assert report['features'][0]['sourceRows']['ranges'] == [[0, 3], [4, 180]]
    assert report['features'][0]['sourceRows']['count'] == 179


def test_native_feature_budget_refuses_instead_of_thinning(tmp_path, monkeypatch):
    declaration = manifest(tmp_path)
    monkeypatch.setattr(inspection, 'MAX_FEATURE_POINTS', 80)
    with pytest.raises(ValueError, match='No sampling'):
        inspection.inspect_manifest(declaration, base_dir=tmp_path)


def test_source_reference_and_replayed_fit_tampering_are_refused(tmp_path):
    declaration = manifest(tmp_path)
    report = inspection.inspect_manifest(declaration, base_dir=tmp_path)
    altered = copy.deepcopy(report)
    altered['measurements'][0]['measured'] += .1
    with pytest.raises(ValueError, match='integrity'):
        inspection.replay_report(altered, base_dir=tmp_path)
    altered['reportSha256'] = inspection.digest({key: value for key, value in altered.items() if key != 'reportSha256'})
    with pytest.raises(ValueError, match='recomputation'):
        inspection.replay_report(altered, base_dir=tmp_path)
    (tmp_path / 'reference.json').write_text('{}')
    with pytest.raises(ValueError, match='reference SHA'):
        inspection.replay_report(report, base_dir=tmp_path)
    declaration['reference'].pop('path')
    (tmp_path / 'cloud.json').write_text('{}')
    with pytest.raises(ValueError, match='Source SHA'):
        inspection.inspect_manifest(declaration, base_dir=tmp_path)


def test_replay_rejects_forged_settings_even_after_outer_integrity_is_refreshed(tmp_path):
    report = inspection.inspect_manifest(manifest(tmp_path), base_dir=tmp_path)
    report['frozenManifest']['features'][0]['settings']['maxRmsResidualMetres'] *= 2
    report['reportSha256'] = inspection.digest({key: value for key, value in report.items() if key != 'reportSha256'})
    with pytest.raises(ValueError, match='manifest or settings'):
        inspection.replay_report(report, base_dir=tmp_path)


def test_original_source_change_during_fitting_prevents_report(tmp_path, monkeypatch):
    declaration = manifest(tmp_path)
    actual_fit = inspection.fit_feature

    def change_original(points, spec):
        result = actual_fit(points, spec)
        (tmp_path / 'cloud.json').write_text('{}')
        return result

    monkeypatch.setattr(inspection, 'fit_feature', change_original)
    with pytest.raises(ValueError, match='changed while inspection'):
        inspection.inspect_manifest(declaration, base_dir=tmp_path)


def test_json_ancestry_does_not_transform_already_canonical_points(tmp_path):
    declaration = manifest(tmp_path)
    path = tmp_path / 'cloud.json'
    cloud = json.loads(path.read_text())
    cloud['fromSource'] = {'metresPerUnit': .001, 'inputUpAxis': 'z', 'name': 'historical.ply'}
    declaration['source']['sha256'] = write_json(path, cloud)
    report = inspection.inspect_manifest(declaration, base_dir=tmp_path)
    assert report['measurements'][0]['measured'] == pytest.approx(.6, abs=1e-13)
    assert report['source']['fromSource'] == cloud['fromSource']
    declaration['source']['metresPerUnit'] = .001
    with pytest.raises(ValueError, match='already canonical'):
        inspection.inspect_manifest(declaration, base_dir=tmp_path)


def test_center_distance_axis_angle_and_parallel_plane_separation(tmp_path):
    rotation = Rotation.from_euler('xyz', [11., 24., -19.], degrees=True).as_matrix()
    shapes = [circle(center=(-2., 0., 0.), rotation=rotation), circle(center=(2., 0., 0.), rotation=rotation),
              plane(center=(0., 0., -3.)), plane(center=(0., 0., 3.))]
    declaration = manifest(tmp_path, points=np.concatenate(shapes),
                           features=[feature(p, 'circle' if i < 2 else 'plane', f'f{i}') for i, p in enumerate(shapes)],
                           measurements=[measurement('distance', 'center-distance', ['f0', 'f1'], nominal=4.),
                                         measurement('angle', 'axis-angle', ['f0', 'f1'], nominal=0.),
                                         measurement('gap', 'plane-separation', ['f2', 'f3'], nominal=6.)])
    report = inspection.inspect_manifest(declaration, base_dir=tmp_path)
    assert report['overallStatus'] == 'pass'
    assert [row['measured'] for row in report['measurements']] == pytest.approx([4., 0., 6.], abs=1e-11)


def test_nonparallel_planes_cannot_produce_a_pass(tmp_path):
    a = plane(center=(0., 0., -3.))
    b = plane(center=(0., 0., 3.), rotation=Rotation.from_euler('x', 2., degrees=True).as_matrix())
    declaration = manifest(tmp_path, points=np.r_[a, b], features=[feature(a, 'plane', 'a'), feature(b, 'plane', 'b')],
                           measurements=[measurement('gap', 'plane-separation', ['a', 'b'], nominal=6.)])
    row = inspection.inspect_manifest(declaration, base_dir=tmp_path)['measurements'][0]
    assert row['status'] == 'indeterminate'
    assert row['parallelismDegrees'] == pytest.approx(2., abs=1e-10)
    assert any('parallelism' in reason for reason in row['reasons'])


@pytest.mark.parametrize('value,uncertainty,status', [
    (10., 0., 'pass'), (9., 0., 'pass'), (11., 0., 'pass'), (10., 1., 'pass'),
    (9., .1, 'indeterminate'), (11., .1, 'indeterminate'),
    (8.9, .1, 'indeterminate'), (11.1, .1, 'indeterminate'),
    (8.89, .1, 'fail'), (11.11, .1, 'fail'),
    (11.000000001, 0., 'fail'), (8.999999999, 0., 'fail'),
])
def test_guard_band_boundaries_do_not_widen_tolerance(value, uncertainty, status):
    assert inspection.classify_interval(value, 10., {'lower': -1., 'upper': 1.}, uncertainty) == status


def test_uncertainty_is_explicit_and_never_inferred_from_residuals(tmp_path):
    declaration = manifest(tmp_path, measurements=[measurement(uncertainty=None)])
    report = inspection.inspect_manifest(declaration, base_dir=tmp_path)
    assert report['features'][0]['quality']['rmsResidualMetres'] < 1e-12
    assert report['measurements'][0]['uncertainty']['available'] is False
    assert report['overallStatus'] == 'indeterminate'
    declaration['measurements'][0]['uncertainty'] = {
        'coverageFactor': 2., 'basis': 'Authored standard components',
        'components': [{'name': 'repeatability', 'standard': .0001}, {'name': 'reference', 'standard': .0002}]}
    report = inspection.inspect_manifest(declaration, base_dir=tmp_path)
    assert report['overallStatus'] == 'indeterminate'
    declaration['measurements'][0]['uncertainty']['independenceDeclared'] = True
    report = inspection.inspect_manifest(declaration, base_dir=tmp_path)
    assert report['overallStatus'] == 'pass'
    assert report['measurements'][0]['uncertainty']['expanded'] == pytest.approx(2 * math.sqrt(5e-8))
    assert report['measurements'][0]['uncertainty']['independentlyVerified'] is False


def test_missing_frozen_reference_duplicate_ids_and_non_numeric_inputs_are_refused(tmp_path):
    valid = manifest(tmp_path)
    mutations = [lambda v: v['reference'].update(frozen=False),
                 lambda v: v['reference'].update(sha256=v['source']['sha256']),
                 lambda v: v['source'].update(registered=False),
                 lambda v: v['features'].append(copy.deepcopy(v['features'][0])),
                 lambda v: v['features'][0]['settings'].update(maxRmsResidualMetres=True),
                 lambda v: v['measurements'][0]['tolerance'].update(lower=.1),
                 lambda v: v.update(**{'$f64': '3ff0000000000000'})]
    for mutate in mutations:
        bad = copy.deepcopy(valid)
        mutate(bad)
        with pytest.raises(ValueError):
            inspection.inspect_manifest(bad, base_dir=tmp_path)


def test_shared_canonical_hash_is_numeric_token_and_key_order_independent():
    assert inspection.digest({'z': [1., 1e-7, -0.], 'a': True}) == inspection.digest({'a': True, 'z': [1, .0000001, 0]})
    assert inspection.canonical_inspection_json({'number': 1}) == '{"number":{"$f64":"3ff0000000000000"}}'
    with pytest.raises(ValueError, match='reserved'):
        inspection.digest({'$f64': '3ff0000000000000'})


def test_cli_outputs_are_immutable_and_replay_reopens_original_source(tmp_path):
    declaration = manifest(tmp_path)
    write_json(tmp_path / 'manifest.json', declaration)
    program = ROOT / 'robotics/world_worker/dimensional_inspection.py'
    command = [sys.executable, str(program), '--manifest', str(tmp_path / 'manifest.json'), '--out', str(tmp_path / 'report.json')]
    run = subprocess.run(command, capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    before = (tmp_path / 'report.json').read_bytes()
    repeat = subprocess.run(command, capture_output=True, text=True)
    assert repeat.returncode == 2 and 'immutable' in repeat.stderr
    assert (tmp_path / 'report.json').read_bytes() == before
    replay = subprocess.run([sys.executable, str(program), '--replay', str(tmp_path / 'report.json'),
                             '--out', str(tmp_path / 'replay.json')], capture_output=True, text=True)
    assert replay.returncode == 0, replay.stderr
    assert json.loads((tmp_path / 'replay.json').read_text())['reproduced'] is True


def test_source_change_after_computation_refuses_atomic_publication(tmp_path):
    report = inspection.inspect_manifest(manifest(tmp_path), base_dir=tmp_path)
    (tmp_path / 'cloud.json').write_text('{}')
    with pytest.raises(ValueError, match='before report publication'):
        inspection.write_immutable_json(tmp_path / 'report.json', report, source_base_dir=tmp_path)
    assert not (tmp_path / 'report.json').exists()
    assert not list(tmp_path.glob('.inspection-*'))


def test_relative_source_bundle_replays_after_moving_to_a_different_directory(tmp_path):
    original = tmp_path / 'original'
    original.mkdir()
    declaration = manifest(original)
    report = inspection.inspect_manifest(declaration, base_dir=original)
    assert report['source']['path'] == 'cloud.json'
    assert 'manifestBaseDirectory' not in report
    assert str(original) not in json.dumps(report)
    inspection.write_immutable_json(original / 'report.json', report, source_base_dir=original)
    moved = tmp_path / 'downloaded'
    shutil.move(original, moved)
    assert not original.exists()
    assert inspection.inspect_manifest(declaration, base_dir=moved) == report
    assert inspection.replay_report(moved / 'report.json')['reproduced'] is True
    command = [sys.executable, str(ROOT / 'robotics/world_worker/dimensional_inspection.py'),
               '--replay', str(moved / 'report.json'), '--out', str(moved / 'replay.json')]
    run = subprocess.run(command, capture_output=True, text=True, cwd=tmp_path)
    assert run.returncode == 0, run.stderr


def test_replay_base_directory_override_for_a_receipt_stored_elsewhere(tmp_path):
    sources = tmp_path / 'sources'
    sources.mkdir()
    report = inspection.inspect_manifest(manifest(sources), base_dir=sources)
    receipts = tmp_path / 'receipts'
    receipts.mkdir()
    inspection.write_immutable_json(receipts / 'report.json', report, source_base_dir=sources)
    command = [sys.executable, str(ROOT / 'robotics/world_worker/dimensional_inspection.py'),
               '--replay', str(receipts / 'report.json'), '--base-dir', str(sources),
               '--out', str(receipts / 'replay.json')]
    run = subprocess.run(command, capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    assert inspection.replay_report(receipts / 'report.json', base_dir=sources)['reproduced']


def test_cli_refuses_a_replaced_original_manifest_without_publishing(tmp_path, monkeypatch, capsys):
    declaration = manifest(tmp_path)
    manifest_path = tmp_path / 'manifest.json'
    write_json(manifest_path, declaration)
    actual_inspect = inspection.inspect_manifest

    def replace_manifest(value, base_dir=None):
        result = actual_inspect(value, base_dir=base_dir)
        replacement = copy.deepcopy(value)
        replacement['measurements'][0]['nominal'] += .001
        write_json(manifest_path, replacement)
        return result

    monkeypatch.setattr(inspection, 'inspect_manifest', replace_manifest)
    with pytest.raises(SystemExit) as stopped:
        inspection.main(['--manifest', str(manifest_path), '--out', str(tmp_path / 'report.json')])
    assert stopped.value.code == 2
    assert 'original manifest changed' in capsys.readouterr().err
    assert not (tmp_path / 'report.json').exists()
    assert not list(tmp_path.glob('.inspection-*'))


def test_atomic_writer_rechecks_manifest_after_the_cli_check(tmp_path, monkeypatch, capsys):
    declaration = manifest(tmp_path)
    manifest_path = tmp_path / 'manifest.json'
    write_json(manifest_path, declaration)
    actual_writer = inspection.write_immutable_json

    def replace_before_publication(path, value, **kwargs):
        # The CLI already checked its initial byte snapshot. Reformatting even the same semantic
        # declaration now changes those original bytes and must be refused by the writer itself.
        manifest_path.write_text(json.dumps(declaration, indent=3))
        return actual_writer(path, value, **kwargs)

    monkeypatch.setattr(inspection, 'write_immutable_json', replace_before_publication)
    with pytest.raises(SystemExit) as stopped:
        inspection.main(['--manifest', str(manifest_path), '--out', str(tmp_path / 'report.json')])
    assert stopped.value.code == 2
    assert 'original manifest changed' in capsys.readouterr().err
    assert not (tmp_path / 'report.json').exists()
    assert not list(tmp_path.glob('.inspection-*'))


def test_manifest_byte_limit_is_enforced_by_bounded_read_before_parsing(tmp_path, monkeypatch, capsys):
    declaration = manifest(tmp_path)
    manifest_path = tmp_path / 'manifest.json'
    write_json(manifest_path, declaration)
    monkeypatch.setattr(inspection, 'MAX_MANIFEST_BYTES', manifest_path.stat().st_size - 1)
    with pytest.raises(SystemExit) as stopped:
        inspection.main(['--manifest', str(manifest_path), '--out', str(tmp_path / 'report.json')])
    assert stopped.value.code == 2
    assert 'manifest exceeds its size limit' in capsys.readouterr().err
    assert not (tmp_path / 'report.json').exists()


@pytest.mark.parametrize('suffix', ['.las', '.laz'])
def test_actual_las_laz_native_reader_retains_all_rows(tmp_path, suffix):
    laspy = pytest.importorskip('laspy')
    if suffix == '.laz':
        pytest.importorskip('lazrs')
    points = circle(radius=.3, center=(310000., 4300000., 12.))
    declaration = manifest(tmp_path, points=points)
    header = laspy.LasHeader(point_format=3, version='1.2')
    header.scales = np.array([1e-7, 1e-7, 1e-7])
    header.offsets = np.array([310000., 4300000., 12.])
    data = laspy.LasData(header)
    data.x, data.y, data.z = points.T
    path = tmp_path / ('native' + suffix)
    data.write(path)
    declaration['source'].update(path=path.name, sha256=inspection.survey_cloud.file_sha256(path))
    report = inspection.inspect_manifest(declaration, base_dir=tmp_path)
    assert report['overallStatus'] == 'pass'
    assert report['features'][0]['sourceRows']['count'] == 180
    assert report['measurements'][0]['measured'] == pytest.approx(.6, abs=1e-7)


def test_actual_e57_station_pose_and_exact_reader_row_identity(tmp_path):
    pye57 = pytest.importorskip('pye57')
    local = circle()
    translation = np.array([3., 4., 5.])
    rotation = Rotation.from_euler('x', 45., degrees=True)
    points = rotation.apply(local) + translation
    declaration = manifest(tmp_path, points=points)
    path = tmp_path / 'native.e57'
    quaternion_xyzw = rotation.as_quat()
    quaternion_wxyz = np.r_[quaternion_xyzw[3], quaternion_xyzw[:3]]
    with pye57.E57(str(path), mode='w') as writer:
        writer.write_scan_raw({'cartesianX': local[:, 0], 'cartesianY': local[:, 1], 'cartesianZ': local[:, 2]},
                              rotation=quaternion_wxyz, translation=translation)
    declaration['source'].update(path=path.name, sha256=inspection.survey_cloud.file_sha256(path))
    report = inspection.inspect_manifest(declaration, base_dir=tmp_path)
    assert report['overallStatus'] == 'pass'
    assert report['features'][0]['sourceRows']['ranges'] == [[0, len(local)]]
    assert report['source']['rawPointIdsAvailable'] is False
    assert 'not raw invalid-return indices' in report['source']['rowConventionDetail']
    assert report['features'][0]['fit']['center'] == pytest.approx(translation, abs=1e-8)
    assert np.allclose(report['features'][0]['preview']['points'][0], points[0], atol=1e-8)


def test_e57_invalid_return_indices_are_explicitly_decoder_rows_not_raw_ids(tmp_path):
    pye57 = pytest.importorskip('pye57')
    points = circle()
    declaration = manifest(tmp_path, points=points)
    path = tmp_path / 'invalid.e57'
    invalid = np.zeros(len(points), dtype=np.int8)
    invalid[4] = 1
    with pye57.E57(str(path), mode='w') as writer:
        writer.write_scan_raw({'cartesianX': points[:, 0], 'cartesianY': points[:, 1], 'cartesianZ': points[:, 2],
                               'cartesianInvalidState': invalid})
    declaration['source'].update(path=path.name, sha256=inspection.survey_cloud.file_sha256(path))
    report = inspection.inspect_manifest(declaration, base_dir=tmp_path)
    assert report['features'][0]['sourceRows']['ranges'] == [[0, len(points) - 1]]
    assert report['source']['pointCount'] == len(points) - 1
    assert report['source']['rawPointIdsAvailable'] is False
    assert report['source']['rowConvention'] == 'zero-based-decoded-source-row'


def test_missing_optional_decoder_produces_actionable_refusal(tmp_path, monkeypatch):
    declaration = manifest(tmp_path)
    path = tmp_path / 'scan.las'
    path.write_bytes(b'not-decoded-in-this-test')
    declaration['source'].update(path=path.name, sha256=inspection.survey_cloud.file_sha256(path))
    monkeypatch.setitem(sys.modules, 'laspy', None)
    with pytest.raises(ValueError, match='laspy'):
        inspection.inspect_manifest(declaration, base_dir=tmp_path)
