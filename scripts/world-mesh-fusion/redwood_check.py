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


def run_subset(root, seq, poses, count):
    sub = root / f'{count}-frames'
    sub.mkdir()
    depth, track = sub/'depth.json', sub/'poses.json'
    _json(depth, dict(seq, frames=seq['frames'][:count]))
    _json(track, dict(poses, frames=poses['frames'][:count],
                      depthArtifactSha256=hashlib.sha256(depth.read_bytes()).hexdigest()))
    return fuse(depth, track, sub/'fusion', .04, 4.)


def holdout(path, frame, pose):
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
    rendered = scene.cast_rays(o3d.core.Tensor(rays))['t_hit'].numpy()
    truth = np.array(frame['depth'],dtype=float).reshape(rendered.shape)
    valid = np.isfinite(truth)
    hits = np.isfinite(rendered) & valid
    error = abs(rendered[hits]-truth[hits])
    return dict(validReferencePixels=int(valid.sum()), comparedPixels=int(hits.sum()), missedPixels=int(valid.sum()-hits.sum()),
                medianAbsoluteErrorMeters=float(np.median(error)) if error.size else None,
                p95AbsoluteErrorMeters=float(np.percentile(error,95)) if error.size else None)


def evaluate(archive_path, out):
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
        stats = holdout(root/'4-frames/fusion/fused.glb',seq['frames'][4],np.array(poses['frames'][4]['worldFromCamera']))
        result = dict(schema='brainsnn.redwood-fusion-check.v1', source=SOURCE, archiveSha256=ARCHIVE_SHA,
                      allFrameMesh=dict(triangles=all_frames['triangles'],sha256=all_frames['glbSha256']),
                      withheldFrame=4, fusedFrameIndices=[0,1,2,3], heldOutMeshSha256=four_frames['glbSha256'],
                      **stats, scope='same-sequence sensor-reported camera-Z residual where rays hit', physicalAccuracyValidated=False)
        _json(root/'heldout-report.json',result)
        _publish_directory(root,out)
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--archive', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(evaluate(args.archive,args.out),indent=2))
