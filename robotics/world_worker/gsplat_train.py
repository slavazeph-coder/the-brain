"""Operator-only, pinned gsplat CUDA training from a retained COLMAP workspace.

No installation, remote upload, public worker grant, or live robot interface.
Run in a reviewed private GPU environment with all dependencies/weights installed.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time

REVISION = '937e29912570c372bed6747a5c9bf85fed877bae'  # gsplat 1.5.3
MAX_IMAGES = 300
MAX_INPUT_BYTES = 2 * 1024**3


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def command(checkout, data, output, steps, factor):
    if not 100 <= steps <= 30000 or factor not in (1, 2, 4, 8):
        raise ValueError('Training budget out of range.')
    return [sys.executable, str(checkout/'examples/simple_trainer.py'), 'default',
            '--data-dir', str(data), '--data-factor', str(factor),
            '--result-dir', str(output), '--max-steps', str(steps),
            '--test-every', '8', '--eval-steps', str(steps), '--save-steps', str(steps),
            '--ply-steps', str(steps), '--save-ply', '--disable-viewer', '--disable-video',
            '--no-normalize-world-space']


def verify_checkout(checkout):
    sha = subprocess.check_output(['git','rev-parse','HEAD'], cwd=checkout, text=True).strip()
    if sha != REVISION:
        raise ValueError(f'Expected gsplat revision {REVISION}, got {sha}.')
    if subprocess.check_output(['git','status','--porcelain','--untracked-files=no'],cwd=checkout,text=True).strip():
        raise ValueError('Reviewed checkout has modified tracked files.')
    if not (checkout/'examples/simple_trainer.py').is_file():
        raise ValueError('Missing pinned trainer.')


def ply_count(path):
    if not path.is_file() or path.is_symlink() or path.stat().st_size > 2*1024**3:
        raise ValueError('Missing or oversized trained PLY.')
    with path.open('rb') as f:
        head = f.read(64*1024)
    end = head.find(b'end_header\n')
    if end < 0:
        raise ValueError('Invalid trained PLY header.')
    header = head[:end].decode('ascii').splitlines()
    if header[:2] != ['ply','format binary_little_endian 1.0']:
        raise ValueError('Expected standard binary Gaussian PLY.')
    entries = [line for line in header if line.startswith('element ')]
    if len(entries) != 1 or not re.fullmatch(r'element vertex [1-9][0-9]*',entries[0]):
        raise ValueError('Invalid Gaussian vertex declaration.')
    count = int(entries[0].split()[-1])
    props = [line.split()[-1] for line in header if line.startswith('property float ')]
    required = {'x','y','z','f_dc_0','f_dc_1','f_dc_2','opacity','scale_0','scale_1','scale_2','rot_0','rot_1','rot_2','rot_3'}
    if not required <= set(props) or len(set(props)) != len(props):
        raise ValueError('Missing standard Gaussian fields.')
    if path.stat().st_size != end + len(b'end_header\n') + 4*count*len(props):
        raise ValueError('PLY payload length differs from vertex declaration.')
    return count


def stage_colmap(workspace, data, factor):
    import pycolmap
    chosen = (workspace/'sparse/selected.txt').read_text().strip()
    if not re.fullmatch(r'[0-9]{1,6}',chosen):
        raise ValueError('Invalid selected model index.')
    model_path = workspace/'sparse'/chosen
    model = pycolmap.Reconstruction(str(model_path))
    images = [model.images[i].name for i in model.reg_image_ids()]
    if not 10 <= len(images) <= MAX_IMAGES or len(images)!=len(set(images)) or model.num_points3D()<30:
        raise ValueError('Need 10–300 registered images and >=30 SfM points.')
    files = []
    for name in sorted(images):
        if Path(name).name != name or name in ('.','..') or Path(name).suffix.lower() != '.jpg':
            raise ValueError('Only flat prepared JPEG names accepted.')
        p = workspace/'images'/name
        if not p.is_file() or p.is_symlink():
            raise ValueError('Registered image missing.')
        files.append((p, data/'images'/name))
    for name in ('cameras.bin','images.bin','points3D.bin'):
        p = model_path/name
        if not p.is_file() or p.is_symlink():
            raise ValueError('Selected model missing binary component.')
        files.append((p,data/'sparse/0'/name))
    # Preserve optional rig/frame files for compatible COLMAP versions.
    for name in ('rigs.bin','frames.bin'):
        p=model_path/name
        if p.is_file() and not p.is_symlink():files.append((p,data/'sparse/0'/name))
    if sum(p.stat().st_size for p,_ in files)>MAX_INPUT_BYTES:
        raise ValueError('Training input exceeds 2 GiB.')
    records=[]
    for src,dst in files:
        dst.parent.mkdir(parents=True,exist_ok=True)
        shutil.copyfile(src,dst)
        records.append({'name':str(dst.relative_to(data)), 'bytes':dst.stat().st_size,'sha256':digest(dst)})
    if factor > 1:
        # The pinned upstream parser requires images_FACTOR to exist before it
        # creates its resized PNG copies from the original JPEGs. Hard-link only
        # the private staging copies, not the user's retained worker files.
        scaled = data/f'images_{factor}'
        scaled.mkdir()
        for name in images:
            os.link(data/'images'/name, scaled/name)
    return records


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--workspace',type=Path,required=True,help='Retained colmap-work with images and selected sparse model')
    p.add_argument('--gsplat-checkout',type=Path,required=True)
    p.add_argument('--out',type=Path,required=True)
    p.add_argument('--steps',type=int,default=7000)
    p.add_argument('--factor',type=int,default=4)
    p.add_argument('--timeout',type=int,default=3600)
    args=p.parse_args()
    workspace,checkout,out=(v.resolve() for v in (args.workspace,args.gsplat_checkout,args.out))
    if not 60<=args.timeout<=14400:raise ValueError('Timeout out of range.')
    command(checkout,Path('/unused'),out,args.steps,args.factor)
    verify_checkout(checkout)
    import torch, gsplat
    if gsplat.__version__ != '1.5.3' or not torch.cuda.is_available():
        raise RuntimeError('Pinned gsplat 1.5.3 and CUDA runtime required.')
    if out.exists():raise ValueError('Output directory must not exist.')
    out.mkdir(parents=True)
    start=time.monotonic()
    with tempfile.TemporaryDirectory(prefix='brainsnn-gsplat-') as tmp:
        data=Path(tmp)/'capture'
        inputs=stage_colmap(workspace,data,args.factor)
        cmd=command(checkout,data,out,args.steps,args.factor)
        env={**os.environ,'HF_HUB_OFFLINE':'1','TRANSFORMERS_OFFLINE':'1'}
        with (out/'training.log').open('w') as log:
            subprocess.run(cmd,cwd=checkout/'examples',env=env,stdout=log,stderr=subprocess.STDOUT,
                           check=True,timeout=args.timeout)
    trained=out/'ply'/f'point_cloud_{args.steps-1}.ply'
    count=ply_count(trained)
    receipt={'schema':'brainsnn.gsplat-training.v1','revision':REVISION,'inputFiles':inputs,
             'steps':args.steps,'downsample':args.factor,'testEvery':8,'elapsedSeconds':time.monotonic()-start,
             'gpu':torch.cuda.get_device_name(0),'torchVersion':torch.__version__,
             'artifact':{'name':str(trained.relative_to(out)),'bytes':trained.stat().st_size,
                         'sha256':digest(trained),'gaussians':count},
             'visualOnly':True,'metricVerified':False,'collisionValidated':False}
    (out/'brainsnn-training.json').write_text(json.dumps(receipt,indent=2,allow_nan=False)+'\n')
    print(json.dumps(receipt,allow_nan=False))

if __name__=='__main__':main()
