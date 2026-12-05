"""Bounded, source-sample-aware resolution selection and observed point exports."""
import hashlib
import math

import numpy as np

MAX_POINTS = 100_000  # Full cloud fits the World Builder visual point budget.
POINT_TYPE = np.dtype([(name, '<f4') for name in ('x', 'y', 'z')] +
                      [(name, 'u1') for name in ('red', 'green', 'blue', 'source_view', 'source_x', 'source_y')])


def block_bound(span, voxel, block_size):
    extents = np.ceil((span + 8 * voxel) / (block_size * voxel)).astype('int64') + 2
    return math.prod(map(int, extents))


def select_voxel(requested, pixel_pitches, span, block_size, max_blocks):
    # A frame's footprint estimate uses the median usable optical depth and its coarser focal axis.
    pitch = float(np.median(pixel_pitches))
    target = min(requested, max(.01, requested / 2, pitch))
    voxel = target
    if block_bound(span, target, block_size) > max_blocks:
        lo, hi = target, requested  # caller already verified that the requested resolution fits
        for _ in range(20):
            mid = (lo + hi) / 2
            if block_bound(span, mid, block_size) > max_blocks:
                lo = mid
            else:
                hi = mid
        voxel = hi
    if voxel > target:
        reason = 'block-budget'
    elif target < requested:
        reason = 'source-supported-refinement'
    elif requested <= .01:
        reason = 'minimum-voxel'
    else:
        reason = 'source-pixel-spacing'
    return voxel, {'schema': 'brainsnn.surface-detail.v1', 'requestedVoxelMeters': requested,
                   'effectiveVoxelMeters': voxel, 'medianDepthPixelPitchMeters': pitch,
                   'selectionReason': reason}


def observed_cloud(path, samples, cell, frame_ids, basis):
    """Keep one actual observed pixel per occupied cell, with its exact source index and pixel."""
    xyz = np.concatenate([sample[0] for sample in samples])
    # Requantize on a nested grid only if the cloud is too large. Every output remains an input sample.
    while True:
        grid = np.floor(xyz / cell).astype(np.int64)
        minimum = grid.min(axis=0)
        keys = np.ravel_multi_index((grid - minimum).T, grid.max(axis=0) - minimum + 1)
        if len(np.unique(keys)) <= MAX_POINTS:
            break
        cell *= 2
    distance_sq = np.sum((xyz - (grid + .5) * cell)**2, axis=1)
    order = np.lexsort((np.arange(len(keys)), distance_sq, keys))
    first = np.r_[True, np.diff(keys[order]) != 0]
    keep = order[first]
    records = np.empty(len(keep), dtype=POINT_TYPE)
    rgb = np.concatenate([sample[1] for sample in samples])
    pixels = np.concatenate([sample[2] for sample in samples])
    for axis, name in enumerate(('x', 'y', 'z')):
        records[name] = xyz[keep, axis]
    for channel, name in enumerate(('red', 'green', 'blue')):
        records[name] = rgb[keep, channel]
    for column, name in enumerate(('source_view', 'source_x', 'source_y')):
        records[name] = pixels[keep, column]
    header = ['ply', 'format binary_little_endian 1.0', f'element vertex {len(records)}']
    for name in POINT_TYPE.names:
        kind = 'float' if POINT_TYPE[name].kind == 'f' else 'uchar'
        header.append(f'property {kind} {name}')
    data = ('\n'.join([*header, 'end_header', '']).encode('ascii') + records.tobytes())
    path.write_bytes(data)
    return {'file': path.name, 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest(),
            'points': len(records), 'sourcePixels': len(xyz), 'cellMeters': cell,
            'coordinateFrame': 'right-handed-y-up', 'units': 'm', 'scaleBasis': basis,
            'depthBasis': 'model-estimated' if basis == 'reconstruction-anchored-model-estimated' else basis,
            'sourceFrameIds': frame_ids, 'selection': 'original depth pixel nearest occupied voxel centre'}
