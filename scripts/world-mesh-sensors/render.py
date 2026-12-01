#!/usr/bin/env python3
"""Export synthetic depth, normals and camera-grid returns from one source-bound static GLB."""
import argparse
import base64
import hashlib
import json
import math
import os
from pathlib import Path
import sys
import tempfile

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from robotics.world_worker.mesh_views import load_mesh, load_views, rasterize, scaled_frame

MAX_PIXELS = 524_288
MAX_OUTPUT = 16 * 1024**2


def pack(array, dtype, encoding):
    raw = array.astype(dtype, copy=False).tobytes(order='C')
    return dict(encoding=encoding, sha256=hashlib.sha256(raw).hexdigest(),
                data=base64.b64encode(raw).decode('ascii'))


def lidar_points(frame, depth, stride):
    rows = []
    for v in range(0, frame['height'], stride):
        for u in range(0, frame['width'], stride):
            z = float(depth[v, u])
            if z:
                x = (u-frame['cx']) * z / frame['fx']
                y = (v-frame['cy']) * z / frame['fy']
                rows.append([u, v, x, y, z, math.hypot(x, y, z)])
    return dict(kind='simulated-camera-grid', stridePixels=stride,
                columns=['u', 'v', 'x', 'y', 'z', 'rangeM'], points=rows)


def render(mesh, cameras, *, edge=256, lidar_stride=8, max_views=None):
    triangles, source = load_mesh(mesh)
    views, views_sha = load_views(cameras, source['sha256'])
    if type(edge) is not int or not 1 <= edge <= 1024:
        raise ValueError('--edge must be an integer from 1 to 1024.')
    if type(lidar_stride) is not int or not 1 <= lidar_stride <= 1024:
        raise ValueError('--lidar-stride must be an integer from 1 to 1024.')
    selected = views['frames']
    if max_views is not None:
        if type(max_views) is not int or not 1 <= max_views <= 16:
            raise ValueError('--max-views must be an integer from 1 to 16.')
        if len(selected) > max_views:
            indices = np.linspace(0,len(selected)-1,max_views).round().astype(int)
            selected = [selected[i] for i in indices]
    frames = [scaled_frame(f, edge) for f in selected]
    if len(frames) > 16 or sum(f['width'] * f['height'] for f in frames) > MAX_PIXELS:
        raise ValueError('Sensor export allows 16 frames and 524288 total rendered pixels. Select fewer views or a smaller --edge.')
    if any(math.ceil(f['width'] / lidar_stride) * math.ceil(f['height'] / lidar_stride) > 4096
           for f in frames):
        raise ValueError('Sample grid exceeds 4096 positions per frame. Increase --lidar-stride.')
    result = dict(schema='brainsnn.mesh-sensors.v1', source=source, viewsSha256=views_sha,
                  poseSource=views['poseSource'], scaleBasis=views['scaleBasis'],
                  coordinateFrame=views['coordinateFrame'], cameraAxes=views['cameraAxes'],
                  poseConvention=views['poseConvention'], units='m', synthetic=True,
                  metricAccuracyVerified=False, physicalRobotValidated=False, frames=[])
    if 'syntheticFixture' in views:
        result['syntheticFixture'] = views['syntheticFixture']
    for f in frames:
        depth, normals, ids = rasterize(triangles, f)
        hit = ids >= 0
        camera = {k: f[k] for k in ('id', 'width', 'height', 'fx', 'fy', 'cx', 'cy', 'worldFromCamera')}
        result['frames'].append(dict(**camera, hitCount=int(np.count_nonzero(hit)),
                                     depthM=pack(depth, '<f4', 'float32-le-base64'),
                                     normalCamera=pack(normals, '<f4', 'float32-le-base64'),
                                     hitMask=pack(hit, 'u1', 'uint8-base64'),
                                     lidar=lidar_points(f, depth, lidar_stride)))
    return result


def export(mesh, cameras, out, **options):
    out = Path(out)
    if out.exists() or out.is_symlink():
        raise ValueError('Output already exists. Choose a new manifest path.')
    result = render(mesh, cameras, **options)
    raw = json.dumps(result, separators=(',', ':'), allow_nan=False).encode() + b'\n'
    if len(raw) > MAX_OUTPUT:
        raise ValueError('Sensor sidecar exceeds 16 MiB. Reduce --edge or increase --lidar-stride.')
    # Publish a complete file without replacing a concurrent writer's result.
    with tempfile.NamedTemporaryFile(dir=out.parent, prefix='.mesh-sensors-', delete=False) as tmp:
        partial = Path(tmp.name)
        try:
            tmp.write(raw)
            tmp.flush()
            os.link(partial, out)
        finally:
            partial.unlink(missing_ok=True)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--mesh', type=Path, required=True, help='Self-contained static triangle GLB.')
    parser.add_argument('--cameras', type=Path, required=True, help='Source-bound mesh-camera-views.v1 JSON.')
    parser.add_argument('--out', type=Path, required=True, help='New mesh-sensors.json path.')
    parser.add_argument('--edge', type=int, default=256, help='Maximum output raster edge, default 256. No upscaling.')
    parser.add_argument('--lidar-stride', type=int, default=8, help='Pixel spacing of simulated camera rays, default 8.')
    parser.add_argument('--max-views', type=int, help='Explicit evenly spaced subset of up to 16 original camera records.')
    args = parser.parse_args()
    try:
        result = export(args.mesh, args.cameras, args.out, edge=args.edge, lidar_stride=args.lidar_stride, max_views=args.max_views)
    except (ValueError, OSError) as exc:
        parser.exit(1, f'{exc}\n')
    hits = sum(f['hitCount'] for f in result['frames'])
    print(f"Saved {len(result['frames'])} simulated views with {hits} surface hits to {args.out}")


if __name__ == '__main__':
    main()
