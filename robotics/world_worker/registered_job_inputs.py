"""Resolve an owner-bound camera reconstruction and cloud handed off by the worker."""
from pathlib import Path


def inputs(request):
    items = request.get('inputs',[])
    source = request.get('source',{})
    if request.get('schema')!='brainsnn.adapter.v1' or len(items)!=1 or items[0].get('kind')!='cloud':
        raise ValueError('Send one measured camera cloud.')
    if source.get('missing') or source.get('engine') not in ('colmap-sparse','colmap-dense-cpu','mapanything-apache','lingbot-map-stream'):
        raise ValueError('Bind the original completed camera reconstruction job on this worker.')
    handoff = Path(items[0]['path'])
    job = Path(source['path'])
    out = Path(request['output_dir'])
    if not all(p.is_absolute() for p in (handoff,job,out)) or handoff.is_symlink() or job.is_symlink() or out.is_symlink():
        raise ValueError('Expected regular worker-owned absolute paths.')
    if not handoff.is_file() or not (job/'output/camera-frames.json').is_file():
        raise ValueError('The retained camera ledger or cloud has expired.')
    if not out.is_dir() or any(out.iterdir()):
        raise ValueError('Expected an empty, fresh worker output directory.')
    return job,handoff,out
