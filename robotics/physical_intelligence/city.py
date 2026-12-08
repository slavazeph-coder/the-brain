"""Native pinned pykci CityGML → Neo4j → CityGML / Cesium 3D Tiles.

The operator owns a dedicated empty local database and explicitly authorizes
writes. Query templates are fixed and parameterized. No LLM-generated Cypher,
external service keys or implicit graph modification.
"""
from __future__ import annotations

import os
from pathlib import Path
import re
import subprocess
import sys
from urllib.parse import urlparse
from .contracts import fields,require,number,integer,text,sha,ident,parse,read_file,file_hash,digest,write_json

PYKCI_REV="8e913a2ee556c2fd1ebe4bc44020827f3337df62"
GML_LIMIT=64*1024**2
GLB_LIMIT=256*1024**2
TYPES={"Building","BuildingPart","Road","Railway","Track","Square","TransportationComplex","Bridge","Tunnel","WaterBody","LandUse","PlantCover","SolitaryVegetationObject","CityFurniture","ReliefFeature","CityObjectGroup"}


def connection():
    from neo4j import GraphDatabase
    uri=os.environ.get("BRAIN_CITY_NEO4J_URI","")
    parsed=urlparse(uri)
    require(parsed.scheme=="bolt" and parsed.hostname in ("localhost","127.0.0.1","::1") and parsed.port is not None and not parsed.username and not parsed.password and not parsed.path and not parsed.query and not parsed.fragment,"Use a dedicated local Bolt URI")
    user=os.environ.get("BRAIN_CITY_NEO4J_USER","");password=os.environ.get("BRAIN_CITY_NEO4J_PASSWORD","")
    require(user and password,"Explicit operator-owned database credentials required")
    return GraphDatabase.driver(uri,auth=(user,password),connection_timeout=5,max_transaction_retry_time=3),uri,user,password


def checked_xml(path):
    from lxml import etree
    raw=read_file(path,GML_LIMIT)
    decoded=raw.decode("utf-8-sig",errors="strict")
    require("\x00" not in decoded and not re.search(r"<!\s*(DOCTYPE|ENTITY)\b",decoded,re.I),"Use UTF-8 without DTD or entity declarations")
    parser=etree.XMLParser(resolve_entities=False,no_network=True,load_dtd=False,huge_tree=False,recover=False)
    root=etree.fromstring(raw,parser)
    require(root.tag in ("{http://www.opengis.net/citygml/2.0}CityModel","{http://www.opengis.net/citygml/3.0}CityModel"),"CityGML 2.0/3.0 root required")
    ids=set();count=0
    for element in root.iter():
        count+=1;require(count<=2_000_000,"XML element budget exceeded")
        key=element.get("{http://www.opengis.net/gml}id") or element.get("{http://www.opengis.net/gml/3.2}id")
        if key:
            require(key not in ids,"Duplicate gml:id in source")
            ids.add(key)
        ref=element.get("{http://www.w3.org/1999/xlink}href")
        if ref:require(ref.startswith("#"),"Only in-document XLinks supported")
    require(ids,"No identified GML source entities")
    return {"sha256":digest(raw),"bytes":len(raw),"gmlIds":len(ids),"namespace":root.nsmap.get(root.prefix)}


def verify_checkout(path):
    root=Path(path).resolve(strict=True)
    result=subprocess.run(["git","-C",str(root),"rev-parse","HEAD"],capture_output=True,text=True,check=True,timeout=15)
    require(result.stdout.strip()==PYKCI_REV,"Expected exact reviewed pykci revision")
    status=subprocess.run(["git","-C",str(root),"status","--porcelain"],capture_output=True,text=True,check=True,timeout=15)
    require(not status.stdout.strip(),"Use a clean pinned pykci checkout")
    require((root/"src/pykci/ingest_citygml.py").is_file(),"Pinned source package missing")
    return root


def tile_inventory(directory):
    root=Path(directory).resolve(strict=True)
    manifest=parse(read_file(root/"tileset.json",4*1024**2))
    require(manifest.get("asset",{}).get("version")=="1.1" and isinstance(manifest.get("root"),dict),"Expected OGC 3D Tiles 1.1")
    files={};stack=[manifest["root"]];nodes=0;total=0
    while stack:
        node=stack.pop();nodes+=1;require(nodes<=4096,"Tileset node limit")
        box=node.get("boundingVolume",{})
        require(isinstance(box,dict) and len(box)==1,"Tile bounding volume missing")
        name,value=next(iter(box.items()))
        sizes={"region":6,"box":12,"sphere":4}
        require(name in sizes and isinstance(value,list) and len(value)==sizes[name],"Unsupported tile volume")
        for v in value:number(v,-1e12,1e12)
        number(node.get("geometricError"),0,1e9)
        if "transform" in node:
            require(isinstance(node["transform"],list) and len(node["transform"])==16,"Invalid transform")
            for v in node["transform"]:number(v,-1e12,1e12)
        if "content" in node:
            uri=node["content"].get("uri")
            require(isinstance(uri,str) and re.fullmatch(r"tiles/[A-Za-z0-9_-]+\.glb",uri),"External, traversing, or unsupported tile content")
            p=root/uri
            require(not p.parent.is_symlink() and not p.is_symlink(),"Symlink tile rejected")
            data=file_hash(p,GLB_LIMIT)
            with p.open("rb") as stream:
                header=stream.read(12)
                chunk=stream.read(8)
                size=int.from_bytes(chunk[:4],"little")
                require(chunk[4:]==b"JSON" and 0<size<=16*1024**2,"Invalid or oversized GLB JSON chunk")
                doc=parse(stream.read(size),16*1024**2)
                require(all("uri" not in item for item in doc.get("buffers",[])) and all("uri" not in item for item in doc.get("images",[])),"External GLB assets prohibited")
            require(header[:4]==b"glTF" and int.from_bytes(header[4:8],"little")==2 and int.from_bytes(header[8:12],"little")==data["bytes"],"Invalid GLB tile")
            if uri not in files:files[uri]=data;total+=data["bytes"]
        children=node.get("children",[])
        require(isinstance(children,list) and all(isinstance(c,dict) for c in children),"Invalid children")
        stack.extend(children)
    require(files and total<=1024**3,"Missing or oversized tiles")
    return {"tileset":file_hash(root/"tileset.json",4*1024**2),"contents":files,"tileNodes":nodes,"glbBytes":total}


def run_pipeline(request, source, checkout, out):
    from neo4j import READ_ACCESS
    fields(request,{"schema","sourceSha256","sourceType","license","dedicatedEmptyDatabase","targetCrs"})
    require(request["schema"]=="brainsnn.pykci-import.v1" and request["dedicatedEmptyDatabase"] is True,"Explicit dedicated database authorization required")
    require(request["sourceType"] in ("authoritative","crowdsourced","sensed"),"Use a declared primary source; derived-method metadata requires a separate adapter")
    text(request["license"],500)
    require(request["targetCrs"] is None or isinstance(request["targetCrs"],str) and re.fullmatch(r"EPSG:\d{4,6}",request["targetCrs"]),"Invalid target CRS")
    info=checked_xml(source);require(info["sha256"]==request["sourceSha256"],"Source digest mismatch")
    root=verify_checkout(checkout);out=Path(out)
    driver,uri,user,password=connection()
    try:
        driver.verify_connectivity()
        with driver.session(database="neo4j",default_access_mode=READ_ACCESS) as session:
            require(session.run("MATCH (n) RETURN count(n) AS n").single()["n"]==0,"Refusing nonempty database")
        env={k:v for k,v in os.environ.items() if k in ("PATH","HOME","LANG","LC_ALL","SYSTEMROOT","TEMP","TMPDIR","VIRTUAL_ENV","LD_LIBRARY_PATH")}
        env.update(NEO4J_URI=uri,NEO4J_USER=user,NEO4J_PASSWORD=password,PROJ_NETWORK="OFF",PYTHONNOUSERSITE="1")
        # Fixed executable/module names, verified source checkout, operator venv.
        def stage(name,args):
            module="pykci."+name
            boot="import sys,runpy;sys.path.insert(0,sys.argv.pop(1));name=sys.argv.pop(1);sys.argv[0]=name;runpy.run_module(name,run_name='__main__')"
            with (out/(name+".log")).open("w",encoding="utf-8") as log:
                try:
                    subprocess.run([sys.executable,"-I","-c",boot,str(root/"src"),module,*map(str,args)],cwd=out,env=env,stdout=log,stderr=subprocess.STDOUT,check=True,timeout=900)
                except (subprocess.CalledProcessError,subprocess.TimeoutExpired) as exc:
                    log.flush()
                    with (out/(name+".log")).open("rb") as report:
                        report.seek(max(0,report.seek(0,2)-2500))
                        tail=report.read().decode("utf-8",errors="replace").replace(password,"[redacted]")
                    raise ValueError(name+" native stage failed: "+tail) from exc
        # Copy exact validated source into the output staging directory before native ingest.
        local=out/"source.gml";local.write_bytes(read_file(source,GML_LIMIT))
        require(file_hash(local,GML_LIMIT)["sha256"]==info["sha256"],"Input changed during copy")
        args=[local,"--dataset-name","brain-"+info["sha256"][:16],"--source-type",request["sourceType"],"--writers","1","--parse-workers","1"]
        if request["targetCrs"]:args.extend(["--target-crs",request["targetCrs"]])
        stage("ingest_citygml",args)
        with driver.session(database="neo4j",default_access_mode=READ_ACCESS) as session:
            datasets=session.run("MATCH (d:Dataset) RETURN d.id AS id, d.source AS source").data()
            require(len(datasets)==1 and datasets[0]["id"] and datasets[0]["source"],"Unexpected dataset census")
            dataset=datasets[0]
            census=session.run("MATCH (n)-[:PART_OF]->(d:Dataset {id:$id}) RETURN labels(n) AS labels,count(n) AS n ORDER BY n DESC",id=dataset["id"]).data()
            require(sum(row["n"] for row in census)>0,"Native ingest produced no source entities")
        version="3" if info["namespace"]=="http://www.opengis.net/citygml/3.0" else "2"
        stage("export_citygml",["--dataset",dataset["id"],"--version",version,"--out",out/"roundtrip.gml","--writer","strict","--loss-report",out/"roundtrip.loss.json"])
        exported=checked_xml(out/"roundtrip.gml")
        stage("build_3dtiles",["--dataset",dataset["source"],"--out",out/"tileset"])
        tiles=tile_inventory(out/"tileset")
        return {"schema":"brainsnn.pykci-native-report.v1","upstreamRevision":PYKCI_REV,"dataset":dataset,"source":info,"census":census,
                "roundtrip":exported,"lossReport":file_hash(out/"roundtrip.loss.json",16*1024**2),"tiles":tiles,
                "license":request["license"],"nativeIngestExecuted":True,"roundtripLosslessVerified":False,
                "verticalDatumVerified":False,"cesiumRuntimeVerified":False,"physicalValidated":False,"hardwareCommandsAllowed":False}
    finally:
        driver.close()


def query(request):
    from neo4j import READ_ACCESS,Query
    fields(request,{"schema","datasetId","type","operation","minimumHeightM","limit"},("near",))
    require(request["schema"]=="brainsnn.city-query.v1" and request["type"] in TYPES and request["operation"] in ("list","count"),"Unsupported read-only city query")
    dataset=ident(request["datasetId"]);limit=integer(request["limit"],1,500)
    threshold=request["minimumHeightM"]
    if threshold is not None:number(threshold,0,1000);require(request["type"]=="Building","Height predicate supported on Building only")
    near=request.get("near")
    if near is not None:
        fields(near,{"crs","x","y","radiusM"})
        text(near["crs"]);number(near["x"],-1e9,1e9);number(near["y"],-1e9,1e9);number(near["radiusM"],.01,100000)
    driver,*_=connection()
    try:
        with driver.session(database="neo4j",default_access_mode=READ_ACCESS) as s:
            data=s.run(Query("MATCH (d:Dataset {id:$dataset}) RETURN d.crs AS crs",timeout=10),dataset=dataset).data()
            require(len(data)==1,"Unknown dataset")
            if near is not None:
                from pyproj import CRS
                actual=CRS.from_user_input(data[0]["crs"]);asked=CRS.from_user_input(near["crs"])
                require(actual==asked and actual.is_projected and all(abs(a.unit_conversion_factor-1)<1e-9 for a in actual.axis_info[:2]),"Near query requires exact projected metre CRS")
            # All labels are from a constant allowlist; query values are parameters.
            match="MATCH (n:"+request["type"]+")-[:PART_OF]->(d:Dataset {id:$dataset}) "
            known="(n.measured_height IS NOT NULL AND n.measured_height_uom IN ['m','metre','meter','urn:ogc:def:uom:UCUM::m'])"
            predicates=[] if threshold is None else ["(CASE WHEN "+known+" THEN n.measured_height >= $height ELSE null END)"]
            params={"dataset":dataset,"height":threshold,"limit":limit}
            distance="null"
            if near is not None:
                distance="sqrt(((n.bbox_min_x+n.bbox_max_x)/2.0-$x)^2+((n.bbox_min_y+n.bbox_max_y)/2.0-$y)^2)"
                predicates.append("("+distance+" <= $radius)")
                params.update(x=near["x"],y=near["y"],radius=near["radiusM"])
            pred=" AND ".join(predicates) if predicates else "true"
            counts=s.run(Query(match+"WITH ("+pred+") AS matched RETURN count(*) AS candidates, count(CASE WHEN matched THEN 1 END) AS matched, count(CASE WHEN matched IS NULL THEN 1 END) AS unknown",timeout=20),**params).single().data()
            counts["excluded"]=counts["candidates"]-counts["matched"]-counts["unknown"]
            rows=[] if request["operation"]=="count" else s.run(Query(match+"WHERE "+pred+" RETURN n.id AS id,n.measured_height AS height,n.measured_height_uom AS unit,n.function_code AS functionCode,n.roof_type_code AS roofTypeCode,"+distance+" AS distanceM ORDER BY "+("distanceM,id" if near is not None else "id")+" LIMIT $limit",timeout=20),**params).data()
            return {"schema":"brainsnn.city-query-result.v1","query":request,"counts":counts,"rows":rows,
                    "truncated":request["operation"]=="list" and counts["matched"]>limit,"basis":"native Neo4j source-declared properties; near uses horizontal bounding-box midpoints, not boundaries",
                    "reviewRequired":True,"hardwareCommandsAllowed":False,"physicalValidated":False}
    finally:driver.close()
