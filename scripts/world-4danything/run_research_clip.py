"""Operator-run, noncommercial 4DAnything research pipeline.

Use a trusted, separately installed pinned upstream checkout and licensed local
weights. No HTTP endpoint, package installation, checkpoint download or public billing.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

from convert_preview import PIN, MIB, digest, convert, require

MAX_VIDEO=512*MIB

def command(args, cwd, timeout, env=None):
    subprocess.run([str(x) for x in args],cwd=cwd,timeout=timeout,check=True,env=env)

def verify_checkout(upstream):
    git=lambda *args:subprocess.check_output(["git","-C",str(upstream),*args],timeout=30,text=True).strip()
    require(git("rev-parse","HEAD")==PIN,"Pin the reviewed upstream revision before running.")
    require(not git("status","--porcelain","--untracked-files=no"),"Tracked upstream files must be clean.")
    submodules=git("submodule","status","--recursive").splitlines()
    require(not any(line.lstrip().startswith(("-","+","U")) for line in submodules),"Upstream submodules must be initialized at their pinned revisions.")

def frame_command(source,folder,fps,frames):
    # Fixed local inputs/outputs; decode only the bounded sampled clip.
    require(type(frames) is int and 2<=frames<=32 and type(fps) is int and 1<=fps<=30,
            "Choose 2–32 frames at 1–30 sampled FPS.")
    return ["ffmpeg","-nostdin","-v","error","-i",str(source),"-map","0:v:0","-an",
            "-vf",f"fps={fps},scale=854:854:force_original_aspect_ratio=decrease:force_divisible_by=2",
            "-frames:v",str(frames),"-start_number","0",str(folder/"%04d.png")]

def run(source,upstream,python,out,*,fps=8,frames=16,prompt=None,research_consent=False):
    require(research_consent is True,"Explicit noncommercial research and upstream weight/input rights confirmation required.")
    source=Path(source).absolute();upstream=Path(upstream).resolve();out=Path(out).absolute()
    require(source.suffix.lower() in (".mp4",".mov",".avi",".mkv",".webm"),"Use a supported local video.")
    require(not out.exists() and not out.is_symlink(),"Use a new job directory.")
    require(prompt is None or (isinstance(prompt,str) and 0<len(prompt)<=128),"Use a short optional object prompt.")
    frame_command(source,out,fps,frames)
    verify_checkout(upstream)
    # Require local checkpoint files, but do not open untrusted checkpoints in this wrapper.
    for path in ("checkpoints/4danything/ss.pt","checkpoints/4danything/slat.pt","checkpoints/4danything/decoder.pt"):
        require((upstream/path).is_file(),"Missing operator-installed checkpoint: "+path)
    source_sha=digest(source,MAX_VIDEO)
    python=Path(python).absolute()
    env={**os.environ,"HF_HUB_OFFLINE":"1","TRANSFORMERS_OFFLINE":"1"}
    probe=subprocess.check_output([str(python),"-c",
        "import torch,json; assert torch.cuda.is_available(), 'CUDA required'; p=torch.cuda.get_device_properties(0); print(json.dumps({'device':p.name,'memoryBytes':p.total_memory,'cuda':torch.version.cuda}))"],
        cwd=upstream,env=env,timeout=60,text=True)
    hardware=json.loads(probe.strip().splitlines()[-1])
    require(hardware["memoryBytes"]>=23*1024**3,"Upstream documents a 24 GB class GPU minimum; no CPU fallback.")
    out.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent,prefix=".4d-research-") as scratch:
        stage=Path(scratch)
        local=stage/("source"+source.suffix.lower())
        shutil.copyfile(source,local)
        require(digest(local,MAX_VIDEO)==source_sha and digest(source,MAX_VIDEO)==source_sha,"Source changed during staging.")
        folder=stage/"sampled";folder.mkdir()
        command(frame_command(local,folder,fps,frames),stage,120)
        samples=sorted(folder.glob("*.png"))
        require(2<=len(samples)<=frames,"Insufficient sampled video frames.")
        sample_receipts=[{"name":f.name,"sha256":digest(f,8*MIB)} for f in samples]
        clip=stage/"clip"
        args=[python,"inference/precompute.py","--input",folder,"--out",clip,
              "--num-frames",str(len(samples)),"--long-side","854","--pointmap-model","vggt_omega"]
        if prompt: args.extend(["--prompt",prompt])
        command(args,upstream,1800,env)
        command([python,"inference/infer.py","--out",clip],upstream,3600,env)
        require(all(digest(folder/s["name"],8*MIB)==s["sha256"] for s in sample_receipts),"Sampled source frames changed.")
        # Both exports must independently verify the retained row correspondence.
        object_preview=convert(clip,stage/"object-preview",fps=fps,space="object")
        camera_preview=convert(clip,stage/"camera-preview",fps=fps,space="camera")
        receipt={"schema":"brainsnn.4danything.research-run.v1","upstreamRevision":PIN,
                 "sourceVideoSha256":source_sha,"sampledFps":fps,"sampledFrames":sample_receipts,
                 "timingBasis":"ffmpeg resampled clip; not original sensor timestamps",
                 "hardware":hardware,"inferenceProcessCompleted":True,"metricVerified":False,
                 "commercialUseAuthorized":False,"objectPreviewMetadataSha256":object_preview["metadataSha256"],
                 "cameraPreviewMetadataSha256":camera_preview["metadataSha256"]}
        (stage/"run.json").write_text(json.dumps(receipt,indent=2,allow_nan=False)+"\n")
        local.unlink()
        # Reserve destination exclusively; preserve full native outputs and the
        # two bounded viewer bundles. No overwrite of any prior customer job.
        out.mkdir()
        try:
            for name in ("sampled","clip","object-preview","camera-preview","run.json"):
                shutil.move(str(stage/name),str(out/name))
        except BaseException:
            shutil.rmtree(out)
            raise
    return receipt

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--source",type=Path,required=True)
    p.add_argument("--upstream",type=Path,required=True)
    p.add_argument("--python",type=Path,required=True,help="Absolute Python executable in the trusted upstream environment")
    p.add_argument("--out",type=Path,required=True)
    p.add_argument("--fps",type=int,default=8)
    p.add_argument("--frames",type=int,default=16)
    p.add_argument("--prompt")
    p.add_argument("--confirm-noncommercial-research-rights",action="store_true")
    a=p.parse_args()
    print(json.dumps(run(a.source,a.upstream,a.python,a.out,fps=a.fps,frames=a.frames,prompt=a.prompt,
                         research_consent=a.confirm_noncommercial_research_rights),indent=2))
