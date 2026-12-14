"""Compile a native BrainSNN handoff and convert its bound worker cameras to mesh views."""
import argparse
import hashlib
import io
import json
import math
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from robotics.scene_compiler.nav2_export import _publish_directory
from robotics.world_worker import camera_frames, geometry, mesh_views, object_names
from robotics.world_worker.measurement_check import points_sha256


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def write_json(path, obj):
    path.write_text(json.dumps(obj, indent=2, allow_nan=False) + '\n', encoding='utf8')


def rectify(raw, frame, edge):
    """Sample the actually retained raster into a pinhole camera with integer pixel centres."""
    camera = frame['camera']
    if camera['model'] == 'SIMPLE_RADIAL':
        fx, cx, cy, radial = camera['params']
        fy = fx
    else:
        fx, fy, cx, cy = camera['params']
        radial = 0.
    if camera.get('pixelConvention') == 'colmap-half-pixel':
        cx -= .5
        cy -= .5
    w, h = frame['image']['width'], frame['image']['height']
    resize = min(1., edge / max(w, h))
    cols, rows = max(1, round(w * resize)), max(1, round(h * resize))
    sx, sy = cols / w, rows / h
    # Work in row stripes instead of allocating multiple full-resolution float64 grids.
    # The retained source is never enlarged; 4K output is possible only with 4K evidence.
    if w*h > 24_000_000 or rows*cols > 4096**2:
        raise ValueError('Camera raster exceeds the rectification pixel budget.')
    def coordinates(top, bottom, left, right):
        x = ((np.arange(left, right)[None, :] + .5) / sx - .5 - cx) / fx
        y = ((np.arange(top, bottom)[:, None] + .5) / sy - .5 - cy) / fy
        r2 = x*x + y*y
        u = cx + fx*x*(1 + radial*r2)
        v = cy + fy*y*(1 + radial*r2)
        return u, v, r2
    valid = np.empty((rows, cols), dtype=bool)
    for first in range(0, rows, 128):
        last = min(first+128, rows)
        u, v, r2 = coordinates(first,last,0,cols)
        valid[first:last] = ((1 + 3*radial*r2 > 0) & (u >= -1e-8) & (u <= w-1+1e-8)
                            & (v >= -1e-8) & (v <= h-1+1e-8))
    top, bottom, left, right = 0, rows, 0, cols
    while top < bottom and left < right:
        window = valid[top:bottom, left:right]
        if window.all():
            break
        cuts = [np.count_nonzero(~side) for side in (window[0],window[-1],window[:,0],window[:,-1])]
        if not any(cuts):
            raise ValueError('Lens has unsupported invalid interior pixels.')
        side = int(np.argmax(cuts))
        if side == 0:
            top += 1
        elif side == 1:
            bottom -= 1
        elif side == 2:
            left += 1
        else:
            right -= 1
    if bottom-top < 2 or right-left < 2:
        raise ValueError('Insufficient supported pixels after lens rectification.')
    with Image.open(io.BytesIO(raw)) as image:
        if image.size != (w, h):
            raise ValueError('Frame dimensions changed during rectification.')
        if 'A' in image.getbands() or 'transparency' in image.info:
            raise ValueError('Transparent camera rasters are unsupported.')
        src = np.asarray(image.convert('RGB'))
    rgb = np.empty((bottom-top,right-left,3), dtype=np.uint8)
    for first in range(top,bottom,128):
        last = min(first+128,bottom)
        u,v,_ = coordinates(first,last,left,right)
        u,v = np.clip(u,0,w-1), np.clip(v,0,h-1)
        x0,y0 = u.astype(int),v.astype(int)
        x1,y1 = np.minimum(x0+1,w-1),np.minimum(y0+1,h-1)
        ax,ay = (u-x0)[:,:,None],(v-y0)[:,:,None]
        stripe = ((1-ay)*((1-ax)*src[y0,x0]+ax*src[y0,x1]) + ay*((1-ax)*src[y1,x0]+ax*src[y1,x1]))
        rgb[first-top:last-top] = np.rint(stripe).astype(np.uint8)
    calibration = dict(width=right-left, height=bottom-top, fx=fx*sx, fy=fy*sy,
                       cx=(cx+.5)*sx-.5-left, cy=(cy+.5)*sy-.5-top)
    return Image.fromarray(rgb), calibration


def world_pose(from_source, scale, cam_from_world):
    transform, pose = np.asarray(from_source), np.asarray(cam_from_world)
    # Scale camera centres once. Camera axes are unit directions and stay rigid.
    inverse_rotation = pose[:,:3].T
    out = np.eye(4)
    out[:3,:3] = transform[:,:3] @ inverse_rotation / scale
    out[:3,3] = transform[:,:3] @ (-inverse_rotation @ pose[:,3]) + transform[:,3]
    return out.tolist()


def choose_camera_indices(points, views, scale, count):
    """Greedy approximate source-point coverage, then pose diversity.

    This is camera selection only: the bake performs exact mesh visibility tests.
    """
    if len(views) <= count:
        return list(range(len(views)))
    sample = points[np.linspace(0,len(points)-1,min(8192,len(points))).round().astype(int)]
    masks, poses = [], []
    for view in views:
        uv,z = object_names.project(view,sample)
        w,h = view['width'],view['height']
        valid = np.isfinite(uv).all(axis=1) & (z>0) & (uv[:,0]>=0) & (uv[:,0]<w) & (uv[:,1]>=0) & (uv[:,1]<h)
        ids = np.flatnonzero(valid)
        cells = np.floor(uv[ids]/8).astype(int)
        # Group only occupied cells rather than allocating the full image.
        _, inverse = np.unique(cells,axis=0,return_inverse=True)
        nearest = np.full(int(inverse.max())+1 if len(inverse) else 0,np.inf)
        np.minimum.at(nearest,inverse,z[ids])
        mask = np.zeros(len(sample),dtype=bool)
        mask[ids] = z[ids] <= nearest[inverse]+.1/scale
        masks.append(mask)
        pose = view['cam_from_world']
        poses.append(np.concatenate((-pose[:,:3].T@pose[:,3]*scale,pose[2,:3])))
    poses = np.asarray(poses)
    seen = np.zeros(len(sample),dtype=bool)
    chosen, remaining = [], set(range(len(views)))
    for _ in range(count):
        def score(i):
            diversity = min(float(np.linalg.norm(poses[i]-poses[j])) for j in chosen) if chosen else 0.
            return (int((masks[i]&~seen).sum()), diversity, -i)
        best = max(remaining,key=score)
        remaining.remove(best)
        chosen.append(best)
        seen |= masks[best]
    return sorted(chosen)


def build(job, handoff, output, *, count=32, edge=1024, blender='blender', room_surfaces=False):
    if type(count) is not int or type(edge) is not int or not 1 <= count <= 32 or not 2 <= edge <= 4096:
        raise ValueError('Select 1–32 views and a longest edge between 2 and 4096 pixels.')
    job = camera_frames._root(job)
    handoff = Path(handoff)
    if handoff.is_symlink() or not handoff.is_file():
        raise ValueError('The handoff must be a regular local file.')
    output = Path(output).absolute()
    if output.exists() or output.is_symlink():
        raise FileExistsError('Use a fresh output directory.')
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as temporary:
        work = Path(temporary)
        stage = work / 'publish'
        stage.mkdir()
        # Freeze the validated coordinates before compiling and hashing.
        if handoff.stat().st_size > geometry.ARENA_CLOUD_MAX_BYTES:
            raise ValueError('Oversized handoff.')
        with handoff.open('rb') as handle:
            raw = handle.read(geometry.ARENA_CLOUD_MAX_BYTES + 1)
        if len(raw) > geometry.ARENA_CLOUD_MAX_BYTES:
            raise ValueError('Handoff grew beyond the input byte budget.')
        copy = work/'handoff.json'
        copy.write_bytes(raw)
        cloud = geometry.load_arena_cloud(copy)
        if cloud['units'] != 'm' or cloud['sourceFrame'] == 'survey-scan':
            raise ValueError('A metre-scaled camera reconstruction handoff is required.')
        xyz, scale = object_names.source_points(cloud['points'], cloud.get('fromSource'))
        if len(xyz) < 3 or np.linalg.matrix_rank(xyz-xyz[0]) < 2:
            raise ValueError('A registered mesh handoff needs at least three noncollinear source points.')
        if not math.isclose(scale, cloud['scale']['metresPerUnit'], rel_tol=1e-5):
            raise ValueError('Metres per unit does not match the handoff similarity.')
        scale_record = cloud['scale']
        if scale_record.get('distance') and scale_record.get('spanUnits') and not math.isclose(
                scale_record['distance']/scale_record['spanUnits'], scale, rel_tol=1e-5):
            raise ValueError('Recorded distance and span disagree with metres per source unit.')
        ledger = job/'output/camera-frames.json'
        record = camera_frames.load_record(job, ledger_path=ledger)
        receipt_path = camera_frames._path(job, record['reconstruction']['name'])
        receipt = camera_frames._read_json(receipt_path)
        consistency = (receipt.get('capture') or {}).get('consistency') or {}
        if consistency.get('status') == 'folded':
            raise ValueError('The source worker flagged a folded reconstruction. Recapture before projection.')
        by_id = {f['frame_id']:f for f in record['frames']}
        # Native matcher checks every retained coordinate, colour and source order.
        views = object_names.reconstruction_views(job, cloud, ledger_path=ledger)
        ledger_hash = camera_frames.file_record(job,ledger)['sha256']
        if len(views)<2 or any(v['ledger_sha256'] != ledger_hash for v in views):
            raise ValueError('Need a stable multi-view worker camera ledger.')
        # Recheck selected frame identities against the same ledger bytes used to match the cloud.
        if camera_frames.load_record(job, ledger_path=ledger) != record:
            raise ValueError('Camera ledger changed during association.')
        pick = choose_camera_indices(xyz,views,scale,count)
        rgb_dir = stage/'rgb'
        rgb_dir.mkdir()
        frames = []
        for i in pick:
            view = views[i]
            frame = by_id[view['frame_id']]
            with camera_frames._path(job,frame['image']['name']).open('rb') as handle:
                raw_image = handle.read(view['image_bytes_size'] + 1)
            if len(raw_image) != view['image_bytes_size'] or digest(raw_image) != view['image_sha256']:
                raise ValueError('Raster changed during camera conversion.')
            image, intrinsics = rectify(raw_image, frame, edge)
            filename = 'rgb/' + frame['frame_id'] + '.png'
            image.save(stage/filename)
            if (stage/filename).stat().st_size > 32 * 1024**2:
                raise ValueError('Rectified image exceeds the 32 MiB photo budget. Choose a smaller edge.')
            frames.append(dict(id=frame['frame_id'], **intrinsics,
                               worldFromCamera=world_pose(cloud['fromSource'],scale,frame['cam_from_world']),
                               rgb=dict(path=filename,sha256=digest((stage/filename).read_bytes()))))
        # Only pass the sanitized geometry to Blender. The returned GLB is in exactly that Y-up frame.
        write_json(copy,cloud)
        target = work/'compiled'
        cmd = [blender,'--background','--factory-startup','--disable-autoexec','-t','1','--python-exit-code','1',
               '--python',str(ROOT/'robotics/scene_compiler/scene_compiler.py'),'--','--cloud',str(copy),'--out',str(target)]
        if room_surfaces:
            cmd.append('--room-surfaces')
        with (work/'blender.log').open('wb') as log:
            try:
                subprocess.run(cmd,check=True,stdout=log,stderr=subprocess.STDOUT,timeout=600)
            except subprocess.CalledProcessError as exc:
                raise ValueError('Scene compile failed: '+(work/'blender.log').read_text(errors='replace')[-1300:]) from exc
        scene_bytes = (target/'scene.json').read_bytes()
        scene = json.loads(scene_bytes)
        if scene.get('cloudPointsSha256') != points_sha256(cloud):
            raise ValueError('Compiler scene differs from the verified handoff points.')
        from robotics.scene_compiler.room_design import write_room_input
        room_input = write_room_input(target/'scene.json', stage/'room-input.json',
                                      expected_scene_sha=digest(scene_bytes))
        shutil.copyfile(target/'scene.glb',stage/'scene.glb')
        _, glb = mesh_views.load_mesh(stage/'scene.glb')
        glb_hash = glb['sha256']
        manifest = dict(schema='brainsnn.mesh-camera-views.v1',sourceGlbSha256=glb_hash,
                        poseSource='BrainSNN worker camera ledger '+ledger_hash,
                        scaleBasis='User-entered metres per source unit; physical scale unverified.',
                        coordinateFrame='right-handed-y-up',cameraAxes='camera-x-right-y-down-z-forward',
                        poseConvention='camera-to-world',translationUnits='m',frames=frames)
        if receipt.get('syntheticFixture') is True:
            manifest['syntheticFixture'] = True
        write_json(stage/'views.json',manifest)
        mesh_views.load_views(stage/'views.json', glb_hash)
        write_json(stage/'source.json', dict(schema='brainsnn.mesh-camera-bridge.v1',
                   roomInput=room_input, pointMarkersOmitted=room_surfaces,
                   sourceGlbSha256=glb_hash,handoffSha256=digest(raw),sourceCloudSha256=views[0]['source_cloud_sha256'],
                   viewsSha256=digest((stage/'views.json').read_bytes()),
                   ledgerSha256=ledger_hash, sources=record['sources'], metrology=scale_record,
                   fromSource=cloud['fromSource'], availableFrames=len(views), selectedFrames=len(frames),
                   selectionMethod='approximate-source-point-coverage-and-pose-diversity',
                   rawImageSha256={f['id']:by_id[f['id']]['image']['sha256'] for f in frames},
                   workerConsistency=consistency.get('status','not-checked'),
                   physicalScaleVerified=False, cameraCalibrationVerified=False))
        _publish_directory(stage,output)
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('job','handoff','out'):
        parser.add_argument('--'+name, type=Path, required=True)
    parser.add_argument('--count', type=int, default=32)
    parser.add_argument('--edge', type=int, default=1024)
    parser.add_argument('--blender', default='blender')
    parser.add_argument('--room-surfaces', action='store_true', help='Omit point display markers from the GLB.')
    args = parser.parse_args()
    try:
        build(args.job,args.handoff,args.out,count=args.count,edge=args.edge,blender=args.blender,
              room_surfaces=args.room_surfaces)
    except (ValueError, RuntimeError, OSError, object_names.NamingSkipped, subprocess.TimeoutExpired) as error:
        parser.exit(2,str(error)+'\n')
    print(args.out/'views.json')


if __name__ == '__main__':
    main()
