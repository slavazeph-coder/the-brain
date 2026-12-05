"""Lift registered image masks onto original metric cloud rows and associate objects across views."""
import argparse
from collections import defaultdict
from hashlib import sha256
import itertools
import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile

import numpy as np

from . import camera_frames, object_names
from .component_evidence import _json
from .measurement_check import points_sha256
from .mesh_views import _bytes

MIN_SHARED = 3
MIN_IOU = .35
MIN_MARGIN = .10
MIN_BASELINE_M = .02
Z_CELL = 3
Z_TOLERANCE_M = .03


def _text(value, limit):
    return isinstance(value, str) and 0 < len(value.strip()) <= limit and value == value.strip() and value.isprintable()


def validate_frames(masks, views):
    if (not isinstance(masks, dict) or masks.get('schema') != 'brainsnn.frame-masks.v1' or
            not _text(masks.get('producer'), 200) or not isinstance(masks.get('frames'), list) or
            not 2 <= len(masks['frames']) <= 64):
        raise ValueError('Expected 2–64 registered mask frames and their producer.')
    available = {v['frame_id']: v for v in views}
    seen = set()
    count = 0
    for frame in masks['frames']:
        if not isinstance(frame, dict) or not isinstance(frame.get('frameId'), str):
            raise ValueError('Each mask frame needs a registered frame ID.')
        key = frame['frameId']
        view = available.get(key)
        if (view is None or key in seen or view.get('binding_status') != 'ordered-source-subset'
                or masks.get('ledgerSha256') != view['ledger_sha256'] or frame.get('imageSha256') != view['image_sha256']
                or any(type(frame.get(k)) is not int or frame[k] != view[k] for k in ('width', 'height'))):
            raise ValueError('Mask frames must bind distinct retained camera frames, exact image hashes and raster sizes.')
        seen.add(key)
        instances = frame.get('instances')
        if not isinstance(instances, list) or len(instances) > 32:
            raise ValueError('Each frame may contain at most 32 instance masks.')
        count += len(instances)
        if count > 512:
            raise ValueError('A review may include at most 512 masks.')
        ids = set()
        for instance in instances:
            if (not isinstance(instance, dict) or not _text(instance.get('id'), 100) or instance['id'] in ids
                    or not _text(instance.get('label'), 100)):
                raise ValueError('Masks need a unique frame-local ID and label.')
            ids.add(instance['id'])
            runs = instance.get('runs')
            if not isinstance(runs, list) or not 1 <= len(runs) <= 200000:
                raise ValueError('A mask needs bounded nonempty row-major runs.')
            end = 0
            for run in runs:
                if (not isinstance(run, list) or len(run) != 2 or any(type(x) is not int for x in run)
                        or run[0] < end or run[1] < 1 or sum(run) > view['width'] * view['height']):
                    raise ValueError('Mask runs must be sorted nonoverlapping start/length pairs within the source image.')
                end = sum(run)
    return [(available[f['frameId']], f) for f in sorted(masks['frames'], key=lambda f: f['frameId'])]


def raster_samples(view, xyz):
    uv, depth = object_names.project(view, xyz)
    w, h = view['width'], view['height']
    in_view = np.all(np.isfinite(uv), axis=1) & (uv[:, 0] >= -.5) & (uv[:, 1] >= -.5)
    in_view &= (uv[:, 0] < w - .5) & (uv[:, 1] < h - .5) & (depth > 0)
    ids = np.flatnonzero(in_view)
    px, py = np.floor(uv[in_view] + .5).astype(np.int64).T
    cell = py // Z_CELL * ((w + Z_CELL - 1) // Z_CELL) + px // Z_CELL
    return ids, py * w + px, cell, depth[ids]


def observe(view, frame, xyz, full_xyz, metres_per_unit):
    # Use the complete retained source PLY here. Trimming the review cloud must never remove a foreground occluder.
    _, _, cells, depths = raster_samples(view, full_xyz)
    nearest = np.full(((view['width'] + Z_CELL - 1)//Z_CELL) * ((view['height'] + Z_CELL - 1)//Z_CELL), np.inf)
    np.minimum.at(nearest, cells, depths)
    row, pixels, cells, depths = raster_samples(view, xyz)
    visible = depths <= nearest[cells] + Z_TOLERANCE_M / metres_per_unit
    row, pixels = row[visible], pixels[visible]
    owners = np.full(len(xyz), -1, dtype=np.int16)
    masks = sorted(frame['instances'], key=lambda m: m['id'])
    for i, mask in enumerate(masks):
        starts, lengths = np.asarray(mask['runs'], dtype=np.int64).T
        at = np.searchsorted(starts, pixels, side='right') - 1
        inside = (at >= 0) & (pixels < (starts + lengths)[at])
        hit = row[inside]
        owners[hit] = np.where(owners[hit] == -1, i, -2)
    return owners, masks


def matched_pairs(left, right, left_masks, right_masks):
    if not left_masks or not right_masks:
        return []
    valid = (left >= 0) & (right >= 0)
    nl, nr = len(left_masks), len(right_masks)
    shared = np.bincount(left[valid].astype(int)*nr + right[valid], minlength=nl*nr).reshape(nl,nr)
    lsize = np.bincount(left[left >= 0], minlength=nl)
    rsize = np.bincount(right[right >= 0], minlength=nr)
    iou = shared / np.maximum(1, lsize[:,None] + rsize - shared)
    same = np.equal.outer([m['label'].casefold() for m in left_masks], [m['label'].casefold() for m in right_masks])
    score = np.where(same & (shared >= MIN_SHARED), iou, 0)
    links = []
    for i, j in zip(*np.where(score >= MIN_IOU)):
        # A broad or unstable mask with comparable claims on two neighbours remains unresolved.
        if (score[i,j] >= np.max(np.delete(score[i], j), initial=0.) + MIN_MARGIN and
                score[i,j] >= np.max(np.delete(score[:,j], i), initial=0.) + MIN_MARGIN):
            links.append((i, j))
    return links


def fuse(cloud, frames, xyz, full_xyz, scale, source, mask_input):
    observations = [observe(v, f, xyz, full_xyz, scale) for v, f in frames]
    centers = [-v['cam_from_world'][:,:3].T @ v['cam_from_world'][:,3] for v, _ in frames]
    adjacency = defaultdict(set)
    independent = []
    for a, b in itertools.combinations(range(len(frames)), 2):
        if (frames[a][0]['image_sha256'] == frames[b][0]['image_sha256'] or
                np.linalg.norm(centers[a] - centers[b]) * scale < MIN_BASELINE_M):
            continue
        independent.append((a, b))
        left, lm = observations[a]
        right, rm = observations[b]
        for i, j in matched_pairs(left, right, lm, rm):
            adjacency[a, i].add((b, j))
            adjacency[b, j].add((a, i))

    # A chain that identifies two distinct instances in a single view is ambiguous in its entirety.
    groups = []
    while adjacency:
        todo = [next(iter(adjacency))]
        group = set(todo)
        while todo:
            node = todo.pop()
            others = adjacency.pop(node, set()) - group
            group.update(others)
            todo.extend(others)
        if len({a for a, _ in group}) == len(group):
            groups.append(sorted(group))

    # Assign one candidate per connected group, with an exclusive/ambiguous marker per point.
    # An unlinked observation or overlap in another frame vetoes the row instead of voting for a winner.
    claimed = np.full(len(xyz), -1, dtype=int)
    group_by_node = {node: g for g, group in enumerate(groups) for node in group}
    for a, (owners, masks) in enumerate(observations):
        lookup = np.array([group_by_node.get((a,i), -2) for i in range(len(masks))], dtype=int)
        active = owners >= 0
        evidence = lookup[owners[active]]
        current = claimed[active]
        claimed[active] = np.where((current == -1) | (current == evidence), evidence, -2)
        claimed[owners == -2] = -2

    instances = []
    metric = np.asarray(cloud['points'])[:,:3]
    for g, group in enumerate(groups):
        nodes = dict(group)
        enough = np.zeros(len(xyz), dtype=bool)
        eligible = claimed == g
        if np.count_nonzero(eligible) < MIN_SHARED:
            continue
        # Each published row must have distinct camera centres, not just multiple frame IDs.
        for a, b in independent:
            if a in nodes and b in nodes:
                enough |= (observations[a][0] == nodes[a]) & (observations[b][0] == nodes[b])
        rows = np.flatnonzero(enough & eligible)
        if len(rows) < MIN_SHARED:
            continue
        views = []
        for a, i in group:
            supports = int(np.count_nonzero(observations[a][0][rows] == i))
            if supports:
                view = frames[a][0]
                views.append({'frameId':view['frame_id'], 'imageSha256':view['image_sha256'],
                              'maskId':observations[a][1][i]['id'], 'pointCount':supports})
        a, i = group[0]
        label = observations[a][1][i]['label']
        key = sha256(source['pointsSha256'].encode() + label.casefold().encode() + rows.astype('<u4').tobytes())
        instances.append({'id':'instance-' + key.hexdigest()[:24], 'label':label, 'views':views, 'pointIndices':rows.tolist(),
                          'bounds':{'min':metric[rows].min(axis=0).tolist(), 'max':metric[rows].max(axis=0).tolist()}})
    instances.sort(key=lambda item: item['pointIndices'][0])
    return {'schema':'brainsnn.semantic-instances.v1', 'source':source, 'maskInput':mask_input, 'instances':instances,
            'unassignedCount':len(xyz)-sum(len(i['pointIndices']) for i in instances),
            'metricVerified':False, 'physicalAccuracyValidated':False,
            'criteria':{'minimumCommonPoints':MIN_SHARED, 'minimumIoU':MIN_IOU, 'minimumIoUMargin':MIN_MARGIN,
                        'minimumCameraBaselineM':MIN_BASELINE_M, 'zBufferCellPixels':Z_CELL, 'zToleranceM':Z_TOLERANCE_M,
                        'visibilityBasis':'registered-source-cloud-z-buffer'}}


def _input(path):
    raw = _bytes(path, 32*1024**2)
    return _json(raw), sha256(raw).hexdigest()


def build(job, cloud_path, masks_path):
    job = Path(job).absolute()
    cloud, file_hash = _input(Path(cloud_path))
    masks, masks_hash = _input(Path(masks_path))
    points_hash = points_sha256(cloud)
    ledger = job/'output/camera-frames.json'
    ledger_digest = camera_frames._digest(camera_frames._path(job, 'output/camera-frames.json'))
    if not isinstance(masks, dict) or masks.get('ledgerSha256') != ledger_digest:
        raise ValueError('Mask input refers to a different registered camera ledger.')
    views = object_names.reconstruction_views(job, cloud, ledger_path=ledger)
    frames = validate_frames(masks, views)
    view = frames[0][0]
    source = {'sourceSha256':file_hash, 'pointsSha256':points_hash, 'pointCount':len(cloud['points']),
              'sourceArtifactSha256':view['source_cloud_sha256'], 'coordinateFrame':'right-handed-y-up',
              'units':'m', 'ledgerSha256':view['ledger_sha256']}
    # Re-read verified full source for the visibility pass. Resolve files through the ledger path checker.
    record = camera_frames.load_record(job, ledger_path=ledger)
    entry = next((c for c in record['clouds'] if c['sha256'] == source['sourceArtifactSha256']
                  and c['name'] == view['source_cloud_name']), None)
    if entry is None:
        raise ValueError('Registered source cloud changed during semantic review.')
    full_xyz = object_names._source_cloud_rows(job, entry)[:,:3]
    if camera_frames._digest(ledger) != ledger_digest:
        raise ValueError('The source camera ledger changed during semantic review.')
    xyz, scale = object_names.source_points(cloud['points'],cloud['fromSource'])
    return fuse(cloud, frames, xyz, full_xyz, scale, source, {'sha256':masks_hash,'producer':masks['producer']})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for flag in ('job','cloud','masks','out'):
        parser.add_argument('--'+flag, type=Path, required=True)
    args = parser.parse_args()
    receipt = build(args.job, args.cloud, args.masks)
    with NamedTemporaryFile(dir=args.out.parent, delete=False, mode='w', encoding='utf-8') as output:
        try:
            json.dump(receipt, output, indent=2, allow_nan=False)
            output.write('\n')
            output.flush()
            os.link(output.name, args.out)
        finally:
            Path(output.name).unlink(missing_ok=True)


if __name__ == '__main__':
    main()
