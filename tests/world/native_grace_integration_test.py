"""Optional integration: actual pinned Grace server, explicitly mocked local model only.

GRACE_SOURCE_ROOT=/path/to/grace-omni python tests/world/native_grace_integration_test.py -v
No hosted provider, paid inference, production session or source mutation is used.
"""
import hashlib
from http.server import BaseHTTPRequestHandler,HTTPServer
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/"scripts"))
import world_native_grace as grace
import world_native_multiview as native

GRACE_COMMIT="0d51788610bac00f6c865e4c51465388fa838bfb"
# Exact upstream Git blobs; the runtime under test is not copied into this repository.
GRACE_BLOBS={
    "server.mjs":"305dca807ad0a1f7e78a52a5788d8cbdaf32b24b",
    "runtime/local.mjs":"5fda4cbe48d022f6ec4bea42ff8b46062ca0eea6",
    "runtime/vision.mjs":"c338fef61088cb0b512c37e7fb77fa858b316aa3",
    "src/connectors/brainsnn.mjs":"84189da300c36c62bca6fc9f60ca04bf59f3e95b",
    "src/connectors/connect.mjs":"35801129c05e2da3cffc7ef3fc855e18b3eb0bd4",
    "src/connectors/disabled.mjs":"01a7d6dd5459b583d8ae774230aedd44c73c6706",
    "src/utils/eleven.mjs":"43c9540f7c88bbf340c2b2596ffa6a65de50a6af",
    "web/handoff.mjs":"664382cadc4c1430284d22e54f6fc81d907c3980",
    "config/persona.md":"b9b59b39d78448f522c9bd4624d30f056de49e7c",
    "config/agent.json":"f47e908ec145b395bc2cfb67244a41df28db6211",
}
MODEL="mock-local-transport-fixture"


@unittest.skipUnless(os.environ.get("GRACE_SOURCE_ROOT"),"set GRACE_SOURCE_ROOT to the pinned actual Grace checkout")
class ActualGraceProtocolTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.source=Path(os.environ["GRACE_SOURCE_ROOT"]).resolve()
        for path,expected in GRACE_BLOBS.items():
            data=(cls.source/path).read_bytes()
            actual=hashlib.sha1(b"blob "+str(len(data)).encode()+b"\0"+data).hexdigest()
            if actual!=expected:raise AssertionError(f"Grace source differs from pinned revision: {path}")

    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        self.backend_calls=[];self.fail_model=False
        owner=self
        class ModelFixture(BaseHTTPRequestHandler):
            def do_POST(self):
                data=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                owner.backend_calls.append((self.path,data))
                if owner.fail_model:
                    self.send_response(503);self.end_headers();return
                # Grace itself validates this response and exact source quote; this is a
                # protocol fixture, not a claim of Nemotron or another LLM execution.
                answer=dict(reply="Authored model fixture: inspect the independent holdout and unknowns.",draft=[dict(task="Review aggregate metrics",location=None,owner=None,deadline=None,source_quote="aggregate BrainSNN multi-view metrics")])
                payload=json.dumps(dict(model=MODEL,choices=[dict(message=dict(content=json.dumps(answer)))])).encode()
                self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(payload)));self.end_headers();self.wfile.write(payload)
            def log_message(self,*args):pass
        self.backend=HTTPServer(("127.0.0.1",0),ModelFixture)
        self.thread=threading.Thread(target=self.backend.serve_forever,daemon=True);self.thread.start()
        self.addCleanup(self.stop_backend)
        with socket.socket() as port:
            port.bind(("127.0.0.1",0));self.grace_port=port.getsockname()[1]
        env={"PATH":os.environ["PATH"],"GRACE_PORT":str(self.grace_port),"GRACE_LOCAL_MODEL":MODEL,"GRACE_LOCAL_BASE_URL":f"http://127.0.0.1:{self.backend.server_port}/v1"}
        self.server=subprocess.Popen(["node","server.mjs"],cwd=self.source,env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
        self.addCleanup(self.stop_grace)
        self.origin=f"http://127.0.0.1:{self.grace_port}"
        self.client=urllib.request.build_opener(urllib.request.ProxyHandler({}),grace.NoRedirect())
        for _ in range(100):
            if self.server.poll() is not None:
                out,err=self.server.communicate();self.fail("Actual Grace did not start: "+out+err)
            try:
                with self.client.open(self.origin+"/health",timeout=.2) as response:
                    self.health=json.load(response);break
            except (OSError,urllib.error.URLError):time.sleep(.03)
        else:self.fail("Actual Grace did not become healthy")
        report=self.root/"report.json"
        native.write(report,dict(schema="brainsnn.multiview-report.v1",coverage=dict(cameraCount=3,frames=5,unknown=2,privatePath="private-fixture-do-not-send"),metrics=dict(medianFitReprojectionPx=.2,medianHoldoutReprojectionPx=2),frames=[dict(private="private-fixture-do-not-send")]))
        self.job=dict(report=str(report),reportSha256=native.sha(report),gracePort=self.grace_port,expectedModel=MODEL,allowAggregateAgentRequest=True)
        self.trace=[]
        actual_client=self.client
        trace=self.trace
        class ObservedActualHTTP:
            def open(self,request,timeout):
                # Observe requests without substituting any transport or server response.
                trace.append((request.full_url,None if request.data is None else json.loads(request.data),dict(request.header_items())))
                return actual_client.open(request,timeout=timeout)
        self.observed=ObservedActualHTTP()

    def stop_grace(self):
        if self.server.poll() is None:self.server.terminate()
        try:self.server.communicate(timeout=3)
        except subprocess.TimeoutExpired:self.server.kill();self.server.communicate()

    def stop_backend(self):
        self.backend.shutdown();self.backend.server_close();self.thread.join(timeout=2)

    def assert_closed_session(self):
        paths=[url.removeprefix(self.origin) for url,_,_ in self.trace]
        self.assertEqual(paths,["/api/bootstrap","/api/local/start","/api/local/turn","/api/local/end"])
        _,turn,headers=self.trace[2]
        self.assertEqual(turn["session"],self.trace[3][1]["session"])
        request=urllib.request.Request(self.origin+"/api/local/turn",data=json.dumps(dict(session=turn["session"],message="Must be closed")).encode(),headers=headers,method="POST")
        with self.assertRaises(urllib.error.HTTPError) as error:self.client.open(request,timeout=3)
        self.assertEqual(error.exception.code,404)
        # No post-closure model call may occur.
        self.assertEqual(len(self.backend_calls),1)

    def test_actual_server_advisory_discards_draft_and_closes_session(self):
        with patch.object(grace.urllib.request,"build_opener",return_value=self.observed):
            result=grace.review(self.job)
        self.assertTrue(result["sessionClosed"])
        self.assertTrue(result["discardedTaskDrafts"])
        self.assertFalse(result["hardwareCommandsAllowed"])
        self.assertFalse(result["measurementMutationAllowed"])
        self.assertNotIn("drafts",result)
        self.assertEqual(self.backend_calls[0][0],"/v1/chat/completions")
        body=self.backend_calls[0][1]
        self.assertEqual(body["model"],MODEL)
        self.assertEqual(body["response_format"],dict(type="json_object"))
        user_messages=[row["content"] for row in body["messages"] if row["role"]=="user"]
        self.assertEqual(len(user_messages),1)
        self.assertIn('"cameraCount": 3',user_messages[0])
        self.assertNotIn("private-fixture-do-not-send",json.dumps(body))
        self.assert_closed_session()

    def test_actual_server_backend_failure_still_closes_session(self):
        self.fail_model=True
        with patch.object(grace.urllib.request,"build_opener",return_value=self.observed):
            with self.assertRaises(urllib.error.HTTPError) as error:grace.review(self.job)
        self.assertEqual(error.exception.code,502)
        self.assert_closed_session()


if __name__=="__main__":unittest.main()
