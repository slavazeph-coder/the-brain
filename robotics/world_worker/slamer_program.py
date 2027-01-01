"""Bounded local mapping, diagnosis and retry. Only the final audit sees reserved images."""
import hashlib

import cv2
import numpy as np

from . import reconstruction_comparison as rc
from . import slamer_focal, slamer_geometry, slamer_holdout, slamer_temporal
from .comparison_slamer import _load_rgb, camera_parameters


def _rank(candidate):
    # Compare only observed training support. Never break ties with test scores.
    row, _, _, temporal = candidate
    status = temporal['status']
    return (status != 'conflicting', status == 'consistent', row['mappingFramesRegistered'],
            temporal['checkedPairs'], row['id'] == 'supplied', row['id'] != 'heuristic',
            row['mapPoints'])


def _search(images, initial, supplied):
    """Choose a shared lens, then spend one extra tracking pass only on weak maps."""
    cv2.setRNGSeed(0)
    focal = slamer_focal.estimate(images)
    candidates = []

    def try_lens(name, params, basis, reason=None):
        row = {'id': name, 'intrinsicsPreparedPx': params, 'basis': basis, 'status': 'refused',
               'mappingFrames': len(images), 'mappingFramesRegistered': 0, 'mapPoints': 0,
               'temporalStatus': None, 'scoredViews': 0, 'requestedViews': 3, 'worstP90Px': None,
               'reason': reason}
        if params is None:
            candidates.append((row, None, None, None))
            return
        fx, fy, cx, cy = params
        k = np.array([[fx, 0., cx], [0., fy, cy], [0., 0., 1.]])
        cv2.setRNGSeed(0)
        model = slamer_geometry.reconstruct(images, k, recover_tracks=name == 'recovery')
        temporal = slamer_temporal.check_temporal(images, model, k)
        row.update(mappingFramesRegistered=len(model.poses), mapPoints=len(model.points),
                   temporalStatus=temporal['status'], checkedPairs=temporal['checkedPairs'],
                   conflictingPairs=temporal['conflictingPairs'],
                   conflictingRevisits=temporal['conflictingRevisits'])
        if model.poses and len(model.points):
            row.update(status='mapped', reason=None)
        else:
            row['reason'] = 'No geometrically supported mapping seed.'
        candidates.append((row, model, k, temporal))

    params, basis = initial
    try_lens('supplied' if supplied else 'heuristic', params, basis)
    f = focal['focalPixels']
    centre = [(size - 1) / 2 for size in images[0].shape[1::-1]]
    try_lens('estimated', [f, f, *centre] if f is not None else None, 'multi-view-estimated',
             'Shared focal length was unobservable on mapping frames.')

    def best():
        return max((c for c in candidates if c[0]['status'] == 'mapped'), key=_rank, default=None)

    chosen = best()
    revision = None
    if (chosen is None or chosen[0]['mappingFramesRegistered'] < .90 * len(images)
            or chosen[0]['temporalStatus'] != 'consistent'):
        parent = (chosen or candidates[0])[0]
        revision = {'from': parent['id'], 'trigger': 'weak-coverage-or-temporal-support',
                    'action': 'Increase SIFT budget from 1700 to 2800 and lower contrast from 0.025 to 0.015.'}
        try_lens('recovery', parent['intrinsicsPreparedPx'], parent['basis'])
        chosen = best()
    return candidates, chosen, focal, revision


def solve(case, receipt, out, holdout, intrinsics):
    rows = receipt['frames']
    reserved = set(holdout)
    train = [r for r in rows if r['image'] not in reserved]
    held = [r for r in rows if r['image'] in reserved]
    if len(held) != 3 or len(holdout) != 3 or len(train) < 3:
        raise ValueError('Reserve three distinct views and keep at least three mapping images.')
    initial = camera_parameters(rows, intrinsics)
    images = [_load_rgb(case / 'frames' / r['image'], r) for r in train]
    decoded = {hashlib.sha256(rgb).digest() for rgb in images}
    candidates, chosen, focal, revision = _search(images, initial, intrinsics is not None)
    report = {'schema': 'brainsnn.slamer-program.v1', 'captureSha256': receipt['captureSha256'],
              'mappingImages': [r['image'] for r in train], 'reservedImages': [r['image'] for r in held],
              'attempts': [c[0] for c in candidates], 'selected': chosen[0]['id'] if chosen else None,
              'selectedUsingHeldOutData': False, 'revision': revision, 'focal': focal,
              'temporal': chosen[3] if chosen else None, 'contactSheet': None,
              'implementation': {m.__name__: rc.sha(m.__file__) for m in
                                 (slamer_focal, slamer_holdout, slamer_temporal, slamer_geometry)}}
    # Freeze the choice before loading any reserved pixels, including on failure.
    rc.write_json(out / 'selection.json', report)
    report['selectionSha256'] = rc.sha(out / 'selection.json')
    for row, model, k, temporal in candidates:
        if model is None:
            continue
        cv2.setRNGSeed(0)
        audit = slamer_holdout.score_split(case, receipt, train, held, model, k, row['basis'], decoded)
        audit['temporal'] = temporal
        path = out / (row['id'] + '-audit.json')
        rc.write_json(path, audit)
        errors = [v['score']['p90ProjectableErrorPx'] for v in audit['heldoutViews'] if v['score']]
        row.update(scoredViews=audit['scoredViews'], auditSha256=rc.sha(path),
                   worstP90Px=max(errors) if errors and None not in errors else None)
    if chosen:
        sheet = out / 'tracks.jpg'
        slamer_temporal.write_contact_sheet(images, chosen[1], chosen[2], chosen[3], sheet)
        report['contactSheet'] = {'name': 'run/slamer-v2/tracks.jpg', 'sha256': rc.sha(sheet)}
    rc.write_json(out / 'attempts.json', report)
    if chosen:
        row, model, _, _ = chosen
        return train, images, model, row['intrinsicsPreparedPx'], row['basis']
