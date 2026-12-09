"""Strict finite input, local asset integrity and atomic evidence publication."""
from __future__ import annotations

import hashlib
import json
import math
import os
from pathlib import Path
import re
import tempfile
from contextlib import contextmanager

SHA = re.compile(r"[0-9a-f]{64}\Z")
ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}\Z")
MAX_JSON = 32 * 1024**2


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def sha(value):
    require(isinstance(value, str) and SHA.fullmatch(value), "Lowercase SHA-256 required")
    return value


def ident(value):
    require(isinstance(value, str) and ID.fullmatch(value), "Invalid identifier")
    return value


def number(value, low, high):
    require(type(value) in (int, float) and math.isfinite(value) and low <= value <= high, "Finite number outside bounds")
    return float(value)


def integer(value, low, high):
    require(type(value) is int and low <= value <= high, "Integer outside bounds")
    return value


def text(value, maximum=500):
    require(isinstance(value, str) and value.strip() and len(value) <= maximum and not any(ord(c)<32 or ord(c)==127 for c in value), "Invalid text")
    return value


def fields(value, required, optional=()):
    require(isinstance(value, dict) and set(required) <= value.keys() and value.keys() <= set(required)|set(optional), "Unexpected or missing fields")
    return value


def pairs(items):
    result = {}
    for key,value in items:
        require(key not in result, "Duplicate JSON key")
        result[key] = value
    return result


def reject_constant(_):
    raise ValueError("Non-finite JSON constant")


def parse(raw, limit=MAX_JSON):
    require(isinstance(raw, bytes) and 0 < len(raw) <= limit, "JSON size outside bounds")
    return json.loads(raw, object_pairs_hook=pairs, parse_constant=reject_constant)


def json_bytes(value):
    return (json.dumps(value, sort_keys=True, separators=(",",":"), ensure_ascii=False, allow_nan=False)+"\n").encode("utf-8")


def read_file(path, limit):
    path=Path(path)
    require(path.is_file() and not path.is_symlink() and 0 < path.stat().st_size <= limit, "Regular bounded file required")
    with path.open("rb") as stream:
        raw=stream.read(limit+1)
    require(0 < len(raw) <= limit, "File size outside bounds")
    return raw


def file_hash(path, limit):
    path=Path(path)
    require(path.is_file() and not path.is_symlink() and 0 < path.stat().st_size <= limit, "Regular bounded file required")
    total=0
    h=hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda:stream.read(1024*1024),b""):
            total+=len(chunk)
            require(total<=limit,"Asset exceeds size limit")
            h.update(chunk)
    return {"bytes":total,"sha256":h.hexdigest()}


def asset(root, name, expected_hash, limit):
    root=Path(root).resolve(strict=True)
    require(isinstance(name,str) and 1 <= len(name) <= 240 and "\\" not in name and ":" not in name, "Unsafe local asset name")
    rel=Path(name)
    require(not rel.is_absolute() and all(x not in ("..",".","") for x in name.split("/")), "Unsafe local asset path")
    path=root/rel
    require(all(not p.is_symlink() for p in (path,*[root.joinpath(*rel.parts[:i]) for i in range(1,len(rel.parts))])) and path.resolve().is_relative_to(root), "Symlink or escaped asset")
    info=file_hash(path,limit)
    require(info["sha256"]==sha(expected_hash), "Asset hash mismatch")
    return path, info


def receipt(operation, request_sha, result, **runtime):
    return {"schema":"brainsnn.native-intelligence-receipt.v1","operation":ident(operation),
            "requestSha256":sha(request_sha),"runtime":runtime,"result":result,
            "reviewRequired":True,"hardwareCommandsAllowed":False,"physicalValidated":False,
            "automaticApproval":False}


def verify_receipt(value):
    fields(value,{"schema","operation","requestSha256","runtime","result","reviewRequired","hardwareCommandsAllowed","physicalValidated","automaticApproval"})
    require(value["schema"]=="brainsnn.native-intelligence-receipt.v1" and value["reviewRequired"] is True and all(value[k] is False for k in ("hardwareCommandsAllowed","physicalValidated","automaticApproval")),"Unsupported receipt claims")
    ident(value["operation"]);sha(value["requestSha256"])
    require(isinstance(value["runtime"],dict) and isinstance(value["result"],dict),"Malformed receipt")
    return value


@contextmanager
def output_dir(destination):
    """Publish only completed results in a new directory on the same volume."""
    dest=Path(destination).absolute()
    require(not dest.exists() and not dest.is_symlink(),"Use a new output directory")
    dest.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".brainsnn-native-",dir=dest.parent) as tmp:
        stage=Path(tmp)/"output"
        stage.mkdir()
        yield stage
        require(not dest.exists() and not dest.is_symlink(),"Output appeared during execution")
        os.rename(stage,dest)


def write_json(path,value):
    raw=json_bytes(value)
    require(len(raw)<=MAX_JSON,"Output JSON budget exceeded")
    Path(path).write_bytes(raw)
