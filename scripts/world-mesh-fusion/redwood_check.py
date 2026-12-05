"""Build and evaluate the five-frame Open3D Redwood sample from a pinned local archive."""
import argparse
import base64
import hashlib
from io import BytesIO
import json
from pathlib import Path
import subprocess
import tempfile
from zipfile import ZipFile

import numpy as np
from PIL import Image

from fuse_rgbd import _json, _publish_directory, fuse

ARCHIVE_SHA = '4f161ba04d81cbe628fc69dac20552749f1b255b0090fe51c766e5d02355937b'
SOURCE = 'https://github.com/isl-org/open3d_downloads/releases/download/20220301-data/SampleRedwoodRGBDImages.zip'


def prepare(archive, root):
    matrices = archive.read('trajectory.log').decode().splitlines()
    intrinsics = json.loads(archive.read('camera_primesense.json'))['intrinsic_matrix']
    fx, fy, cx, cy = (intrinsics[i]/4 for i in (0, 4, 6, 7))
    frames, track = [], []
    for index in range(5):
        raw = archive.read(f'color/{index:05d}.jpg')
        (root/f'{index:05d}.jpg').write_bytes(raw)
        with Image.open(BytesIO(raw)) as image:
            rgb = np.array(image.convert('RGB'))[::4, ::4]
        with Image.open(BytesIO(archive.read(f'depth/{index:05d}.png'))) as image:
            depth = np.array(image)[::4, ::4] * .001
        jpeg = BytesIO()
        Image.fromarray(rgb).save(jpeg, format='JPEG', quality=90)
        frames.append(dict(index=index, timeSeconds=index/10, timestampBasis='source-pts', width=160, height=120,
                           camera=dict(fx=fx, fy=fy, cx=cx, cy=cy), depth=[round(z,3) if z else None for z in depth.flat],
                           imageDataUrl='data:image/jpeg;base64,'+base64.b64encode(jpeg.getvalue()).decode()))
        pose = [[float(x) for x in line.split()] for line in matrices[5*index+1:5*index+5]]
        track.append(dict(index=index, timeSeconds=index/10, worldFromCamera=pose))
    video = root/'reference.mkv'
    subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-framerate', '10', '-i', str(root/'%05d.jpg'),
                    '-frames:v', '5', '-c:v', 'copy', '-fflags', '+bitexact', str(video)], check=True, timeout=60)
    digest = hashlib.sha256(video.read_bytes()).hexdigest()
    seq = dict(schema='brainsnn.rgbd-reference.v1', units='m', source=dict(kind='video', sha256=digest),
               coordinateFrame='camera-x-right-y-down-z-forward', depthConvention='camera-z',
               scale=dict(basis='sensor-reported'), frames=frames, syntheticFixture=False, publicArchiveSha256=ARCHIVE_SHA,
               timing='File-order match; derived 10 fps presentation timestamps. Native capture timing unavailable.')
    poses = dict(schema='brainsnn.depth-poses.v1', sourceSha256=digest, coordinateFrame=seq['coordinateFrame'],
                 worldFrame='right-handed-y-up', poseConvention='camera-to-world', translationUnits='m', frames=track,
                 poseSource='Open3D Redwood sample trajectory.log; supplied world frame, poses matched by source file order.')
    return seq, poses


def run_subset(root, seq, poses, count, *, surface_detail=False):
    sub = root / (f'{count}-frames-detail' if surface_detail else f'{count}-frames')
    sub.mkdir()
    depth, track = sub/'depth.json', sub/'poses.json'
    _json(depth, dict(seq, frames=seq['frames'][:count]))
    _json(track, dict(poses, frames=poses['frames'][:count],
                      depthArtifactSha256=hashlib.sha256(depth.read_bytes()).hexdigest()))
    return fuse(depth, track, sub/'fusion', .04, 4., surface_detail=surface_detail)


def render_depth(path, frame, pose):
    import open3d as o3d
    scene = o3d.t.geometry.RaycastingScene()
    scene.add_triangles(o3d.t.geometry.TriangleMesh.from_legacy(o3d.io.read_triangle_mesh(str(path))))
    y,x = np.indices((frame['height'],frame['width']))
    k = frame['camera']
    # Use unnormalised directions with optical Z of one. Ray t then gives camera-Z metres.
    rays_camera = np.stack(((x-k['cx'])/k['fx'], (y-k['cy'])/k['fy'], np.ones_like(x)),axis=-1)
    directions = rays_camera @ pose[:3,:3].T
    origins = np.broadcast_to(pose[:3,3], directions.shape)
    rays = np.concatenate((origins, directions),axis=-1).astype('float32')
    return scene.cast_rays(o3d.core.Tensor(rays))['t_hit'].numpy()


def errors(rendered, truth, reference):
    hits = np.isfinite(rendered) & reference
    error = np.abs(rendered[hits] - truth[hits])
    return dict(validReferencePixels=int(reference.sum()), comparedPixels=int(hits.sum()),
                missedPixels=int(reference.sum()-hits.sum()),
                medianAbsoluteErrorMeters=float(np.median(error)) if error.size else None,
                p95AbsoluteErrorMeters=float(np.percentile(error, 95)) if error.size else None)


def holdout(path, frame, pose):
    rendered = render_depth(path, frame, pose)
    truth = np.array(frame['depth'], dtype=float).reshape(rendered.shape)
    return errors(rendered, truth, np.isfinite(truth))


def compare_surfaces(default, detail, truth):
    valid = np.isfinite(truth)
    edges = np.zeros(truth.shape, dtype=bool)
    # Both sides of a horizontal or vertical 10 cm camera-Z jump between two known pixels.
    horizontal = valid[:, 1:] & valid[:, :-1] & (np.abs(truth[:, 1:] - truth[:, :-1]) >= .10)
    vertical = valid[1:, :] & valid[:-1, :] & (np.abs(truth[1:, :] - truth[:-1, :]) >= .10)
    edges[:, 1:] |= horizontal
    edges[:, :-1] |= horizontal
    edges[1:, :] |= vertical
    edges[:-1, :] |= vertical
    common = valid & np.isfinite(default) & np.isfinite(detail)
    return {'edgeDepthJumpMeters': .10, 'edgeReferencePixels': int(edges.sum()),
            'default': errors(default, truth, valid), 'detail': errors(detail, truth, valid),
            'edgeHits': {'default': int((edges & np.isfinite(default)).sum()),
                         'detail': int((edges & np.isfinite(detail)).sum())},
            'commonPixels': {'default': errors(default, truth, common), 'detail': errors(detail, truth, common)},
            'commonEdgePixels': {'default': errors(default, truth, common & edges),
                                 'detail': errors(detail, truth, common & edges)}}


def evaluate(archive_path, out, *, compare_detail=False):
    raw = Path(archive_path).read_bytes()
    if hashlib.sha256(raw).hexdigest() != ARCHIVE_SHA:
        raise ValueError('Local Redwood archive must match the pinned sample SHA-256.')
    out = Path(out)
    if out.exists():
        raise FileExistsError('A fresh output directory is required.')
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as folder:
        root = Path(folder)/'case'
        root.mkdir()
        with ZipFile(BytesIO(raw)) as archive:
            seq, poses = prepare(archive, root)
        all_frames = run_subset(root,seq,poses,5)
        four_frames = run_subset(root,seq,poses,4)
        frame, pose = seq['frames'][4], np.array(poses['frames'][4]['worldFromCamera'])
        truth = np.array(frame['depth'], dtype=float).reshape(frame['height'], frame['width'])
        default = render_depth(root/'4-frames/fusion/fused.glb', frame, pose)
        stats = errors(default, truth, np.isfinite(truth))
        result = dict(schema='brainsnn.redwood-fusion-check.v1', source=SOURCE, archiveSha256=ARCHIVE_SHA,
                      allFrameMesh=dict(triangles=all_frames['triangles'],sha256=all_frames['glbSha256']),
                      withheldFrame=4, fusedFrameIndices=[0,1,2,3], heldOutMeshSha256=four_frames['glbSha256'],
                      **stats, scope='same-sequence sensor-reported camera-Z residual where rays hit', physicalAccuracyValidated=False)
        if compare_detail:
            detail_mesh = run_subset(root, seq, poses, 4, surface_detail=True)
            detail = render_depth(root/'4-frames-detail/fusion/fused.glb', frame, pose)
            result['surfaceDetailComparison'] = {
                'defaultTriangles': four_frames['triangles'], 'detailTriangles': detail_mesh['triangles'],
                'defaultMeshSha256': four_frames['glbSha256'], 'detailMeshSha256': detail_mesh['glbSha256'],
                **compare_surfaces(default, detail, truth), **detail_mesh['surfaceDetail']}
        _json(root/'heldout-report.json',result)
        _publish_directory(root,out)
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--archive', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--compare-detail', action='store_true', help='Compare default and refined surfaces on identical held-out camera rays.')
    args = parser.parse_args()
    print(json.dumps(evaluate(args.archive,args.out,compare_detail=args.compare_detail),indent=2))
