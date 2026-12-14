"""Build a fresh registered RGB camera job and apply detector or exact-raster masks."""
import argparse
from pathlib import Path
import shutil

import numpy as np
from PIL import Image

from robotics.world_worker import camera_frames, frame_mask_source, instance_mask_detector
from robotics.world_worker import object_names, object_scene, semantic_instances
from robotics.world_worker import reconstruction_comparison as mapper


def save(path, value):
    with path.open('xb') as stream:
        stream.write(mapper.canonical(value) + b'\n')


def stage(job, photos, count):
    # Retain the exact original pixels for segmentation. The mapper requires
    # >=256 px on both sides, so double small rasters for tracking only.
    if photos.is_symlink() or not photos.is_dir():
        raise ValueError('Use a local directory for photos.')
    files = sorted(p for p in photos.iterdir() if p.suffix.lower() in ('.jpg', '.jpeg', '.png', '.webp'))
    if not 3 <= len(files) <= min(12, count):
        raise ValueError('Mask fusion needs 3–12 ordered photos within the frame budget.')
    original, inputs = job/'originals', job/'inputs'
    original.mkdir()
    inputs.mkdir()
    rows = []
    for i, path in enumerate(files):
        local = original/path.name
        shutil.copyfile(mapper.regular_source(path, 64 * 1024**2), local)
        with Image.open(local, formats=('JPEG', 'PNG', 'WEBP')) as image:
            if image.width * image.height > 24_000_000 or image.getexif().get(274, 1) != 1:
                raise ValueError('Use upright mask images with normal EXIF orientation and at most 24 MP.')
            small = min(image.size) < 256
            if small and (min(image.size) < 128 or max(image.size) > 640):
                raise ValueError('Small mask images must be 128–640 pixels on both sides.')
            if small:
                target = inputs/f'{i:02d}.png'
                image.convert('RGB').resize((2*image.width, 2*image.height), Image.Resampling.BICUBIC).save(target)
            else:
                target = inputs/f'{i:02d}{path.suffix}'
                shutil.copyfile(local, target)
            rows.append({'source':mapper.source_record(local, 'image'), 'inputSha256':mapper.sha(target),
                         'width':image.width, 'height':image.height, 'doubledForTracking':small})
    save(job/'photos.json', rows)


def make_ledger(job, capture, cameras, cloud, rows):
    originals = [r['source'] for r in rows] if rows else capture['sources']
    sources = [{k:s[k] for k in ('name','kind','sha256')} for s in originals]
    frames = []
    prepared = {r['image']:r for r in capture['frames']}
    for pose in cameras['frames']:
        row = prepared[pose['image']]
        i = row['sourceIndex']
        image = camera_frames.file_record(job, job/'capture'/'frames'/row['image'],
                                          width=row['width'], height=row['height'])
        if image['sha256'] != pose['imageSha256']:
            raise ValueError('Prepared raster changed after registration.')
        camera, transform = pose['camera'], pose['cam_from_world']
        origin = {key:row.get(key) for key in ('sourceIndex','sourceWidth','sourceHeight','exifOrientation',
                                              'sourceToFramePixelCenter')}
        if rows:
            source = rows[i]
            if source['inputSha256'] != capture['sources'][i]['sha256'] or row['exifOrientation'] != 1:
                raise ValueError('SLAMer input differs from the staged photograph.')
            w, h = source['width'], source['height']
            if Path(sources[i]['name']).name != sources[i]['name']:
                raise ValueError('Invalid original image name.')
            image = camera_frames.file_record(job, job/'originals'/sources[i]['name'], width=w, height=h)
            if image['sha256'] != sources[i]['sha256']:
                raise ValueError('Original photo changed during registration.')
            # Camera calibration belongs to prepared pixels. Convert to original
            # centres including the half-pixel offset. No crops or EXIF rotations.
            fx, fy, cx, cy = camera['params']
            sx, sy = w/row['width'], h/row['height']
            camera = {**camera, 'params':[fx*sx, fy*sy, (cx+.5)*sx-.5, (cy+.5)*sy-.5]}
            origin.update(sourceWidth=w, sourceHeight=h, sourceToFramePixelCenter=np.eye(3).tolist())
        stamp = None if row['pts'] is None else {'pts':row['pts'], 'timeBase':row['timeBase']}
        key = camera_frames.frame_id(sources[i]['sha256'],image['sha256'],camera,transform)
        frames.append({'frame_id':key, 'image':image, 'origin':origin, 'timestamp':stamp,
                       'camera':camera, 'cam_from_world':transform})
    receipt = job/'output'/'reconstruction.json'
    save(receipt, {'schema':'brainsnn.reconstruction.v1','pipeline':'slamer-v2','sources':sources,
                   'captureSha256':capture['captureSha256'], 'metric_verified':False,
                   'cameraOutputSha256':mapper.sha(job/'run'/'slamer-v2'/'cameras.json'),
                   'photoPreparationSha256':mapper.sha(job/'photos.json') if rows else None})
    return camera_frames.write(job, {'schema':camera_frames.SCHEMA,'sources':sources,
        'reconstruction':camera_frames.file_record(job,receipt), 'clouds':[cloud],
        'frames':frames, 'metric_verified':False})


def reproject_masks(job, path, ledger, target):
    # A pose-dependent frame ID must never be inherited from another reconstruction.
    # Transfer only the RLE pixel masks, matching exact image bytes and dimensions.
    original, digest = semantic_instances._input(path)
    if (not isinstance(original, dict) or original.get('schema') != 'brainsnn.frame-masks.v1'
            or not isinstance(original.get('frames'),list) or not 2 <= len(original['frames']) <= 64):
        raise ValueError('Use a registered mask file for at least two original images.')
    registered = camera_frames.load_record(job)['frames']
    available = {r['image']['sha256']:r for r in registered}
    if len(available) != len(registered):
        raise ValueError('Ambiguous duplicate registered images.')
    rebound = []
    for frame in original['frames']:
        image_hash = frame.get('imageSha256') if isinstance(frame,dict) else None
        matched = available.pop(image_hash,None) if isinstance(image_hash,str) else None
        if not matched or any(matched['image'][k] != frame.get(k) for k in ('width','height')):
            raise ValueError('Every mask must match a distinct registered raster SHA-256 and dimensions.')
        rebound.append({'frameId':matched['frame_id'], 'imageSha256':image_hash,
                        'width':frame['width'], 'height':frame['height'], 'instances':frame.get('instances')})
    save(target, {'schema':'brainsnn.frame-masks.v1','producer':original.get('producer'),
                  'ledgerSha256':mapper.sha(ledger),'frames':rebound})
    return digest


def fuse(job, masks, weights, pitch):
    request = mapper.read_json(job/'alignment.json')
    capture = mapper.validate_capture(job/'capture')
    run = job/'run'
    result, cameras = mapper.completed_cameras(run, mapper.read_json(run/'run.json')['runs'][0], capture)
    if result['engine'] != 'slamer-v2' or result['cameras']['sha256'] != request['camerasSha256']:
        raise ValueError('Camera solution changed after alignment.')
    rows = mapper.read_json(job/'photos.json') if capture['sources'][0]['kind'] == 'image' else None
    name = request['cloud']
    if name not in ('dense.ply','points.ply'):
        raise ValueError('Unknown SLAMer source cloud.')
    output = job/'output'
    output.mkdir()
    shutil.copyfile(run/'slamer-v2'/name,output/name)
    record = camera_frames.file_record(job,output/name,coordinate_frame='colmap')
    if record['sha256'] != request['cloudSha256']:
        raise ValueError('Source cloud changed after alignment.')
    ledger = make_ledger(job,capture,cameras,record,rows)
    source = object_names._source_cloud_rows(job,record)
    alignment = request['alignment']
    scale = alignment['metresPerUnit']
    matrix = scale * np.array(alignment['worldToUpright'])
    xyz = source[:,:3] @ matrix[:,:3].T + matrix[:,3]
    points = np.column_stack((xyz, source[:,3:]))
    if request['radius'] is not None:
        points = points[np.linalg.norm(xyz,axis=1) <= request['radius']]
    handoff = job/'cloud.json'
    save(handoff, {'version':1,'kind':'colmap-sparse-point-cloud','source':name,'sourceFrame':'colmap',
          'coordinateFrame':'right-handed-y-up','units':'m','fromSource':matrix.tolist(),'points':points.tolist(),
          'scale':{'source':'user-measured','metresPerUnit':scale,'selfReported':True,'verified':False}})
    mask_file = job/'frame-masks.json'
    if masks:
        input_hash = reproject_masks(job,masks,ledger,mask_file)
    else:
        input_hash = None
        producer = 'Torchvision Mask R-CNN COCO_V1 SHA256 ' + instance_mask_detector.WEIGHT_SHA256 + ', score 0.75'
        frame_mask_source.generate_manifest(job,mask_file,producer=producer,
                                             detect=instance_mask_detector.detector(weights))
    instances = semantic_instances.build(job,handoff,mask_file)
    receipt = job/'instances.json'
    save(receipt, instances)
    if not instances['instances']:
        raise ValueError('No objects have enough cross-view mask support. Inspect instances.json or omit masks.')
    scene = object_scene.build(handoff,receipt,masks=mask_file,pitch=pitch)
    scene['capture'].update(originalMaskSha256=input_hash, generator=instances['maskInput']['producer'],
                            method='reprojected-masks' if masks else 'local-detector')
    save(job/'semantic-scene.json',scene)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--job',type=Path,required=True)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--photos',type=Path)
    mode.add_argument('--masks',type=Path)
    mode.add_argument('--weights',type=Path)
    parser.add_argument('--frames',type=int,default=32)
    parser.add_argument('--pitch',type=float,default=.03)
    args = parser.parse_args()
    if args.photos:
        stage(args.job,args.photos,args.frames)
    else:
        fuse(args.job,args.masks,args.weights,args.pitch)
