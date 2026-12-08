"""Authenticated operator-local Grace integration boundary.

A client may read explicitly registered receipts and submit review proposals.
No endpoint executes an engineering/model job, modifies a map, or controls a
device. Dataset query is optional, pinned to one operator-selected dataset.
"""
from __future__ import annotations

import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
from urllib.parse import urlparse
from .contracts import require, fields, ident, text, sha, digest, asset, read_file, parse, json_bytes, verify_receipt

OPERATIONS={
    "engineering":{"schema":"brainsnn.engineering-job.v1","description":"Prepare an operator-reviewed engineering study"},
    "semantic":{"schema":"brainsnn.local-semantic-request.v1","description":"Offline non-personal semantic annotation"},
    "gaussian":{"schema":"brainsnn.native-gaussian-views.v1","description":"Render authorized exact Gaussian frames"},
    "loop-gaussian":{"schema":"brainsnn.loop-gaussian-request.v1","description":"Render neural views at mesh-driven simulated poses"},
    "city-import":{"schema":"brainsnn.pykci-import.v1","description":"Dedicated local CityGML graph import"},
    "weather-train":{"schema":"brainsnn.weather-residual-training.v1","description":"Fit authorized residual weather data"},
    "weather-predict":{"schema":"brainsnn.weather-residual-prediction.v1","description":"Produce a registered environmental study grid"},
    "closed-loop":{"schema":"brainsnn.closed-loop-study.v1","description":"Offline geometric sensor simulation"},
}


def catalog():
    return {"schema":"brainsnn.native-intelligence-catalog.v1","operations":[{"id":k,**v,"operatorApprovalRequired":True} for k,v in OPERATIONS.items()],
            "gateway":{"bind":"loopback-only","authentication":"Bearer operator token","remoteExecution":False,
                       "endpoints":["GET /v1/catalog","GET /v1/receipt/ID","POST /v1/proposal","POST /v1/city-query"]},
            "hardwareCommandsAllowed":False,"physicalValidated":False,"automaticApproval":False}


class Registry:
    def __init__(self, root, config):
        self.root=Path(root).resolve(strict=True)
        fields(config,{"schema","receipts","cityDatasetId"})
        require(config["schema"]=="brainsnn.grace-registry.v1","Unsupported registry")
        require(isinstance(config["receipts"],list) and len(config["receipts"])<=128,"Receipt budget")
        self.entries={}
        for row in config["receipts"]:
            fields(row,{"id","path","sha256"})
            key=ident(row["id"]);require(key not in self.entries,"Duplicate receipt ID")
            path,info=asset(self.root,row["path"],row["sha256"],32*1024**2)
            verify_receipt(parse(read_file(path,32*1024**2)))
            self.entries[key]=dict(row)
        self.dataset=config["cityDatasetId"]
        if self.dataset is not None:ident(self.dataset)

    def read(self,key):
        row=self.entries.get(ident(key))
        require(row is not None,"Unregistered receipt")
        path,_=asset(self.root,row["path"],row["sha256"],32*1024**2)
        raw=read_file(path,32*1024**2);require(digest(raw)==row["sha256"],"Receipt changed")
        return {"id":key,"receiptSha256":row["sha256"],"receipt":verify_receipt(parse(raw))}

    def propose(self,request):
        fields(request,{"schema","operation","evidenceIds","request"})
        require(request["schema"]=="brainsnn.grace-proposal.v1" and isinstance(request["operation"],str) and request["operation"] in OPERATIONS,"Unsupported proposal")
        op=request["operation"];data=request["request"]
        require(isinstance(data,dict) and data.get("schema")==OPERATIONS[op]["schema"],"Wrong typed job schema")
        require(isinstance(request["evidenceIds"],list) and 1<=len(request["evidenceIds"])<=16,"Explicit registered source evidence required")
        ids=[ident(x) for x in request["evidenceIds"]];require(len(ids)==len(set(ids)),"Duplicate evidence IDs")
        evidence=[{"id":key,"receiptSha256":self.read(key)["receiptSha256"]} for key in ids]
        payload={"schema":"brainsnn.grace-review-proposal.v1","operation":op,"request":data,"evidence":evidence,
                 "approvalStatus":"pending-operator-review","jobExecuted":False,"hardwareCommandsAllowed":False,"physicalValidated":False}
        return {**payload,"proposalSha256":digest(json_bytes(payload))}

    def city_query(self,request):
        require(self.dataset is not None and isinstance(request,dict) and request.get("datasetId")==self.dataset,"City query not configured for this dataset")
        from .city import query
        return query(request)


def make_server(registry, token, port=8769):
    require(isinstance(token,str) and 32<=len(token)<=256 and token.isascii() and not any(c.isspace() for c in token),"Use an operator-generated token of at least 32 characters")
    require(type(port) is int and (port==0 or 1024<=port<=65535),"Invalid loopback port")

    class Handler(BaseHTTPRequestHandler):
        server_version="BrainSNNLocal/1"
        def setup(self):
            super().setup();self.connection.settimeout(10)

        def log_message(self,*_):
            # Never print tokens, request bodies, source IDs or query contents.
            pass

        def response(self,status,data):
            raw=json_bytes(data)
            self.send_response(status)
            self.send_header("Content-Type","application/json; charset=utf-8")
            self.send_header("Content-Length",str(len(raw)))
            self.send_header("Cache-Control","no-store")
            self.send_header("X-Content-Type-Options","nosniff")
            self.send_header("Connection","close")
            self.end_headers()
            self.wfile.write(raw)
            self.close_connection=True

        def authenticated(self):
            port=self.server.server_port
            host=self.headers.get("Host","")
            if host not in (f"127.0.0.1:{port}",f"localhost:{port}") or self.headers.get("Origin") is not None:
                self.response(403,{"error":"loopback backend clients only"});return False
            value=self.headers.get("Authorization","")
            if not hmac.compare_digest(value.encode("utf-8"),("Bearer "+token).encode("ascii")):
                self.response(401,{"error":"authentication required"});return False
            return True

        def do_GET(self):
            if not self.authenticated():return
            try:
                if self.path=="/v1/catalog":self.response(200,catalog())
                elif self.path.startswith("/v1/receipt/"):self.response(200,registry.read(self.path.removeprefix("/v1/receipt/")))
                else:self.response(404,{"error":"unknown endpoint"})
            except (ValueError,OSError,KeyError):
                self.response(400,{"error":"invalid or unavailable registered evidence"})

        def do_POST(self):
            if not self.authenticated():return
            try:
                if self.path not in ("/v1/proposal","/v1/city-query"):
                    self.response(404,{"error":"unknown endpoint"});return
                require(self.headers.get("Transfer-Encoding") is None and self.headers.get("Content-Type","").split(";")[0]=="application/json","Expected bounded JSON")
                length=int(self.headers.get("Content-Length","0"))
                require(0<length<=65536,"Request too large")
                raw=self.rfile.read(length);require(len(raw)==length,"Incomplete request")
                request=parse(raw,65536)
                result=registry.propose(request) if self.path=="/v1/proposal" else registry.city_query(request)
                self.response(200,result)
            except (ValueError,OSError,KeyError,TypeError):
                self.response(400,{"error":"proposal or query refused"})
            except Exception:
                # Database unavailable or native failure; never leak connection details.
                self.response(503,{"error":"native backend unavailable"})

    server=ThreadingHTTPServer(("127.0.0.1",port),Handler)
    server.daemon_threads=True
    return server


def serve(root, config, port):
    registry=Registry(root,config)
    server=make_server(registry,os.environ.get("BRAIN_GRACE_LOCAL_TOKEN",""),port)
    print("BrainSNN review gateway listening on loopback",flush=True)
    try:server.serve_forever()
    finally:server.server_close()


def reviewed_request(registry, proposal, expected):
    """Operator review of an exact proposal; emit a request without executing it."""
    fields(proposal,{"schema","operation","request","evidence","approvalStatus","jobExecuted","hardwareCommandsAllowed","physicalValidated","proposalSha256"})
    require(proposal["schema"]=="brainsnn.grace-review-proposal.v1" and proposal["proposalSha256"]==sha(expected),"Exact proposal digest required")
    require(isinstance(proposal["evidence"],list),"Evidence list missing")
    for row in proposal["evidence"]:fields(row,{"id","receiptSha256"})
    regenerated=registry.propose({"schema":"brainsnn.grace-proposal.v1","operation":proposal["operation"],"evidenceIds":[r["id"] for r in proposal["evidence"]],"request":proposal["request"]})
    require(regenerated==proposal,"Proposal or evidence changed since review")
    return {"schema":"brainsnn.operator-review-handoff.v1","proposalSha256":expected,"operation":proposal["operation"],
            "request":proposal["request"],"requestSha256":digest(json_bytes(proposal["request"])),"operatorReviewDeclared":True,
            "jobExecuted":False,"hardwareCommandsAllowed":False,"physicalValidated":False}
