"""Build a private-only adapter profile after the native mesh runtime is qualified."""
import argparse
import json
from pathlib import Path

ENGINE = 'registered-visual-mesh'
RUNTIME = Path('/opt/registered-mesh')
MODEL = Path('/opt/brainsnn-models/depth-anything-v2-small.onnx')


def profile(base, receipt, executable, model, blender):
    if (receipt.get('schema')!='brainsnn.registered-mesh-runtime.v1' or
        receipt.get('inferenceExecuted') is not True or
        receipt.get('fixtureOnly') is not True or
        not all(Path(p).is_absolute() for p in (executable,model,blender))):
        raise ValueError('Registered mesh runtime requires a qualified pinned model and absolute paths.')
    if not isinstance(base,list) or len(base)>=16 or any(row.get('id')==ENGINE for row in base):
        raise ValueError('Cannot append duplicate or over-budget mesh adapter.')
    return [*base,dict(id=ENGINE,label='Registered textured visual mesh (private CPU operator)',
        enabled=True,license_reviewed=True,input_kinds=['cloud'],max_inputs=1,
        timeout_seconds=3600,source_job=True,
        command=[str(executable),'/app/robotics/world_worker/registered_mesh_job.py',
                 '--input-manifest','{input_manifest}','--blender',str(blender),'--depth-model',str(model)])]


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--base',type=Path,required=True)
    args=p.parse_args()
    exe=RUNTIME/'bin/python'
    receipt=RUNTIME/'qualification.json'
    blender=Path('/app/robotics/world_worker/deploy/railway/blender')
    for item in (exe,receipt,MODEL,blender):
        if not item.is_file():
            raise SystemExit('Registered mesh runtime is not provisioned: '+str(item))
    print(json.dumps(profile(json.loads(args.base.read_text()),json.loads(receipt.read_text()),exe,MODEL,blender)))


if __name__=='__main__':
    main()
