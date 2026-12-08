"""Explicit operator CLI. Jobs run locally, no arbitrary execution interface."""
from __future__ import annotations

import argparse
from importlib.metadata import version
import json
import platform
from pathlib import Path
import sys
from .contracts import MAX_JSON, require, digest, sha, parse, read_file, file_hash, receipt, output_dir, write_json, json_bytes, verify_receipt


def inventory(root):
    root=Path(root)
    out={}
    total=0
    for path in sorted(root.rglob("*")):
        require(not path.is_symlink(),"Symlink output rejected")
        if path.is_dir():continue
        require(len(out)<4096 and path.is_file(),"Output inventory limit")
        name=path.relative_to(root).as_posix()
        if name=="receipt.json":continue
        info=file_hash(path,1024**3);total+=info["bytes"]
        require(total<=2*1024**3,"Output byte budget")
        out[name]=info
    return out


def verify_job(root, expected=None):
    root=Path(root)
    raw=read_file(root/"receipt.json",MAX_JSON)
    if expected is not None:require(digest(raw)==sha(expected),"Receipt digest mismatch")
    data=verify_receipt(parse(raw))
    require(data["result"].get("artifactInventory")==inventory(root),"Output inventory mismatch")
    require(file_hash(root/"request.json",MAX_JSON)["sha256"]==data["requestSha256"],"Exact request digest mismatch")
    return {"integrityValid":True,"receiptSha256":digest(raw),"operation":data["operation"],"externallyPinnedReceipt":expected is not None,"reviewRequired":True,
            "executionAttested":False,"hardwareCommandsAllowed":False,"physicalValidated":False}


def run_job(args):
    raw=read_file(args.request,MAX_JSON);req=parse(raw)
    with output_dir(args.out) as stage:
        (stage/"request.json").write_bytes(raw)
        operation=args.command
        if operation=="weather-train":
            from .weather import train
            result=train(req)
            write_json(stage/"weather-model.json",result["model"])
        elif operation=="weather-predict":
            from .weather import predict
            model=parse(read_file(args.model,MAX_JSON))
            result=predict(model,req)
            write_json(stage/"environment-grid.json",result)
        elif operation=="closed-loop":
            import numpy as np
            from robotics.world_worker.mesh_views import load_mesh
            from .closed_loop import run_study
            triangles,source=load_mesh(args.mesh)
            require(source["sha256"]==req.get("meshSha256"),"GLB hash mismatch")
            result,frames=run_study(req,triangles)
            for i,(_,depth) in enumerate(frames):
                np.save(stage/f"depth-{i:03d}.npy",depth.astype("<f4"),allow_pickle=False)
        elif operation=="gaussian":
            from .gaussian import execute
            result=execute(req,args.frames,stage)
        elif operation=="loop-gaussian":
            from .gaussian import execute,loop_views
            bound=loop_views(req,read_file(args.loop_report,MAX_JSON))
            write_json(stage/"bound-views.json",bound)
            result=execute(bound,args.frames,stage)
            result.update(loopReportSha256=req["loopReportSha256"],simulatedPoseSource=True,neuralClosedLoopPolicyExecuted=False)
        elif operation=="semantic":
            from .semantic import infer
            result=infer(req,args.image,args.model,args.device)
            write_json(stage/"semantic-advice.json",result["advice"])
        elif operation=="city-import":
            from .city import run_pipeline
            result=run_pipeline(req,args.source,args.checkout,stage)
        elif operation=="city-query":
            from .city import query
            result=query(req)
        elif operation=="engineering":
            from robotics.engineering import run
            result=run(raw,stage/"engineering")
        else:raise ValueError("Unsupported job")
        write_json(stage/"result.json",result)
        output=receipt(operation,digest(raw),{"artifactInventory":inventory(stage),"resultFile":"result.json"},python=platform.python_version())
        write_json(stage/"receipt.json",output)
        verify_job(stage)
    return verify_job(args.out)


def main(argv=None):
    p=argparse.ArgumentParser(description=__doc__)
    sub=p.add_subparsers(dest="command",required=True)
    sub.add_parser("catalog")
    prep=sub.add_parser("prepare-vlm");prep.add_argument("--out",type=Path,required=True);prep.add_argument("--accept-model-terms",action="store_true")
    check=sub.add_parser("verify");check.add_argument("directory",type=Path);check.add_argument("--expected-receipt-sha256")
    bridge=sub.add_parser("serve-grace");bridge.add_argument("--root",type=Path,required=True);bridge.add_argument("--registry",type=Path,required=True);bridge.add_argument("--port",type=int,default=8769)
    review=sub.add_parser("review-proposal");review.add_argument("proposal",type=Path);review.add_argument("--expected-proposal-sha256",required=True);review.add_argument("--root",type=Path,required=True);review.add_argument("--registry",type=Path,required=True);review.add_argument("--out",type=Path,required=True)
    viewer=sub.add_parser("serve-city");viewer.add_argument("--tiles",type=Path,required=True);viewer.add_argument("--cesium",type=Path,required=True);viewer.add_argument("--port",type=int,default=8770)
    for name,params in (("weather-train",()),("weather-predict",("model",)),("closed-loop",("mesh",)),("gaussian",("frames",)),("loop-gaussian",("frames","loop-report")),("semantic",("image","model")),("city-import",("source","checkout")),("city-query",()),("engineering",())):
        q=sub.add_parser(name);q.add_argument("request",type=Path);q.add_argument("--out",type=Path,required=True)
        for param in params:q.add_argument("--"+param,type=Path,required=True)
        if name=="semantic":q.add_argument("--device",choices=("cpu","cuda"),default="cpu")
    args=p.parse_args(argv)
    try:
        if args.command=="catalog":
            from .gateway import catalog
            result=catalog()
        elif args.command=="prepare-vlm":
            require(args.accept_model_terms,"Explicit model-card terms acceptance required")
            from .semantic import prepare
            result=prepare(args.out)
        elif args.command=="verify":result=verify_job(args.directory,args.expected_receipt_sha256)
        elif args.command=="serve-grace":
            from .gateway import serve
            serve(args.root,parse(read_file(args.registry,1024*1024)),args.port);return 0
        elif args.command=="review-proposal":
            from .gateway import Registry,reviewed_request
            registry=Registry(args.root,parse(read_file(args.registry,1024*1024)))
            result=reviewed_request(registry,parse(read_file(args.proposal,65536)),args.expected_proposal_sha256)
            with output_dir(args.out) as stage:
                write_json(stage/"review.json",result);write_json(stage/"approved-request.json",result["request"])
        elif args.command=="serve-city":
            from .city_viewer import serve
            serve(args.tiles,args.cesium,args.port);return 0
        else:result=run_job(args)
        print(json.dumps(result,indent=2,ensure_ascii=False,allow_nan=False));return 0
    except (ValueError,OSError,KeyError,TypeError,RuntimeError,ImportError) as exc:
        print(f"Native qualification refused: {type(exc).__name__}: {exc}",file=sys.stderr)
        return 1


if __name__=="__main__":
    raise SystemExit(main())
