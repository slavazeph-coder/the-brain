"""Real CPU algorithms and local HTTP round-trips, not field qualification."""
import json
import math
from pathlib import Path
import tempfile
from threading import Thread
import unittest
from urllib.request import Request, urlopen
from urllib.error import HTTPError

import numpy as np
from robotics.physical_intelligence import contracts as c, weather, gaussian, closed_loop, gateway
from robotics.physical_intelligence.__main__ import main, verify_job


def weather_rows(sitebase,day,count):
    result=[]
    for i in range(count):
        features=[20+i*8,(i%4)/4,((i+1)%3)/3,0.1]
        coarse=[10+i*.1,4+i*.1,3,1]
        correction=[2+.015*features[0]-features[1],1+.01*features[0],.4+features[1],-.3]
        result.append({"site":sitebase+str(i%5),"validAt":f"2026-12-{day:02d}T{i%24:02d}:00:00Z","features":features,
                       "coarse":coarse,"observed":[a+b for a,b in zip(coarse,correction)]})
    return result


def training():
    return {"schema":"brainsnn.weather-residual-training.v1","provider":"Authored paired fixture","license":{"name":"authored","attribution":"mathematical fixture","useScope":"authored"},
            "ridge":.0001,"training":weather_rows("train",1,20),"calibration":weather_rows("cal",2,8),"test":weather_rows("test",3,8)}


def predict_request(model):
    return {"schema":"brainsnn.weather-residual-prediction.v1","modelSha256":c.digest(c.json_bytes(model)),"issuedAt":"2026-12-04T00:00:00Z","validAt":"2026-12-04T01:00:00Z",
            "registrationSha256":"a"*64,"grid":{"x0":0,"z0":0,"spacingM":100,"columns":2,"rows":1},
            "cells":[{"features":[50,.4,.5,.1],"coarse":[10,4,3,1]},None]}


def ply_fixture():
    names=list(gaussian.BASE)+[f"f_rest_{i}" for i in range(9)]
    header=("ply\nformat binary_little_endian 1.0\nelement vertex 2\n"+"\n".join("property float "+v for v in names)+"\nend_header\n").encode()
    rows=np.zeros((2,len(names)),dtype="<f4")
    for i in range(2):
        for k,v in {"x":-.3+i*.6,"z":3.0+i*.4,"scale_0":-1.3,"scale_1":-1.3,"scale_2":-1.3,"rot_0":1,"opacity":4,"f_dc_0":.9-i*.4,"f_dc_1":.2,"f_dc_2":.3}.items():
            rows[i,names.index(k)]=v
    return header+rows.tobytes()


def camera_fixture(shift=0.):
    return {"width":80,"height":60,"fx":64,"fy":64,"cx":39.5,"cy":29.5,
            "worldFromCamera":[[1,0,0,shift],[0,-1,0,0],[0,0,-1,0],[0,0,0,1]]}


def wall():
    return np.array([[[5,0,0],[5,3,10],[5,3,0]],[[5,0,0],[5,0,10],[5,3,10]]],np.float64)


def loop_request(mesh_sha):
    world={"schema":"brainsnn.world.v1","width":8,"depth":10,"provenance":"authored","mapReviewed":True,"scaleReviewed":True,
           "objects":[{"id":"wall","x":5,"z":0,"w":.15,"d":10,"h":3}]}
    return {"schema":"brainsnn.closed-loop-study.v1","meshSha256":mesh_sha,"worldSha256":c.digest(c.json_bytes(world)),"world":world,
            "registrationBasis":"operator-declared-common-local-metric-frame","registrationSha256":"b"*64,
            "start":[1,5],"goal":[3,5],"cameraHeightM":1.5,"radiusM":.2,"steps":20,"stepM":.25}


class NativeContracts(unittest.TestCase):
    def test_learned_weather_and_missing_cells(self):
        result=weather.train(training())
        for key in weather.VARIABLES:
            self.assertLess(result["heldOut"]["corrected"][key]["mae"],result["heldOut"]["baseline"][key]["mae"])
        m=result["model"];grid=weather.predict(m,predict_request(m))
        self.assertEqual(grid["provenance"],"authored-study")
        self.assertTrue(all(x["temperatureC"][1] is None for x in grid["members"]))
        self.assertGreater(grid["members"][0]["temperatureC"][0],10)
        bad=training();bad["test"][0]["site"]=bad["training"][0]["site"]
        with self.assertRaisesRegex(ValueError,"leakage"):weather.train(bad)
        with self.assertRaises(ValueError):weather.predict(m,{**predict_request(m),"modelSha256":"f"*64})

    def test_gaussian_actual_ply_activations_sh_and_camera(self):
        p=gaussian.load_ply(ply_fixture(),2)
        self.assertEqual(p["colors"].shape,(2,4,3));self.assertEqual(p["sh_degree"],1)
        self.assertTrue(np.allclose(p["quats"][:,0],1))
        self.assertTrue(np.allclose(p["scales"],math.exp(-1.3)))
        self.assertTrue((p["opacities"]>.9).all())
        with self.assertRaises(ValueError):gaussian.load_ply(ply_fixture()[:-4])
        w,h,m,k=gaussian.camera(camera_fixture())
        self.assertEqual((w,h),(80,60));self.assertTrue(np.allclose(m@np.asarray(camera_fixture()["worldFromCamera"]),np.eye(4)))
        bad=camera_fixture();bad["worldFromCamera"][0][0]=2
        with self.assertRaises(ValueError):gaussian.camera(bad)

    def test_closed_loop_real_raster_and_binding(self):
        request=loop_request("a"*64)
        report,views=closed_loop.run_study(request,wall())
        self.assertEqual(report["terminal"],"goal-reached")
        self.assertGreater(len(views),1)
        self.assertNotEqual(report["steps"][0]["depthSha256"],report["steps"][-1]["depthSha256"])
        self.assertNotEqual(views[0][0]["worldFromCamera"],views[-1][0]["worldFromCamera"])
        self.assertFalse(report["physicalValidated"])
        self.assertFalse(closed_loop.swept_clear([4,5],[6,5],request["world"],.2))
        # Wall moved behind the camera: misses are unknown, never free.
        stopped,_=closed_loop.run_study(request,wall()-np.array([10,0,0]))
        self.assertEqual(stopped["terminal"],"sensor-unknown")
        moving={**request,"stepSeconds":.2,"maxActorGapS":.5,"dynamicTracks":[{"id":"cart","samples":[{"timeS":0,"centre":[2.5,1.5,5],"size":[.5,3,3]},{"timeS":.4,"centre":[2.5,1.5,5],"size":[.5,3,3]},{"timeS":.8,"centre":[2.5,1.5,5],"size":[.5,3,3]}]}]}
        dynamic,_=closed_loop.run_study(moving,wall())
        self.assertEqual(dynamic["dynamicActors"],1);self.assertIn(dynamic["terminal"],("sensor-obstacle","dynamic-envelope-stop","dynamic-track-unknown"))
        self.assertEqual(dynamic["steps"][0]["visibleDynamicBoxes"],1)
        self.assertLess(dynamic["steps"][0]["nearestOpticalZM"],report["steps"][0]["nearestOpticalZM"])
        raw=c.json_bytes(report)
        req={"schema":"brainsnn.loop-gaussian-request.v1","loopReportSha256":c.digest(raw),"registrationSha256":"b"*64,"metadataSha256":"c"*64,
             "scaleBasis":"authored common local frame","frames":[{"step":1,"frameNumber":0,"frameSha256":"d"*64,"timeS":0}]}
        bound=gaussian.loop_views(req,raw)
        self.assertEqual(bound["views"][0]["camera"]["worldFromCamera"],views[1][0]["worldFromCamera"])
        with self.assertRaisesRegex(ValueError,"registration"):gaussian.loop_views({**req,"registrationSha256":"e"*64},raw)

    def test_real_glb_cli_output_and_integrity(self):
        import trimesh
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            triangles=wall();mesh=trimesh.Trimesh(vertices=triangles.reshape(-1,3),faces=np.arange(6).reshape(-1,3),process=False)
            glb=root/"wall.glb";glb.write_bytes(mesh.export(file_type="glb"))
            req=root/"request.json";req.write_bytes(c.json_bytes(loop_request(c.digest(glb.read_bytes()))))
            out=root/"job"
            self.assertEqual(main(["closed-loop",str(req),"--mesh",str(glb),"--out",str(out)]),0)
            self.assertTrue(verify_job(out)["integrityValid"])
            result=json.loads((out/"result.json").read_text())
            self.assertEqual(result["terminal"],"goal-reached")
            (out/"depth-000.npy").write_bytes(b"tampered")
            with self.assertRaises(ValueError):verify_job(out)

    def test_gateway_actual_auth_and_review_only_proposal(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            req=root/"train.json";req.write_bytes(c.json_bytes(training()))
            out=root/"train"
            self.assertEqual(main(["weather-train",str(req),"--out",str(out)]),0)
            model=parse_result(out)["model"]
            pred=root/"predict.json";pred.write_bytes(c.json_bytes(predict_request(model)))
            self.assertEqual(main(["weather-predict",str(pred),"--model",str(out/"weather-model.json"),"--out",str(root/"prediction")]),0)
            pin=c.digest((out/"receipt.json").read_bytes())
            reg=gateway.Registry(root,{"schema":"brainsnn.grace-registry.v1","receipts":[{"id":"study","path":"train/receipt.json","sha256":pin}],"cityDatasetId":None})
            token="local-test-token-"+"z"*32
            server=gateway.make_server(reg,token,0);thread=Thread(target=server.serve_forever,daemon=True);thread.start()
            url=f"http://127.0.0.1:{server.server_port}"
            def request(path,data=None,auth=True):
                headers={"Content-Type":"application/json"}
                if auth:headers["Authorization"]="Bearer "+token
                with urlopen(Request(url+path,data=None if data is None else c.json_bytes(data),headers=headers),timeout=10) as response:return json.load(response)
            try:
                with self.assertRaises(HTTPError) as e:request("/v1/catalog",auth=False)
                self.assertEqual(e.exception.code,401)
                self.assertFalse(request("/v1/catalog")["automaticApproval"])
                self.assertEqual(request("/v1/receipt/study")["receiptSha256"],pin)
                proposal={"schema":"brainsnn.grace-proposal.v1","operation":"engineering","evidenceIds":["study"],
                          "request":{"schema":"brainsnn.engineering-job.v1","operation":"beam-study","params":{}}}
                p=request("/v1/proposal",proposal)
                self.assertEqual(p["approvalStatus"],"pending-operator-review");self.assertFalse(p["jobExecuted"])
                handoff=gateway.reviewed_request(reg,p,p["proposalSha256"]);self.assertTrue(handoff["operatorReviewDeclared"]);self.assertFalse(handoff["jobExecuted"])
                with self.assertRaises(ValueError):gateway.reviewed_request(reg,{**p,"request":{**p["request"],"operation":"rc-step"}},p["proposalSha256"])
                with self.assertRaises(HTTPError):request("/v1/proposal",{**proposal,"operation":"exec"})
                with self.assertRaises(HTTPError):request("/v1/receipt/unregistered")
                self.assertFalse((root/"engineering").exists())
            finally:server.shutdown();server.server_close();thread.join(timeout=5)


def parse_result(path):
    return c.parse((path/"result.json").read_bytes())


if __name__=="__main__":unittest.main()
