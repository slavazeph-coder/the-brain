import sys
import os
import json
import unittest
import tempfile
import threading
import subprocess
import shutil
from pathlib import Path
from http.server import HTTPServer,BaseHTTPRequestHandler
from unittest.mock import patch
import numpy as np
import cv2
import av
ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/"scripts"))
import world_native_multiview as m
import world_native_grace as g
import world_native_multiview_qualify as q
import world_native_texture_sequence as seq
import struct

AUTH=dict(authorized_recording=True,no_identity_tracking=True,consented_single_subject=True)
def saved(path,value):
    m.write(path,value);return str(path)
def video(path,image):
    with av.open(str(path),"w") as f:
        stream=f.add_stream("mpeg4",rate=25)
        stream.width=image.shape[1];stream.height=image.shape[0];stream.pix_fmt="yuv420p"
        for i in range(4):
            frame=av.VideoFrame.from_ndarray(image,format="bgr24")
            for packet in stream.encode(frame):f.mux(packet)
        for packet in stream.encode():f.mux(packet)

class NativeTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.p=Path(self.temp.name)
    def tearDown(self):self.temp.cleanup()
    def folder(self,name):return m.newdir(self.p/name)
    def capture(self,name,im):
        src=self.p/(name+".mp4")
        video(src,im)
        out=self.folder(name)
        job={**AUTH,"cameraId":name,"video":str(src),"videoSha256":m.sha(src)}
        c=m.decode(job,out)
        return saved(out/"receipt.json",c),c,src
    def test_actual_codec_pts_and_tamper(self):
        im=np.full((120,160,3),127,np.uint8)
        path,c,src=self.capture("cam-a",im)
        self.assertEqual(len(c["frames"]),4)
        self.assertAlmostEqual(c["frames"][1]["videoTimeS"],.04,places=5)
        self.assertEqual(c["sourceSha256"],m.sha(src))
        self.assertEqual(m.capture(path)[0],c)
        Path(path).parent.joinpath("000000.jpg").write_bytes(b"tampered")
        with self.assertRaisesRegex(ValueError,"digest mismatch"):m.capture(path)
    def test_no_consent_or_duplicate_publication(self):
        with self.assertRaises(ValueError):m.authorization({},pose=True)
        f=self.p/"report.json";m.write(f,{"x":1})
        with self.assertRaises(ValueError):m.write(f,{"x":2})
        self.assertEqual(m.read(f),{"x":1})
        with self.assertRaises(ValueError):q.qualify({**AUTH,"recordingKind":"synthetic"})
    def test_native_aruco_pnp_fit_and_holdout(self):
        im=np.full((480,640,3),255,np.uint8)
        dictionary=cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)
        markers={}
        # Native camera calibration from automatically found markers in actual encoded video.
        # Known synthetic metric scene. Independent marker holdout is not used in fitting.
        for i,(x,y,z) in enumerate([(75,50,2.),(320,50,2.6),(100,270,3.2),(420,240,2.3)]):
            mark=cv2.aruco.generateImageMarker(dictionary,i,100)
            im[y:y+100,x:x+100]=cv2.cvtColor(mark,cv2.COLOR_GRAY2BGR)
            xyz=[[(u-319.5)*z/500,-(v-239.5)*z/500,-z] for u,v in [(x,y),(x+99,y),(x+99,y+99),(x,y+99)]]
            markers[str(i)]={"cornersM":xyz,"role":"holdout" if i==3 else "fit"}
        cpath,c,_=self.capture("cam-cal",im)
        lidar=self.p/"room.npy"
        # Authored registered points include a second misleading surveyed surface; the holdout test rejects the wrong match.
        cloud=[v for marker in markers.values() for v in marker["cornersM"]]+[[x+.3,y,z] for x,y,z in markers["3"]["cornersM"]]
        np.save(lidar,np.array(cloud,dtype=float))
        survey=self.p/"survey.json";m.write(survey,{"frame":"right-handed-y-up-local-m","roomSha256":m.sha(lidar),"markers":markers})
        job={**AUTH,"capture":cpath,"frameIndex":0,"lidar":str(lidar),"roomSha256":m.sha(lidar),"survey":str(survey),"surveySha256":m.sha(survey),"intrinsics":{"fx":500,"fy":500,"cx":319.5,"cy":239.5},"lens":"undistorted-pinhole","offsetS":0,"gatePx":3}
        r=m.calibrate(job,self.folder("cal"))
        self.assertTrue(r["passed"],r)
        self.assertLess(r["holdoutP95Px"],3)
        self.assertLess(np.linalg.norm(r["camera"]["centreM"]),.06)
        self.assertTrue(np.allclose(r["camera"]["cameraToWorldRotation"],np.diag([1,-1,-1]),atol=.03))
        # A corrupted independent surveyed tag must fail the gate, rather than fitting it.
        markers["3"]["cornersM"]=[[x+.3,y,z] for x,y,z in markers["3"]["cornersM"]]
        bad=self.p/"bad-survey.json";m.write(bad,{"frame":"right-handed-y-up-local-m","roomSha256":m.sha(lidar),"markers":markers})
        r=m.calibrate({**job,"survey":str(bad),"surveySha256":m.sha(bad)},self.folder("bad-cal"))
        self.assertFalse(r["passed"])
    def test_texture_depth_occlusion_and_unknown(self):
        geom=self.p/"uv.npz"
        np.savez(geom,positions=np.array([[[0.,0.,2.],[0.1,0.,3.]]]),normals=np.array([[[0.,0.,-1.],[0.,0.,-1.]]]))
        views=[]
        for i,color in enumerate([(0,0,220),(220,0,0)]):
            im=np.full((120,160,3),color,np.uint8);path,c,_=self.capture("cam-"+str(i),im)
            cal={"schema":"brainsnn.native-calibration.v1","passed":True,"roomSha256":"a"*64,"camera":{"id":c["cameraId"],"sourceSha256":c["sourceSha256"],"width":160,"height":120,"fx":100,"fy":100,"cx":79.5,"cy":59.5,"centreM":[i*.1,0,0],"cameraToWorldRotation":np.eye(3).tolist(),"offsetS":0,"lens":"undistorted-pinhole"}}
            cf=self.p/f"cal{i}.json";m.write(cf,cal)
            d=self.p/f"d{i}.npy";np.save(d,np.full((120,160),2.))
            mask=self.p/f"mask{i}.png";cv2.imwrite(str(mask),np.full((120,160),255,np.uint8))
            views.append(dict(capture=path,calibration=str(cf),calibrationSha256=m.sha(cf),frameIndex=0,frameSha256=c["frames"][0]["frameSha256"],depth=str(d),depthSha256=m.sha(d),mask=str(mask),maskSha256=m.sha(mask)))
        out=self.folder("texture")
        r=m.texture({**AUTH,"geometry":str(geom),"geometrySha256":m.sha(geom),"roomSha256":"a"*64,"timeS":0,"views":views},out)
        atlas=cv2.imread(str(out/"atlas.png"),cv2.IMREAD_UNCHANGED)
        self.assertEqual((r["coveredTexels"],r["multiViewTexels"]),(1,1))
        self.assertEqual(atlas[0,0,3],255);self.assertEqual(atlas[0,1,3],0)
        self.assertGreater(int(atlas[0,0,0]),120);self.assertGreater(int(atlas[0,0,2]),120)
    def test_glb_texture_asset_and_topology(self):
        f=self.p/"mesh.npz"
        vertices=np.array([[0,0,0],[1,0,0],[0,1,0]],dtype=float)
        uv=np.array([[0,0],[1,0],[0,1]],dtype=float)
        np.savez(f,vertices=vertices,uv=uv,triangles=np.array([[0,1,2]],dtype=int))
        atlas=self.p/"atlas.png";cv2.imwrite(str(atlas),np.full((2,2,4),255,np.uint8))
        glb=self.p/"mesh.glb"
        topology=seq.glb(glb,f,atlas)
        data=glb.read_bytes()
        magic,version,size=struct.unpack("<4sII",data[:12])
        self.assertEqual((magic,version,size),(b"glTF",2,len(data)))
        size,tag=struct.unpack("<I4s",data[12:20])
        doc=json.loads(data[20:20+size]);self.assertEqual(tag,b"JSON")
        self.assertEqual(doc["images"][0]["mimeType"],"image/png")
        self.assertEqual(doc["materials"][0]["alphaMode"],"MASK")
        np.savez(f,vertices=vertices+.1,uv=uv,triangles=np.array([[0,1,2]],dtype=int))
        self.assertEqual(seq.glb(self.p/"next.glb",f,atlas,topology),topology)
        np.savez(f,vertices=vertices,uv=uv*.5,triangles=np.array([[0,1,2]],dtype=int))
        with self.assertRaises(ValueError):seq.glb(self.p/"bad.glb",f,atlas,topology)
    def test_pose_assembly_uses_real_contract_and_holdout(self):
        views=[]
        for i in range(3):
            # Authored 2D poses: not RTMW inference. Exercise actual browser schema interoperability.
            cam={"id":f"cam-{i}","sourceSha256":str(i+1)*64,"width":640,"height":480,"fx":520,"fy":520,"cx":320,"cy":240,"centreM":[i*.5,0,0],"cameraToWorldRotation":np.eye(3).tolist(),"offsetS":i*.01,"lens":"undistorted-pinhole"}
            c=self.p/f"cal{i}.json"
            m.write(c,{"schema":"brainsnn.native-calibration.v1","roomSha256":"a"*64,"camera":cam,"passed":True})
            f=[]
            for j in range(3):
                f.append({"index":j,"videoTimeS":j*.1+i*.01,"frameSha256":"b"*64,"keypoints":[[320-i*.5*520/3,240]]*133,"scores":[.9]*133})
            p=self.p/f"pose{i}.json";m.write(p,{"schema":"brainsnn.native-rtmw.v1","cameraId":cam["id"],"sourceSha256":cam["sourceSha256"],"frames":f})
            views.append(dict(calibration=str(c),calibrationSha256=m.sha(c),pose=str(p),poseSha256=m.sha(p)))
        val=m.assemble({**AUTH,"views":views,"roomSha256":"a"*64,"holdoutCameraId":"cam-2"},self.p)
        src=self.p/"source.json";m.write(src,val)
        mod=(ROOT/"brainsnn-r3f-app/public/world/multiview-evidence.mjs").as_uri()
        js="import fs from 'node:fs';import {reconstruct} from "+json.dumps(mod)+";const r=await reconstruct(fs.readFileSync(process.argv[1],'utf8'));console.log(JSON.stringify(r.coverage));"
        run=subprocess.run(["node","--input-type=module","-e",js,str(src)],check=True,capture_output=True,text=True)
        self.assertEqual(json.loads(run.stdout)["reconstructed"],399)
    def test_grace_local_protocol_discards_drafts(self):
        report=self.p/"report.json"
        m.write(report,{"schema":"brainsnn.multiview-report.v1","coverage":{"cameraCount":3,"frames":5,"private":"not sent"},"metrics":{"medianHoldoutReprojectionPx":2},"frames":[{"private":"never send"}]})
        calls=[];token="a"*64
        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                calls.append(self.path);self.respond({"csrf":token,"localConfigured":True,"localModel":"nemotron-local"})
            def do_POST(self):
                body=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                calls.append((self.path,body,self.headers.get("X-Grace-Token"),self.headers.get("Origin")))
                if self.path.endswith("/start"):self.respond({"session":"test-session","model":"nemotron-local","mode":"local_text"})
                elif self.path.endswith("/turn"):self.respond({"reply":"Review independent evidence.","draft":[{"task":"discard"}],"mode":"local_text","execution":"not_available"})
                else:self.respond({"ended":True})
            def respond(self,v):
                data=json.dumps(v).encode();self.send_response(200);self.send_header("Content-Length",str(len(data)));self.end_headers();self.wfile.write(data)
            def log_message(self,*args):pass
        server=HTTPServer(("127.0.0.1",0),Handler);thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
        try:
            result=g.review({"report":str(report),"reportSha256":m.sha(report),"expectedModel":"nemotron-local","gracePort":server.server_port,"allowAggregateAgentRequest":True})
        finally:server.shutdown();server.server_close();thread.join()
        self.assertTrue(result["sessionClosed"]);self.assertTrue(result["discardedTaskDrafts"]);self.assertNotIn("drafts",result)
        self.assertEqual([x[0] for x in calls[1:]],["/api/local/start","/api/local/turn","/api/local/end"])
        self.assertTrue(all(x[2]==token for x in calls[1:]))
        self.assertNotIn("private",calls[2][1]["message"]);self.assertIn("cameraCount",calls[2][1]["message"])
    def test_nemotron_aggregate_only_no_unapproved_network(self):
        with self.assertRaises(ValueError):m.advisory({},self.p)
        with self.assertRaises(ValueError):g.review({})
if __name__=="__main__":unittest.main()
