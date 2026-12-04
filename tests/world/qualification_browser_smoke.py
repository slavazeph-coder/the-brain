"""Exercise the local file review in Chromium. Optional arguments are genuine worker report paths."""
from copy import deepcopy
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import sys
from threading import Thread

from playwright.sync_api import expect, sync_playwright

PUBLIC = Path(__file__).resolve().parents[2] / 'brainsnn-r3f-app/public'
FLAGS = {'surveyAccuracyValidated': False, 'physicalRobotValidated': False}
HASH = 'a' * 64


class StaticFiles(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def smoke(page, base_url, reports):
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(base_url + '/world/#site-resources')
    link = page.get_by_role('link', name='Reconstruction and route checks', include_hidden=True)
    href = link.get_attribute('href')
    assert href == '/world/qualification.html'
    if not page.locator('#site-resources').evaluate('(e) => e.open'):
        page.locator('#site-resources summary').click()
    link.click()
    page.frame_locator('iframe[src="/world/qualification.html"]').locator('#report-file').wait_for()
    viewer = page.frame(url=base_url + href)
    assert viewer is not None
    requests = []
    page.on('request', lambda req: requests.append(req.url) if req.frame == viewer else None)
    status = viewer.locator('#status')
    result = viewer.locator('#report')

    def choose(raw):
        viewer.locator('#report-file').set_input_files({
            'name': 'local.json', 'mimeType': 'application/json', 'buffer': raw,
        })

    def opened(doc):
        choose(json.dumps({**FLAGS, **doc}).encode())
        result.wait_for()

    def rejected(raw):
        choose(raw)
        viewer.wait_for_function("document.querySelector('#status').textContent.startsWith('Could not open')")
        assert result.is_hidden() and not result.inner_text()

    hostile = '<img src=x onerror=alert(1)>'
    opened({'schema': 'brainsnn.room-pilot.v1', 'sourceVideoSha256': HASH,
            'cameras': {'referenceBasis': 'none', 'runs': [
                {'engine': 'colmap', 'status': 'completed', 'poseCoverage': {'withPose': 9, 'selected': 32},
                 'captureConsistency': {'status': 'folded'}},
                {'engine': 'vggt', 'status': 'failed', 'failureDetail': hostile}]},
            'bim': {'status': 'not-supplied'}, 'route': {'status': 'not-supplied'}})
    assert all(t in result.inner_text() for t in ('9 / 32', 'folded', 'failed', hostile, HASH, 'not-supplied'))
    assert result.locator('img').count() == 0
    result.locator('summary').click()
    expect(result.locator('pre')).to_contain_text(hostile)

    opened({'schema': 'brainsnn.doorway-trial-result.v1', 'status': 'failed', 'sources': {'forward': {'sourceVideoSha256': HASH}},
            'runs': [{'take': 'forward', 'variant': 'control', 'engine': 'vggt', 'status': 'failed',
                      'camera': {'status': 'failed', 'execution': 'completed', 'nativeScale': {'basis': 'arbitrary-units'},
                                 'heldOut': [{'id': 'width', 'absoluteErrorMeters': 0, 'toleranceMeters': .03, 'status': 'available'}],
                                 'calibration': {'basis': 'single-self-reported-measured-span'}},
                      'bimStatus': 'inconclusive', 'unassistedBimStatus': 'inconclusive', 'operatorReviewedOpeningSupplied': True,
                      'mapStatus': 'failed'}], 'unassistedStatus': 'inconclusive'})
    assert all(t in result.inner_text() for t in ('Reported trial outcome: failed', 'single-self-reported-measured-span',
                                              'Unassisted outcome: inconclusive', 'Operator-reviewed opening supplied', HASH))
    assert 'folded' not in result.inner_text()

    # Author a self-consistent file to exercise the import protocol. This test has no physical measurements.
    pair_report = {'schema': 'brainsnn.doorway-trial-result.v1', 'mode': 'camera-only', 'targetMeters': .03,
                   'status': 'passed', 'planSha256': HASH, 'sources': {}, 'runs': [],
                   'referenceIndependenceVerified': False, 'captureDirectionsSelfReported': True,
                   'physicalReadingsSelfReported': True, 'betweenTakes': {}}
    for take in ('forward', 'reverse'):
        pair_report['sources'][take] = {'sourceVideoSha256': HASH if take == 'forward' else 'b' * 64,
                                        'parentCaptureSha256': 'c' * 64, 'orientationSha256': 'd' * 64}
        held_out = []
        for i in (1, 2, 3):
            held_out.append({'id': f'check_{i}', 'role': 'held-out', 'status': 'available',
                             'distanceMeters': float(i), 'triangulatedDistanceMeters': i + .02,
                             'triangulatedDistanceReconstructionUnits': (i + .02) * 2,
                             'uncertaintyMeters': .005, 'absoluteErrorMeters': .02, 'toleranceMeters': .03,
                             'doorwayStatus': 'passed', 'numericalStatus': 'passed',
                             'referencePrecisionWithinTarget': True, 'method': 'tape'})
            pair_report['betweenTakes'][f'check_{i}'] = 0.
        camera = {'status': 'passed', 'execution': 'completed', 'heldOut': held_out,
                  'referenceBasis': 'physical-readings', 'coverage': {'withPose': 32, 'selected': 32},
                  'captureConsistency': {'status': 'consistent', 'pairsChecked': 31, 'pairsSkipped': 0},
                  'nativeScale': {'basis': 'arbitrary-units'},
                  'calibration': {'calibrationDistanceMeters': 1., 'calibrationDistanceReconstructionUnits': 2.,
                                  'metresPerReconstructionUnit': .5, 'independentlyMeasuredScale': False,
                                  'basis': 'single-self-reported-measured-span', 'uncertaintyMeters': .001, 'method': 'tape'}}
        pair_report['runs'].append({'take': take, 'variant': 'control', 'engine': 'colmap',
                                    'status': 'passed', 'camera': camera})
    opened(pair_report)
    assert 'Two-walk camera check: passed' in result.inner_text()
    assert result.get_by_role('table', name='Held-out camera distances').locator('tbody tr').count() == 6
    assert result.get_by_role('table', name='Agreement between walks').locator('tbody tr').count() == 3
    assert 'IFC' not in result.get_by_role('table', name='Doorway camera runs').inner_text()
    for path, value in [
        (('runs', 0, 'camera', 'heldOut', 0, 'triangulatedDistanceMeters'), 9.0),
        (('runs', 0, 'camera', 'heldOut', 0, 'absoluteErrorMeters'), -.5),
        (('runs', 0, 'camera', 'coverage', 'withPose'), 0),
        (('runs', 0, 'camera', 'captureConsistency', 'status'), 'folded'),
        (('runs', 0, 'camera', 'calibration', 'metresPerReconstructionUnit'), .7),
        (('sources', 'reverse', 'sourceVideoSha256'), HASH),
        (('sources', 'forward', 'parentCaptureSha256'), None),
        (('betweenTakes', 'check_1'), 2.),
        (('runs', 0, 'camera', 'referenceBasis'), 'synthetic-fixture'),
        (('runs', 0, 'camera', 'heldOut', 0, 'uncertaintyMeters'), .08),
        (('syntheticFixture',), True),
    ]:
        changed = deepcopy(pair_report)
        parent = changed
        for key in path[:-1]:
            parent = parent[key]
        parent[path[-1]] = value
        rejected(json.dumps({**FLAGS, **changed}).encode())

    incomplete = deepcopy(pair_report)
    incomplete['status'] = 'inconclusive'
    incomplete['runs'][0].update(status='inconclusive', camera={'status': 'inconclusive', 'execution': 'failed-to-start'})
    incomplete['betweenTakes'] = dict.fromkeys(pair_report['betweenTakes'])
    opened(incomplete)
    assert 'Two-walk camera check: inconclusive' in result.inner_text()

    controlled = deepcopy(pair_report)
    controlled.update(mode='camera-bim-route', acceptanceProtocol='native-ifc-and-controlled-route-v1',
                      status='inconclusive', unassistedStatus='inconclusive')
    for run in controlled['runs']:
        run.update(status='inconclusive', bimStatus='inconclusive', bimApproachStatus='passed',
                   mapStatus='passed', unassistedBimStatus='inconclusive')
        run['bim'] = {'approach': {'spanId': 'check_3', 'basis': 'exported-ifc-opposing-solids', 'exportedMeters': 1.31,
                                  'referenceMeters': 1.30, 'absoluteErrorMeters': .01, 'toleranceMeters': .03,
                                  'status': 'within-tolerance'}}
        run['route'] = {'trace': {'success': True}}
        run['routeControlEvidence'] = {'schema': 'brainsnn.doorway-route-controls.v1', 'status': 'passed',
                                      'nav2Executed': False, 'physicsExecuted': False, 'physicalRobotValidated': False,
                                      'map': {'pgmSha256': HASH}, 'cases': [
            {'name': name, 'planStatus': plan, 'status': 'passed', 'mapPgmSha256': key * 64,
             'sweptCells': dict(zip(('free', 'occupied', 'unknown'), counts))}
            for name, plan, key, counts in (('observed-clear', 'planned', 'a', (6, 0, 0)),
                    ('blocked-control', 'unavailable', 'b', (4, 2, 0)),
                    ('unknown-control', 'unavailable', 'c', (4, 0, 2)))]}
    opened(controlled)
    assert result.get_by_role('table', name='Exported IFC approach readback').locator('tbody tr').count() == 2
    assert result.get_by_role('table', name='Simulated doorway route controls').locator('tbody tr').count() == 6
    changed = deepcopy(controlled)
    changed['runs'][0]['routeControlEvidence']['cases'][2]['sweptCells']['unknown'] = 0
    rejected(json.dumps({**FLAGS, **changed}).encode())
    changed = deepcopy(controlled)
    changed['runs'][0]['bim']['approach']['exportedMeters'] = 1.7
    rejected(json.dumps({**FLAGS, **changed}).encode())

    external = {'schema': 'brainsnn.external-camera-candidate.v1', 'captureSha256': HASH,
                'candidate': {'provenance': 'operator-declared', 'method': 'Authored external camera fixture',
                              'nativeScaleBasis': 'model-estimated', 'sourceRevision': 'a' * 40, 'checkpointSha256': [HASH]},
                **dict.fromkeys(('inferenceExecutedByBrainSNN', 'inputUseAttested', 'annotationsPredeclared',
                                'promotionEligible', 'metricVerified'), False),
                'poseCoverage': {'withPose': 19, 'selected': 32},
                'measurementReport': {'nativeScale': {'basis': 'model-estimated'}, 'spans': [
                    {'label': 'Approach', 'role': 'held-out', 'distanceMeters': 1.4, 'nativeEstimatedMeters': 1.12,
                     'nativeAbsoluteErrorMeters': .28, 'triangulatedDistanceMeters': 1.38, 'absoluteErrorMeters': .02}]}}
    opened(external)
    expect(result.get_by_role('table', name='Native and calibrated distances')).to_contain_text('1.12')
    expect(result.get_by_role('table', name='Camera candidate')).to_contain_text('19 / 32')
    rejected(json.dumps({**FLAGS, **external, 'promotionEligible': True}).encode())

    trace = {'id': 'door', 'goals': ['cross'], 'plan': {'status': 'unavailable', 'reason': 'Unknown floor'},
             'trace': {'status': 'missing', 'success': False, 'spl': 0}}
    opened({'schema': 'brainsnn.repeat-route-evaluation.v1', 'map': {'scaleBasis': 'model-estimated'},
            'goals': [{'id': 'cross', 'openingKey': 'D1', 'unavailable': 'missing-reviewed-opening'}],
            'summary': {'scheduled': 1, 'planned': 0, 'submittedTraces': 0, 'successRate': None, 'meanSPL': None},
            'episodes': [trace], 'memorySha256': HASH})
    values = result.get_by_role('table', name='Reported route summary').locator('tbody td').all_inner_texts()
    assert values == ['1', '0', '0', 'Unavailable', 'Unavailable']
    assert all(t in result.inner_text() for t in ('Unknown floor', 'model-estimated', 'missing-reviewed-opening'))

    opened({'schema': 'brainsnn.spatialarena-subset.v1', 'track': 'rgb', 'officialLeaderboardScore': False,
            'runs': [{'engine': 'colmap', 'status': 'completed', 'scaleBasis': 'arbitrary',
                      'trajectory': {'registered': 8, 'selected': 10, 'heldOutUsed': 3, 'heldOutRequested': 5,
                                     'status': 'partial', 'shapeSimilarity': {'scaleFactor': 2.4, 'translationRmseMeters': .05}}}],
            'reference': {'dataset': 'tum_dynamics', 'units': 'm', 'metadataSha256': HASH}})
    assert all(t in result.inner_text() for t in ('partial', '3 / 5', '2.4', '0.05', 'tum_dynamics', HASH))
    assert result.get_by_role('table', name='Held-out pose results').locator('tbody td').nth(6).inner_text() == 'Unavailable'

    assembly = {'schema': 'brainsnn.doorway-assembly.v1', 'syntheticFixture': False, 'scaleBasis': 'user-measured',
                'openingKey': 'entry', 'source': {'sourceVideoSha256': HASH}, 'metricVerified': False,
                'reviewed': False, 'mapUpdated': False, 'status': 'abstained', 'reason': 'no-containing-host'}
    opened(assembly)
    assert all(t in result.inner_text() for t in ('Assembly abstained', 'no-containing-host', 'No candidate IFC',
                                                   'operator-entered', HASH))
    coverage = {key: {'points': 0, 'cellsWithTwoReturns': 0, 'cells': 8}
                for key in ('continuousHeader', 'leftPier', 'rightPier', 'interiorFace', 'interiorSlab')}
    veto = {**assembly, 'status': 'incomplete-wall-surface-support',
            'candidate': {'status': 'incomplete-wall-surface-support', 'coverage': coverage}}
    veto.pop('reason')
    opened(veto)
    assert result.get_by_role('table', name='Supporting camera returns').locator('tbody td').nth(1).inner_text() == '0'
    assert 'incomplete-wall-surface-support' in result.inner_text()
    for key in ('continuousHeader', 'leftPier', 'rightPier'):
        coverage[key].update(points=16, cellsWithTwoReturns=8)
    candidate = {**veto, 'status': 'review-candidate', 'candidate': {'status': 'review-candidate', 'coverage': coverage},
                 'nativeReadback': {'units': 'm', 'openingWidthMeters': 1.12345, 'openingHeightMeters': 2.0149,
                                    'voidRelationCount': 1}, 'ifcSha256': HASH}
    opened(candidate)
    assert all(t in result.inner_text() for t in ('1.1235', '2.0149', 'awaits manual review', 'route has not been evaluated'))
    for invalid in ({'mapUpdated': True}, {'reviewed': True}, {'metricVerified': True}, {'surveyAccuracyValidated': True},
                    {'physicalRobotValidated': True}, {'nativeReadback': None}):
        rejected(json.dumps({**FLAGS, **candidate, **invalid}).encode())

    for path in reports:
        choose(Path(path).read_bytes())
        result.wait_for()
        assert result.get_by_role('table').count() and 'unverified' in result.inner_text()
        print('Read worker report:', path, result.locator('h2').inner_text())
    rejected(b'{"schema":"unknown"}')
    rejected(json.dumps({**FLAGS, 'schema': 'brainsnn.room-pilot.v1', 'physicalRobotValidated': True}).encode())
    rejected(b'{')
    rejected(b'\xff')
    rejected(b' ' * (16 * 1024**2 + 1))
    assert '16 MiB' in status.inner_text()
    assert not requests, requests
    assert not errors, errors


def main():
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(StaticFiles, directory=PUBLIC)) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with sync_playwright() as p:
                installed = p.chromium.executable_path
                executable = os.environ.get('PLAYWRIGHT_CHROMIUM_PATH') or (
                    installed if Path(installed).is_file() else shutil.which('chromium'))
                browser = p.chromium.launch(headless=True, executable_path=executable, args=['--no-sandbox'])
                try:
                    smoke(browser.new_page(), 'http://127.0.0.1:' + str(server.server_port), sys.argv[1:])
                finally:
                    browser.close()
        finally:
            server.shutdown()
            thread.join()
    print('World qualification file review passed in Chromium.')


if __name__ == '__main__':
    main()
