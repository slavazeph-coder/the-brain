"""Build-time qualification of the exact pinned native depth-model runtime."""
import argparse
import json
from pathlib import Path
import time

import numpy as np
from PIL import Image
import open3d
import trimesh
import embreex
from robotics.world_worker import densify, mesh_appearance, mesh_interchange


def qualify(model):
    started=time.monotonic()
    session=densify.load_session(model,threads=2)
    y,x=np.indices((192,256))
    rgb=np.stack((x%256,y%256,(x*3+y*5)%256),axis=-1).astype(np.uint8)
    values=densify.predict_disparity(session,Image.fromarray(rgb))
    if values.ndim!=2 or not np.isfinite(values).all() or np.ptp(values)<=0:
        raise RuntimeError('Pinned depth model did not execute a finite, nonconstant fixture inference.')
    return {'schema':'brainsnn.registered-mesh-runtime.v1','inferenceExecuted':True,
            'fixtureOnly':True,'model':densify.MODEL,'open3dVersion':open3d.__version__,
            'trimeshVersion':trimesh.__version__,'predictionShape':list(values.shape),
            'elapsedSeconds':round(time.monotonic()-started,3),
            'physicalAccuracyVerified':False,'productionCaptureVerified':False}


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--model',type=Path,required=True)
    p.add_argument('--out',type=Path,required=True)
    a=p.parse_args()
    result=qualify(a.model)
    with a.out.open('x') as f:
        json.dump(result,f,indent=2,allow_nan=False)
