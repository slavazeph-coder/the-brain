"""Operator-only actual CUDA qualification; never a shared GPU service or a simulator certification.

Uses an authored moving-point projection and exact CPU/GPU occupancy comparison.
No customer data, model downloads, network, arbitrary commands, or CPU fallback.
"""
import argparse
import json
import time
from pathlib import Path

def projected_counts(torch, device, points, phase, size):
    # Integer synthetic motion permits exact CPU/GPU comparisons.
    x=(points[:,0]+phase)%size
    y=(points[:,1]+2*phase)%size
    idx=y*size+x
    return torch.zeros(size*size,dtype=torch.int64,device=device).scatter_add_(0,idx,torch.ones_like(idx))

def qualify(*,frames=16,points=65536,device_index=0):
    if (type(frames) is not int or type(points) is not int or type(device_index) is not int
            or not 2<=frames<=64 or not 1024<=points<=262144 or not 0<=device_index<=15):
        raise ValueError("Out of bounded test range.")
    try:
        import torch
    except ImportError as error:
        raise RuntimeError("CUDA PyTorch unavailable; no qualification or CPU fallback.") from error
    if not torch.cuda.is_available() or device_index>=torch.cuda.device_count():
        raise RuntimeError("Real CUDA device unavailable; no qualification or CPU fallback.")
    device=torch.device("cuda",device_index)
    props=torch.cuda.get_device_properties(device)
    cpu=torch.arange(points,dtype=torch.int64)
    coords=torch.stack((cpu%251,(cpu//251)%241),dim=1)
    gpu=coords.to(device)
    size=256
    torch.cuda.synchronize(device)
    torch.cuda.reset_peak_memory_stats(device)
    elapsed=[];mismatch=0
    for i in range(frames):
        expected=projected_counts(torch,"cpu",coords,i,size)
        torch.cuda.synchronize(device)
        start=time.perf_counter()
        actual=projected_counts(torch,device,gpu,i,size)
        torch.cuda.synchronize(device)
        elapsed.append((time.perf_counter()-start)*1000)
        mismatch+=int(torch.count_nonzero(actual.cpu()!=expected).item())
    if mismatch:
        raise RuntimeError("CUDA projection did not match the authored CPU reference.")
    return {"schema":"brainsnn.cuda-visual-probe.v1","device":props.name,
            "deviceMemoryBytes":props.total_memory,"cudaVersion":torch.version.cuda,
            "torchVersion":str(torch.__version__),"frames":frames,"pointsPerFrame":points,
            "imageDimensions":[size,size],"frameMs":elapsed,
            "meanFrameMs":sum(elapsed)/len(elapsed),"mismatchedPixels":mismatch,
            "timingScope":"Synchronized authored CUDA projection including allocations; first frame is cold; not an engine benchmark",
            "deviceIndex":device_index,
            "peakAllocatedBytes":torch.cuda.max_memory_allocated(device),
            "cudaExecuted":True,"workload":"authored integer moving-point occupancy projection",
            "renderEngineQualified":False,"modelInferenceQualified":False,
            "dedicatedTenantIsolationVerified":False,"physicalValidation":False}

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--out",type=Path,required=True)
    p.add_argument("--frames",type=int,default=16)
    p.add_argument("--points",type=int,default=65536)
    p.add_argument("--device",type=int,default=0)
    a=p.parse_args()
    if a.out.exists() or a.out.is_symlink():
        p.error("Choose a fresh output file.")
    r=qualify(frames=a.frames,points=a.points,device_index=a.device)
    with a.out.open("x") as f:
        json.dump(r,f,indent=2,allow_nan=False)
        f.write("\n")
    print(json.dumps(r,indent=2))
