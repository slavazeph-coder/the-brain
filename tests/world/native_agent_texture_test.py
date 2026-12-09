"""Transport failure and native asset integrity regressions; no live LLM claims."""
import contextlib
import io
import json
import struct
import sys
import tempfile
import threading
import unittest
import urllib.error
import zipfile
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest.mock import patch

import cv2
import numpy as np

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/"scripts"))
import world_native_grace as grace
import world_native_multiview as native
import world_native_texture_sequence as sequence


class NativeAgentTextureTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.path=Path(self.temp.name)
        self.report=self.path/"report.json"
        native.write(self.report,{"schema":"brainsnn.multiview-report.v1","coverage":{"cameraCount":3},"metrics":{"medianHoldoutReprojectionPx":2.5}})
        self.job={"report":str(self.report),"reportSha256":native.sha(self.report),"expectedModel":"nemotron-local","allowAggregateAgentRequest":True}

    def tearDown(self):
        self.temp.cleanup()

    @contextlib.contextmanager
    def grace_server(self,responses):
        calls=[]
        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                calls.append((self.path,None))
                self.respond(*responses[self.path])
            def do_POST(self):
                body=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                calls.append((self.path,body))
                self.respond(*responses[self.path])
            def respond(self,status,value):
                if callable(value):value=value()
                data=json.dumps(value).encode()
                self.send_response(status)
                self.send_header("Content-Type","application/json")
                self.send_header("Content-Length",str(len(data)))
                self.end_headers();self.wfile.write(data)
            def log_message(self,*args):pass
        server=HTTPServer(("127.0.0.1",0),Handler)
        thread=threading.Thread(target=server.serve_forever,daemon=True)
        thread.start()
        try:yield {**self.job,"gracePort":server.server_port},calls
        finally:server.shutdown();server.server_close();thread.join()

    def responses(self):
        return {
            "/api/bootstrap":(200,{"csrf":"a"*64,"localConfigured":True,"localModel":"nemotron-local"}),
            "/api/local/start":(200,{"session":"b"*64,"model":"nemotron-local","mode":"local_text"}),
            "/api/local/turn":(200,{"reply":"Review the held-out observations.","draft":[],"mode":"local_text","execution":"not_available"}),
            "/api/local/end":(200,{"ended":True}),
        }

    def test_model_mismatch_never_starts_session(self):
        responses=self.responses()
        responses["/api/bootstrap"][1]["localModel"]="wrong-model"
        with self.grace_server(responses) as (job,calls):
            with self.assertRaisesRegex(ValueError,"runtime unavailable"):grace.review(job)
        self.assertEqual([path for path,_ in calls],["/api/bootstrap"])

    def test_turn_failures_always_close_transient_session(self):
        cases=[((502,{"error":"offline"}),urllib.error.HTTPError),((200,[]),ValueError),((200,{"mode":"local_text","execution":"executed","reply":"invalid"}),ValueError),((200,{"mode":"local_text","execution":"not_available","reply":"   "}),ValueError)]
        for value,error in cases:
            with self.subTest(value=value):
                responses=self.responses();responses["/api/local/turn"]=value
                with self.grace_server(responses) as (job,calls):
                    with self.assertRaises(error):grace.review(job)
                self.assertEqual(calls[-1],("/api/local/end",{"session":"b"*64}))

    def test_unconfirmed_cleanup_does_not_publish_success(self):
        responses=self.responses();responses["/api/local/end"]=(200,{"ended":False})
        with self.grace_server(responses) as (job,_):
            with self.assertRaisesRegex(ValueError,"not confirmed closed"):grace.review(job)

    def test_report_changed_during_review_is_rejected_after_cleanup(self):
        responses=self.responses()
        reply=responses["/api/local/turn"][1]
        def mutate():
            self.report.write_text('{"tampered":true}')
            return reply
        responses["/api/local/turn"]=(200,mutate)
        with self.grace_server(responses) as (job,calls):
            with self.assertRaisesRegex(ValueError,"report changed"):grace.review(job)
        self.assertEqual(calls[-1][0],"/api/local/end")

    def mesh(self,name="mesh.npz",vertices=None):
        path=self.path/name
        if vertices is None:vertices=np.array([[0,0,0],[1,0,0],[0,1,0]],dtype=float)
        np.savez(path,vertices=vertices,uv=np.array([[0,0],[1,0],[0,1]],dtype=float),triangles=np.array([[0,1,2]],dtype=int),positions=np.array([[[0.,0.,2.]]]),normals=np.array([[[0.,0.,-1.]]]))
        return path

    def atlas(self,name="atlas.png"):
        path=self.path/name
        cv2.imwrite(str(path),np.full((2,2,4),255,np.uint8))
        return path

    def test_glb_rejects_zero_area_and_non_png_textures(self):
        bad_mesh=self.mesh("flat.npz",np.array([[0,0,0],[1,0,0],[2,0,0]],dtype=float))
        with self.assertRaisesRegex(ValueError,"zero-area"):sequence.glb(self.path/"flat.glb",bad_mesh,self.atlas())
        image=self.path/"mislabelled.png";image.write_bytes(b"not a png")
        with self.assertRaisesRegex(ValueError,"RGBA PNG"):sequence.glb(self.path/"bad.glb",self.mesh(),image)

    def test_glb_checks_declared_atlas_size_before_decoder(self):
        image=self.atlas()
        data=bytearray(image.read_bytes());data[16:20]=struct.pack(">I",100000)
        image.write_bytes(data)
        with patch.object(cv2,"imdecode",side_effect=AssertionError("must reject before allocation")):
            with self.assertRaisesRegex(ValueError,"bounded eight-bit"):sequence.glb(self.path/"oversized.glb",self.mesh(),image)

    def test_mesh_declared_array_budget_checked_before_expansion(self):
        archive=self.path/"oversized.npz"
        with zipfile.ZipFile(archive,"w",compression=zipfile.ZIP_DEFLATED) as z:
            stream=io.BytesIO()
            np.lib.format.write_array_header_1_0(stream,{"descr":"<f8","fortran_order":False,"shape":(200001,3)})
            z.writestr("vertices.npy",stream.getvalue())
            for name,arr in [("uv",np.zeros((3,2))), ("triangles",np.array([[0,1,2]]))]:
                stream=io.BytesIO();np.save(stream,arr,allow_pickle=False);z.writestr(name+".npy",stream.getvalue())
        with self.assertRaises(ValueError):sequence.glb(self.path/"large.glb",archive,self.atlas())
        self.assertFalse((self.path/"large.glb").exists())

    def test_sequence_refuses_geometry_changed_after_texture_fusion(self):
        geometry=self.mesh()
        frame={"timeS":0.,"geometry":str(geometry),"geometrySha256":native.sha(geometry),"roomSha256":"c"*64}
        job={"authorized_recording":True,"no_identity_tracking":True,"roomSha256":"c"*64,"frames":[frame,{**frame,"timeS":.04}]}
        def changed_texture(_job,out):
            cv2.imwrite(str(out/"atlas.png"),np.full((1,1,4),255,np.uint8))
            self.mesh(vertices=np.array([[0,0,0],[2,0,0],[0,2,0]],dtype=float))
            return {"atlasSha256":native.sha(out/"atlas.png")}
        out=native.newdir(self.path/"sequence")
        with patch.object(sequence,"texture",side_effect=changed_texture):
            with self.assertRaisesRegex(ValueError,"digest mismatch"):sequence.sequence(job,out)
        self.assertFalse((out/"000000"/"surface.glb").exists())
        self.assertFalse((out/"000000"/"receipt.json").exists())


if __name__=="__main__":unittest.main()
