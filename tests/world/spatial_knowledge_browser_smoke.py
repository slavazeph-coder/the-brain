"""Browser acceptance against the real municipal fixture, CityGML and active map."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
WORLD = {"schema":"brainsnn.world.v1","name":"Shared graph fixture","provenance":"authored",
         "scaleReviewed":True,"mapReviewed":True,"width":10,"depth":8,
         "objects":[{"id":"cabinet","x":1,"z":2,"w":2,"d":1,"h":2,"kind":"obstacle"}]}
GML = """<?xml version="1.0" encoding="UTF-8"?>
<core:CityModel xmlns:core="http://www.opengis.net/citygml/2.0" xmlns:bldg="http://www.opengis.net/citygml/building/2.0" xmlns:gml="http://www.opengis.net/gml">
 <core:cityObjectMember><bldg:Building gml:id="B1">
 <bldg:measuredHeight uom="m">22</bldg:measuredHeight><bldg:function>1000</bldg:function>
 <bldg:roofType>1000</bldg:roofType>
 <bldg:boundedBy><bldg:RoofSurface gml:id="R1"/></bldg:boundedBy>
 </bldg:Building></core:cityObjectMember>
 <core:cityObjectMember><bldg:Building gml:id="B2"><bldg:measuredHeight uom="ft">50</bldg:measuredHeight></bldg:Building></core:cityObjectMember>
</core:CityModel>"""


def run(page, ctx, origin):
    errors=[]
    page.on("pageerror",lambda error:errors.append(str(error)))
    page.goto(origin+"/world/spatial-knowledge.html")
    page.locator("#toronto").click()
    expect(page.locator("#source-status")).to_contain_text("168 entities",timeout=30000)
    page.locator("#preset").select_option("roof")
    page.locator("#run").click()
    expect(page.locator("#query-status")).to_contain_text("Receipt SHA-256")
    with page.expect_download() as dl:
        page.locator("#query-download").click()
    r=json.loads(dl.value.path().read_bytes())
    assert r["counts"]=={"candidates":168,"matched":0,"excluded":0,"unknown":168}
    with page.expect_download() as dl:
        page.locator("#graph-download").click()
    source=json.loads(dl.value.path().read_bytes())
    assert source["graph"]["sourceSha256"]==r["sourceSha256"]
    assert len(source["graph"]["nodes"])==168
    page.locator("#preset").select_option("height")
    page.locator("#run").click()
    expect(page.locator("#query-status")).to_contain_text("Receipt SHA-256")
    expect(page.locator("#results")).to_be_visible()
    page.locator("#advice-example").click()
    expect(page.locator("#advice-status")).to_contain_text("Authored contract example")
    page.locator("#advice-run").click()
    expect(page.locator("#advice-status")).to_contain_text("No model or sensor execution verified")
    receipt=json.loads(page.locator("#advice-result").inner_text())
    assert not receipt["hardwareCommandsAllowed"] and not receipt["geometryChanged"]
    frame=json.loads(page.locator("#frame").input_value())
    frame["capturedAtMs"]=1
    page.locator("#frame").fill(json.dumps(frame))
    page.locator("#advice-run").click()
    expect(page.locator("#advice-status")).to_contain_text("stale")
    expect(page.locator("#advice-result")).to_be_hidden()
    page.evaluate("(w)=>sessionStorage.setItem('brainsnn.space.v1',JSON.stringify({schema:'brainsnn.space.v1',source:'workspace',world:w}))",WORLD)
    page.locator("#space").click()
    expect(page.locator("#source-status")).to_contain_text("Shared graph fixture")
    expect(page.locator("#advice-result")).to_be_hidden()
    page.locator("#preset").select_option("count")
    page.locator("#run").click()
    expect(page.locator("#query-status")).to_contain_text("Receipt SHA-256")
    with page.expect_download() as dl:
        page.locator("#query-download").click()
    assert json.loads(dl.value.path().read_bytes())["counts"]["matched"]==2
    with TemporaryDirectory() as tmp:
        gml=Path(tmp)/"fixture.gml";gml.write_text(GML,encoding="utf8")
        page.locator("#kind").select_option("citygml-2-building-subset")
        page.locator("#source-file").set_input_files(str(gml))
        expect(page.locator("#source-status")).to_contain_text("3 entities")
        expect(page.locator("#source-status")).to_contain_text("1 relationships")
        page.locator("#preset").select_option("height")
        page.locator("#run").click()
        expect(page.locator("#query-status")).to_contain_text("Receipt SHA-256")
        with page.expect_download() as dl:
            page.locator("#query-download").click()
        r=json.loads(dl.value.path().read_bytes())
        assert r["counts"]=={"candidates":2,"matched":1,"excluded":0,"unknown":1}
        assert r["rows"][0]["node"]["sourceId"]=="B1"
        bad=Path(tmp)/"unsafe.gml";bad.write_text("<!DOCTYPE a [<!ENTITY x SYSTEM 'file:///etc/passwd'>]><a/>")
        page.locator("#source-file").set_input_files(str(bad))
        expect(page.locator("#source-status")).to_contain_text("Source rejected")
        expect(page.locator("#run")).to_be_disabled()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth+1")
    assert not errors,errors


def main():
    server=ThreadingHTTPServer(("127.0.0.1",0),partial(SimpleHTTPRequestHandler,directory=str(ROOT/"brainsnn-r3f-app/public")))
    Thread(target=server.serve_forever,daemon=True).start()
    try:
        origin=f"http://127.0.0.1:{server.server_port}"
        with sync_playwright() as p:
            for engine in ("chromium","webkit"):
                with getattr(p,engine).launch() as browser:
                    for width in (1360,390):
                        with browser.new_context(viewport={"width":width,"height":900},has_touch=width==390,accept_downloads=True,service_workers="block") as ctx:
                            run(ctx.new_page(),ctx,origin)
                            print(f"PASS spatial knowledge {engine} {width}px",flush=True)
    finally:
        server.shutdown();server.server_close()


if __name__=="__main__":
    main()
