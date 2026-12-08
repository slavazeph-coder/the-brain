"""Offline closed-loop geometry simulation using the existing native mesh rasterizer.

Every next view comes from the actual simulated pose, never the recorded next
image. The deliberately simple goal-directed policy is not a deployment policy.
Unknown camera pixels stop motion; separate conservative map envelope stops
swept-circle steps. No external controllers or hardware access.
"""
from __future__ import annotations

import math
import numpy as np
from .contracts import require, fields, sha, number, integer, digest, json_bytes


def camera(position, heading, width=80, height=60):
    f=np.array([math.cos(heading),0,-math.sin(heading)])
    r=np.cross(f,[0,1,0]);d=np.array([0,-1,0])
    pose=np.eye(4);pose[:3,:3]=np.column_stack([r,d,f])
    pose[:3,3]=position
    return {"id":"virtual-camera","width":width,"height":height,"fx":width*.8,"fy":width*.8,
            "cx":(width-1)/2,"cy":(height-1)/2,"worldFromCamera":pose.tolist()}


def swept_clear(a,b,world,radius):
    w,h=world["width"],world["depth"]
    if not all(radius<=p[0]<=w-radius and radius<=p[1]<=h-radius for p in (a,b)):
        return False
    for ob in world["objects"]:
        # Conservatively inflate axis-aligned rectangles by radius and intersect
        # a whole segment, not just endpoints.
        lower=(ob["x"]-radius,ob["z"]-radius)
        upper=(ob["x"]+ob["w"]+radius,ob["z"]+ob["d"]+radius)
        lo,hi=0.,1.
        for k in (0,1):
            delta=b[k]-a[k]
            if abs(delta)<1e-12:
                if not lower[k]<=a[k]<=upper[k]:lo,hi=1.,0.;break
            else:
                s,t=sorted(((lower[k]-a[k])/delta,(upper[k]-a[k])/delta))
                lo=max(lo,s);hi=min(hi,t)
        if lo<=hi:return False
    return True


def validate_world(w):
    require(isinstance(w,dict) and w.get("schema")=="brainsnn.world.v1" and w.get("scaleReviewed") is True and w.get("mapReviewed") is True and w.get("provenance") in ("authored","observed"),"Reviewed non-generated world required")
    require(not w.get("floor"),"Polygonal floors require separate planner")
    width=number(w.get("width"),1,80);depth=number(w.get("depth"),1,80)
    objects=w.get("objects")
    require(isinstance(objects,list) and len(objects)<=128,"Object budget exceeded")
    for o in objects:
        require(isinstance(o,dict),"Invalid object")
        x=number(o.get("x"),0,width);z=number(o.get("z"),0,depth)
        require(x+number(o.get("w"),.001,width)<=width+1e-8 and z+number(o.get("d"),.001,depth)<=depth+1e-8,"Object outside floor")
    return w


def run_study(request, triangles):
    from robotics.world_worker.mesh_views import rasterize
    fields(request,{"schema","meshSha256","worldSha256","world","registrationBasis","registrationSha256","start","goal","cameraHeightM","radiusM","steps","stepM"})
    require(request["schema"]=="brainsnn.closed-loop-study.v1","Unsupported closed-loop study")
    sha(request["meshSha256"]);require(request["worldSha256"]==digest(json_bytes(request["world"])),"World hash mismatch")
    require(request["registrationBasis"]=="operator-declared-common-local-metric-frame","Explicit common-frame declaration required")
    sha(request["registrationSha256"])
    world=validate_world(request["world"])
    def point(p):
        require(isinstance(p,list) and len(p)==2,"Expected X/Z point")
        return [number(p[0],0,world["width"]),number(p[1],0,world["depth"])]
    p=point(request["start"]);goal=point(request["goal"])
    height=number(request["cameraHeightM"],.1,3);radius=number(request["radiusM"],.05,2)
    step=number(request["stepM"],.01,.25);steps=integer(request["steps"],1,120)
    require(swept_clear(p,p,world,radius),"Start obstructed or unknown")
    require(isinstance(triangles,np.ndarray) and triangles.ndim==3 and triangles.shape[1:]==(3,3) and 1<=len(triangles)<=20000 and np.isfinite(triangles).all(),"Bounded finite triangle mesh required")
    require(len(triangles)*steps<=2000000,"Simulation triangle-step budget exceeded")
    samples=[];frames=[];state="step-budget"
    for i in range(steps):
        remaining=math.hypot(goal[0]-p[0],goal[1]-p[1])
        if remaining<=.03:state="goal-reached";break
        yaw=math.atan2(-(goal[1]-p[1]),goal[0]-p[0])
        view=camera([p[0],height,p[1]],yaw)
        depth,normals,ids=rasterize(triangles,view)
        # A centred, small sensor aperture is intentionally conservative.
        h,w=depth.shape
        patch=depth[h//2-4:h//2+5,w//2-5:w//2+6]
        hit=patch>0
        dist=float(patch[hit].min()) if hit.any() else None
        view_bytes=np.asarray(depth,dtype="<f4").tobytes()
        frames.append((view,depth.copy()))
        record={"step":i,"positionXZ":list(p),"headingRad":yaw,"camera":view,
                "depthSha256":digest(view_bytes),"apertureKnown":int(hit.sum()),"aperturePixels":int(hit.size),"nearestOpticalZM":dist}
        amount=min(step,remaining)
        nxt=[p[0]+math.cos(yaw)*amount,p[1]-math.sin(yaw)*amount]
        if not hit.all():state="sensor-unknown"
        elif dist is None or dist<=radius+amount:state="sensor-obstacle"
        elif not swept_clear(p,nxt,world,radius):state="map-envelope-stop"
        else:
            record["decision"]="advance-simulated";samples.append(record);p=nxt;continue
        record["decision"]=state;samples.append(record);break
    if math.hypot(goal[0]-p[0],goal[1]-p[1])<=.03:state="goal-reached"
    return {"schema":"brainsnn.closed-loop-mesh-report.v1","meshSha256":request["meshSha256"],"worldSha256":request["worldSha256"],
            "registrationSha256":request["registrationSha256"],"terminal":state,"finalXZ":p,"steps":samples,"renderedViews":len(frames),
            "closedLoopExecuted":True,"policy":"goal-directed bounded geometric simulation only",
            "metricAccuracyVerified":False,"physicalValidated":False,"hardwareCommandsAllowed":False},frames
