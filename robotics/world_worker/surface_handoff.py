"""Offline, source-bound textured surface patches from a registered depth sequence.

A preview of observed surfaces, not fused, surveyed, or safe collision geometry.
The operator must provide the existing depth sequence and its bound pose sidecar.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import io
import json
from pathlib import Path
import tempfile

import numpy as np
from PIL import Image

from .depth_reprojection import _read, _source_pair, _frames

SCHEMA = 'brainsnn.surface-handoff.v1'


def world_points(frame):
    _, depth, (fx, fy, cx, cy), pose = frame
    v, u = np.indices(depth.shape)
    local = np.stack(((u-cx)*depth/fx, (v-cy)*depth/fy, depth), axis=-1)
    return local @ pose[:3, :3].T + pose[:3, 3]


def support_mask(frame, frames, abs_m=.05, rel=.02):
    """Require a second displaced camera to agree with the source sample.

    A nearer observation in another frame may occlude this point. A farther
    observation contradicts it. Neither absent depth nor duplicate poses count.
    """
    _, depth, _, pose = frame
    points = world_points(frame).reshape(-1, 3)
    valid = np.flatnonzero(np.isfinite(depth.ravel()))
    agree = np.zeros(depth.size, dtype=bool)
    contradict = agree.copy()
    for other in frames:
        if other[0] == frame[0] or np.linalg.norm(other[3][:3, 3]-pose[:3, 3]) < .01:
            continue
        _, target, (fx, fy, cx, cy), target_pose = other
        local = (points[valid]-target_pose[:3, 3]) @ target_pose[:3, :3]
        in_front = local[:, 2] > 1e-8
        ids = valid[in_front]
        x, y, z = local[in_front].T
        u, v = fx*x/z+cx, fy*y/z+cy
        h, w = target.shape
        inside = (u >= -.5) & (u < w-.5) & (v >= -.5) & (v < h-.5)
        ids, z = ids[inside], z[inside]
        observed = target[np.floor(v[inside]+.5).astype(int), np.floor(u[inside]+.5).astype(int)]
        delta = z-observed
        tol = np.maximum(abs_m, rel*observed)
        agree[ids] |= np.isfinite(observed) & (np.abs(delta) <= tol)
        contradict[ids] |= np.isfinite(observed) & (delta < -tol)
    return (agree & ~contradict).reshape(depth.shape)


def surface_patch(frame, frames):
    """Use only supported raster neighbours; never bridge depth discontinuities."""
    depth = frame[1]
    h, w = depth.shape
    xyz = world_points(frame)
    support = support_mask(frame, frames)
    grid = np.arange(h*w).reshape(h, w)
    tl, tr, bl, br = (g.ravel() for g in (grid[:-1, :-1], grid[:-1, 1:], grid[1:, :-1], grid[1:, 1:]))
    faces = np.concatenate((np.stack((tl, bl, tr), axis=1), np.stack((tr, bl, br), axis=1)))
    faces = faces[np.all(support.ravel()[faces], axis=1)]
    z = depth.ravel()[faces]
    faces = faces[np.ptp(z, axis=1) <= np.maximum(.05, .02*np.min(z, axis=1))]
    flat = xyz.reshape(-1, 3)
    triangles = flat[faces]
    cross = np.cross(triangles[:, 1]-triangles[:, 0], triangles[:, 2]-triangles[:, 0])
    keep = np.linalg.norm(cross, axis=1) > 1e-12
    faces, cross = faces[keep], cross[keep]
    normals = np.zeros_like(flat)
    for j in range(3):
        np.add.at(normals, faces[:, j], cross)
    lengths = np.linalg.norm(normals, axis=1)
    normal_valid = lengths > 1e-12
    normals[normal_valid] /= lengths[normal_valid, None]
    normals[~normal_valid] = np.nan
    # Rare cancelled normals cannot be exported as valid OBJ normals.
    faces = faces[np.all(normal_valid[faces], axis=1)]
    return xyz, support, faces, normals.reshape(h, w, 3)


def _texture(frame, path):
    data = frame.get('imageDataUrl')
    if data is None:
        return False
    prefix = 'data:image/jpeg;base64,'
    if not isinstance(data, str) or not data.startswith(prefix) or len(data) > 180_000:
        raise ValueError('Expected a bounded aligned review JPEG.')
    try:
        raw = base64.b64decode(data[len(prefix):], validate=True)
        with Image.open(io.BytesIO(raw)) as image:
            if image.format != 'JPEG' or image.size != (frame['width'], frame['height']):
                raise ValueError('Review JPEG dimensions do not match depth.')
            image.load()
            # Strip any embedded metadata rather than copying the supplied bytes.
            image.convert('RGB').save(path, format='JPEG', quality=95, subsampling=0)
    except (OSError, SyntaxError, Image.DecompressionBombError) as error:
        raise ValueError('Invalid aligned review JPEG.') from error
    return True


def build(sequence_path, poses_path, output):
    sequence, depth_sha = _read(Path(sequence_path), 16*1024**2)
    poses, poses_sha = _read(Path(poses_path), 256*1024)
    source = _source_pair(sequence, poses, depth_sha)
    frames = _frames(sequence, poses)
    output = Path(output).absolute()
    if output.exists() or output.is_symlink():
        raise FileExistsError('Choose a fresh output directory.')
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as temp:
        stage = Path(temp)/'bundle'
        stage.mkdir()
        records, offset = [], 0
        with (stage/'surface.obj').open('w', encoding='ascii') as obj, (stage/'surface.mtl').open('w', encoding='ascii') as mtl:
            obj.write('mtllib surface.mtl\n')
            for frame, record in zip(frames, sequence['frames']):
                index, depth, _, _ = frame
                h, w = depth.shape
                xyz, supported, faces, normals = surface_patch(frame, frames)
                name = f'frame-{index}'
                raster = name+'.npz'
                # All arrays use the exact same pixel grid. Missing depth is NaN;
                # unsupported points remain inspectable, but excluded from faces.
                local = (xyz-frame[3][:3, 3])
                ray_range = np.linalg.norm(local, axis=-1)
                np.savez_compressed(stage/raster, depth_z_m=depth.astype('float32'),
                                    xyz_world_m=xyz.astype('float32'), normals_world=normals.astype('float32'),
                                    supported=supported, ray_range_m=ray_range.astype('float32'))
                texture = name+'.jpg'
                textured = _texture(record, stage/texture)
                ids = np.unique(faces)
                remap = np.full(h*w, -1, dtype=int)
                remap[ids] = np.arange(len(ids))+offset+1
                if len(ids):
                    obj.write(f'o {name}\nusemtl {name}\n')
                    mtl.write(f'newmtl {name}\nKd 0.8 0.8 0.8\n')
                    if textured:
                        mtl.write(f'map_Kd {texture}\n')
                    for i in ids:
                        x, y, z = xyz.reshape(-1, 3)[i]
                        obj.write(f'v {x:.9g} {y:.9g} {z:.9g}\n')
                        obj.write(f'vt {(i%w+.5)/w:.9g} {1-(i//w+.5)/h:.9g}\n')
                        x, y, z = normals.reshape(-1, 3)[i]
                        obj.write(f'vn {x:.9g} {y:.9g} {z:.9g}\n')
                    for a, b, c in remap[faces]:
                        obj.write(f'f {a}/{a}/{a} {b}/{b}/{b} {c}/{c}/{c}\n')
                    offset += len(ids)
                records.append({'index': index, 'timeSeconds': record['timeSeconds'], 'width': w, 'height': h,
                                'raster': raster, 'texture': texture if textured else None,
                                'supportedPixels': int(supported.sum()), 'triangles': len(faces),
                                'intrinsics': dict(zip(('fx','fy','cx','cy'), frame[2])),
                                'worldFromCamera': frame[3].tolist()})
        if not offset:
            # Do not present an empty mesh as a successful reconstruction.
            (stage/'surface.obj').unlink()
            (stage/'surface.mtl').unlink()
        artifacts = [{'name': p.name, 'bytes': p.stat().st_size, 'sha256': hashlib.sha256(p.read_bytes()).hexdigest()}
                     for p in sorted(stage.iterdir())]
        report = {'schema': SCHEMA, 'sourceSha256': source['sha256'], 'depthArtifactSha256': depth_sha,
                  'posesArtifactSha256': poses_sha, 'scaleBasis': sequence['scale']['basis'],
                  'poseSource': poses['poseSource'], 'intrinsicsSource': poses.get('intrinsicsSource', 'depth-artifact-pinhole'),
                  'units': 'm', 'worldFrame': 'as-supplied-by-pose-sidecar', 'depthConvention': 'camera-z',
                  'status': 'surface-preview' if offset else 'insufficient-supported-surface',
                  'textureQuality': 'original-review-raster-not-4k', 'metricVerified': False,
                  'collisionValidated': False, 'lidarMeasured': False, 'globallyFused': False,
                  'supportRule': 'second camera at least 0.01 m away, 0.05 m or 2% depth tolerance, no free-space contradiction',
                  'frames': records, 'artifacts': artifacts}
        (stage/'manifest.json').write_text(json.dumps(report, allow_nan=False, indent=2)+'\n', encoding='utf-8')
        stage.rename(output)
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('sequence', type=Path)
    parser.add_argument('poses', type=Path)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        report = build(args.sequence, args.poses, args.out)
    except (ValueError, OSError) as error:
        parser.exit(2, f'{parser.prog}: {error}\n')
    print(json.dumps({'status': report['status'], 'out': str(args.out)}))
    return 0 if report['status'] == 'surface-preview' else 3


if __name__ == '__main__':
    raise SystemExit(main())
