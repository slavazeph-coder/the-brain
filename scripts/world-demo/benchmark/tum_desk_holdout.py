"""Independently check accepted semantic rows on the reserved TUM exposure."""
import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

from tum_semantic_desk import camera_frames, rectification

# Manually traced on the independent 320x240 retained RGB, before displaying any reprojected rows.
# Include the three visible monitors and their visible bases. The fourth rear silhouette is
# too small/occluded to identify independently. The chair polygon is its visible tan backrest.
REFERENCE = {
    'tv': [
        [(185,36),(263,31),(262,88),(186,106)],
        [(208,102),(218,99),(220,102),(233,104),(235,109),(231,115),(217,118),(206,117),(200,114),(201,109),(209,107)],
        [(151,37),(185,36),(185,81),(153,87)],
        [(267,39),(313,39),(313,91),(264,88)],
        [(283,92),(301,93),(309,96),(309,101),(304,105),(294,106),(280,104),(274,101),(275,97)],
    ],
    'chair': [[(101,63),(104,61),(129,58),(134,60),(138,77),(100,82)]],
}
HELD_SHA = 'fb0a376a1100c6b6a3b4d1246a37cdbba810f462133119024a5eadf281bc72a1'


def score(job, examples, original):
    def load(name):
        return json.loads((examples/name).read_bytes())
    manifest = load('views.json')
    hold, = [frame for frame in manifest['frames'] if frame['role']=='held-out']
    if hold['imageSha256']!=HELD_SHA or hashlib.sha256((examples/hold['file']).read_bytes()).hexdigest()!=HELD_SHA:
        raise ValueError('The annotation belongs to another exposure.')
    receipt, masks = load('instances.json'), load('frame-masks.json')
    if not all(frame['frameId']!=hold['frameId'] for frame in masks['frames']) or any(
        view['frameId']==hold['frameId'] for item in receipt['instances'] for view in item['views']):
        raise ValueError('The reserved frame was included in fusion.')
    points = np.array(load('cloud.json')['points'])[:,:3]
    refs = {item['frame_id']:item for item in camera_frames.load_views(job,receipt['source']['sourceArtifactSha256'])}
    ref = refs[hold['frameId']]
    extrinsic = ref['cam_from_world']
    local = points@extrinsic[:,:3].T+extrinsic[:,3]
    uv = ref['project'](local)
    valid = np.isfinite(uv).all(axis=1) & (local[:,2]>0)
    pixel = np.rint(np.where(np.isfinite(uv),uv,0)).astype(int)
    valid &= (pixel[:,0]>=0)&(pixel[:,0]<320)&(pixel[:,1]>=0)&(pixel[:,1]<240)
    depth_path = original/hold['originalDepth']
    if hashlib.sha256(depth_path.read_bytes()).hexdigest()!=hold['originalDepthSha256']:
        raise ValueError('The reserved depth image changed.')
    _,_,col,row,inside = rectification()
    with Image.open(depth_path) as file:
        depth = np.asarray(file)[row,col]/5000
    x,y = np.clip(pixel[:,0],0,319),np.clip(pixel[:,1],0,239)
    comparable = valid & inside[y,x] & (depth[y,x]>.0) & (np.abs(depth[y,x]-local[:,2])<=.05)
    results = []
    for item in receipt['instances']:
        label = item['label']
        if label not in REFERENCE:
            continue
        target = Image.new('1',(320,240))
        draw = ImageDraw.Draw(target)
        for polygon in REFERENCE[label]:
            draw.polygon(polygon,fill=1)
        ids = np.array(item['pointIndices'])
        rows = ids[comparable[ids]]
        on = np.asarray(target)
        # Negative control: offset projected rows by 50 px; out-of-frame positions are misses.
        shifted = x[rows]+50
        right = shifted<320
        results.append({'label':label,'pointRows':len(ids),'comparableRows':len(rows),
            'insideManualSilhouette':int(on[y[rows],x[rows]].sum()),
            'shiftedControlInside':int(on[y[rows[right]],shifted[right]].sum()),
            'uniqueComparedPixels':len(set(zip(x[rows],y[rows])))})
    return {'source':'TUM Freiburg1 desk','heldOutFrameId':hold['frameId'],'imageSha256':HELD_SHA,
            'comparedDepthToleranceM':.05,'negativeControlTranslationXPixels':50,'results':results,
            'scope':'Sampled row agreement with manual visible silhouettes on one held-out exposure. Labels other than tv and chair were not scored.'}


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    for key in ('job','examples','original'):
        p.add_argument(key,type=Path)
    args=p.parse_args()
    print(json.dumps(score(args.job,args.examples,args.original),indent=2))
