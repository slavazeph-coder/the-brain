"""Generate source-bound instance masks from the exact rasters of a retained camera job."""
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import tempfile

import numpy as np
from PIL import Image

from robotics.world_worker import camera_frames

MAX_MANIFEST_BYTES = 16 * 1024**2


def mask_runs(mask):
    """Encode foreground runs flattened left to right, starting in the top row."""
    pixels = np.asarray(mask)
    if pixels.ndim != 2 or pixels.dtype != np.bool_:
        raise ValueError('Expected a two-dimensional boolean mask.')
    if not pixels.size:
        raise ValueError('A mask must have pixels.')
    flat = pixels.reshape(-1)
    changes = flat[1:] != flat[:-1]
    if np.count_nonzero(changes) > 400000:
        raise ValueError('Mask exceeds the fusion run budget.')
    edges = np.flatnonzero(changes) + 1
    if flat[0]:
        edges = np.r_[0, edges]
    if flat[-1]:
        edges = np.r_[edges, flat.size]
    if len(edges) > 400000:
        raise ValueError('Mask exceeds the fusion run budget.')
    return [[int(start), int(end - start)] for start, end in edges.reshape(-1, 2)]


def generate_manifest(job, out, *, producer, detect, max_frames=16, frame_ids=None):
    root = camera_frames._root(job)
    path = camera_frames._path(root, 'output/camera-frames.json')
    ledger_hash = camera_frames.file_record(root, path)['sha256']
    ledger = camera_frames.load_record(root)
    if not isinstance(producer, str) or not 1 <= len(producer.strip()) <= 200 or not producer.isprintable():
        raise ValueError('Supply a printable mask producer description.')
    if type(max_frames) is not int or not 2 <= max_frames <= 64:
        raise ValueError('Choose between two and 64 registered views.')
    out = Path(out)
    if out.exists() or out.is_symlink():
        raise FileExistsError('Use a fresh mask manifest path.')
    views = ledger['frames']
    if len(views) < 2:
        raise ValueError('Two registered camera frames are required.')
    if frame_ids is not None:
        if not 2 <= len(frame_ids) <= max_frames or len(set(frame_ids)) != len(frame_ids):
            raise ValueError('Choose two or more distinct ledger frame IDs within the frame budget.')
        by_id = {view['frame_id']:view for view in views}
        if any(frame_id not in by_id for frame_id in frame_ids):
            raise ValueError('A selected frame is missing from the ledger.')
        selected = [by_id[frame_id] for frame_id in frame_ids]
    else:
        indices = np.linspace(0,len(views)-1,min(max_frames,len(views)),dtype=int)
        selected = [views[i] for i in indices]
    manifest = {'schema':'brainsnn.frame-masks.v1','ledgerSha256':ledger_hash,'producer':producer,'frames':[]}
    total_masks = 0
    encoded_size = 1024
    for view in selected:
        image = view['image']
        with camera_frames._path(root,image['name']).open('rb') as raster:
            data = raster.read(image['bytes']+1)
        if len(data) != image['bytes'] or sha256(data).hexdigest() != image['sha256']:
            raise ValueError('Retained raster changed before segmentation.')
        with Image.open(BytesIO(data)) as opened:
            rgb = opened.convert('RGB')
        instances = []
        for label, mask in detect(rgb):
            if not isinstance(label,str) or not 1 <= len(label.strip()) <= 100 or not label.isprintable():
                raise ValueError('Each detection needs a printable label.')
            if np.shape(mask) != (image['height'], image['width']):
                raise ValueError('Mask dimensions differ from the registered raster.')
            runs = mask_runs(mask)
            if not runs:
                continue
            total_masks += 1
            if len(instances) >= 32 or total_masks > 512:
                raise ValueError('Mask count exceeds the fusion budget. Select fewer classes or views.')
            instance = {'id':str(len(instances)+1),'label':label.strip(),'runs':runs}
            encoded_size += len(json.dumps(instance,separators=(',',':')).encode()) + 1
            if encoded_size > MAX_MANIFEST_BYTES:
                raise ValueError('Mask evidence exceeds the manifest budget. Select fewer classes or views.')
            instances.append(instance)
        frame = {'frameId':view['frame_id'],'imageSha256':image['sha256'],'width':image['width'],
                 'height':image['height'],'instances':instances}
        encoded_size += len(json.dumps({**frame,'instances':[]},separators=(',',':')).encode()) + 1
        if encoded_size > MAX_MANIFEST_BYTES:
            raise ValueError('Mask evidence exceeds the manifest budget. Select fewer classes or views.')
        manifest['frames'].append(frame)
    if camera_frames.file_record(root,path)['sha256'] != ledger_hash:
        raise ValueError('Camera ledger changed during segmentation.')
    with tempfile.NamedTemporaryFile(mode='w', dir=out.parent, delete=False, encoding='utf-8') as scratch:
        name = scratch.name
    try:
        with open(name,'w',encoding='utf-8') as handle:
            json.dump(manifest,handle,separators=(',',':'),allow_nan=False)
        os.link(name,out)
    finally:
        os.unlink(name)
    return manifest
