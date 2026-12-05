"""Prepare a registered, metric RGB-D desk excerpt and exact camera ledger for semantic review."""
import argparse
import hashlib
import json
from pathlib import Path
import sys
import tarfile

import numpy as np
from PIL import Image
from scipy.spatial.transform import Rotation, Slerp

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
from robotics.world_worker import camera_frames

ARCHIVE_SHA256 = 'e983d6830916e66dc4a46a71368046b149b283de87769690e7aa4e0b9483530c'
DATASET = 'https://cvg.cit.tum.de/data/datasets/rgbd-dataset'
CREDITS = 'TUM RGB-D SLAM benchmark, Freiburg1 desk. J. Sturm, N. Engelhard, F. Endres, W. Burgard and D. Cremers. CC BY 4.0.'
# The fifth exposure is reserved for a separate check. It never contributes geometry.
RGB_INDICES = [440, 448, 464, 472, 456]
FX, FY, CX, CY = 517.3, 516.5, 318.6, 255.3


def write_json(path, value):
    path.write_text(json.dumps(value, separators=(',', ':'), ensure_ascii=False, allow_nan=False) + '\n')


def rectification():
    """Map each ideal half-size pixel centre to the nearest original registered RGB/depth pixel."""
    v, u = np.indices((240, 320))
    x, y = (2*u+.5-CX)/FX, (2*v+.5-CY)/FY
    r2 = x*x+y*y
    radial = 1+.2624*r2-.9531*r2**2+1.1633*r2**3
    xd = x*radial+2*(-.0054)*x*y+.0026*(r2+2*x*x)
    yd = y*radial-.0054*(r2+2*y*y)+2*.0026*x*y
    col = np.rint(FX*xd+CX).astype(int)
    row = np.rint(FY*yd+CY).astype(int)
    inside = (col>=0)&(col<640)&(row>=0)&(row<480)
    return x,y,col.clip(0,639),row.clip(0,479),inside


def table(path):
    return [line.split() for line in path.read_text().splitlines() if line and not line.startswith('#')]


def prepare(data, job, examples):
    images, output = job/'rgb', job/'output'
    images.mkdir(parents=True, exist_ok=False)
    output.mkdir()
    examples.mkdir(parents=True, exist_ok=True)
    rgbs, depths = table(data/'rgb.txt'), table(data/'depth.txt')
    track = np.loadtxt(data/'groundtruth.txt')
    rotations = Slerp(track[:,0], Rotation.from_quat(track[:,4:]))
    rays_x,rays_y,col,row,inside = rectification()
    sources, frames, samples, public = [], [], [], []
    camera = {'model':'PINHOLE','params':[FX/2,FY/2,(CX-.5)/2,(CY-.5)/2], 'pixelConvention':'integer-centres'}
    for slot, idx in enumerate(RGB_INDICES):
        timestamp, name = rgbs[idx]
        t = float(timestamp)
        dt, depthname = min(depths,key=lambda pair: abs(float(pair[0])-t))
        if abs(float(dt)-t)>.02:
            raise ValueError('RGB/depth timestamp discrepancy exceeds 20 ms.')
        rgbpath,depthpath = data/name,data/depthname
        with Image.open(rgbpath) as file:
            rgb = np.asarray(file.convert('RGB'))[row,col]
        rgb[~inside] = 0
        image_path = images/f'view-{slot}.jpg'
        Image.fromarray(rgb).save(image_path, quality=91,subsampling=0)
        # Preserve the exact retained display image used for mask inference.
        (examples/image_path.name).write_bytes(image_path.read_bytes())
        with Image.open(depthpath) as file:
            z = np.asarray(file)[row,col]/5000.
        orientation = rotations(t).as_matrix()
        center = np.array([np.interp(t,track[:,0],track[:,i]) for i in (1,2,3)])
        if slot == 0:
            back = -orientation[:,2].copy()
            back[2] = 0
            back /= np.linalg.norm(back)
            up = np.array([0,0,1])
            to_y_up = np.stack((np.cross(up,back),up,back))
            origin = center.copy()
        R = to_y_up @ orientation
        C = to_y_up @ (center-origin)
        cam_from_world = np.column_stack((R.T, -R.T @ C)).tolist()
        source_sha = hashlib.sha256(rgbpath.read_bytes()).hexdigest()
        sources.append({'kind':'image','name':rgbpath.name,'sha256':source_sha})
        image = camera_frames.file_record(job,image_path,width=320,height=240)
        frame_id = camera_frames.frame_id(source_sha,image['sha256'],camera,cam_from_world)
        frames.append({'frame_id':frame_id,'image':image,'camera':camera,'cam_from_world':cam_from_world,
                       'timestamp':None,'origin':{'sourceIndex':slot,'sourceWidth':640,'sourceHeight':480,
                       'sourceToFramePixelCenter':None,'exifOrientation':1}})
        public.append({'frameId':frame_id,'file':image_path.name,'imageSha256':image['sha256'],'originalRgb':name,
                       'originalRgbSha256':source_sha,'originalDepth':depthname,'originalDepthSha256':hashlib.sha256(depthpath.read_bytes()).hexdigest(),
                       'timestamp':timestamp,'depthTimestamp':dt,'camera':camera,'cameraFromWorld':cam_from_world,
                       'role':'held-out' if slot==4 else 'fusion'})
        if slot<4:
            xyz = np.stack((rays_x*z,rays_y*z,z),axis=-1)[::4,::4]
            valid = inside[::4,::4] & (xyz[:,:,2]>.3) & (xyz[:,:,2]<3.5)
            samples.append(np.column_stack((xyz[valid] @ R.T + C,rgb[::4,::4][valid])))
    rows = np.concatenate(samples)
    # Voxel representatives are actual pixels. Dense redundant captures do not dominate the drawing.
    _,first = np.unique(np.floor(rows[:,:3]/.033).astype(np.int32),axis=0,return_index=True)
    rows = rows[np.sort(first)]
    points = [[*(round(float(v),5) for v in r[:3]),*(int(v) for v in r[3:])] for r in rows]
    ply = output/'observations.ply'
    with ply.open('w') as file:
        file.write(f'ply\nformat ascii 1.0\nelement vertex {len(points)}\n')
        file.write('property float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n')
        for p in points:
            file.write(' '.join(map(str,p))+'\n')
    cloud = {'version':1,'kind':'registered-rgbd-point-cloud','source':ply.name,'sourceFrame':'right-handed-y-up',
             'units':'m','coordinateFrame':'right-handed-y-up','fromSource':np.eye(4)[:3].tolist(),'points':points,
             'scale':{'source':'scan-file','metresPerUnit':1,'selfReported':True,'verified':False}}
    write_json(examples/'cloud.json',cloud)
    write_json(output/'reconstruction.json',{'sources':sources,'method':'TUM sensor depth and interpolated optical motion-capture poses',
                                         'archiveSha256':ARCHIVE_SHA256,'metric_verified':False})
    camera_frames.write(job,{'schema':camera_frames.SCHEMA,'sources':sources,'metric_verified':False,'frames':frames,
        'clouds':[camera_frames.file_record(job,ply,coordinate_frame='right-handed-y-up')],
        'reconstruction':camera_frames.file_record(job,output/'reconstruction.json')})
    write_json(examples/'views.json',{'frames':public,'attribution':CREDITS,'license':'CC BY 4.0','licenseUrl':'https://creativecommons.org/licenses/by/4.0/',
                                     'datasetUrl':DATASET,'modifications':'Five rectified and resized photographs; four geometrically fused using Kinect depth and published trajectory.'})


if __name__=='__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('archive',type=Path)
    cli.add_argument('work',type=Path,help='New job directory for exact source geometry and cameras')
    cli.add_argument('examples',type=Path,help='Browser example output directory')
    args=cli.parse_args()
    with args.archive.open('rb') as file:
        if hashlib.file_digest(file,'sha256').hexdigest()!=ARCHIVE_SHA256:
            raise ValueError('Archive does not match the published recording used for this example.')
    import tempfile
    with tempfile.TemporaryDirectory() as temp:
        with tarfile.open(args.archive) as archive:
            archive.extractall(temp, filter='data')
        prepare(Path(temp)/'rgbd_dataset_freiburg1_desk',args.work.absolute(),args.examples.absolute())
