"""Real local SmolVLM inference with pinned safetensors and review-only output."""
from __future__ import annotations

from importlib.metadata import version
import os
from pathlib import Path
import time
from .contracts import require, fields, text, sha, file_hash, read_file, parse, digest, write_json, json_bytes

MODEL="HuggingFaceTB/SmolVLM2-500M-Video-Instruct"
REVISION="7b375e1b73b11138ff12fe22c8f2822d8fe03467"
FILES=("added_tokens.json","chat_template.json","config.json","generation_config.json","merges.txt",
       "model.safetensors","preprocessor_config.json","processor_config.json","special_tokens_map.json",
       "tokenizer.json","tokenizer_config.json","vocab.json")
PROMPT="Describe only visible non-personal objects in this image in one short sentence. Do not identify people, infer their identity, health or intent, estimate distances, give instructions, or invent details. Say unknown when unsure."


def inventory(model_dir):
    root=Path(model_dir).resolve(strict=True)
    require(root.is_dir(),"Model directory required")
    result={}
    for name in FILES:
        result[name]=file_hash(root/name,3*1024**3 if name=="model.safetensors" else 32*1024**2)
    # Disallow unreviewed root model/config overrides and pickle or code files.
    actual={p.name for p in root.iterdir() if p.is_file() or p.is_symlink()}
    require(actual<=set(FILES)|{"README.md",".gitattributes","brainsnn-model.json"},"Unexpected model directory files")
    config=parse(read_file(root/"config.json",1024*1024))
    require(config.get("model_type")=="smolvlm" and not config.get("auto_map"),"Unexpected model architecture or remote code")
    return result


def prepare(model_dir):
    """Explicit operator action; downloads only public model files from the immutable revision."""
    from huggingface_hub import snapshot_download
    root=Path(model_dir)
    require(not root.exists(),"Use a new model destination")
    snapshot_download(repo_id=MODEL,revision=REVISION,local_dir=str(root),allow_patterns=list(FILES),token=False)
    record={"schema":"brainsnn.smolvlm-snapshot.v1","model":MODEL,"revision":REVISION,"files":inventory(root),
            "license":"Apache-2.0; model-card use restrictions remain"}
    write_json(root/"brainsnn-model.json",record)
    return record


def verify_model(model_dir):
    root=Path(model_dir)
    record=parse(read_file(root/"brainsnn-model.json",1024*1024))
    fields(record,{"schema","model","revision","files","license"})
    require(record["schema"]=="brainsnn.smolvlm-snapshot.v1" and record["model"]==MODEL and record["revision"]==REVISION,"Unpinned model snapshot")
    require(record["files"]==inventory(root),"Model snapshot file integrity mismatch")
    return record


def infer(request, image_path, model_dir, device="cpu"):
    fields(request,{"schema","graphSha256","frameSha256","purpose","authorizedNonPersonalImage","capturedAtMs"})
    require(request["schema"]=="brainsnn.local-semantic-request.v1" and request["purpose"]=="offline-non-safety-critical-annotation" and request["authorizedNonPersonalImage"] is True,"Only authorized non-personal offline annotation is supported")
    sha(request["graphSha256"]);sha(request["frameSha256"])
    require(type(request["capturedAtMs"]) is int and 0<=request["capturedAtMs"]<=9_000_000_000_000_000,"Invalid declared frame time")
    raw=read_file(image_path,8*1024**2);require(digest(raw)==request["frameSha256"],"Exact frame hash mismatch")
    model_receipt=verify_model(model_dir)
    require(device in ("cpu","cuda"),"Explicit CPU or CUDA device required")
    # Local files only. No remote code, remote prompts or automatic fallback.
    os.environ["HF_HUB_OFFLINE"]="1";os.environ["TRANSFORMERS_OFFLINE"]="1"
    import io
    from PIL import Image
    import torch
    from transformers import AutoProcessor,AutoModelForImageTextToText
    if device=="cuda":require(torch.cuda.is_available(),"CUDA requested but unavailable")
    with Image.open(io.BytesIO(raw)) as image:
        require(image.format in ("PNG","JPEG") and 1<=image.width<=4096 and 1<=image.height<=4096 and image.width*image.height<=8_388_608,"Bounded PNG/JPEG required")
        image=image.convert("RGB")
        image.thumbnail((768,768))
    dtype=torch.bfloat16 if device=="cuda" and torch.cuda.is_bf16_supported() else torch.float16 if device=="cuda" else torch.float32
    processor=AutoProcessor.from_pretrained(str(model_dir),local_files_only=True,trust_remote_code=False)
    model=AutoModelForImageTextToText.from_pretrained(str(model_dir),local_files_only=True,trust_remote_code=False,use_safetensors=True,
                                                     torch_dtype=dtype,attn_implementation="eager").to(device).eval()
    prompt=processor.apply_chat_template([{"role":"user","content":[{"type":"image"},{"type":"text","text":PROMPT}]}],add_generation_prompt=True,tokenize=False)
    inputs=processor(text=prompt,images=[image],return_tensors="pt")
    inputs={key:value.to(device,dtype=dtype) if value.is_floating_point() else value.to(device) for key,value in inputs.items()}
    if device=="cuda":torch.cuda.synchronize()
    start=time.perf_counter()
    with torch.inference_mode():outputs=model.generate(**inputs,max_new_tokens=48,do_sample=False)
    if device=="cuda":torch.cuda.synchronize()
    latency=(time.perf_counter()-start)*1000
    generated=outputs[0,inputs["input_ids"].shape[-1]:]
    caption=" ".join(processor.decode(generated,skip_special_tokens=True).split())[:500]
    require(caption.strip() and len(generated)>0,"Model produced no usable text")
    advisory={"schema":"brainsnn.semantic-advice.v1","frameSha256":request["frameSha256"],"graphSha256":request["graphSha256"],
              "model":MODEL+"@"+REVISION,"observations":[{"sourceId":None,"description":caption,
              "suggestedReview":"Verify the unanchored model hypothesis against the authorized frame."}]}
    return {"schema":"brainsnn.local-semantic-report.v1","advice":advisory,"modelManifestSha256":digest(json_bytes(model_receipt)),
            "runtime":{"transformers":version("transformers"),"torch":torch.__version__,"device":device,"generationMs":latency,"generatedTokens":len(generated),
            "gpu":torch.cuda.get_device_name() if device=="cuda" else None},
            "modelExecutionPerformed":True,"frameAcquisitionVerified":False,"identityAnchored":False,
            "geometryChanged":False,"reviewRequired":True,"physicalValidated":False,"hardwareCommandsAllowed":False}
