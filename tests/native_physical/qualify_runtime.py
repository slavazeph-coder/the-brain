"""Explicit native runtime qualification using authored, non-personal fixtures."""
from __future__ import annotations
import argparse
import json
from pathlib import Path
import tempfile
from threading import Thread
import time
import numpy as np
from PIL import Image, ImageDraw

from robotics.physical_intelligence import contracts as c, gaussian, semantic, city, city_viewer
from robotics.physical_intelligence.__main__ import main,verify_job
from test_native import ply_fixture,camera_fixture


def smol(model,out,device):
    image=out/"authored.png"
    frame=Image.new("RGB",(384,256),"#d4dce2")
    draw=ImageDraw.Draw(frame)
    draw.rectangle((40,55,175,210),fill="#a63b32",outline="#54261f",width=5)
    draw.ellipse((220,80,330,195),fill="#367d95",outline="#214e60",width=5)
    frame.save(image)
    req={"schema":"brainsnn.local-semantic-request.v1","graphSha256":"a"*64,"frameSha256":c.digest(image.read_bytes()),
         "purpose":"offline-non-safety-critical-annotation","authorizedNonPersonalImage":True,"capturedAtMs":0}
    path=out/"semantic-request.json";path.write_bytes(c.json_bytes(req))
    job=out/"semantic"
    assert main(["semantic",str(path),"--image",str(image),"--model",str(model),"--device",device,"--out",str(job)])==0
    r=c.parse((job/"result.json").read_bytes())
    assert r["modelExecutionPerformed"] and r["runtime"]["device"]==device and r["runtime"]["generatedTokens"]>0
    assert not r["geometryChanged"] and not r["hardwareCommandsAllowed"] and r["advice"]["observations"][0]["sourceId"] is None
    print(json.dumps({"actualInference":True,"runtime":r["runtime"],"hypothesis":r["advice"]["observations"][0]["description"],"accuracyQualified":False}),flush=True)


def gpu(out):
    frames=out/"gaussians";frames.mkdir()
    raw=ply_fixture()
    for i in range(2):(frames/f"frame_{i:06d}.ply").write_bytes(raw)
    meta={"fps":5,"start_frame":0,"n_frames":2,"per_frame_counts":[2,2]}
    (frames/"export_meta.json").write_bytes(c.json_bytes(meta))
    # PLY fixture is in the native positive Z forward frame. Use identity RDF camera.
    cam=camera_fixture();cam["worldFromCamera"]=[[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]]
    other=json.loads(json.dumps(cam));other["worldFromCamera"][0][3]=.25
    req={"schema":"brainsnn.native-gaussian-views.v1","metadataSha256":c.digest((frames/"export_meta.json").read_bytes()),
         "coordinateFrame":"export-native","cameraAxes":"camera-x-right-y-down-z-forward","scaleBasis":"authored Gaussian fixture",
         "registrationSha256":"b"*64,"views":[{"frameNumber":i,"frameSha256":c.digest(raw),"timeS":i/5,"camera":camera} for i,camera in enumerate((cam,other))]}
    request=out/"gaussian-request.json";request.write_bytes(c.json_bytes(req))
    job=out/"gaussian"
    assert main(["gaussian",str(request),"--frames",str(frames),"--out",str(job)])==0
    result=c.parse((job/"result.json").read_bytes())
    assert result["nativeRendererExecuted"] and all(v["alphaCoverage"]>0 for v in result["views"])
    assert (job/"view-000-rgb.png").read_bytes()!=(job/"view-001-rgb.png").read_bytes()
    depth=np.load(job/"view-000-expected-z.npy",allow_pickle=False);assert np.isfinite(depth).all() and depth.max()>0
    print(json.dumps({"actualCudaRendering":True,"runtime":result["views"][0]["nativeRuntime"],"trainingExecuted":False}),flush=True)


def city_gml():
    def building(i,x,height,uom):
        x2=x+10;y=5934000;y2=y+10;z=15+i*5
        def ring(points):return " ".join(str(v) for point in points for v in point)
        roof=ring([(x,y,z),(x2,y,z),(x2,y2,z),(x,y2,z),(x,y,z)])
        wall=ring([(x,y,0),(x2,y,0),(x2,y,z),(x,y,z),(x,y,0)])
        def surface(tag,p):
            return f'<bldg:boundedBy><bldg:{tag} gml:id="{tag}{i}"><bldg:lod2MultiSurface><gml:MultiSurface><gml:surfaceMember><gml:Polygon gml:id="poly{tag}{i}"><gml:exterior><gml:LinearRing><gml:posList srsDimension="3">{p}</gml:posList></gml:LinearRing></gml:exterior></gml:Polygon></gml:surfaceMember></gml:MultiSurface></bldg:lod2MultiSurface></bldg:{tag}></bldg:boundedBy>'
        return f'<core:cityObjectMember><bldg:Building gml:id="building{i}"><gml:name>Authored building {i}</gml:name><bldg:measuredHeight uom="{uom}">{height}</bldg:measuredHeight>{surface("RoofSurface",roof)}{surface("WallSurface",wall)}</bldg:Building></core:cityObjectMember>'
    return ('<?xml version="1.0" encoding="UTF-8"?><core:CityModel xmlns:core="http://www.opengis.net/citygml/2.0" xmlns:bldg="http://www.opengis.net/citygml/building/2.0" xmlns:gml="http://www.opengis.net/gml"><gml:boundedBy><gml:Envelope srsName="urn:ogc:def:crs:EPSG::25832" srsDimension="3"><gml:lowerCorner>565000 5934000 0</gml:lowerCorner><gml:upperCorner>565100 5934100 30</gml:upperCorner></gml:Envelope></gml:boundedBy>'+building(1,565000,25,"m")+building(2,565030,12,"m")+'</core:CityModel>').encode()


def native_city(checkout,cesium,out):
    source=out/"fixture.gml";source.write_bytes(city_gml())
    req={"schema":"brainsnn.pykci-import.v1","sourceSha256":c.digest(source.read_bytes()),"sourceType":"authoritative",
         "license":"Authored qualification fixture, not a real city","dedicatedEmptyDatabase":True,"targetCrs":None}
    path=out/"city-request.json";path.write_bytes(c.json_bytes(req))
    job=out/"city"
    assert main(["city-import",str(path),"--source",str(source),"--checkout",str(checkout),"--out",str(job)])==0
    result=c.parse((job/"result.json").read_bytes())
    assert result["nativeIngestExecuted"] and result["tiles"]["glbBytes"]>0
    response=city.query({"schema":"brainsnn.city-query.v1","datasetId":result["dataset"]["id"],"type":"Building","operation":"list","minimumHeightM":20,"limit":10})
    assert response["counts"]["candidates"]==2 and response["counts"]["matched"]==1, response
    near=city.query({"schema":"brainsnn.city-query.v1","datasetId":result["dataset"]["id"],"type":"Building","operation":"list","minimumHeightM":None,"limit":10,"near":{"crs":"EPSG:25832","x":565005,"y":5934005,"radiusM":15}})
    assert near["counts"]["candidates"]==2 and near["counts"]["matched"]==1,near
    c.write_json(out/"native-query.json",{"height":response,"near":near})
    if cesium is not None:
        from playwright.sync_api import sync_playwright,expect
        server=city_viewer.make_server(job/"tileset",cesium,0);thread=Thread(target=server.serve_forever,daemon=True);thread.start()
        try:
            with sync_playwright() as p:
                with p.chromium.launch(args=["--use-angle=swiftshader","--enable-unsafe-swiftshader","--disable-dev-shm-usage"]) as browser:
                    page=browser.new_page(viewport={"width":1000,"height":700})
                    origin=f"http://127.0.0.1:{server.server_port}"
                    external=[]
                    def check(route):
                        if route.request.url.startswith(origin+"/") or route.request.url.startswith(("blob:","data:")):route.continue_()
                        else:external.append(route.request.url);route.abort()
                    page.route("**/*",check)
                    page.goto(origin)
                    page.wait_for_function("Number(document.body.dataset.tilesLoaded || 0)>0 || document.body.dataset.tileError==='true'",timeout=60000)
                    assert not page.locator("body").get_attribute("data-tile-error"),page.locator("#status").inner_text()
                    assert not external,external
                    page.screenshot(path=str(out/"cesium-authored.png"))
                    print("PASS actual Cesium tile load on local authored CityGML",flush=True)
        finally:server.shutdown();server.server_close();thread.join(timeout=5)
    print(json.dumps({"nativeGraph":True,"counts":response["counts"],"tiles":result["tiles"]["tileNodes"],"citywideQualified":False}),flush=True)


def cli():
    parser=argparse.ArgumentParser()
    parser.add_argument("mode",choices=["semantic","city","cuda"])
    parser.add_argument("--out",type=Path,required=True)
    parser.add_argument("--model",type=Path)
    parser.add_argument("--device",choices=["cpu","cuda"],default="cpu")
    parser.add_argument("--checkout",type=Path)
    parser.add_argument("--cesium",type=Path)
    args=parser.parse_args()
    args.out.mkdir(parents=True,exist_ok=False)
    if args.mode=="semantic":
        assert args.model is not None
        smol(args.model,args.out,args.device)
    elif args.mode=="city":
        assert args.checkout is not None
        native_city(args.checkout,args.cesium,args.out)
    else:gpu(args.out)


if __name__=="__main__":cli()
