"""Produce a visual GLB from a source-bound sequence of registered RGB and optical depth."""
import argparse
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import struct
import sys
import tempfile

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from robotics.scene_compiler.nav2_export import _publish_directory
from robotics.world_worker.depth_reprojection import _frames, _read, _source_pair
from surface_detail import block_bound, observed_cloud, select_voxel

MAX_TRIANGLES = 200_000
MAX_BLOCKS = 4096
BLOCK = 8
WORLD = 'right-handed-y-up'


def _sha(blob):
    return hashlib.sha256(blob).hexdigest()


def _json(path, obj):
    path.write_text(json.dumps(obj, indent=2, allow_nan=False) + '\n')


def _rgb(frame, shape):
    data = frame.get('imageDataUrl', '')
    prefix = 'data:image/jpeg;base64,'
    if not isinstance(data, str) or not data.startswith(prefix) or len(data) > 1024 * 1024:
        raise ValueError('Each depth frame requires an aligned JPEG imageDataUrl.')
    raw = base64.b64decode(data[len(prefix):], validate=True)
    with Image.open(io.BytesIO(raw)) as im:
        if im.format != 'JPEG' or im.size != tuple(reversed(shape)) or im.getexif().get(274, 1) != 1:
            raise ValueError('RGB and depth dimensions and orientation must match.')
        return raw, np.array(im.convert('RGB'))


def _glb(mesh):
    # Float vertex colors in glTF are linear. TSDF RGB8 colors were integrated in sRGB.
    rgb = np.clip(np.asarray(mesh.vertex_colors), 0., 1.)
    linear = np.where(rgb <= .04045, rgb / 12.92, ((rgb + .055) / 1.055)**2.4)
    positions = np.asarray(mesh.vertices)
    triangles = np.asarray(mesh.triangles)
    if not 1 <= len(triangles) <= MAX_TRIANGLES or len(positions) > 3*MAX_TRIANGLES:
        raise ValueError('No supported surface, or mesh exceeds the triangle budget.')
    arrays = [positions, np.asarray(mesh.vertex_normals), linear]
    if any(a.shape != positions.shape or not np.isfinite(a).all() for a in arrays):
        raise ValueError('Invalid native mesh vertex attributes.')
    if triangles.min() < 0 or triangles.max() >= len(positions):
        raise ValueError('Invalid native mesh indices.')
    chunks, views, accessors = [], [], []
    offset = 0
    for i, values in enumerate([*arrays, triangles.reshape(-1)]):
        data = np.asarray(values, dtype='<u4' if i == 3 else '<f4').tobytes()
        chunks.append(data)
        views.append(dict(buffer=0, byteOffset=offset, byteLength=len(data), target=34963 if i == 3 else 34962))
        offset += len(data)
        accessors.append(dict(bufferView=i, componentType=5125 if i == 3 else 5126,
                              count=len(values), type='SCALAR' if i == 3 else 'VEC3'))
    accessors[0].update(min=positions.astype('float32').min(axis=0).tolist(),
                        max=positions.astype('float32').max(axis=0).tolist())
    doc = dict(asset={'version':'2.0','generator':'BrainSNN RGB-D TSDF'}, scenes=[dict(nodes=[0])], scene=0,
               nodes=[dict(mesh=0)], buffers=[dict(byteLength=offset)], bufferViews=views, accessors=accessors,
               meshes=[dict(primitives=[dict(indices=3, attributes={'POSITION':0,'NORMAL':1,'COLOR_0':2})])])
    head = json.dumps(doc, separators=(',', ':')).encode()
    head += b' ' * (-len(head) % 4)
    body = b''.join(chunks)
    return struct.pack('<4sII', b'glTF', 2, 28+len(head)+len(body)) + struct.pack('<I4s', len(head), b'JSON') + head + struct.pack('<I4s', len(body), b'BIN\0') + body


def fuse(depth_path, poses_path, out, voxel=.04, max_depth=8., *, surface_detail=False):
    if not .01 <= voxel <= .25 or not .1 <= max_depth <= 20:
        raise ValueError('Use voxel size 0.01–0.25 m and depth limit 0.1–20 m.')
    out = Path(out)
    if out.exists() or out.is_symlink():
        raise FileExistsError('Choose a fresh output directory.')
    seq, sequence_hash = _read(Path(depth_path), 16 * 1024**2)
    poses, pose_hash = _read(Path(poses_path), 1024**2)
    source = _source_pair(seq, poses, sequence_hash)
    if 'syntheticFixture' in seq and type(seq['syntheticFixture']) is not bool:
        raise ValueError('syntheticFixture must be a boolean when provided.')
    fixture = {'syntheticFixture': seq['syntheticFixture']} if 'syntheticFixture' in seq else {}
    frames = _frames(seq, poses)
    if poses.get('worldFrame') != WORLD:
        raise ValueError('Pose sidecar must explicitly declare a right-handed-y-up worldFrame.')
    basis = seq['scale']['basis']
    if seq['schema'] == 'brainsnn.depth-sequence.v1' and basis != 'model-estimated':
        raise ValueError('Predicted depth must retain its model-estimated scale basis.')
    if poses['poseSource'] != poses['poseSource'].strip() or not 1 <= len(poses['poseSource']) <= 256:
        raise ValueError('A bounded pose source is required.')
    if all(np.linalg.norm(f[3][:3,3]-frames[0][3][:3,3]) < .005 for f in frames[1:]):
        raise ValueError('Registered fusion needs at least two distinct camera centres.')
    rows = [_rgb(row,frame[1].shape) for row,frame in zip(seq['frames'],frames,strict=True)]
    identity = dict(sourceSha256=source['sha256'], depthArtifactSha256=sequence_hash,
                    posesSha256=pose_hash)
    return integrate(frames,rows,out,voxel,max_depth,basis,poses['poseSource'],identity,fixture,surface_detail=surface_detail)


def integrate(frames, rows, out, voxel, max_depth, basis, pose_source, identity, fixture, *, photo_views=None, photo_ledger=None, surface_detail=False):
    """Integrate already validated, exactly registered RGB/depth pairs.

    Identity is supplied by the caller after checking its actual registration
    contract (source PTS or retained raster identity). No synthetic timestamps.
    """
    if not .01 <= voxel <= .25 or not .1 <= max_depth <= 20:
        raise ValueError('Use voxel size 0.01–0.25 m and depth limit 0.1–20 m.')
    if not 2 <= len(frames) <= 32 or len(rows) != len(frames):
        raise ValueError('Fusion requires 2–32 registered RGB/depth pairs.')
    if all(np.linalg.norm(f[3][:3,3]-frames[0][3][:3,3]) < .005 for f in frames[1:]):
        raise ValueError('Registered fusion needs at least two distinct camera centres.')
    out = Path(out)
    if out.exists() or out.is_symlink():
        raise FileExistsError('Choose a fresh output directory.')
    if (photo_views is None) != (photo_ledger is None):
        raise ValueError('High-resolution photo records require their exact source ledger.')
    sources = []
    samples, pixel_pitches = [], []
    lo = np.full(3,np.inf)
    hi = -lo
    for (jpeg,rgb),(idx, depth, (fx,fy,cx,cy), pose) in zip(rows,frames,strict=True):
        if rgb.shape != (*depth.shape,3) or rgb.dtype != np.uint8 or max(depth.shape) > 160:
            raise ValueError('Fusion requires aligned bounded RGB and depth.')
        valid = np.isfinite(depth) & (depth > 0) & (depth <= max_depth)
        y,x = np.where(valid)
        if len(y) < 32:
            raise ValueError(f'Frame {idx} has fewer than 32 usable depth pixels.')
        z = depth[y,x]
        points = np.column_stack(((x-cx)*z/fx, (y-cy)*z/fy, z)) @ pose[:3,:3].T + pose[:3,3]
        if np.max(np.abs(points)) > 10000:
            raise ValueError('Rebase the local metric world within 10 km before fusion.')
        lo, hi = np.minimum(lo,points.min(0)), np.maximum(hi,points.max(0))
        if surface_detail:
            pixel_ids = np.column_stack((np.full(len(x), len(sources)), x, y)).astype('uint8')
            samples.append((points, rgb[y,x], pixel_ids))
            pixel_pitches.append(float(np.median(z)) / min(fx, fy))
        sources.append((jpeg,rgb,valid))
    # Upper bound over all allocated blocks, including TSDF truncation halo and block alignment.
    if block_bound(hi-lo, voxel, BLOCK) > MAX_BLOCKS:
        raise ValueError('Observed spatial extent exceeds the TSDF budget; use coarser voxels or a smaller capture.')
    requested_voxel = voxel
    if surface_detail:
        voxel, detail = select_voxel(voxel, pixel_pitches, hi-lo, BLOCK, MAX_BLOCKS)
    import open3d as o3d

    def extract_mesh(spacing):
        volume = o3d.pipelines.integration.ScalableTSDFVolume(voxel_length=spacing, sdf_trunc=4*spacing,
                     color_type=o3d.pipelines.integration.TSDFVolumeColorType.RGB8,
                     volume_unit_resolution=BLOCK, depth_sampling_stride=1)
        for (_, depth, k, pose), (_, rgb, valid) in zip(frames, sources, strict=True):
            h,w = depth.shape
            values = np.where(valid,depth,0).astype('float32')
            rgbd = o3d.geometry.RGBDImage.create_from_color_and_depth(o3d.geometry.Image(rgb), o3d.geometry.Image(values),
                       depth_scale=1., depth_trunc=max_depth+1e-5, convert_rgb_to_intensity=False)
            volume.integrate(rgbd, o3d.camera.PinholeCameraIntrinsic(w,h,*k), np.linalg.inv(pose))
        return volume.extract_triangle_mesh()

    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as folder:
        stage = Path(folder)/'bundle'
        (stage/'frames').mkdir(parents=True)
        views = []
        for (idx, depth, k, pose),(jpeg,rgb,valid) in zip(frames,sources):
            h,w = depth.shape
            fx,fy,cx,cy = k
            stem = f'frames/{len(views):04d}'
            (stage/(stem+'.jpg')).write_bytes(jpeg)
            values = np.where(valid,depth,np.nan).astype('float32')
            zfile = stage/(stem+'.npy')
            np.save(zfile, values, allow_pickle=False)
            view = dict(id=f'frame-{idx}' if type(idx) is int else idx, width=w,height=h,
                        fx=fx,fy=fy,cx=cx,cy=cy,worldFromCamera=pose.tolist(),
                        rgb=dict(path=stem+'.jpg',sha256=_sha(jpeg)),
                        depth=dict(path=stem+'.npy',sha256=_sha(zfile.read_bytes()),units='m',convention='camera-z'))
            if photo_views is not None:
                from robotics.world_worker.mesh_views import scaled_frame, read_asset
                photo = photo_views[idx]
                expected = scaled_frame(photo,max(w,h))
                if (expected['width'],expected['height']) != (w,h) or not np.allclose(
                        [expected[key] for key in ('fx','fy','cx','cy')],k,rtol=1e-9,atol=1e-9) or not np.allclose(
                        photo['worldFromCamera'],pose,rtol=0,atol=1e-9):
                    raise ValueError('Full-resolution photo does not correspond to the fused depth camera.')
                data = read_asset(photo_ledger,photo['rgb'],32*1024**2)
                # Preserve the actual retained photo bytes; no invented detail.
                with Image.open(io.BytesIO(data)) as image:
                    extension = {'PNG':'.png','JPEG':'.jpeg','WEBP':'.webp'}.get(image.format)
                    if extension is None or image.size != (photo['width'],photo['height']):
                        raise ValueError('Full-resolution photo dimensions or format changed.')
                filename = stem+'-photo'+extension
                (stage/filename).write_bytes(data)
                view = {**photo,'rgb':{'path':filename,'sha256':_sha(data)},
                        'depth':{**view['depth'],'width':w,'height':h}}
            views.append(view)
        mesh = extract_mesh(voxel)
        if surface_detail and voxel < requested_voxel and not 1 <= len(mesh.triangles) <= MAX_TRIANGLES:
            del mesh
            voxel = requested_voxel
            mesh = extract_mesh(voxel)
            detail.update(effectiveVoxelMeters=voxel, selectionReason='native-mesh-budget-or-empty')
        mesh.compute_vertex_normals()
        glb = _glb(mesh)
        (stage/'fused.glb').write_bytes(glb)
        view_file = stage/'camera-views.json'
        _json(view_file, dict(schema='brainsnn.mesh-camera-views.v1',sourceGlbSha256=_sha(glb),poseSource=pose_source,
              scaleBasis=basis,coordinateFrame=WORLD,cameraAxes='camera-x-right-y-down-z-forward',poseConvention='camera-to-world',
              translationUnits='m',frames=views, **fixture))
        receipt = dict(schema='brainsnn.rgbd-tsdf.v1', **identity, scaleBasis=basis, engine='Open3D ScalableTSDFVolume', open3dVersion=o3d.__version__,
                       worldFrame=WORLD, sampledFrames=len(frames), usableDepthPixels=[int(v.sum()) for _,_,v in sources],
                       voxelMeters=voxel,truncationMeters=4*voxel,maxDepthMeters=max_depth,vertices=len(mesh.vertices),
                       triangles=len(mesh.triangles), glbSha256=_sha(glb), viewsSha256=_sha(view_file.read_bytes()),
                       metricVerified=False, collisionReady=False, surveyAccuracyValidated=False,
                       artifactBasis='integrated-depth-with-vertex-colors', poseSource=pose_source,
                       originalRegisteredPhotoResolution=photo_views is not None, **fixture)
        if surface_detail:
            detail['pointCloud'] = observed_cloud(stage/'observed-points.ply', samples, voxel,
                                                  [view['id'] for view in views], basis)
            receipt['surfaceDetail'] = detail
        _json(stage/'fusion.json',receipt)
        _publish_directory(stage,out)
    return receipt


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--depth', type=Path, required=True)
    parser.add_argument('--poses', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--voxel', type=float, default=.04)
    parser.add_argument('--max-depth', type=float, default=8.)
    parser.add_argument('--surface-detail', action='store_true', help='Adapt voxel size to observed sampling and export a source-indexed point cloud.')
    args = parser.parse_args()
    try:
        print(json.dumps(fuse(args.depth,args.poses,args.out,args.voxel,args.max_depth,surface_detail=args.surface_detail),indent=2))
    except (ValueError,OSError,RuntimeError,ImportError) as error:
        parser.exit(2, str(error)+'\n')
