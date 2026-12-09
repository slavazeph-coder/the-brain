"""Learn a local residual weather downscaler from authorized paired records.

No Vernier weights, actual forecast retrieval, or indoor airflow prediction.
Station/time-separated calibration and testing; no automatic model promotion.
"""
from __future__ import annotations

from datetime import datetime, timezone
import numpy as np
from .contracts import fields, require, number, integer, text, ident, sha, digest, json_bytes

VARIABLES=("temperatureC","dewPointC","windEastMps","windNorthMps")
BOUNDS=((-100,80),(-100,80),(-150,150),(-150,150))
FEATURES=("elevationM","urbanFraction","vegetationFraction","waterFraction")
FEATURE_BOUNDS=((-500,9000),(0,1),(0,1),(0,1))
MODEL_SCHEMA="brainsnn.weather-residual-model.v1"


def utc(value):
    require(isinstance(value,str) and value.endswith("Z"),"UTC time ending in Z required")
    try:
        t=datetime.fromisoformat(value[:-1]+"+00:00")
    except ValueError as exc:
        raise ValueError("Invalid UTC date") from exc
    require(t.tzinfo==timezone.utc and t.strftime("%Y-%m-%dT%H:%M:%SZ")==value,"Canonical second-resolution UTC required")
    return t


def vector(values,bounds):
    require(isinstance(values,list) and len(values)==len(bounds),"Vector dimension mismatch")
    return [number(v,*b) for v,b in zip(values,bounds)]


def weather(values):
    row=vector(values,BOUNDS)
    require(row[1]<=row[0]+.01,"Dew point exceeds temperature")
    return row


def dataset(rows):
    require(isinstance(rows,list) and 4<=len(rows)<=20000,"Bounded complete station rows required")
    keys=set();sites=set();times=set();x=[];b=[];y=[]
    for row in rows:
        fields(row,{"site","validAt","features","coarse","observed"})
        site=ident(row["site"]);t=utc(row["validAt"])
        require((site,t) not in keys,"Duplicate station/time observation")
        keys.add((site,t));sites.add(site);times.add(t)
        x.append(vector(row["features"],FEATURE_BOUNDS))
        b.append(weather(row["coarse"]));y.append(weather(row["observed"]))
    return np.array(x),np.array(b),np.array(y),sites,times


def scores(baseline,predicted,actual):
    def stats(values):
        err=values-actual
        return {key:{"mae":float(np.abs(err[:,i]).mean()),"rmse":float(np.sqrt((err[:,i]**2).mean()))} for i,key in enumerate(VARIABLES)}
    return {"baseline":stats(baseline),"corrected":stats(predicted),"rows":len(actual)}


def train(request):
    fields(request,{"schema","provider","license","ridge","training","calibration","test"})
    require(request["schema"]=="brainsnn.weather-residual-training.v1","Unsupported training schema")
    text(request["provider"]);fields(request["license"],{"name","attribution","useScope"})
    text(request["license"]["name"]);text(request["license"]["attribution"])
    require(request["license"]["useScope"] in ("operator-licensed","research-only","authored"),"Explicit data permission declaration required")
    ridge=number(request["ridge"],1e-6,1000)
    groups=[dataset(request[k]) for k in ("training","calibration","test")]
    for i in range(3):
        for j in range(i):
            require(not groups[i][3]&groups[j][3] and not groups[i][4]&groups[j][4],"Station or valid-time leakage between splits")
    x,b,y,*_=groups[0]
    require(len(x)>=12,"At least twelve training records")
    mu=x.mean(0);sigma=x.std(0);sigma[sigma<1e-9]=1
    def design(z):
        return np.column_stack([np.ones(len(z)),(z-mu)/sigma])
    a=design(x)
    penalty=np.eye(a.shape[1])*ridge;penalty[0,0]=0
    coef=np.linalg.solve(a.T@a+penalty,a.T@(y-b))
    cx,cb,cy,*_=groups[1];tx,tb,ty,*_=groups[2]
    cp=cb+design(cx)@coef;tp=tb+design(tx)@coef
    residuals=cy-cp
    indices=np.linspace(0,len(residuals)-1,min(32,len(residuals))).round().astype(int)
    members=residuals[indices].tolist()
    model={"schema":MODEL_SCHEMA,"features":list(FEATURES),"variables":list(VARIABLES),
           "mean":mu.tolist(),"scale":sigma.tolist(),"coefficients":coef.tolist(),
           "residualMembers":members,"provider":request["provider"],"license":request["license"],
           "trainingSha256":digest(json_bytes(request)),"automaticPromotion":False}
    lower=np.quantile(residuals,.1,axis=0);upper=np.quantile(residuals,.9,axis=0)
    inside=(ty-tp>=lower)&(ty-tp<=upper)
    coverage={k:float(inside[:,i].mean()) for i,k in enumerate(VARIABLES)}
    result={"model":model,"modelSha256":digest(json_bytes(model)),"heldOutEmpiricalP10P90Coverage":coverage,
            "calibration":scores(cb,cp,cy),"heldOut":scores(tb,tp,ty),
            "split":{"training":len(x),"calibration":len(cx),"test":len(tx),"stationAndTimeDisjoint":True},
            "qualification":"learned linear residual fit; no field qualification without independently retained real inputs"}
    return result


def predict(model, request):
    fields(model,{"schema","features","variables","mean","scale","coefficients","residualMembers","provider","license","trainingSha256","automaticPromotion"})
    require(model["schema"]==MODEL_SCHEMA and model["features"]==list(FEATURES) and model["variables"]==list(VARIABLES) and model["automaticPromotion"] is False,"Wrong model contract")
    sha(model["trainingSha256"])
    mu=np.asarray(vector(model["mean"],FEATURE_BOUNDS))
    sigma=np.asarray(vector(model["scale"],[(1e-12,1e5)]*4))
    require(isinstance(model["coefficients"],list) and len(model["coefficients"])==5,"Coefficient shape mismatch")
    coef=np.array([vector(v,[(-1e5,1e5)]*4) for v in model["coefficients"]])
    residual=model["residualMembers"]
    require(isinstance(residual,list) and 1<=len(residual)<=32,"Residual member budget")
    residual=np.array([vector(v,[(-1000,1000)]*4) for v in residual])
    fields(request,{"schema","modelSha256","issuedAt","validAt","registrationSha256","grid","cells"})
    require(request["schema"]=="brainsnn.weather-residual-prediction.v1" and request["modelSha256"]==digest(json_bytes(model)),"Model digest mismatch")
    issued,valid=utc(request["issuedAt"]),utc(request["validAt"])
    require(0<=(valid-issued).total_seconds()<=7*86400,"Forecast horizon outside bounds")
    sha(request["registrationSha256"])
    g=fields(request["grid"],{"x0","z0","spacingM","columns","rows"})
    count=integer(g["columns"],1,256)*integer(g["rows"],1,256)
    number(g["x0"],-1e6,1e6);number(g["z0"],-1e6,1e6);number(g["spacingM"],1,10000)
    require(count*len(residual)*4<=600000 and isinstance(request["cells"],list) and len(request["cells"])==count,"Grid size or ensemble budget")
    members=[{v:[] for v in VARIABLES} for _ in residual]
    for cell in request["cells"]:
        if cell is None:
            for member in members:
                for v in VARIABLES:member[v].append(None)
            continue
        fields(cell,{"features","coarse"})
        x=np.asarray(vector(cell["features"],FEATURE_BOUNDS));b=np.asarray(weather(cell["coarse"]))
        prediction=b+np.r_[1,(x-mu)/sigma]@coef
        for i,row in enumerate(prediction+residual):
            vals=[float(v) if lo<=v<=hi else None for v,(lo,hi) in zip(row,BOUNDS)]
            if vals[0] is not None and vals[1] is not None and vals[1]>vals[0]+.01:vals[1]=None
            for key,value in zip(VARIABLES,vals):members[i][key].append(value)
    scope=model["license"]["useScope"]
    return {"schema":"brainsnn.environment-grid.v1","provider":text("Residual model / "+model["provider"],180),
            "provenance":"authored-study" if scope=="authored" else "forecast","license":model["license"],
            "issuedAt":request["issuedAt"],"validAt":request["validAt"],"frame":{"kind":"right-handed-y-up-local-m","registrationSha256":request["registrationSha256"]},"grid":g,"members":members}
