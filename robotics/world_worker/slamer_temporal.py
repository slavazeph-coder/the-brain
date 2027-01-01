"""Audit ordered SLAMer poses against pixel tracks without changing the map.

All frame indices refer to the supplied mapping split. These are internal
consistency checks. A wrong map and its tracks can agree in repeated rooms.
"""
import cv2
import numpy as np

from .phone_vo import PhoneMapper
from .slamer_geometry import _spread


_MAX_TRACKS = 240
_MAX_REVISITS = 12
_MIN_SEPARATION = 8
_MIN_TRACKS = 12
_ROUND_TRIP_PX = 1.5
_CONFLICT_PX = 8.
_MIN_COVERAGE = .8


def _transfer(points, pose, k, target, overlay=None):
    """Distance to observed pixels. Behind-camera projections count as disagreements."""
    camera = points @ pose[:3, :3].T + pose[:3, 3]
    pixels = camera @ k.T
    with np.errstate(invalid='ignore', divide='ignore'):
        projected = pixels[:, :2] / pixels[:, 2, None]
        error = np.linalg.norm(projected - target, axis=1)
    valid = (camera[:, 2] > 0) & np.isfinite(error)
    if overlay is not None:
        overlay.extend(zip(target, np.where(valid[:, None], projected, np.nan)))
    return np.where(valid, error, np.inf)


def _score(record, left, right, size, errors):
    record['tracks'] = len(errors)
    if len(errors) < _MIN_TRACKS or not (_spread(left, size) and _spread(right, size)):
        return {**record, 'status': 'insufficient-support'}
    finite = errors[np.isfinite(errors)]
    agreeing = int(np.count_nonzero(errors <= _CONFLICT_PX))
    return {
        **record, 'status': 'consistent' if 2 * agreeing >= len(errors) else 'conflicting',
        'agreeingTracks': agreeing, 'unprojectable': len(errors) - len(finite),
        'medianProjectableErrorPx': float(np.median(finite)) if len(finite) else None,
        'p90ProjectableErrorPx': float(np.percentile(finite, 90)) if len(finite) else None,
    }


def _adjacent(first, second, index, model, k, overlay=None):
    record = {'frames': [index - 1, index]}
    if index - 1 not in model.poses or index not in model.poses:
        return {**record, 'status': 'unregistered', 'tracks': 0}
    ids, uv = model.observations[index - 1]
    sample = np.linspace(0, len(ids) - 1, min(_MAX_TRACKS, len(ids)), dtype=int)
    record['sampled'] = len(sample)
    if len(sample) < _MIN_TRACKS:
        return {**record, 'status': 'insufficient-support', 'tracks': 0}
    # Don't seed flow with the map's prediction. Require reciprocal tracking
    # before comparing to the target pose, even if SIFT already matched here.
    left = np.asarray(uv[sample], dtype=np.float32)
    right, forward, _ = cv2.calcOpticalFlowPyrLK(first, second, left, None)
    size = first.shape[::-1]
    valid = (forward.ravel() > 0) & np.all((right >= 0) & (right < size), axis=1)
    if valid.sum() < _MIN_TRACKS:
        return {**record, 'status': 'insufficient-support', 'tracks': 0}
    left, right = left[valid], right[valid]
    back, reverse, _ = cv2.calcOpticalFlowPyrLK(second, first, right, None)
    keep = (reverse.ravel() > 0) & (np.linalg.norm(back - left, axis=1) <= _ROUND_TRIP_PX)
    points = model.points[ids[sample[valid][keep]]]
    errors = _transfer(points, model.poses[index], k, right[keep], overlay)
    return _score(record, left[keep], right[keep], size, errors)


def _candidates(thumbnails):
    # A thumbnail is only a proposal. Suppress nearby candidates so the best
    # matching section of one hallway cannot spend the entire budget.
    ranked = sorted((-float(a @ b), i, j)
                    for i, a in thumbnails.items() for j, b in thumbnails.items()
                    if j - i >= _MIN_SEPARATION)
    selected = []
    for neg_similarity, i, j in ranked:
        if -neg_similarity < .5 or len(selected) == _MAX_REVISITS:
            break
        if any(abs(i - a) <= 2 and abs(j - b) <= 2 for a, b in selected):
            continue
        selected.append((i, j))
        yield i, j, -neg_similarity


def _revisits(candidates, model, k, size, overlay=None):
    matcher = PhoneMapper(k)
    matcher.matcher = cv2.BFMatcher(cv2.NORM_L2)
    for i, j, similarity in candidates:
        record = {'frames': [i, j], 'thumbnailCorrelation': similarity}
        pairs = matcher.matches(model.descriptors[i], model.descriptors[j])
        if len(pairs) < _MIN_TRACKS:
            yield {**record, 'tracks': len(pairs), 'status': 'insufficient-support'}
            continue
        a, b = np.asarray(pairs).T
        ids_a, xy_a = model.observations[i]
        ids_b, xy_b = model.observations[j]
        # Do not require matching map IDs. That would hide duplicated landmarks
        # when a return visit is incorrectly placed elsewhere in the map.
        forward = _transfer(model.points[ids_a[a]], model.poses[j], k, xy_b[b], overlay)
        reverse = _transfer(model.points[ids_b[b]], model.poses[i], k, xy_a[a])
        yield _score(record, xy_a[a], xy_b[b], size, np.maximum(forward, reverse))


def _gray(image):
    return cv2.cvtColor(image, cv2.COLOR_RGB2GRAY) if image.ndim == 3 else image


def check_temporal(images, model, intrinsics):
    """Inspect one ordered mapping split with world-to-camera OpenCV poses."""
    k = np.asarray(intrinsics, dtype=float)
    thumbnails, pairs = {}, []
    previous = None
    count = 0
    for i, image in enumerate(images):
        if i >= 128:
            raise ValueError('Expected at most 128 ordered mapping frames.')
        gray = _gray(image)
        if previous is not None:
            if gray.shape != previous.shape:
                raise ValueError('Temporal tracking needs one prepared raster size.')
            pairs.append(_adjacent(previous, gray, i, model, k))
        if i in model.poses:
            thumb = cv2.resize(gray, (24, 16), interpolation=cv2.INTER_AREA).ravel().astype(float)
            thumb -= thumb.mean()
            norm = np.linalg.norm(thumb)
            if norm > 0:
                thumbnails[i] = thumb / norm
        previous = gray
        count += 1
    if count < 2 or count != model.diagnostics['selectedFrames'] or not set(model.poses) <= set(range(count)):
        raise ValueError('Supply exactly the ordered mapping split used to reconstruct these poses.')
    revisits = list(_revisits(_candidates(thumbnails), model, k, previous.shape[::-1]))
    checked = sum(p['status'] in ('consistent', 'conflicting') for p in pairs)
    conflicts = sum(p['status'] == 'conflicting' for p in pairs)
    revisit_conflicts = sum(p['status'] == 'conflicting' for p in revisits)
    status = 'consistent' if checked >= _MIN_COVERAGE * len(pairs) else 'insufficient-support'
    return {
        'status': 'conflicting' if conflicts or revisit_conflicts else status,
        'selectedFrames': count, 'registeredFrames': len(model.poses),
        'adjacentPairs': len(pairs), 'checkedPairs': checked, 'conflictingPairs': conflicts,
        'pairs': pairs, 'revisits': revisits, 'conflictingRevisits': revisit_conflicts,
        'minimumTracks': _MIN_TRACKS, 'minimumAdjacentCoverage': _MIN_COVERAGE,
        'roundTripLimitPx': _ROUND_TRIP_PX, 'conflictThresholdPx': _CONFLICT_PX,
        'minimumRevisitSeparation': _MIN_SEPARATION, 'placeIdentityVerified': False,
        'metricVerified': False,
    }


def _review_pairs(temporal):
    # Show disagreements first, then one gap and a representative return. Do
    # not fill the sheet with unsupported thumbnail proposals on a good walk.
    def severity(row):
        return (row.get('agreeingTracks', 0) / max(1, row['tracks']),
                -(row.get('p90ProjectableErrorPx') or 0.))

    rows = temporal['pairs'] + temporal['revisits']
    conflicts = sorted((r for r in rows if r['status'] == 'conflicting'), key=severity)
    gaps = [r for r in temporal['pairs'] if r['status'] in ('unregistered', 'insufficient-support')]
    good = sorted((r for r in rows if r['status'] == 'consistent'), key=severity)
    returns = [r for r in good if 'thumbnailCorrelation' in r]
    return (conflicts + gaps[:1] + returns[:1] + [r for r in good if r not in returns[:1]] + gaps[1:])[:4]


def _overlay(draw, markers, origin, size, raster):
    # Sample at most one residual per grid cell. Prefer large disagreements
    # inside each cell, without implying the displayed sample is a statistic.
    cells = {}
    for observed, predicted in markers:
        cell = tuple(np.floor(observed * (np.array([5, 4]) / raster)))
        distance = np.linalg.norm(observed - predicted)
        if cell not in cells or distance > cells[cell][0]:
            cells[cell] = distance, observed, predicted

    def location(uv):
        return tuple(np.rint(origin + (uv + .5) * size / raster - .5).astype(int))

    for _, observed, predicted in cells.values():
        position = location(observed)
        if np.all((predicted >= 0) & (predicted < raster)):
            projected = location(predicted)
            draw.line((position, projected), fill='#111827', width=4)
            draw.line((position, projected), fill='#ffbd47', width=2)
            draw.circle(projected, 7, outline='#111827', width=5)
            draw.circle(projected, 6, outline='#ffbd47', width=3)
        draw.circle(position, 4, fill='#36edff', outline='#111827', width=1)


def write_contact_sheet(images, model, intrinsics, temporal, out):
    """Save bounded target-frame overlays from the training split to a fresh JPEG."""
    from PIL import Image, ImageDraw, ImageFont

    if len(images) != temporal['selectedFrames']:
        raise ValueError('Expected the same ordered mapping split as the temporal check.')
    rows = _review_pairs(temporal)
    columns = min(2, len(rows))
    sheet = Image.new('RGB', (columns * 660 + 20, 130 + 480 * ((len(rows) + 1) // 2)), '#0b1221')
    draw = ImageDraw.Draw(sheet)
    heading = ImageFont.load_default(size=24)
    caption = ImageFont.load_default(size=17)
    draw.text((24, 14), 'BrainSNN   /   Training frame checks', font=heading, fill='#eef4ff')
    draw.text((24, 52), 'Cyan dot = observed pixel', font=caption, fill='#36edff')
    draw.text((264, 52), 'Amber ring = projected pixel', font=caption, fill='#ffbd47')
    draw.text((24, 78), 'Target views with sampled forward errors. Off-image projections are hidden.',
              font=caption, fill='#b7c8dc')
    k = np.asarray(intrinsics, dtype=float)
    for slot, row in enumerate(rows):
        i, j = row['frames']
        image = Image.fromarray(images[j]).convert('RGB')
        markers = []
        revisit = 'thumbnailCorrelation' in row
        if revisit:
            candidate = (i, j, row['thumbnailCorrelation'])
            next(_revisits([candidate], model, k, image.size, markers))
        else:
            _adjacent(_gray(images[i]), _gray(images[j]), j, model, k, markers)
        x, y = 20 + 660 * (slot % columns), 110 + 480 * (slot // columns)
        draw.rounded_rectangle((x, y, x + 640, y + 460), radius=14, fill='#172334')
        kind = 'Revisit candidate' if revisit else 'Adjacent'
        draw.text((x + 18, y + 16), f'{kind}   /   {i:02d} to {j:02d}', font=heading, fill='#eef4ff')
        color = {'consistent': '#73dfbd', 'conflicting': '#ff9183'}.get(row['status'], '#ffce78')
        draw.text((x + 620, y + 30), row['status'].replace('-', ' ').upper(), anchor='rm',
                  font=caption, fill=color)
        raster = np.array(image.size)
        size = np.rint(raster * min(608 / image.width, 340 / image.height)).astype(int)
        origin = np.array([x + 320, y + 230]) - size // 2
        sheet.paste(image.resize(tuple(size), Image.Resampling.LANCZOS), tuple(origin))
        _overlay(draw, markers, origin, size, raster)
        detail = f"{row['tracks']} tracks"
        if 'agreeingTracks' in row:
            detail = f"{row['agreeingTracks']} of {row['tracks']} within {_CONFLICT_PX:g} px"
            if revisit:
                detail += ' in both directions'
        draw.text((x + 18, y + 420), detail, font=caption, fill='#bccde1')
    with out.open('xb') as stream:
        sheet.save(stream, format='JPEG', quality=92, subsampling=0)
