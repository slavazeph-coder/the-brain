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


def dynamic_tracks(rows, duration):
    require(isinstance(rows,list) and len(rows)<=32,"Dynamic track budget")
    out=[];seen=set()
    from .contracts import ident
    for row in rows:
        fields(row,{"id","samples"})
        key=ident(row["id"]);require(key not in seen,"Duplicate dynamic track");seen.add(key)
        require(isinstance(row["samples"],list) and 2<=len(row["samples"])<=512,"Track sample budget")
        samples=[]
        for p in row["samples"]:
            fields(p,{"timeS","centre","size"})
            t=number(p["timeS"],0,duration+2)
            require(isinstance(p["centre"],list) and len(p["centre"])==3 and isinstance(p["size"],list) and len(p["size"])==3,"Expected centre and dimensions")
            centre=[number(v,-100,100) for v in p["centre"]]
            size=[number(v,.01,20) for v in p["size"]]
            require(not samples or t>samples[-1][0],"Track times must increase")
            samples.append((t,np.asarray(centre),np.asarray(size)))
        out.append((key,samples))
    return out


def actor_at(samples,t,max_gap):
    for i,row in enumerate(samples):
        if abs(row[0]-t)<1e-8:return row[1],row[2]
        if row[0]>t:
            if i==0:return None
            prior=samples[i-1];dt=row[0]-prior[0]
            if dt>max_gap+1e-8:return None
            f=(t-prior[0])/dt
            return prior[1]+f*(row[1]-prior[1]),prior[2]+f*(row[2]-prior[2])
    return None


def box_triangles(centre,size):
    lo=centre-size/2;hi=centre+size/2
    a,b,c,d,e,f,g,h=[np.asarray(p) for p in ((lo[0],lo[1],lo[2]),(hi[0],lo[1],lo[2]),(hi[0],lo[1],hi[2]),(lo[0],lo[1],hi[2]),(lo[0],hi[1],lo[2]),(hi[0],hi[1],lo[2]),(hi[0],hi[1],hi[2]),(lo[0],hi[1],hi[2]))]
    return np.asarray([[a,b,c],[a,c,d],[e,g,f],[e,h,g],[a,e,f],[a,f,b],[b,f,g],[b,g,c],[c,g,h],[c,h,d],[d,h,e],[d,e,a]])


def run_study(request, triangles):
    from robotics.world_worker.mesh_views import rasterize
    fields(request,{"schema","meshSha256","worldSha256","world","registrationBasis","registrationSha256","start","goal","cameraHeightM","radiusM","steps","stepM"},("dynamicTracks","stepSeconds","maxActorGapS"))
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
    require(("dynamicTracks" in request)==("stepSeconds" in request)==("maxActorGapS" in request),"Dynamic timing fields required together")
    dt=number(request.get("stepSeconds",.2),.01,1);gap=number(request.get("maxActorGapS",.4),.01,2)
    actors=dynamic_tracks(request.get("dynamicTracks",[]),steps*dt)
    require((len(triangles)+12*len(actors))*steps<=2000000,"Dynamic triangle-step budget")
    samples=[];frames=[];state="step-budget"
    for i in range(steps):
        remaining=math.hypot(goal[0]-p[0],goal[1]-p[1])
        if remaining<=.03:state="goal-reached";break
        yaw=math.atan2(-(goal[1]-p[1]),goal[0]-p[0])
        view=camera([p[0],height,p[1]],yaw)
        now=i*dt
        current=[];moving=[];missing=[]
        for key,track in actors:
            a=actor_at(track,now,gap);b=actor_at(track,now+dt,gap)
            if a is None or b is None:missing.append(key);continue
            current.append(box_triangles(*a))
            lo=np.minimum(a[0]-a[1]/2,b[0]-b[1]/2);hi=np.maximum(a[0]+a[1]/2,b[0]+b[1]/2)
            moving.append({"x":float(lo[0]),"z":float(lo[2]),"w":float(hi[0]-lo[0]),"d":float(hi[2]-lo[2])})
        mesh=np.concatenate([triangles,*current],axis=0) if current else triangles
        depth,normals,ids=rasterize(mesh,view)
        # A centred, small sensor aperture is intentionally conservative.
        h,w=depth.shape
        patch=depth[h//2-4:h//2+5,w//2-5:w//2+6]
        hit=patch>0
        dist=float(patch[hit].min()) if hit.any() else None
        view_bytes=np.asarray(depth,dtype="<f4").tobytes()
        frames.append((view,depth.copy()))
        record={"step":i,"timeS":now,"positionXZ":list(p),"headingRad":yaw,"camera":view,"visibleDynamicBoxes":len(current),"unknownDynamicTrackIds":missing,
                "depthSha256":digest(view_bytes),"apertureKnown":int(hit.sum()),"aperturePixels":int(hit.size),"nearestOpticalZM":dist}
        amount=min(step,remaining)
        nxt=[p[0]+math.cos(yaw)*amount,p[1]-math.sin(yaw)*amount]
        if missing:state="dynamic-track-unknown"
        elif not hit.all():state="sensor-unknown"
        elif dist is None or dist<=radius+amount:state="sensor-obstacle"
        elif not swept_clear(p,nxt,world,radius):state="map-envelope-stop"
        elif moving and not swept_clear(p,nxt,{**world,"objects":moving},radius):state="dynamic-envelope-stop"
        else:
            record["decision"]="advance-simulated";samples.append(record);p=nxt;continue
        record["decision"]=state;samples.append(record);break
    if math.hypot(goal[0]-p[0],goal[1]-p[1])<=.03:state="goal-reached"
    return {"schema":"brainsnn.closed-loop-mesh-report.v1","meshSha256":request["meshSha256"],"worldSha256":request["worldSha256"],
            "registrationSha256":request["registrationSha256"],"terminal":state,"finalXZ":p,"steps":samples,"renderedViews":len(frames),
            "closedLoopExecuted":True,"dynamicActors":len(actors),"dynamicBasis":"prescribed interpolated boxes; no responsive actor model","policy":"goal-directed bounded geometric simulation only",
            "metricAccuracyVerified":False,"physicalValidated":False,"hardwareCommandsAllowed":False},frames
