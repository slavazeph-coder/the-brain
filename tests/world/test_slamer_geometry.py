"""Image-only SLAMer checks against a deterministic, analytically projected scene."""
import numpy as np
from PIL import Image
import pytest

cv2 = pytest.importorskip("cv2")
from robotics.world_worker import slamer_geometry


WIDTH, HEIGHT = 640, 480
K = np.array([[600., 0., (WIDTH - 1) / 2], [0., 600., (HEIGHT - 1) / 2], [0., 0., 1.]])


def render_panels(seed):
    """Parallel textured panels at four depths, seen from a bent path that doubles back.

    Camera centres are expressed in authored scene units. The predictor receives only
    RGB and K. Pixel shifts are exact integers for every panel at every viewpoint.
    """
    rng = np.random.default_rng(seed)
    panels = []
    for row, y in enumerate(range(25, HEIGHT, 63)):
        for col, x in enumerate(range(22, WIDTH + 100, 65)):
            depth = (3, 4, 5, 6)[(col + 3 * row) % 4]
            # Use independently textured, coloured panels, identifiable after JPEG encoding.
            monochrome = rng.integers(30, 215, (16, 16), dtype=np.uint8)
            pattern = np.repeat(np.repeat(monochrome, 3, axis=0), 3, axis=1)
            tile = np.stack((pattern + 15, pattern, pattern - 15), axis=-1)
            panels.append((depth, x, y, tile))
    centres = np.array([[0, 0, 0], [.1, 0, 0], [.2, 0, 0], [.3, .1, 0],
                        [.4, .1, 0], [.3, .2, 0], [.2, .2, 0]])
    images, depths = [], []
    for cx, cy, _ in centres:
        image = np.full((HEIGHT, WIDTH, 3), 15, dtype=np.uint8)
        depth_map = np.zeros((HEIGHT, WIDTH), dtype=float)
        for depth, x, y, tile in sorted(panels, key=lambda panel: -panel[0]):
            left = x - round(cx * K[0, 0] / depth)
            top = y - round(cy * K[1, 1] / depth)
            x0, x1 = max(0, left), min(WIDTH, left + tile.shape[1])
            y0, y1 = max(0, top), min(HEIGHT, top + tile.shape[0])
            if x0 < x1 and y0 < y1:
                image[y0:y1, x0:x1] = tile[y0 - top:y1 - top, x0 - left:x1 - left]
                depth_map[y0:y1, x0:x1] = depth
        images.append(image)
        depths.append(depth_map)
    return images, depths, centres


@pytest.fixture(scope="module")
def rendered_walk():
    return render_panels(1988)


def test_sparse_rgb_recovers_bent_trajectory_and_multidepth_scene(rendered_walk):
    images, depths, centres = rendered_walk
    result = slamer_geometry.reconstruct(images, K)
    assert sorted(result.poses) == list(range(len(images)))
    poses = np.array([result.poses[index] for index in range(len(images))])
    rotations, translations = poses[:, :3, :3], poses[:, :3, 3]
    native_centres = -np.einsum("nij,ni->nj", rotations, translations)
    native_in_first = (native_centres - native_centres[0]) @ rotations[0].T
    # The first observed baseline alone establishes the comparison scale. All other
    # positions and all rendered depths are held out from both fitting and inference.
    scale = np.linalg.norm(centres[1] - centres[0]) / np.linalg.norm(native_in_first[1])
    residual = np.linalg.norm(scale * native_in_first - centres, axis=1)
    assert residual.max() < .04
    np.testing.assert_allclose(rotations @ rotations[0].T, np.broadcast_to(np.eye(3), rotations.shape), atol=.04)

    points = result.points @ rotations[0].T + translations[0]
    pixel_h = points @ K.T
    uv = np.rint(pixel_h[:, :2] / pixel_h[:, 2:]).astype(int)
    visible = ((points[:, 2] > 0) & (uv[:, 0] >= 0) & (uv[:, 0] < WIDTH)
               & (uv[:, 1] >= 0) & (uv[:, 1] < HEIGHT))
    u, v = uv[visible].T
    reference = depths[0][v, u]
    # Occlusions and panel boundaries can disagree for an individual point.
    on_panel = reference > 0
    assert on_panel.sum() > 100
    assert len(np.unique(reference[on_panel])) == 4
    errors = abs(points[visible, 2][on_panel] * scale / reference[on_panel] - 1)
    assert np.median(errors) < .08
    assert result.colors.shape == result.points.shape
    assert np.median(result.colors[:, 0].astype(float) - result.colors[:, 2]) > 10


@pytest.mark.parametrize("repeated_texture", [False, True], ids=["blank", "stationary-textured"])
def test_unobservable_sequence_returns_no_3d(rendered_walk, repeated_texture):
    image = rendered_walk[0][0] if repeated_texture else np.zeros((HEIGHT, WIDTH), np.uint8)
    result = slamer_geometry.reconstruct([image] * 4, K)
    assert not result.poses
    assert result.points.shape == result.colors.shape == (0, 3)


def test_pure_camera_rotation_never_initializes_a_translation(rendered_walk):
    reference = rendered_walk[0][0]
    views = []
    for degrees in (0, 3, 6, 9):
        angle = np.deg2rad(degrees)
        rotation = np.array([[np.cos(angle), 0., np.sin(angle)], [0., 1., 0.],
                             [-np.sin(angle), 0., np.cos(angle)]])
        views.append(cv2.warpPerspective(reference, K @ rotation @ np.linalg.inv(K), (WIDTH, HEIGHT)))
    output = slamer_geometry.reconstruct(views, K)
    assert not output.poses
    assert len(output.points) == 0


def test_missing_view_never_receives_an_interpolated_pose(rendered_walk):
    images = list(rendered_walk[0])
    images[3] = np.zeros_like(images[3])
    output = slamer_geometry.reconstruct(images, K, max_points=120)
    assert 3 not in output.poses
    assert {0, 1, 5, 6}.issubset(output.poses)
    assert 0 < len(output.points) <= 120


def test_disconnected_walks_keep_larger_map_in_one_coordinate_frame(rendered_walk):
    short = render_panels(2026)[0][:3]
    images = short + list(rendered_walk[0])
    result = slamer_geometry.reconstruct(images, K)
    assert set(result.poses) == set(range(3, len(images)))
    assert len(result.diagnostics["frames"]) == len(images)
    attempted_maps = [set(a["registered"]) for a in result.diagnostics["seedAttempts"]]
    assert set(range(3)) in attempted_maps
    assert set(result.poses) in attempted_maps
    for frame in result.poses:
        ids, pixels = result.observations[frame]
        assert len(ids) >= 8
        assert pixels.shape == (len(ids), 2)
        assert len(result.descriptors[frame]) == len(ids)
        assert min(ids) >= 0 and max(ids) < len(result.points)


def test_joint_refinement_fixes_world_pose_and_camera_center_baseline():
    pytest.importorskip("scipy")
    from robotics.world_worker.slamer_refine import refine

    rng = np.random.default_rng(129)
    landmarks = rng.uniform([-1., -1., 4.], [1., 1., 6.], (60, 3))
    poses, obs = {}, {}
    for i in range(4):
        rot = cv2.Rodrigues(np.array([.1, .05 * i - .12, .06]))[0]
        pos = np.array([.3 + i * .23, .2, -.1])
        poses[i] = np.eye(4)
        poses[i][:3, :3], poses[i][:3, 3] = rot, -rot @ pos
        camera_xyz = landmarks @ rot.T + poses[i][:3, 3]
        uvh = camera_xyz @ K.T
        obs[i] = np.arange(len(landmarks)), uvh[:, :2] / uvh[:, 2:]
    initial_xyz = landmarks + rng.normal(0., .02, landmarks.shape)
    poses[2][:3, 3] += [.02, -.02, 0.]
    first, second = 1, 3

    def baseline(p):
        return np.linalg.norm(np.linalg.inv(p[first])[:3, 3] - np.linalg.inv(p[second])[:3, 3])

    initial_length = baseline(poses)
    solved, _, stats = refine(poses, initial_xyz, obs, K, (first, second))
    assert stats["status"] == "applied"
    assert stats["candidateMedianPx"] < stats["medianBeforePx"]
    np.testing.assert_array_equal(solved[first], poses[first])
    assert baseline(solved) == pytest.approx(initial_length, abs=1e-10)
    poses[second] = poses[first].copy()
    fallback, _, stats = refine(poses, initial_xyz, obs, K, (first, second))
    assert stats["status"] == "skipped"
    assert fallback is poses


def test_comparison_cli_writes_bound_geometry_and_preserves_prior_run(tmp_path, rendered_walk):
    from robotics.world_worker import reconstruction_comparison as comparison

    photos = tmp_path / "photos"
    photos.mkdir()
    for i, image in enumerate(rendered_walk[0]):
        Image.fromarray(image).save(photos / f"view{i:02d}.png")
    case = tmp_path / "case"
    capture = comparison.prepare(out=case, frames=len(rendered_walk[0]), photos=photos)
    run = tmp_path / "run"
    argv = ["run", "--case", str(case), "--out", str(run), "--engines", "slamer-v2",
            "--slamer-intrinsics", "600", "600", "319.5", "239.5"]
    assert comparison.main(argv) == 0
    arm = run / "slamer-v2"
    cameras = comparison.read_json(arm / "cameras.json")
    assert cameras["captureSha256"] == capture["captureSha256"]
    assert cameras["metricVerified"] is False
    assert len(cameras["frames"]) == len(capture["frames"])
    for camera, frame in zip(cameras["frames"], capture["frames"]):
        assert camera["image"] == frame["image"]
        assert camera["imageSha256"] == frame["sha256"]
        np.testing.assert_array_equal(camera["preparedToCameraPixelCenter"], np.eye(3))
        np.testing.assert_allclose(camera["camera"]["params"], [600., 600., 319.5, 239.5])
    before = {name: (arm / name).read_bytes() for name in ("points.ply", "tracking.json", "cameras.json")}
    assert before["points.ply"].startswith(b"ply\n")
    assert comparison.main(argv) != 0
    for name, data in before.items():
        assert (arm / name).read_bytes() == data


def test_cli_keeps_failed_frames_and_produces_no_geometry_for_unusable_capture(tmp_path, rendered_walk):
    from robotics.world_worker import reconstruction_comparison as comparison

    photos = tmp_path / "photos"
    photos.mkdir()
    for i in range(3):
        Image.fromarray(rendered_walk[0][0]).save(photos / f"stationary-{i}.png")
    case, run = tmp_path / "case", tmp_path / "run"
    capture = comparison.prepare(out=case, frames=3, photos=photos)
    assert comparison.main(["run", "--case", str(case), "--out", str(run), "--engines", "slamer-v2"]) == 2
    assert comparison.read_json(run / "run.json")["runs"][0]["status"] == "failed"
    arm = run / "slamer-v2"
    tracking = comparison.read_json(arm / "tracking.json")
    assert tracking["inputs"] == [{"image": row["image"], "imageSha256": row["sha256"], "registered": False}
                                  for row in capture["frames"]]
    assert not (arm / "cameras.json").exists()
    assert not (arm / "points.ply").exists()
