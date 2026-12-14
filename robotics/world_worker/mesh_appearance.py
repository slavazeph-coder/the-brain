"""Project registered photographs onto an existing GLB without changing its surfaces."""

import argparse
import hashlib
from io import BytesIO
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
import trimesh
from trimesh.ray.ray_pyembree import RayMeshIntersector

MAX_FACES = 200_000
MAX_CAMERAS = 32
MAX_IMAGE_BYTES = 32 * 1024**2
MAX_IMAGE_PIXELS = 24_000_000
MAX_TEXTURE_EDGE = 4096
# Interior samples avoid ambiguous hits exactly on shared triangle edges.
VISIBILITY_SAMPLES = np.array([
    [1/3, 1/3, 1/3],
    [.8, .1, .1], [.1, .8, .1], [.1, .1, .8],
    [.48, .48, .04], [.04, .48, .48], [.48, .04, .48],
])


def sha(data):
    return hashlib.sha256(data).hexdigest()


def photograph(views_path, frame):
    from .mesh_views import read_asset
    data = read_asset(views_path, frame['rgb'], MAX_IMAGE_BYTES)
    with Image.open(BytesIO(data)) as image:
        if (image.format not in ('JPEG', 'PNG', 'WEBP') or image.width * image.height > MAX_IMAGE_PIXELS
                or image.size != (frame['width'], frame['height'])):
            raise ValueError('Photograph format or dimensions differ from the camera intrinsics.')
        # The image and the calibration must both refer to decoded raster coordinates.
        if 'A' in image.getbands() or 'transparency' in image.info:
            raise ValueError('Choose opaque photographs for appearance baking.')
        if image.getexif().get(274, 1) != 1:
            raise ValueError('Apply EXIF orientation and update the calibration before baking.')
        result = image.convert('RGB')
        result.info.pop('excludeMask', None)  # Ignore image metadata using our internal key.
    if 'excludeMask' in frame:
        raw = read_asset(views_path, frame['excludeMask'], MAX_IMAGE_BYTES)
        with Image.open(BytesIO(raw)) as mask:
            if (mask.format != 'PNG' or mask.mode != 'L' or mask.size != result.size
                    or mask.getexif().get(274, 1) != 1 or 'transparency' in mask.info
                    or getattr(mask, 'n_frames', 1) != 1 or any(mask.histogram()[1:255])):
                raise ValueError('Use a registered single-channel binary exclusion mask (0/255 PNG).')
            result.info['excludeMask'] = mask.copy()
    return result


def registered_depth(views_path, frame):
    if 'depth' not in frame:
        return None
    from .mesh_views import read_asset
    record = frame['depth']
    if (record.get('units'), record.get('convention')) != ('m', 'camera-z'):
        raise ValueError('An aligned depth raster must store optical-axis metres.')
    size = (record.get('height',frame['height']), record.get('width',frame['width']))
    if size[0] * size[1] > MAX_IMAGE_PIXELS:
        raise ValueError('Registered depth raster exceeds the appearance image budget.')
    source = {key: record[key] for key in ('path', 'sha256')}
    stream = BytesIO(read_asset(views_path, source, 4 * size[0] * size[1] + 4096))
    if np.lib.format.read_magic(stream) != (1, 0):
        raise ValueError('Use a NumPy v1 camera-depth raster.')
    shape, fortran, dtype = np.lib.format.read_array_header_1_0(stream, max_header_size=1024)
    if shape != size or fortran or dtype != np.dtype('<f4'):
        raise ValueError('Aligned depth must be an unchanged little-endian float32 raster.')
    raw = stream.read()
    if len(raw) != 4 * size[0] * size[1]:
        raise ValueError('Aligned depth array bytes do not match its dimensions.')
    return np.frombuffer(raw, dtype='<f4').reshape(size)


def sample_depth(depth, frame, u, v):
    """Map photo pixel centres to the exact lower-resolution depth raster."""
    h,w = depth.shape
    u,v = np.asarray(u),np.asarray(v)
    result = np.full(u.shape,np.nan,dtype=float)
    valid = np.isfinite(u)&np.isfinite(v)&(u>=-.5)&(u<frame['width']-.5)&(v>=-.5)&(v<frame['height']-.5)
    cols = np.clip(np.floor((u[valid]+.5)*w/frame['width']).astype(int),0,w-1)
    rows = np.clip(np.floor((v[valid]+.5)*h/frame['height']).astype(int),0,h-1)
    result[valid] = depth[rows,cols]
    return result


def project(triangles, normals, frame, raycaster, depth=None):
    rotation = np.asarray(frame['worldFromCamera'], dtype=np.float64)[:3, :3]
    origin = np.asarray(frame['worldFromCamera'], dtype=np.float64)[:3, 3]
    vertices = (triangles - origin) @ rotation
    z = vertices[:, :, 2]
    positive = (z >= .05).all(axis=1) & (z.max(axis=1) <= 1.2 * z.min(axis=1))
    if not positive.any():
        return np.empty(0, dtype=int), np.empty((0, 3, 2)), np.empty(0)
    ids = np.flatnonzero(positive)
    vertices, z = vertices[ids], z[ids]
    pixels = vertices[:, :, :2] / z[:, :, None]
    pixels = pixels * [frame['fx'], frame['fy']] + [frame['cx'], frame['cy']]
    centre = triangles[ids].mean(axis=1) - origin
    distance = np.linalg.norm(centre, axis=1)
    facing = np.abs(np.einsum('ij,ij->i', normals[ids], centre)) / np.maximum(distance, .05)
    good = ((pixels >= 0) & (pixels <= [frame['width'] - 1, frame['height'] - 1])).all(axis=(1, 2))
    good &= (facing >= .25) & (distance <= 100)
    ids, pixels, facing, distance = ids[good], pixels[good], facing[good], distance[good]
    visible = np.zeros(len(ids), dtype=bool)
    for start in range(0, len(ids), 4096):
        sl = slice(start, start + 4096)
        selected = ids[sl]
        directions = np.einsum('sv,fvd->fsd', VISIBILITY_SAMPLES, triangles[selected]).reshape(-1, 3) - origin
        hits = raycaster.intersects_first(np.broadcast_to(origin, directions.shape), directions)
        clear = (hits.reshape(len(selected), -1) == selected[:, None]).all(axis=1)
        if depth is not None:
            camera = directions @ rotation
            sample_z = camera[:, 2]
            sample_px = camera[:, :2] / sample_z[:, None] * [frame['fx'], frame['fy']] + [frame['cx'], frame['cy']]
            values = sample_depth(depth,frame,sample_px[:,0],sample_px[:,1])
            agrees = np.isfinite(values) & (values > 0) & (np.abs(values - sample_z) <= np.maximum(.04, .025 * sample_z))
            clear &= agrees.reshape(len(selected), -1).all(axis=1)
        visible[sl] = clear
    return ids[visible], pixels[visible], (facing**2 * min(frame['fx'], frame['fy']) / distance)[visible]


def uncontested_faces(triangles, faces, hit_ids):
    """Reject a rear UV island when covered interior pixels hit a different face."""
    accepted = np.ones(len(faces), dtype=bool)
    for i, (triangle, face) in enumerate(zip(triangles, faces, strict=True)):
        lower = np.maximum(np.ceil(triangle.min(axis=0)).astype(int), 0)
        upper = np.minimum(np.floor(triangle.max(axis=0)).astype(int) + 1, hit_ids.shape[::-1])
        x0, y0 = lower
        x1, y1 = upper
        region = hit_ids[y0:y1, x0:x1]
        contested = (region >= 0) & (region != face)
        if not contested.any():
            continue
        rows, cols = np.where(contested)
        points = np.stack((cols + x0, rows + y0), axis=1) - triangle[0]
        a, b = triangle[1:] - triangle[0]
        determinant = a[0] * b[1] - a[1] * b[0]
        if abs(determinant) < 1e-12:
            continue
        v = (points[:, 0] * b[1] - points[:, 1] * b[0]) / determinant
        w = (a[0] * points[:, 1] - a[1] * points[:, 0]) / determinant
        accepted[i] = not np.any((v > .02) & (w > .02) & (v + w < .98))
    return accepted


def texture(image, pixels, faces, frame, raycaster, edge_limit, depth):
    # Crop to assigned projections. Trace texel centres so foreground geometry cannot
    # share a photographic texel with a rear triangle that projects to the same UV.
    lower = np.maximum(np.floor(pixels.min(axis=(0, 1))).astype(int) - 2, 0)
    upper = np.minimum(np.ceil(pixels.max(axis=(0, 1))).astype(int) + 3, image.size)
    crop = image.crop((*lower, *upper))
    excluded = image.info.get('excludeMask')
    if excluded is not None:
        excluded = excluded.crop((*lower, *upper))
    original_size = np.array(crop.size)
    if max(crop.size) > edge_limit:
        if excluded is None:
            crop.thumbnail((edge_limit, edge_limit), Image.Resampling.LANCZOS)
        else:
            # Sample RGB and mask at exactly the same pixel. Interpolating RGB
            # first would bleed excluded foreground into neighbouring texels.
            crop.thumbnail((edge_limit, edge_limit), Image.Resampling.NEAREST, reducing_gap=None)
            excluded = excluded.resize(crop.size, Image.Resampling.NEAREST)
    scale = np.asarray(crop.size) / original_size
    raster_points = (pixels - lower + .5) * scale - .5
    coverage = Image.new('1', crop.size)
    draw = ImageDraw.Draw(coverage)
    for triangle in raster_points:
        draw.polygon([tuple(point) for point in triangle.tolist()], fill=1)

    mask = np.asarray(coverage)
    hit_ids = np.full(mask.shape, -1, dtype=np.int32)
    depth_valid = np.ones(mask.shape, dtype=bool)
    pose = np.asarray(frame['worldFromCamera'])
    origin, rotation = pose[:3, 3], pose[:3, :3]
    for start in range(0, crop.height, 32):
        rows, cols = np.where(mask[start:start + 32])
        if not len(rows):
            continue
        rows += start
        u, v = (np.stack((cols, rows), axis=1) + .5).T / scale[:, None] - .5 + lower[:, None]
        directions = np.stack(((u - frame['cx']) / frame['fx'], (v - frame['cy']) / frame['fy'],
                               np.ones_like(u)), axis=1) @ rotation.T
        origins = np.broadcast_to(origin, directions.shape)
        if depth is None:
            hit_ids[rows, cols] = raycaster.intersects_first(origins, directions)
            continue
        locations, indices, triangles = raycaster.intersects_location(origins, directions, multiple_hits=False)
        hit_ids[rows[indices], cols[indices]] = triangles
        z = (locations - origin) @ rotation[:, 2]
        measured = sample_depth(depth,frame,u[indices],v[indices])
        depth_valid[rows[indices], cols[indices]] = (np.isfinite(measured) & (measured > 0)
                                                      & (np.abs(measured - z) <= np.maximum(.04, .025 * z)))
    supported = uncontested_faces(raster_points, faces, hit_ids)
    observed = np.isin(hit_ids, faces[supported]) & depth_valid
    if excluded is not None:
        observed &= np.asarray(excluded) == 0
    if observed.any():
        has_texel = np.unique(hit_ids[observed])
        supported &= np.isin(faces, has_texel)
    else:
        supported[:] = False
    result = Image.new('RGB', crop.size, (100, 100, 100))
    result.paste(crop, mask=Image.fromarray(observed.astype(np.uint8) * 255))
    uv = (pixels - lower + .5) / original_size
    uv[:, :, 1] = 1 - uv[:, :, 1]
    return result, uv, supported, int(np.count_nonzero(observed))


def surface_part(triangles, material, uv=None):
    vertices = triangles.reshape(-1, 3)
    visual = trimesh.visual.TextureVisuals(
        uv=(np.zeros((len(vertices), 2)) if uv is None else uv.reshape(-1, 2)), material=material)
    return trimesh.Trimesh(vertices=vertices, faces=np.arange(len(vertices)).reshape(-1, 3),
                           visual=visual, process=False)


def coverage_regions(triangles, areas, owner, candidates, maximum=20):
    """Report uncovered areas of the supplied mesh, not unobserved real-world space."""
    missing = np.flatnonzero(owner < 0)
    if not len(missing):
        return []
    centres = triangles[missing].mean(axis=1)
    cells = np.floor(centres).astype(np.int64)
    _, labels = np.unique(cells, axis=0, return_inverse=True)
    totals = np.bincount(labels, weights=areas[missing])
    rows = []
    for label in np.argsort(-totals, kind='stable')[:maximum]:
        ids = missing[labels == label]
        points = triangles[ids].reshape(-1, 3)
        rows.append({
            'boundsMinM': points.min(axis=0).tolist(), 'boundsMaxM': points.max(axis=0).tolist(),
            'centreM': triangles[ids].mean(axis=(0, 1)).tolist(),
            'untexturedAreaM2': float(areas[ids].sum()), 'triangles': len(ids),
            'noCandidateTriangles': int((~candidates[ids]).sum()),
            'texelRejectedTriangles': int(candidates[ids].sum()),
            'guidance': 'Review this mesh region and capture additional overlapping, well-lit viewpoints.',
        })
    return rows


def bake(mesh, views, views_path, edge_limit=MAX_TEXTURE_EDGE, *, emitted=None):
    frames = [frame for frame in views['frames'] if 'rgb' in frame]
    if not 1 <= len(frames) <= MAX_CAMERAS:
        raise ValueError(f'Choose 1 to {MAX_CAMERAS} posed photographs for the appearance bake.')
    if not 64 <= edge_limit <= MAX_TEXTURE_EDGE or not 1 <= len(mesh.faces) <= MAX_FACES:
        raise ValueError('The bake accepts 1 to 200,000 triangles and a 64 to 4096 pixel texture limit.')
    triangles = np.asarray(mesh.triangles, dtype=float)
    intersector = RayMeshIntersector(mesh)
    areas = np.asarray(mesh.area_faces, dtype=float)
    # At most 32 * 200,000 float32 ranks; do not retain all projected pixels.
    ranks = np.full((len(frames), len(triangles)), -np.inf, dtype=np.float32)
    for index, frame in enumerate(frames):
        photograph(views_path, frame)  # Validate even views which ultimately contribute no texture.
        ids, _, rank = project(triangles, mesh.face_normals, frame, intersector,
                               registered_depth(views_path, frame))
        ranks[index, ids] = rank
    best = ranks.max(axis=0)
    candidates = np.isfinite(best)
    if not candidates.any():
        raise ValueError('No triangle passed the registered photo coverage checks. Check mesh-to-camera alignment.')
    owner = np.full(len(triangles), -1, dtype=int)
    attempts = np.zeros(len(triangles), dtype=np.uint8)
    scene, receipts, evaluated = trimesh.Scene(), [], []
    unused = set(range(len(frames)))
    while unused:
        # Select the view with the most remaining geometrically visible area,
        # weighted by relative projected resolution and viewing angle.
        scores = []
        unassigned = owner < 0
        for i in sorted(unused):
            mask = unassigned & np.isfinite(ranks[i])
            scores.append((float(np.sum(areas[mask] * ranks[i, mask] / best[mask])), -i, i))
        gain, _, index = max(scores)
        if gain <= 0:
            break
        unused.remove(index)
        frame = frames[index]
        depth = registered_depth(views_path, frame)
        indices = np.flatnonzero(unassigned & np.isfinite(ranks[index]))
        # Reproject only selected triangles; eligibility was already established
        # with the same hashed assets and nearest-hit/depth tests.
        pose = np.asarray(frame['worldFromCamera'])
        camera = (triangles[indices] - pose[:3, 3]) @ pose[:3, :3]
        pixels = camera[:, :, :2] / camera[:, :, 2:3]
        pixels = pixels * [frame['fx'], frame['fy']] + [frame['cx'], frame['cy']]
        image, uv, supported, visible_texels = texture(photograph(views_path, frame), pixels,
                                                       indices, frame, intersector, edge_limit, depth)
        attempts[indices] += 1
        accepted = indices[supported]
        evaluated.append({'id': frame['id'], 'attemptedTriangles': len(indices),
                          'acceptedTriangles': len(accepted),
                          'rejectedTriangles': int(len(indices)-len(accepted)),
                          'candidateAreaM2': float(areas[indices].sum())})
        # Failed faces stay unowned and may be recovered by any unused camera.
        if not len(accepted) or not visible_texels:
            continue
        owner[accepted] = index
        material = trimesh.visual.material.PBRMaterial(
            name=f"Photo {frame['id']}", baseColorTexture=image, metallicFactor=0.0,
            roughnessFactor=1.0, doubleSided=True)
        scene.add_geometry(surface_part(triangles[accepted], material, uv[supported]),
                           geom_name=f'photo-{index}')
        if emitted is not None:
            emitted[f'photo-{index}'] = accepted
        receipts.append({'id': frame['id'], 'photoSha256': frame['rgb']['sha256'],
                         **({'excludeMaskSha256': frame['excludeMask']['sha256']} if 'excludeMask' in frame else {}),
                         'triangles': len(accepted), 'textureSize': list(image.size),
                         'depthChecked': 'depth' in frame, 'visibleTexels': visible_texels})
    if not receipts:
        raise ValueError('No photo pixels survived sampling. Increase the texture edge or check registration.')
    if np.any(owner < 0):
        neutral = trimesh.visual.material.PBRMaterial(name='Unobserved surface', baseColorFactor=[.35, .35, .35, 1],
                                                     metallicFactor=0.0, roughnessFactor=1.0, doubleSided=True)
        scene.add_geometry(surface_part(triangles[owner < 0], neutral), geom_name='no-photo-coverage')
        if emitted is not None:
            emitted['no-photo-coverage'] = np.flatnonzero(owner < 0)
    return trimesh.exchange.gltf.export_glb(scene), {
        'triangles': len(triangles), 'texturedTriangles': int((owner >= 0).sum()),
        'untexturedTriangles': int((owner < 0).sum()), 'triangleCoverage': float(np.mean(owner >= 0)),
        'surfaceAreaCoverage': float(areas[owner >= 0].sum() / mesh.area) if mesh.area else 0,
        'candidateAreaCoverage': float(areas[candidates].sum() / mesh.area) if mesh.area else 0,
        'candidateViews': len(frames), 'evaluatedViews': evaluated,
        'recoveredTriangles': int(((attempts > 1) & (owner >= 0)).sum()),
        'noCandidateTriangles': int((~candidates).sum()),
        'texelRejectedTriangles': int((candidates & (owner < 0)).sum()),
        'untexturedRegions': coverage_regions(triangles, areas, owner, candidates),
        'coverageBasis': 'supplied visual mesh surface only; not completeness of the real room',
        'usedViews': receipts,
    }


def write_bundle(mesh_path, views_path, out, edge_limit):
    from tempfile import TemporaryDirectory
    from .mesh_views import load_mesh, load_views
    from .mesh_owners import SourceFaces
    from robotics.scene_compiler.nav2_export import _publish_directory

    if out.exists() or out.is_symlink():
        raise FileExistsError('Choose a fresh output directory.')
    ownership = SourceFaces()
    triangles, source = load_mesh(mesh_path, on_geometry=ownership.collect)
    views, views_sha = load_views(views_path, source['sha256'])
    if not len(triangles) or len(triangles) > MAX_FACES:
        raise ValueError('Choose a mesh with 1 to 200,000 triangles for appearance baking.')
    vertices = triangles.reshape(-1, 3)
    mesh = trimesh.Trimesh(vertices=vertices, faces=np.arange(len(vertices)).reshape(-1, 3), process=False)
    emitted = {}
    glb, coverage = bake(mesh, views, views_path, edge_limit, emitted=emitted)
    if len(glb) > 50 * 1024**2:
        raise ValueError('The textured GLB exceeds 50 MiB. Choose a smaller texture edge or fewer photos.')
    glb_sha = sha(glb)
    owners = ownership.bind(source['sha256'], triangles, glb, emitted)
    # Derived sensor views must bind the exact new GLB bytes. No photos are required
    # to raycast it, so avoid making relative photo paths resolve in a new directory.
    pose_keys = ('schema', 'poseSource', 'scaleBasis', 'coordinateFrame', 'cameraAxes', 'poseConvention', 'translationUnits')
    rebound = {key: views[key] for key in pose_keys}
    if 'syntheticFixture' in views:
        rebound['syntheticFixture'] = views['syntheticFixture']
    rebound['sourceGlbSha256'] = glb_sha
    rebound['frames'] = [{key:value for key,value in frame.items() if key not in ('rgb','depth','excludeMask')} for frame in views['frames']]
    rebound_bytes = (json.dumps(rebound, indent=2, allow_nan=False) + '\n').encode()
    receipt = {'schema': 'brainsnn.mesh-photo-bake.v1', 'inputGlb': source, 'inputViewsSha256': views_sha,
               'ownersSha256': sha(owners), 'texturedGlbSha256': glb_sha, 'meshCameraViewsSha256': sha(rebound_bytes),
               'scaleBasis': views['scaleBasis'], 'metricAccuracyValidated': False,
               'physicalRobotValidated': False, 'method': 'coverage-ranked multi-view selection and alternate-camera recovery with per-texel visibility masks',
               **coverage}
    if 'syntheticFixture' in views:
        receipt['syntheticFixture'] = views['syntheticFixture']
    with TemporaryDirectory(dir=out.parent) as tmp:
        stage = Path(tmp) / 'bundle'
        stage.mkdir()
        (stage / 'textured.glb').write_bytes(glb)
        (stage / 'owners.json').write_bytes(owners)
        (stage / 'mesh-camera-views.json').write_bytes(rebound_bytes)
        (stage / 'appearance.json').write_text(json.dumps(receipt, indent=2, allow_nan=False) + '\n')
        _publish_directory(stage, out)
    return receipt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--mesh', type=Path, required=True)
    parser.add_argument('--views', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--texture-edge', type=int, default=MAX_TEXTURE_EDGE)
    args = parser.parse_args()
    try:
        print(json.dumps(write_bundle(args.mesh, args.views, args.out, args.texture_edge), indent=2))
    except (ValueError, OSError, RuntimeError) as exc:
        parser.exit(2, str(exc) + '\n')


if __name__ == '__main__':
    main()
