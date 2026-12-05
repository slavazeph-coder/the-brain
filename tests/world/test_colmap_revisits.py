"""Exercise verified revisits against real COLMAP database and camera types."""
from pathlib import Path
import sqlite3
import time

import numpy as np
from PIL import Image, ImageDraw
import pytest

from robotics.world_worker import colmap_revisits as revisits


@pytest.fixture
def walk(tmp_path):
    pycolmap = pytest.importorskip('pycolmap')
    camera = pycolmap.Camera.create_from_model_name(1, 'PINHOLE', 500, 640, 480)
    names = [f'image_{index:04}.jpg' for index in range(24)]
    # Database IDs follow extraction order, not filming order.
    ids = [((index * 7) % len(names)) + 1 for index in range(len(names))]
    a, c, b, d = frames = (1, 3, 18, 20)
    centers = {a: (-0.3, 0.0, 0.0), c: (0.1, 0.04, 0.0), b: (-0.2, -0.1, 0.05), d: (0.2, 0.01, 0.05)}
    rng = np.random.default_rng(91)
    points = rng.uniform((-1.45, -1, 3), (1.6, 1.1, 4), (120, 3))
    feature_order = {frame: rng.permutation(len(points)) for frame in frames}
    feature_indices = {frame: np.argsort(order) for frame, order in feature_order.items()}
    pixels = {frame: camera.img_from_cam(points[feature_order[frame]] - center) for frame, center in centers.items()}
    db_path = tmp_path / 'database.db'
    with pycolmap.Database.open(db_path) as db:
        db.write_camera(camera, use_camera_id=True)
        for frame, name in enumerate(names):
            db.write_image(pycolmap.Image(name=name, image_id=ids[frame], camera_id=1), use_image_id=True)
            if frame in centers:
                db.write_keypoints(ids[frame], np.float32(pixels[frame]))

    def model(displacement=0, *, no_parallax=False, missing=None):
        reconstruction = pycolmap.Reconstruction()
        reconstruction.add_camera_with_trivial_rig(camera)
        for frame in frames:
            if frame == missing:
                continue
            center = centers[a if no_parallax and frame == c else frame]
            estimated = np.array(center) + ([displacement, 0, 0] if frame in (b, d) else [0, 0, 0])
            pose = pycolmap.Rigid3d(pycolmap.Rotation3d(), -estimated)
            reconstruction.add_image_with_trivial_frame(pycolmap.Image(name=names[frame], image_id=ids[frame], camera_id=1), pose)
        return reconstruction

    def write_pairs(pairs, *, mismatch=None):
        with pycolmap.Database.open(db_path) as db:
            for i, j in pairs:
                left, right = feature_indices[i], feature_indices[j]
                if (i, j) == mismatch:
                    # A nominally verified pair with incompatible feature identities, as can happen on repeats.
                    geometry = pycolmap.TwoViewGeometry(config=pycolmap.TwoViewGeometryConfiguration.CALIBRATED.value,
                                                        inlier_matches=np.uint32(np.c_[left, np.roll(right, 1)]))
                else:
                    geometry = pycolmap.estimate_calibrated_two_view_geometry(
                        camera, pixels[i], camera, pixels[j], np.uint32(np.c_[left, right]))
                assert len(geometry.inlier_matches) == len(points)
                db.write_two_view_geometry(ids[i], ids[j], geometry)

    return db_path, names, model, write_pairs, ((a, c), (b, d), (a, b), (c, d))


def test_closes_four_view_tracks_and_measures_translation_conflict(walk):
    db_path, names, model, write_pairs, pairs = walk
    write_pairs(pairs)
    with pytest.importorskip('pycolmap').Database.open(db_path) as db:
        good = revisits.check_model(db, model(), names, 8)
        shifted = revisits.check_model(db, model(0.35), names, 8)
    assert good['status'] == 'consistent'
    assert good['checked_windows'] == 1 and good['windows'][0]['tested_track_transfers'] == 240
    assert good['windows'][0]['median_reprojection_pixels'] < 0.01
    assert shifted['status'] == 'conflicting' and shifted['conflicting_windows'] == 1
    assert shifted['windows'][0]['median_reprojection_pixels'] > 40
    # Both visits still look forward and are independently consistent; the relative translation causes the error.
    assert shifted['windows'][0]['unprojectable'] == 0


@pytest.mark.parametrize('mismatch', [False, True])
def test_an_open_walk_or_a_false_cross_link_does_not_report_drift(walk, mismatch):
    db_path, names, model, write_pairs, pairs = walk
    if mismatch:
        write_pairs(pairs, mismatch=pairs[-1])
    else:
        write_pairs(pairs[:2])
    with pytest.importorskip('pycolmap').Database.open(db_path) as db:
        receipt = revisits.check_model(db, model(0.35), names, 8)
    assert receipt['status'] == 'no-verified-revisit' and receipt['windows'] == []


def test_unregistered_or_near_duplicate_visit_does_not_pass_a_revisit_screen(walk):
    db_path, names, model, write_pairs, pairs = walk
    write_pairs(pairs)
    with pytest.importorskip('pycolmap').Database.open(db_path) as db:
        for reconstruction in (model(no_parallax=True), model(missing=20)):
            receipt = revisits.check_model(db, reconstruction, names, 8)
            assert receipt['status'] == 'insufficient-model-support'
            assert receipt['verified_windows'] == 1 and receipt['checked_windows'] == 0


def test_real_sift_adds_only_four_view_supported_pairs_before_mapping(tmp_path):
    pycolmap = pytest.importorskip('pycolmap')
    # A repeatable rendered scene with camera translation, three textured surfaces and genuine image matching.
    images = tmp_path / 'images'
    images.mkdir()
    names = [f'{i}.jpg' for i in range(4)]
    rng = np.random.default_rng(28)
    planes = [(4.2, -10, 10), (3.3, -0.9, -0.35), (2.8, 0.3, 0.75)]
    textures = []
    for _ in planes:
        tile = Image.new('RGB', (800, 800), (150, 150, 150))
        draw = ImageDraw.Draw(tile)
        for _ in range(1300):
            x, y = rng.integers(0, 800, 2)
            dx, dy = rng.integers(4, 26, 2)
            draw.ellipse((x, y, x + dx, y + dy), fill=tuple(rng.integers(25, 230, 3)))
        textures.append(np.asarray(tile))
    ray_x, ray_y = np.meshgrid((np.arange(400) + 0.5 - 200) / 350, (np.arange(300) + 0.5 - 150) / 350)
    for name, (center_x, center_y) in zip(names, [(-0.2, 0), (0.14, 0.07), (-0.21, -0.05), (0.12, 0.03)]):
        rgb = np.empty((300, 400, 3), dtype=np.uint8)
        for (depth, left, right), texture in zip(planes, textures):
            x, y = center_x + depth * ray_x, center_y + depth * ray_y
            visible = (x >= left) & (x <= right)
            rgb[visible] = texture[(220 * y[visible]).astype(int) % 800, (220 * x[visible]).astype(int) % 800]
        Image.fromarray(rgb).save(images / name, quality=95)
    database = tmp_path / 'database.db'
    pycolmap.extract_features(database, images, reader_options={'camera_model': 'SIMPLE_RADIAL'},
                              extraction_options=pycolmap.FeatureExtractionOptions(num_threads=1), device=pycolmap.Device.cpu)
    base_pairs = [(0, 1), (2, 3), (0, 2)]
    listing = tmp_path / 'initial.txt'
    listing.write_text(''.join(f'{names[i]} {names[j]}\n' for i, j in base_pairs))
    matching = pycolmap.FeatureMatchingOptions(num_threads=1)
    pycolmap.match_image_pairs(database, matching_options=matching, device=pycolmap.Device.cpu,
                               pairing_options=pycolmap.ImportedPairingOptions(match_list_path=str(listing)))
    result = revisits.expand_matches(database, names, base_pairs, tmp_path / 'revisits.txt', matching, min_gap=2)
    assert result == {'revisit_pairs_tried': 1, 'revisit_pairs_added': 1}
    with pycolmap.Database.open(database) as opened:
        found = revisits.MatchGraph(opened, names).closed_tracks(0, 1, 2, 3)
        assert len(found[0]) >= revisits.MIN_TRACKS


def test_rejected_pair_is_removed_from_the_mapper_database(walk, monkeypatch, tmp_path):
    pycolmap = pytest.importorskip('pycolmap')
    database, names, _, write_pairs, pairs = walk
    base_pairs = pairs[:-1]
    write_pairs(base_pairs)

    def mismatched_candidate(*args, **kwargs):
        write_pairs(pairs[-1:], mismatch=pairs[-1])
        with pycolmap.Database.open(database) as opened:
            a, b = (opened.read_image_with_name(names[i]).image_id for i in pairs[-1])
            opened.write_matches(a, b, np.arange(12, dtype=np.uint32).reshape(-1, 2))

    monkeypatch.setattr(pycolmap, 'match_image_pairs', mismatched_candidate)
    result = revisits.expand_matches(database, names, base_pairs, tmp_path / 'revisits.txt',
                                     pycolmap.FeatureMatchingOptions(num_threads=1), min_gap=8)
    assert result == {'revisit_pairs_tried': 1, 'revisit_pairs_added': 0}
    with pycolmap.Database.open(database) as opened:
        a, b = (opened.read_image_with_name(names[i]).image_id for i in pairs[-1])
        assert not opened.exists_matches(a, b) and not opened.exists_two_view_geometry(a, b)
        assert len(revisits.MatchGraph(opened, names).counts) == len(base_pairs)


@pytest.mark.parametrize('turn,revisit,issue,accepted', [
    ('folded', 'insufficient-model-support', None, False),
    ('consistent', 'conflicting', None, False),
    ('consistent', 'consistent', None, True),
    ('consistent', 'consistent', 'match-error', False),
    ('consistent', 'consistent', 'promotion-error', False),
])
def test_trial_can_only_replace_original_model_and_database_after_both_checks(tmp_path, monkeypatch, turn, revisit, issue, accepted):
    from robotics.world_worker import sparse_colmap as sc

    class Model:
        def __init__(self, views):
            self.views = views

        def num_reg_images(self):
            return self.views

        def num_points3D(self):
            return 200

    database = tmp_path / 'database.db'
    with sqlite3.connect(database) as db:
        db.execute('CREATE TABLE variant (name TEXT)')
        db.execute("INSERT INTO variant VALUES ('original')")
    sparse = tmp_path / 'sparse'
    sparse.mkdir()
    (sparse / 'selected.txt').write_text('0')
    original, candidate = (None, 0, Model(22), []), (None, 1, Model(74), [])
    deadline = time.monotonic() + 240

    def match(copy, *args):
        assert copy != database
        with sqlite3.connect(copy) as db:
            db.execute("UPDATE variant SET name='revisit'")
        if issue == 'match-error':
            raise RuntimeError('simulated optional matcher failure')
        return {'revisit_pairs_tried': 96, 'revisit_pairs_added': 95}

    def map_candidate(copy, images, output, count, **opts):
        assert opts['deadline'] == deadline
        assert copy != database and count == 74
        (output / 'sparse').mkdir()
        (output / 'sparse' / 'selected.txt').write_text('1')
        return candidate

    monkeypatch.setattr(revisits, 'expand_matches', match)
    monkeypatch.setattr(sc, 'map_frames', map_candidate)
    monkeypatch.setattr(sc, 'mapping_checks', lambda *args: ({'status': turn}, {'status': revisit}))
    if issue == 'promotion-error':
        rename = Path.rename

        def fail_final_move(source, target):
            if source.parent.name == 'revisit-mapping' and source.name == 'database.db' and target == database:
                raise OSError('simulated failure after moving baseline files')
            return rename(source, target)

        monkeypatch.setattr(Path, 'rename', fail_final_move)
    original_checks = ({'status': 'consistent'}, {'status': 'insufficient-model-support'})
    selected, checks, detail = sc.try_revisit_mapping(database, tmp_path / 'images', tmp_path, [None] * 74,
                                                       [], None, 13, deadline, original, original_checks)
    assert selected is (candidate if accepted else original)
    assert checks == (({'status': turn}, {'status': revisit}) if accepted else original_checks)
    assert detail['status'] == ('selected' if accepted else 'retained-original')
    if issue == 'match-error':
        assert detail['error_type'] == 'RuntimeError'
    else:
        assert detail['candidate_registered_images'] == 74 and detail['revisit_pairs_added'] == 95
    with sqlite3.connect(database) as db:
        assert db.execute('SELECT name FROM variant').fetchone() == (('revisit' if accepted else 'original'),)
    assert (sparse / 'selected.txt').read_text() == ('1' if accepted else '0')
    assert not (tmp_path / 'revisit-mapping').exists()


def test_healthy_mapping_and_insufficient_budget_skip_the_trial(tmp_path):
    from robotics.world_worker import sparse_colmap as sc

    class Model:
        def num_reg_images(self):
            return 70

    original = None, 0, Model(), []
    for checks, seconds, reason in [
        (({'status': 'consistent'}, {'status': 'no-verified-revisit'}), 240, 'registered enough'),
        (({'status': 'folded'}, {'status': 'conflicting'}), 30, 'deadline'),
    ]:
        selected, checked, detail = sc.try_revisit_mapping(tmp_path / 'database.db', tmp_path / 'images', tmp_path,
                                                            [None] * 74, [], None, 13, time.monotonic() + seconds,
                                                            original, checks)
        assert selected is original and checked is checks
        assert detail['status'] == 'retained-original' and reason in detail['reason']
    assert not list(tmp_path.iterdir())
