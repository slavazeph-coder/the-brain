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


def run(request, weights, max_frames=16):
    job, handoff, out = inputs(request)
    with tempfile.TemporaryDirectory(dir=out.parent) as directory:
        stage = Path(directory)
        cloud = stage/'arena-cloud.json'
        masks = stage/'frame-masks.json'
        shutil.copyfile(handoff,cloud)
        detector = instance_mask_detector.detector(weights)
        producer = 'Torchvision Mask R-CNN ResNet50 FPN COCO_V1 SHA256 '+instance_mask_detector.WEIGHT_SHA256+', score 0.75'
        frame_mask_source.generate_manifest(job,masks,detect=detector,producer=producer,max_frames=max_frames)
        result = semantic_instances.build(job,cloud,masks)
        if (result['source']['sourceSha256'] != sha256(cloud.read_bytes()).hexdigest()
                or result['maskInput']['sha256'] != sha256(masks.read_bytes()).hexdigest()):
            raise ValueError('Semantic evidence no longer matches the retained source files.')
        report = stage/'semantic-instances.json'
        report.write_text(json.dumps(result,separators=(',',':'),allow_nan=False))
        entries = [dict(name=p.name,kind='evidence') for p in (cloud,masks,report)]
        for entry in entries:
            (stage/entry['name']).replace(out/entry['name'])
        (out/'manifest.json').write_text(json.dumps({'artifacts':entries}))
        return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input-manifest',type=Path,required=True)
    parser.add_argument('--weights',type=Path,required=True)
    parser.add_argument('--max-frames',type=int,default=16)
    args = parser.parse_args()
    run(json.loads(args.input_manifest.read_bytes()),args.weights,args.max_frames)
