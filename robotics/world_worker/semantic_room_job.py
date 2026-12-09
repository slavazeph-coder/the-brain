"""Generate a reviewable labeled room from a private worker's registered source images."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import shutil
import sys
import tempfile

if __package__ in (None,''):
    sys.path.insert(0,str(Path(__file__).resolve().parents[2]))

from robotics.world_worker import frame_mask_source, instance_mask_detector, semantic_instances
from robotics.world_worker.registered_job_inputs import inputs


def run(request, weights, max_frames=16, *, small_objects=False, labels=None, tile=512, calls=16, pixels=32_000_000):
    job, handoff, out = inputs(request)
    with tempfile.TemporaryDirectory(dir=out.parent) as directory:
        stage = Path(directory)
        cloud = stage/'arena-cloud.json'
        masks = stage/'frame-masks.json'
        shutil.copyfile(handoff,cloud)
        extras=[]
        if small_objects:
            from robotics.world_worker import dense_object_recovery as dense
            # Select the same source-bound ledger frames as the existing mask stage.
            import numpy as np
            views=dense.camera_frames.load_record(job)['frames']
            if type(max_frames) is not int or not 2 <= max_frames <= 16 or len(views)<2:
                raise ValueError('Dense fusion requires 2–16 registered frames.')
            chosen=[views[i]['frame_id'] for i in np.linspace(0,len(views)-1,min(max_frames,len(views)),dtype=int)]
            dense_path=stage/'dense-object-evidence.json'
            producer='Mask R-CNN COCO_V1 '+instance_mask_detector.WEIGHT_SHA256+' score 0.75; native-resolution crops'
            scored=instance_mask_detector.scored_detector(weights,.75,max_detections=96)
            receipt=dense.build_job(job,dense_path,scored,producer,chosen,tile=tile,max_calls=calls,pixel_budget=pixels,labels=labels)
            # Transfer exact source-pixel masks in order, with no silent count truncation.
            by_frame={f['frameId']:f for f in receipt['frames']}
            # Existing manifest generator re-verifies exact source image bytes.
            sequence=iter(chosen)
            def enhanced(image):
                f=by_frame[next(sequence)]
                if image.size!=(f['width'],f['height']):
                    raise ValueError('Dense mask source dimensions changed.')
                yield from dense.fusion_masks(f)
            mask_manifest=frame_mask_source.generate_manifest(job,masks,detect=enhanced,producer=producer,
                                                               max_frames=max_frames,frame_ids=chosen)
            if mask_manifest['ledgerSha256']!=receipt['ledgerSha256'] or any(
                f['imageSha256']!=by_frame[f['frameId']]['imageSha256'] for f in mask_manifest['frames']):
                raise ValueError('Dense evidence source changed before semantic fusion.')
            extras.append(dense_path)
        else:
            detector = instance_mask_detector.detector(weights)
            producer = 'Torchvision Mask R-CNN ResNet50 FPN COCO_V1 SHA256 '+instance_mask_detector.WEIGHT_SHA256+', score 0.75'
            frame_mask_source.generate_manifest(job,masks,detect=detector,producer=producer,max_frames=max_frames)
        result = semantic_instances.build(job,cloud,masks)
        if (result['source']['sourceSha256'] != sha256(cloud.read_bytes()).hexdigest()
                or result['maskInput']['sha256'] != sha256(masks.read_bytes()).hexdigest()):
            raise ValueError('Semantic evidence no longer matches the retained source files.')
        report = stage/'semantic-instances.json'
        report.write_text(json.dumps(result,separators=(',',':'),allow_nan=False))
        if small_objects:
            # Every unassociated mask remains a request to inspect, not an
            # invented object/absence claim. Keep explicit mask and source hashes.
            matched={(v['frameId'],v['maskId']) for item in result['instances'] for v in item['views']}
            requests=[]
            for f in mask_manifest['frames']:
                for m in f['instances']:
                    if (f['frameId'],m['id']) not in matched:
                        requests.append({'frameId':f['frameId'],'imageSha256':f['imageSha256'],'maskId':m['id'],
                                         'label':m['label'],'action':'request-independent-view-or-reviewed-depth',
                                         'reason':'No published multi-view source-point membership.'})
            gap=stage/'object-recovery-review.json'
            dense.atomic_json(gap,{'schema':'brainsnn.object-recovery-review.v1',
                  'denseSha256':sha256(dense_path.read_bytes()).hexdigest(),
                  'maskSha256':result['maskInput']['sha256'],'semanticSha256':sha256(report.read_bytes()).hexdigest(),
                  'requests':requests,'metricVerified':False,'dispatchAllowed':False})
            extras.append(gap)
        entries = [dict(name=p.name,kind='evidence') for p in (cloud,masks,report,*extras)]
        for entry in entries:
            (stage/entry['name']).replace(out/entry['name'])
        (out/'manifest.json').write_text(json.dumps({'artifacts':entries}))
        return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input-manifest',type=Path,required=True)
    parser.add_argument('--weights',type=Path,required=True)
    parser.add_argument('--max-frames',type=int,default=16)
    parser.add_argument('--small-objects',action='store_true',help='Opt-in source-resolution crop review')
    parser.add_argument('--label',action='append',help='Restrict dense candidate vocabulary')
    parser.add_argument('--tile',type=int,default=512)
    parser.add_argument('--calls',type=int,default=16)
    parser.add_argument('--pixels',type=int,default=32_000_000)
    args = parser.parse_args()
    run(json.loads(args.input_manifest.read_bytes()),args.weights,args.max_frames,
        small_objects=args.small_objects,labels=args.label,tile=args.tile,calls=args.calls,pixels=args.pixels)
