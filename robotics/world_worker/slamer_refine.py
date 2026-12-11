"""Local bundle adjustment on pixel observations, with the seed baseline held fixed."""
import numpy as np


def _project(rotations, translations, points, camera, landmark, intrinsics):
    camera_points = np.einsum('nij,nj->ni', rotations[camera], points[landmark]) + translations[camera]
    depth = camera_points[:, 2]
    pixels = (camera_points @ intrinsics.T)[:, :2] / np.maximum(depth[:, None], 1e-8)
    return pixels, depth


def _polish_points(rotations, translations, points, camera, landmark, pixels, intrinsics):
    """Refit every landmark to the updated cameras with independent damped 3x3 solves."""
    identity = np.eye(3)
    supported = np.bincount(landmark, minlength=len(points)) >= 2
    for _ in range(4):
        projected, depth = _project(rotations, translations, points, camera, landmark, intrinsics)
        if (depth <= 1e-8).any():
            break
        residual = pixels - projected
        error = np.linalg.norm(residual, axis=1)
        weights = 1 / np.maximum(1, error / 2)
        jac = (intrinsics[:2] - projected[:, :, None] * intrinsics[2]) / depth[:, None, None]
        jac = jac @ rotations[camera]
        normal = np.zeros((len(points), 3, 3))
        gradient = np.zeros((len(points), 3))
        np.add.at(normal, landmark, (jac.transpose(0, 2, 1) @ jac) * weights[:, None, None])
        np.add.at(gradient, landmark, np.einsum('nij,ni->nj', jac, residual) * weights[:, None])
        damping = 1e-6 * np.maximum(1, np.trace(normal, axis1=1, axis2=2))
        step = np.linalg.solve(normal + damping[:, None, None] * identity, gradient[:, :, None])[:, :, 0]
        proposal = points + step
        new_pixels, new_depth = _project(rotations, translations, proposal, camera, landmark, intrinsics)
        new_error = np.linalg.norm(new_pixels - pixels, axis=1)
        # The radial Huber objective matches the weights in the local normal equations.
        def cost(distances):
            loss = np.where(distances <= 2, distances ** 2 / 2, 2 * distances - 2)
            return np.bincount(landmark, weights=loss, minlength=len(points))

        accepted = supported & (cost(new_error) < cost(error))
        accepted[landmark[new_depth <= 1e-8]] = False
        points[accepted] = proposal[accepted]
        if not accepted.any():
            break
    return points


def refine(poses, points, observations, intrinsics, seed_frames):
    """Return camera-from-world poses, sparse points and in-sample diagnostics.

    Observations map frame indices to (unique point indices, feature xy pixels).
    On sparse inputs, a missing optional SciPy, or failed validation, return the
    original poses and points. The first seed pose and the distance between
    seed camera centres fix the gauge. The second seed can correct its rotation
    and the direction of the baseline.
    """
    frames = sorted(poses)
    first, second = seed_frames
    info = {'status': 'skipped', 'fixedPoseFrame': int(first), 'fixedBaselineFrames': list(seed_frames)}

    def original(reason):
        info['reason'] = reason
        return poses, points, info

    if len(frames) < 3 or len(points) < 8:
        return original('insufficient cameras or landmarks')
    count = sum(len(observations[frame][0]) for frame in frames)
    if len(frames) > 60 or count > 120000 or len(points) > 50000:
        return original('observation budget exceeded')
    try:
        from scipy.optimize import least_squares
        from scipy.sparse import coo_matrix
        from scipy.spatial.transform import Rotation
    except ImportError:
        return original('SciPy unavailable')

    rotations = np.stack([poses[f][:3, :3] for f in frames])
    translations = np.stack([poses[f][:3, 3] for f in frames])
    ids = np.concatenate([observations[f][0] for f in frames]).astype(np.intp)
    pixels = np.concatenate([observations[f][1] for f in frames]).reshape(-1, 2)
    camera = np.repeat(np.arange(len(frames)), [len(observations[f][0]) for f in frames])
    if not len(ids) or min(ids) < 0 or max(ids) >= len(points) or not np.isfinite(pixels).all():
        return original('invalid pixel observations')
    projected, depth = _project(rotations, translations, points, camera, ids, intrinsics)
    if (depth <= 1e-8).any() or not np.isfinite(projected).all():
        return original('invalid initial projections')
    before = np.linalg.norm(projected - pixels, axis=1)
    multi_view = np.bincount(ids, minlength=len(points)) >= 2
    # Sample tracks across all cameras so later parts of the walk enter the joint solve.
    # All remaining landmarks get refit against their own observations afterwards.
    if len(points) <= 512 and len(ids) <= 6000:
        chosen = np.flatnonzero(multi_view)
    else:
        samples = []
        for frame in frames:
            visible = np.sort(np.asarray(observations[frame][0], dtype=np.intp))
            visible = visible[multi_view[visible]]
            take = min(len(visible), max(16, 512 // len(frames)))
            samples.append(visible[np.linspace(0, len(visible) - 1, take, dtype=int)])
        chosen = np.unique(np.concatenate(samples))
    lookup = np.full(len(points), -1, dtype=int)
    lookup[chosen] = np.arange(len(chosen))
    use = lookup[ids] >= 0
    joint_cam, joint_ids, joint_xy = camera[use], lookup[ids[use]], pixels[use]
    if len(chosen) < 8 or len(joint_ids) > 14000 or np.any(np.bincount(joint_cam, minlength=len(frames)) < 6):
        return original('insufficient track coverage within joint solve budget')
    free = np.array([i for i, frame in enumerate(frames) if frame not in seed_frames], dtype=int)
    first_idx, second_idx = frames.index(first), frames.index(second)
    first_center = -rotations[first_idx].T @ translations[first_idx]
    seed_center = -rotations[second_idx].T @ translations[second_idx]
    baseline = np.linalg.norm(seed_center - first_center)
    if baseline < 1e-8:
        return original('degenerate seed baseline')
    axis = (seed_center - first_center) / baseline
    tangent = np.cross(axis, np.eye(3)[np.argmin(np.abs(axis))])
    tangent /= np.linalg.norm(tangent)
    tangent_basis = np.stack([tangent, np.cross(axis, tangent)])
    offset = 5 + 6 * len(free)

    def unpack(params):
        r, t = rotations.copy(), translations.copy()
        direction = axis + params[3:5] @ tangent_basis
        center = first_center + baseline * direction / np.linalg.norm(direction)
        r[second_idx] = Rotation.from_rotvec(params[:3]).as_matrix() @ r[second_idx]
        t[second_idx] = -r[second_idx] @ center
        delta = params[5:offset].reshape(-1, 6)
        r[free] = Rotation.from_rotvec(delta[:, :3]).as_matrix() @ r[free]
        t[free] += delta[:, 3:]
        return r, t, params[offset:].reshape(-1, 3)

    def residual(params):
        r, t, xyz = unpack(params)
        pred, _ = _project(r, t, xyz, joint_cam, joint_ids, intrinsics)
        return (pred - joint_xy).ravel()

    # Each observation touches at most one six-parameter camera and one 3D landmark.
    rows = np.arange(len(joint_ids) * 2)
    columns = np.full((len(frames), 6), -1, dtype=int)
    columns[second_idx, :5] = np.arange(5)
    columns[free] = np.arange(5, offset).reshape(-1, 6)
    camera_columns = np.repeat(columns[joint_cam], 2, axis=0)
    variable = camera_columns >= 0
    rr = np.concatenate([np.repeat(rows, 3), np.broadcast_to(rows[:, None], camera_columns.shape)[variable]])
    cc = np.concatenate([(offset + np.repeat(joint_ids, 2)[:, None] * 3 + np.arange(3)).ravel(),
                         camera_columns[variable]])
    initial = np.concatenate([np.zeros(offset), points[chosen].ravel()])
    jacobian = coo_matrix((np.ones(len(rr)), (rr, cc)), shape=(len(rows), len(initial))).tocsr()
    info.update(jointLandmarks=len(chosen), observations=len(ids),
                medianBeforePx=float(np.median(before)), p95BeforePx=float(np.percentile(before, 95)))
    if info['p95BeforePx'] < .01:
        return original('initial residual below 0.01 pixels')
    try:
        solve = least_squares(residual, initial, jac_sparsity=jacobian, loss='soft_l1', f_scale=2,
                              x_scale='jac', max_nfev=24, tr_options={'maxiter': 48})
        r, t, refined = unpack(solve.x)
        updated = points.copy()
        updated[chosen] = refined
        updated = _polish_points(r, t, updated, camera, ids, pixels, intrinsics)
    except (ValueError, FloatingPointError, np.linalg.LinAlgError):
        return original('numerical failure')
    projected, depth = _project(r, t, updated, camera, ids, intrinsics)
    after = np.linalg.norm(projected - pixels, axis=1)
    if not np.isfinite(after).all() or (depth <= 1e-8).any():
        return original('invalid optimized projections')
    info.update(candidateMedianPx=float(np.median(after)), candidateP95Px=float(np.percentile(after, 95)))
    if (info['candidateMedianPx'] > info['medianBeforePx'] + .01
            or info['candidateP95Px'] > info['p95BeforePx'] + .05
            or np.mean(np.hypot(after, 2)) >= np.mean(np.hypot(before, 2))):
        return original('candidate failed all-observation reprojection screen')
    result = {frame: poses[frame].copy() for frame in frames}
    for i in [second_idx, *free]:
        result[frames[i]][:3, :3], result[frames[i]][:3, 3] = r[i], t[i]
    info['status'] = 'applied'
    return result, updated, info
