"""Bounded revisit matching and a cross-visit reprojection check for walkthroughs."""
from functools import lru_cache
import math

import numpy as np


MIN_TRACKS = 24
MIN_IMAGE_SPAN = 0.20
MAX_ANCHORS = 32
MAX_EXTRA_PAIRS = 96
LOCAL_STEPS = (1, -1, 2, -2, 3, -3)
MIN_PARALLAX_DEGREES = 1.5
LOCAL_MAX_ERROR_PIXELS = 3.0
CONFLICT_PIXELS = 8.0


class MatchGraph:
    """Verified pair geometry indexed by capture order, regardless of database image IDs."""

    def __init__(self, database, names):
        import pycolmap

        self.database = database
        by_name = {image.name: image for image in database.read_all_images()}
        self.images = [by_name[name] for name in names]
        indices = {image.image_id: index for index, image in enumerate(self.images)}
        self.counts = {}
        pair_ids, counts = database.read_two_view_geometry_num_inliers()
        for pair_id, support in zip(pair_ids, counts):
            left, right = pycolmap.pair_id_to_image_pair(pair_id)
            self.counts[tuple(sorted((indices[left], indices[right])))] = support
        self.image_size = lru_cache(maxsize=None)(self.image_size)
        self.keypoints = lru_cache(maxsize=48)(self.keypoints)
        self.matches = lru_cache(maxsize=96)(self.matches)

    def local_windows(self, min_gap):
        """Strong temporal links to an earlier and a later window, with a cap on repeated anchor neighborhoods."""
        anchors = sorted((pair for pair, count in self.counts.items()
                          if pair[1] - pair[0] >= min_gap and count >= MIN_TRACKS),
                         key=lambda pair: (-self.counts[pair], pair))
        selected = []
        for a, b in anchors:
            if any(abs(a - first) <= 2 and abs(b - second) <= 2 for first, second in selected):
                continue
            left, right = self.neighbors(a), self.neighbors(b)
            if not left or not right or not self.matches(a, b):
                continue
            # Prefer corresponding offsets and then strong local overlap. Enumerate all offsets for reverse walks.
            pairs = [(c, d) for c in left for d in right if d - c >= min_gap]
            if not pairs:
                continue
            pairs.sort(key=lambda pair: (abs((pair[0] - a) - (pair[1] - b)),
                                        -min(left[pair[0]], right[pair[1]]), pair))
            yield (a, b), pairs
            selected.append((a, b))
            if len(selected) == MAX_ANCHORS:
                break

    def neighbors(self, anchor):
        return {anchor + step: self.counts[tuple(sorted((anchor, anchor + step)))] for step in LOCAL_STEPS
                if self.counts.get(tuple(sorted((anchor, anchor + step))), 0) >= MIN_TRACKS}

    def image_size(self, index):
        camera = self.database.read_camera(self.images[index].camera_id)
        return np.array([camera.width, camera.height])

    def keypoints(self, index):
        return self.database.read_keypoints(self.images[index].image_id)[:, :2].astype(float)

    def matches(self, first, second):
        import pycolmap

        if self.counts.get(tuple(sorted((first, second))), 0) < MIN_TRACKS:
            return {}
        geometry = self.database.read_two_view_geometry(self.images[first].image_id, self.images[second].image_id)
        if geometry.config not in (pycolmap.TwoViewGeometryConfiguration.CALIBRATED,
                                   pycolmap.TwoViewGeometryConfiguration.UNCALIBRATED,
                                   pycolmap.TwoViewGeometryConfiguration.PLANAR,
                                   pycolmap.TwoViewGeometryConfiguration.PLANAR_OR_PANORAMIC):
            return {}
        return dict(geometry.inlier_matches.tolist())

    def closed_tracks(self, a, c, b, d):
        """Require identical feature indices around both local and both cross-visit verified edges."""
        ab, ac, bd, cd = self.matches(a, b), self.matches(a, c), self.matches(b, d), self.matches(c, d)
        if not all((ab, ac, bd, cd)):
            return None
        tracks = [(i, ac[i], j, bd[j]) for i, j in ab.items() if i in ac and j in bd and cd.get(ac[i]) == bd[j]]
        if len(tracks) < MIN_TRACKS:
            return None
        pixels = [self.keypoints(index)[column] for index, column in zip((a, c, b, d), np.array(tracks).T)]
        for index, matches in zip((a, c, b, d), pixels):
            low, high = np.percentile(matches, [5, 95], axis=0)
            if np.any(high - low < MIN_IMAGE_SPAN * self.image_size(index)):
                return None
        return pixels


def expand_matches(database, names, base_pairs, listing, matching, min_gap):
    """Try missing pairs around already verified distant matches. Only multi-view-consistent additions reach mapping."""
    import pycolmap

    proposals = {}
    planned = set(base_pairs)
    with pycolmap.Database.open(database) as opened:
        graph = MatchGraph(opened, names)
        for (a, b), pairs in graph.local_windows(min_gap):
            # Use a bounded number per anchor so one very well-textured area cannot spend the entire budget.
            missing = [pair for pair in pairs if pair not in planned][:6]
            for c, d in missing:
                if (c, d) in proposals or len(proposals) < MAX_EXTRA_PAIRS:
                    proposals.setdefault((c, d), []).append((a, b))
    if not proposals:
        return {'revisit_pairs_tried': 0, 'revisit_pairs_added': 0}

    listing.write_text(''.join(f'{names[c]} {names[d]}\n' for c, d in proposals))
    pycolmap.match_image_pairs(database, matching_options=matching,
                               pairing_options=pycolmap.ImportedPairingOptions(match_list_path=str(listing)),
                               device=pycolmap.Device.cpu)
    added = 0
    with pycolmap.Database.open(database) as opened:
        graph = MatchGraph(opened, names)
        for (c, d), anchors in proposals.items():
            if any(graph.closed_tracks(a, c, b, d) is not None for a, b in anchors):
                added += 1
                continue
            first, second = graph.images[c].image_id, graph.images[d].image_id
            opened.delete_matches(first, second)
            opened.delete_two_view_geometry(first, second)
    return {'revisit_pairs_tried': len(proposals), 'revisit_pairs_added': added}


def project(view, points):
    camera, matrix, _ = view
    return camera.img_from_cam(points @ matrix[:, :3].T + matrix[:, 3])


def source_points(first, second, a, b):
    """Triangulate only from one visit with a minimum parallax and local reprojection screen."""
    cam_a, matrix_a, center_a = first
    cam_b, matrix_b, center_b = second
    ray_a = cam_a.cam_ray_from_img(a) @ matrix_a[:, :3]
    ray_b = cam_b.cam_ray_from_img(b) @ matrix_b[:, :3]
    dot = (ray_a * ray_b).sum(axis=1)
    valid = np.isfinite(dot) & (np.abs(dot) <= math.cos(math.radians(MIN_PARALLAX_DEGREES)))
    offsets_a = ray_a[valid] @ (center_b - center_a)
    offsets_b = ray_b[valid] @ (center_b - center_a)
    cosine = dot[valid]
    depth_a = (offsets_a - cosine * offsets_b) / (1 - cosine * cosine)
    depth_b = (cosine * offsets_a - offsets_b) / (1 - cosine * cosine)
    points = (center_a + depth_a[:, None] * ray_a[valid] + center_b + depth_b[:, None] * ray_b[valid]) / 2
    error_a = np.linalg.norm(project(first, points) - a[valid], axis=1)
    error_b = np.linalg.norm(project(second, points) - b[valid], axis=1)
    local = (depth_a > 0) & (depth_b > 0) & (error_a <= LOCAL_MAX_ERROR_PIXELS) & (error_b <= LOCAL_MAX_ERROR_PIXELS)
    return points[local], np.flatnonzero(valid)[local]


def project_visit(views, pixels):
    points, kept = source_points(*views[:2], *pixels[:2])
    errors = [np.linalg.norm(project(view, points) - measured[kept], axis=1)
              for view, measured in zip(views[2:], pixels[2:])]
    return np.maximum(*errors)


def check_model(database, model, names, min_gap):
    """Report disagreement only where two temporally separated views independently support the same tracks."""
    graph = MatchGraph(database, names)
    cameras = {}
    for image_id in model.reg_image_ids():
        image = model.image(image_id)
        cameras[image.name] = (model.camera(image.camera_id), image.cam_from_world().matrix(), image.projection_center())
    verified = 0
    checked = []
    for (a, b), pairs in graph.local_windows(min_gap):
        supported = False
        for c, d in pairs:
            pixels = graph.closed_tracks(a, c, b, d)
            if pixels is None:
                continue
            supported = True
            frame_names = [names[i] for i in (a, c, b, d)]
            if all(name in cameras for name in frame_names):
                views = [cameras[name] for name in frame_names]
                forward = project_visit(views, pixels)
                reverse = project_visit(views[2:] + views[:2], pixels[2:] + pixels[:2])
                if min(len(forward), len(reverse)) >= MIN_TRACKS:
                    # Failed projection behind an opposite camera also disagrees. Keep the receipt JSON finite.
                    values = np.concatenate((forward, reverse))
                    finite = values[np.isfinite(values)]
                    checked.append({'frames': frame_names, 'verified_tracks': len(pixels[0]),
                                    'tested_track_transfers': len(values), 'unprojectable': len(values) - len(finite),
                                    'median_reprojection_pixels': (round(float(np.median(finite)), 2) if len(finite) else None),
                                    'conflict': int(np.count_nonzero(finite <= CONFLICT_PIXELS)) * 2 < len(values)})
                    break
        # There may be good matches but too little registered parallax to diagnose the model.
        verified += int(supported)

    conflicts = sum(item['conflict'] for item in checked)
    if checked:
        status = 'conflicting' if conflicts else 'consistent'
    else:
        status = 'insufficient-model-support' if verified else 'no-verified-revisit'
    return {'status': status, 'method': 'four-view tracks with bidirectional cross-visit reprojection',
            'minimum_frame_separation': min_gap, 'conflict_threshold_pixels': CONFLICT_PIXELS,
            'verified_windows': verified, 'checked_windows': len(checked), 'conflicting_windows': conflicts,
            'windows': checked}
