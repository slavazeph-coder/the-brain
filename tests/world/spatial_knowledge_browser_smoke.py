"""Real Toronto data, shared map, CityGML metadata and exact replay in two browsers."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from threading import Thread

from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[2]
WORLD = {"schema":"brainsnn.world.v1","name":"Knowledge test room","provenance":"observed",
         "scaleReviewed":True,"mapReviewed":True,"width":10,"depth":8,
         "objects":[{"id":"unknown","name":"Occluded corner","x":1,"z":1,"w":2,"d":1,"h":0.1,"kind":"unknown"},
                    {"id":"no-go","name":"Restricted area","x":5,"z":4,"w":1,"d":1,"h":0.1,"kind":"no-go"}]}

CITY2 = b"""<?xml version="1.0" encoding="UTF-8"?>
<core:CityModel xmlns:core="http://www.opengis.net/citygml/2.0" xmlns:b="http://www.opengis.net/citygml/building/2.0" xmlns:gml="http://www.opengis.net/gml">
 <core:cityObjectMember><b:Building gml:id="b1">
  <b:measuredHeight uom="m">24</b:measuredHeight><b:function codeSpace="fixture-codes">1000</b:function>
  <b:consistsOfBuildingPart><b:BuildingPart gml:id="p1"><b:measuredHeight uom="m">12</b:measuredHeight></b:BuildingPart></b:consistsOfBuildingPart>
 </b:Building></core:cityObjectMember>
 <core:cityObjectMember><b:Building gml:id="b2"><b:measuredHeight uom="ft">100</b:measuredHeight><b:function>1</b:function><b:function>2</b:function></b:Building></core:cityObjectMember>
</core:CityModel>"""
CITY3 = b"""<core:CityModel xmlns:core="http://www.opengis.net/citygml/3.0" xmlns:b="http://www.opengis.net/citygml/building/3.0" xmlns:con="http://www.opengis.net/citygml/construction/3.0" xmlns:gml="http://www.opengis.net/gml/3.2">
 <core:cityObjectMember><b:Building gml:id="b3"><con:yearOfConstruction>1999</con:yearOfConstruction></b:Building></core:cityObjectMember>
</core:CityModel>"""


def upload(page, raw, name="fixture.gml"):
    page.locator("#citygml").set_input_files({"name":name,"mimeType":"application/xml","buffer":raw})


def ask(page, question):
    page.locator("#question").fill(question)
    page.locator("#ask").click()


def main():
    server=ThreadingHTTPServer(("127.0.0.1",0),partial(SimpleHTTPRequestHandler,directory=str(ROOT/"brainsnn-r3f-app/public")))
    thread=Thread(target=server.serve_forever,daemon=True);thread.start()
    url=f"http://127.0.0.1:{server.server_port}/world/spatial-knowledge.html"
    try:
        with sync_playwright() as p:
            for engine in ("chromium","webkit"):
                with getattr(p,engine).launch() as browser:
                    for width in (1360,390):
                        with browser.new_context(viewport={"width":width,"height":900},has_touch=width==390,accept_downloads=True,service_workers="block") as ctx:
                            page=ctx.new_page();errors=[]
                            page.on("pageerror",lambda e:errors.append(str(e)))
                            page.goto(url)
                            expect(page.locator("#summary")).to_contain_text("5 matched / provided",timeout=30000)
                            expect(page.locator("#summary")).to_contain_text("168 total massing-form")
                            expect(page.locator("#map")).to_be_visible()
                            expect(page.locator("#map rect")).to_have_count(168)
                            page.locator("#rows button").first.click()
                            expect(page.locator("#detail")).to_contain_text("properties.AVG_HEIGHT")
                            expect(page.locator("#detail")).to_contain_text("sourceSha256")
                            with page.expect_download() as download:
                                page.locator("#receipt").click()
                            receipt=download.value.path().read_bytes()
                            page.locator("#verify").set_input_files({"name":"answer.json","mimeType":"application/json","buffer":receipt})
                            expect(page.locator("#verify-status")).to_contain_text("Replay verified",timeout=15000)
                            bad=json.loads(receipt);bad["result"]["matched"]=6
                            page.locator("#verify").set_input_files({"name":"bad.json","mimeType":"application/json","buffer":json.dumps(bad).encode()})
                            expect(page.locator("#verify-status")).to_contain_text("Receipt rejected")
                            ask(page,"Coverage of accessible entrance")
                            expect(page.locator("#summary")).to_contain_text("168 unknown")
                            ask(page,"Which roofs can support solar panels?")
                            expect(page.locator("#query-status")).to_contain_text("Query refused")
                            expect(page.locator("#receipt")).to_be_disabled()
                            page.evaluate("(world)=>sessionStorage.setItem('brainsnn.space.v1',JSON.stringify({schema:'brainsnn.space.v1',source:'workspace',world}))",WORLD)
                            page.locator("#world").click()
                            expect(page.locator("#source-details")).to_contain_text("Knowledge test room")
                            page.locator("#kind").select_option("map-object")
                            ask(page,"List unknown regions")
                            expect(page.locator("#summary")).to_contain_text("1 matched / provided")
                            expect(page.locator("#rows")).to_contain_text("Occluded corner")
                            ask(page,"List no-go regions")
                            expect(page.locator("#rows")).to_contain_text("Restricted area")
                            upload(page,CITY2)
                            expect(page.locator("#source-details")).to_contain_text("CityGML 2.0 metadata")
                            ask(page,"How many buildings are taller than 20 m?")
                            expect(page.locator("#summary")).to_contain_text("1 matched / provided")
                            expect(page.locator("#summary")).to_contain_text("1 unknown")
                            page.locator("#rows button").first.click()
                            expect(page.locator("#detail")).to_contain_text("fixture-codes")
                            ask(page,"Coverage of building function")
                            expect(page.locator("#summary")).to_contain_text("1 unknown")
                            page.locator("#kind").select_option("building-part")
                            ask(page,"Coverage of height")
                            expect(page.locator("#summary")).to_contain_text("1 matched / provided")
                            upload(page,CITY3,"fixture3.gml")
                            expect(page.locator("#source-details")).to_contain_text("CityGML 3.0 metadata")
                            ask(page,"Coverage of year built")
                            expect(page.locator("#summary")).to_contain_text("1 matched / provided")
                            expect(page.locator("#rows")).to_contain_text("1999")
                            upload(page,b'<!DOCTYPE CityModel [<!ENTITY e "bad">]>'+CITY3,"unsafe.gml")
                            expect(page.locator("#source-status")).to_contain_text("DTD/entity declarations are forbidden")
                            expect(page.locator("#receipt")).to_be_disabled()
                            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth+1")
                            assert not errors,errors
                            print(f"PASS spatial knowledge real Toronto + room + CityGML 2/3 + tamper {engine} {width}px",flush=True)
    finally:
        server.shutdown();server.server_close()


if __name__=="__main__":
    main()
