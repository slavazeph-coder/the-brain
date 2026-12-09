#!/usr/bin/env python3
"""BrainSNN -> actual Grace Omni owner-local API, read-only aggregate advisory.
Matches Grace Omni server.mjs /api/bootstrap, /api/local/start, /turn, /end.
No hosted provider token, direct task import, approval, or execution.
"""
import argparse
import json
import math
import re
import urllib.request
from pathlib import Path
from world_native_multiview import read,write,checked,require,sha

ALLOWED=("cameraCount","frames","observations","points","reconstructed","unknown","medianFitReprojectionPx","rmsFitReprojectionPx","fitViewCount","holdoutViewCount","holdoutWithinGate","holdoutUnavailable","medianHoldoutReprojectionPx")

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):
        raise ValueError("redirect refused")

def review(job):
    require(job.get("allowAggregateAgentRequest") is True,"explicit aggregate-only agent authorization required")
    report_path=checked(job["report"],job["reportSha256"])
    r=read(report_path)
    require(sha(report_path)==job["reportSha256"],"report changed while reading")
    require(r["schema"]=="brainsnn.multiview-report.v1","multi-view report required")
    metrics={k:v for data in (r["coverage"],r["metrics"]) for k,v in data.items() if k in ALLOWED and (v is None or type(v) in (int,float) and math.isfinite(v))}
    port=job.get("gracePort",8765)
    require(type(port) is int and 1024<=port<=65535,"invalid local port")
    expected=job["expectedModel"]
    require(isinstance(expected,str) and 1<=len(expected)<=200,"expected configured model required")
    origin=f"http://127.0.0.1:{port}"
    client=urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect())
    def request(path,body=None,token=None):
        headers={"Accept":"application/json"}
        if body is not None:
            headers.update({"Content-Type":"application/json","Origin":origin,"X-Grace-Token":token})
        req=urllib.request.Request(origin+path,data=None if body is None else json.dumps(body).encode(),headers=headers,method="GET" if body is None else "POST")
        with client.open(req,timeout=70) as res:
            require(res.status==200,"unexpected Grace HTTP status")
            b=res.read(256*1024+1)
        require(len(b)<=256*1024,"oversized Grace response")
        result=json.loads(b)
        require(isinstance(result,dict),"Grace JSON object required")
        return result
    boot=request("/api/bootstrap")
    token=boot.get("csrf")
    require(boot.get("localConfigured") is True and boot.get("localModel")==expected and isinstance(token,str) and re.fullmatch("[0-9a-f]{64}",token),"expected Grace local runtime unavailable")
    started=request("/api/local/start",{"mode":"local_text"},token)
    session=started.get("session")
    require(isinstance(session,str) and 1<=len(session)<=256,"invalid Grace session")
    try:
        require(started.get("mode")=="local_text" and started.get("model")==expected,"unexpected model/session")
        prompt="Provide a read-only advisory on these aggregate BrainSNN multi-view metrics. Explain fit versus held-out evidence and unknowns. These are reported measurements, not independent certification. No tasks, actions or invented numbers. Aggregate metrics: "+json.dumps(metrics,allow_nan=False)
        result=request("/api/local/turn",{"session":session,"message":prompt},token)
        require(result.get("mode")=="local_text" and result.get("execution")=="not_available","unexpected Grace execution mode")
        text=result.get("reply")
        require(isinstance(text,str) and text.strip() and len(text)<=16000,"invalid Grace reply")
    finally:
        # Explicitly close the transient session; do not request review, handoff or task execution.
        end=request("/api/local/end",{"session":session},token)
        require(end.get("ended") is True,"Grace session was not confirmed closed")
    require(sha(report_path)==job["reportSha256"],"report changed during Grace review")
    return dict(schema="brainsnn.native-agent-advisory.v1",provider="grace-omni-local",requestedModel=expected,reportFileSha256=job["reportSha256"],metrics=metrics,draft=text,reviewRequired=True,hardwareCommandsAllowed=False,measurementMutationAllowed=False,sessionClosed=True,discardedTaskDrafts=bool(result.get("draft")))

if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("job",type=Path);p.add_argument("receipt",type=Path)
    a=p.parse_args()
    write(a.receipt,review(read(a.job)))
