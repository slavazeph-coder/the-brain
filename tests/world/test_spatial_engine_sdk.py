"""Exercise the Python engine client over real loopback HTTP connections."""

from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
from threading import Thread
import unittest


sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "sdk" / "python"))
from brainsnn import Brain, Engine, EngineError  # noqa: E402


KEY = "bsk_" + "A" * 43
RUN_ID = "engrun_" + "a" * 24
REQUEST = {"schema": "brainsnn.spatial-engine.request.v1", "operation": "reconstruct-plan-export"}
OPERATIONS_REQUEST = {"schema": "brainsnn.operations-crew.request.v1", "operation": "compare-and-review"}
CAMPAIGN_REQUEST = {"schema": "brainsnn.site-campaign.request.v1", "operation": "compare-dispatch"}
SPATIAL_CONTRACT = ("brainsnn.spatial-engine.receipt.v1", "brainsnn-spatial-engine", "1.0.0")
OPERATIONS_CONTRACT = ("brainsnn.operations-crew.receipt.v1", "brainsnn-operations-crew", "1.0.0")
CAMPAIGN_CONTRACT = ("brainsnn.site-campaign.receipt.v1", "brainsnn-site-campaign", "1.0.0")


@contextmanager
def service():
    state = {"requests": [], "mode": "normal", "redirect": None, "response_contract": None,
             "last_contract": SPATIAL_CONTRACT}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def respond(self):
            raw = self.rfile.read(int(self.headers.get("Content-Length", "0")))
            state["requests"].append({"method": self.command, "path": self.path,
                                      "headers": dict(self.headers), "raw": raw})
            if state["mode"] == "drop":
                self.close_connection = True
                return
            if state["mode"] == "redirect":
                self.send_response(307)
                self.send_header("Location", state["redirect"])
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            status = 200
            content_type = "application/json"
            if state["mode"] == "error":
                status = 409
                payload = {"error": {"code": "version-conflict", "message": "Echoed secret " + KEY,
                                     "request_id": "request_12345678"}}
            elif self.path.endswith("capabilities"):
                payload = {
                    "schema": "brainsnn.spatial-engine.capabilities.v1", "version": "1.0.0",
                    "site_campaign": {
                        "schema": "brainsnn.site-campaign.capabilities.v1",
                        "engine": {"id": CAMPAIGN_CONTRACT[1], "version": CAMPAIGN_CONTRACT[2]},
                        "request": CAMPAIGN_REQUEST["schema"], "receipt": CAMPAIGN_CONTRACT[0],
                        "operation": CAMPAIGN_REQUEST["operation"], "maxShifts": 256, "maxTrials": 8192,
                        "simulationOnly": True, "hardwareCommands": False, "paidModelCalls": 0,
                    },
                }
            else:
                body = json.loads(raw) if raw else {}
                if raw:
                    state["last_contract"] = {
                        REQUEST["schema"]: SPATIAL_CONTRACT,
                        OPERATIONS_REQUEST["schema"]: OPERATIONS_CONTRACT,
                        CAMPAIGN_REQUEST["schema"]: CAMPAIGN_CONTRACT,
                    }[body["request"]["schema"]]
                schema, engine_id, version = state["response_contract"] or state["last_contract"]
                payload = {"run": {"id": RUN_ID, "project_id": body.get("project_id", "project_a"),
                                   "project_version": body.get("expected_version", 2),
                                   "source_ids": body.get("source_ids", ["source_a"]),
                                   "result": {"schema": schema, "engine": {"id": engine_id, "version": version}}}}
                if state["mode"] == "wrong_run":
                    payload["run"]["id"] = "engrun_" + "b" * 24
                elif state["mode"] == "wrong_project":
                    payload["run"]["project_id"] = "project_other"
            data = json.dumps(payload).encode()
            if state["mode"] == "html":
                data, content_type = b"<!doctype html>SPA fallback", "text/html"
            elif state["mode"] == "invalid_json":
                data = b'{"value":NaN}'
            elif state["mode"] == "oversized":
                data = json.dumps({"padding": "x" * 4096}).encode()
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        do_GET = respond
        do_POST = respond

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}/api/world/v1", state
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


class SpatialEngineClientTests(unittest.TestCase):
    def test_public_catalog_omits_key_and_run_roundtrip_uses_project_contract(self):
        with service() as (base, state), Engine(base_url=base, api_key=KEY) as engine:
            self.assertEqual(engine.capabilities()["version"], "1.0.0")
            result = engine.run("project_a", expected_version=2, source_ids=["source_a"], request=REQUEST,
                                idempotency_key="engine_test_12345678")
            self.assertEqual(engine.get_run(result["run"]["id"]), result)
            catalog, submitted, fetched = state["requests"]
            self.assertNotIn("Authorization", catalog["headers"])
            self.assertEqual(submitted["path"], "/api/world/v1/engine/runs")
            self.assertEqual(submitted["headers"]["Authorization"], "Bearer " + KEY)
            self.assertEqual(submitted["headers"]["Idempotency-Key"], "engine_test_12345678")
            self.assertEqual(json.loads(submitted["raw"]), {"project_id": "project_a", "expected_version": 2,
                                                            "source_ids": ["source_a"], "request": REQUEST})
            self.assertEqual(fetched["path"], "/api/world/v1/engine/runs/" + RUN_ID)
        with self.assertRaises(EngineError) as caught:
            engine.get_run(RUN_ID)
        self.assertEqual(caught.exception.code, "missing_api_key")

    def test_ambiguous_transport_does_not_retry_and_prepared_bytes_survive_input_mutation(self):
        with service() as (base, state):
            engine = Engine(base_url=base, api_key=KEY)
            request = {**REQUEST, "notes": "original"}
            prepared = engine.prepare_run("project_a", expected_version=2, source_ids=["source_a"], request=request)
            state["mode"] = "drop"
            with self.assertRaises(EngineError) as caught:
                prepared.run()
            self.assertEqual(caught.exception.code, "transport_error")
            self.assertEqual(caught.exception.idempotency_key, prepared.idempotency_key)
            self.assertEqual(len(state["requests"]), 1)
            request["notes"] = "changed after preparation"
            state["mode"] = "normal"
            prepared.run()
            first, second = state["requests"]
            self.assertEqual(first["raw"], second["raw"])
            self.assertEqual(first["headers"]["Idempotency-Key"], second["headers"]["Idempotency-Key"])
            self.assertEqual(json.loads(second["raw"])["request"]["notes"], "original")

    def test_operations_roundtrip_uses_same_envelope_and_freezes_expected_engine(self):
        with service() as (base, state), Engine(base_url=base, api_key=KEY) as engine:
            request = {**OPERATIONS_REQUEST, "input": {"owner": {"id": "ops-owner", "name": "Operations owner"}}}
            prepared = engine.prepare_run("project_a", expected_version=2, source_ids=["source_a"],
                                          request=request, idempotency_key="operations_test_12345678")
            request["schema"] = REQUEST["schema"]
            result = prepared.run()
            self.assertEqual(result["run"]["result"]["schema"], OPERATIONS_CONTRACT[0])
            self.assertEqual(engine.get_run(RUN_ID), result)
            submitted, fetched = state["requests"]
            self.assertEqual(submitted["path"], "/api/world/v1/engine/runs")
            self.assertEqual(submitted["headers"]["Authorization"], "Bearer " + KEY)
            self.assertEqual(submitted["headers"]["Idempotency-Key"], "operations_test_12345678")
            body = json.loads(submitted["raw"])
            self.assertEqual(set(body), {"project_id", "expected_version", "source_ids", "request"})
            self.assertEqual(body["request"]["schema"], OPERATIONS_REQUEST["schema"])
            self.assertEqual(fetched["path"], "/api/world/v1/engine/runs/" + RUN_ID)
            state["response_contract"] = SPATIAL_CONTRACT
            with self.assertRaises(EngineError) as caught:
                prepared.run()
            self.assertEqual(caught.exception.code, "invalid_response")
            self.assertEqual(caught.exception.idempotency_key, prepared.idempotency_key)
            self.assertEqual(state["requests"][-1]["raw"], submitted["raw"])

    def test_openapi_discriminators_cover_all_supported_request_and_receipt_families(self):
        path = Path(__file__).resolve().parents[2] / "brainsnn-r3f-app/public/world/spatial-engine.openapi.json"
        schemas = json.loads(path.read_text(encoding="utf-8"))["components"]["schemas"]
        for request, contract in [
            (REQUEST, SPATIAL_CONTRACT), (OPERATIONS_REQUEST, OPERATIONS_CONTRACT),
            (CAMPAIGN_REQUEST, CAMPAIGN_CONTRACT),
        ]:
            for parent, key, schema in [
                ("RunRequest", "request", request["schema"]), ("Run", "result", contract[0]),
            ]:
                with self.subTest(schema=schema):
                    union = schemas[parent]["properties"][key]
                    self.assertEqual(union["discriminator"]["propertyName"], "schema")
                    ref = union["discriminator"]["mapping"][schema]
                    self.assertIn({"$ref": ref}, union["oneOf"])
                    branch = schemas[ref.split("/")[-1]]["properties"]
                    self.assertEqual(branch["schema"]["const"], schema)
        self.assertIn("site_campaign", schemas["Capabilities"]["required"])
        capability = schemas["Capabilities"]["properties"]["site_campaign"]
        details = schemas[capability["$ref"].split("/")[-1]]["properties"]
        self.assertEqual(details["request"]["const"], CAMPAIGN_REQUEST["schema"])
        self.assertEqual(details["receipt"]["const"], CAMPAIGN_CONTRACT[0])
        self.assertIs(details["simulationOnly"]["const"], True)
        self.assertIs(details["hardwareCommands"]["const"], False)

    def test_campaign_roundtrip_and_retry_preserve_dispatch_settings_and_contract(self):
        with service() as (base, state), Engine(base_url=base, api_key=KEY) as engine:
            campaign = engine.capabilities()["site_campaign"]
            self.assertEqual(campaign["request"], CAMPAIGN_REQUEST["schema"])
            self.assertIs(campaign["hardwareCommands"], False)
            request = {**CAMPAIGN_REQUEST, "input": {"settings": {"shifts": 128}}}
            prepared = engine.prepare_run("project_a", expected_version=2, source_ids=["source_a"], request=request)
            request["schema"] = OPERATIONS_REQUEST["schema"]
            request["input"]["settings"]["shifts"] = 256
            result = prepared.run()
            self.assertEqual(result["run"]["result"]["schema"], campaign["receipt"])
            self.assertEqual(result["run"]["result"]["engine"], campaign["engine"])
            self.assertEqual(engine.get_run(RUN_ID), result)
            self.assertEqual(prepared.run(), result)
            catalog, submitted, fetched, retry = state["requests"]
            self.assertNotIn("Authorization", catalog["headers"])
            self.assertEqual(fetched["path"], "/api/world/v1/engine/runs/" + RUN_ID)
            self.assertEqual(submitted["path"], "/api/world/v1/engine/runs")
            self.assertEqual(json.loads(submitted["raw"]), {
                "project_id": "project_a", "expected_version": 2, "source_ids": ["source_a"],
                "request": {**CAMPAIGN_REQUEST, "input": {"settings": {"shifts": 128}}},
            })
            self.assertEqual(submitted["raw"], retry["raw"])
            for attempt in (submitted, retry):
                self.assertEqual(attempt["headers"]["Idempotency-Key"], prepared.idempotency_key)

    def test_request_family_and_receipt_engine_must_match(self):
        with service() as (base, state), Engine(base_url=base, api_key=KEY) as engine:
            for request, opposite in [
                (REQUEST, OPERATIONS_CONTRACT), (OPERATIONS_REQUEST, SPATIAL_CONTRACT),
                (REQUEST, CAMPAIGN_CONTRACT), (CAMPAIGN_REQUEST, SPATIAL_CONTRACT),
                (OPERATIONS_REQUEST, CAMPAIGN_CONTRACT), (CAMPAIGN_REQUEST, OPERATIONS_CONTRACT),
            ]:
                with self.subTest(schema=request["schema"], receipt=opposite[0]):
                    state["response_contract"] = opposite
                    with self.assertRaises(EngineError) as caught:
                        engine.run("project_a", expected_version=2, source_ids=["source_a"], request=request)
                    self.assertEqual(caught.exception.code, "invalid_response")
            invalid_contracts = [
                (CAMPAIGN_CONTRACT[0], OPERATIONS_CONTRACT[1], "1.0.0"),
                (CAMPAIGN_CONTRACT[0], CAMPAIGN_CONTRACT[1], "99.0.0"),
                (OPERATIONS_CONTRACT[0], SPATIAL_CONTRACT[1], "1.0.0"),
                (SPATIAL_CONTRACT[0], OPERATIONS_CONTRACT[1], "1.0.0"),
                (OPERATIONS_CONTRACT[0], OPERATIONS_CONTRACT[1], "99.0.0"),
                (SPATIAL_CONTRACT[0], SPATIAL_CONTRACT[1], None),
                ("brainsnn.unknown.receipt.v1", OPERATIONS_CONTRACT[1], "1.0.0"),
                (OPERATIONS_CONTRACT[0], {"id": OPERATIONS_CONTRACT[1]}, "1.0.0"),
            ]
            for contract in invalid_contracts:
                with self.subTest(contract=contract):
                    state["response_contract"] = contract
                    with self.assertRaises(EngineError) as caught:
                        engine.get_run(RUN_ID)
                    self.assertEqual(caught.exception.code, "invalid_response")

    def test_redirect_never_receives_credentials_or_request_body(self):
        with service() as (base, state), service() as (other, destination):
            state.update(mode="redirect", redirect=other + "/engine/runs")
            engine = Engine(base_url=base, api_key=KEY)
            with self.assertRaises(EngineError) as caught:
                engine.run("project_a", expected_version=2, source_ids=["source_a"], request=REQUEST)
            self.assertEqual(caught.exception.status, 307)
            self.assertEqual(len(state["requests"]), 1)
            self.assertEqual(destination["requests"], [])

    def test_error_retains_diagnostics_and_retry_key_but_redacts_credential(self):
        with service() as (base, state):
            state["mode"] = "error"
            engine = Engine(base_url=base, api_key=KEY)
            with self.assertRaises(EngineError) as caught:
                engine.run("project_a", expected_version=2, source_ids=["source_a"], request=REQUEST,
                           idempotency_key="engine_test_12345678")
            error = caught.exception
            self.assertEqual((error.status, error.code, error.request_id), (409, "version-conflict", "request_12345678"))
            self.assertEqual(error.idempotency_key, "engine_test_12345678")
            self.assertNotIn(KEY, str(error))
            self.assertIn("[redacted]", str(error))

    def test_non_json_nonfinite_and_oversized_responses_fail(self):
        with service() as (base, state):
            engine = Engine(base_url=base, api_key=KEY, max_response_bytes=512)
            for mode, expected in [("html", "invalid_response"), ("invalid_json", "invalid_response"),
                                   ("oversized", "response_too_large")]:
                with self.subTest(mode=mode):
                    state["mode"] = mode
                    with self.assertRaises(EngineError) as caught:
                        engine.capabilities()
                    self.assertEqual(caught.exception.code, expected)

    def test_wrong_run_or_project_binding_is_rejected(self):
        with service() as (base, state):
            engine = Engine(base_url=base, api_key=KEY)
            state["mode"] = "wrong_run"
            with self.assertRaises(EngineError) as caught:
                engine.get_run(RUN_ID)
            self.assertEqual(caught.exception.code, "invalid_response")
            state["mode"] = "wrong_project"
            with self.assertRaises(EngineError):
                engine.run("project_a", expected_version=2, source_ids=["source_a"], request=REQUEST)

    def test_invalid_origins_credentials_and_budgets_are_rejected(self):
        for base in ["http://example.org/api/world/v1", "https://user:password@example.org/api/world/v1",
                     "https://example.org/api/world/v1?key=secret", "https://example.org/api/world/v1#part",
                     "https://example.org:0/api/world/v1", "https://example.org:99999/api/world/v1",
                     "https://example.org/../api", "https://example.org/\\api", "https://example.org/\napi"]:
            with self.subTest(base=base), self.assertRaises(ValueError):
                Engine(base_url=base)
        for values in [{"api_key": "bsnn_" + "A" * 43}, {"api_key": KEY + "\n"}, {"timeout": float("nan")},
                       {"timeout": True}, {"max_response_bytes": 5 * 1024 * 1024 + 1}]:
            with self.subTest(values=list(values)), self.assertRaises(ValueError):
                Engine(**values)

    def test_invalid_mutations_are_rejected_before_network(self):
        with service() as (base, state):
            engine = Engine(base_url=base, api_key=KEY)
            valid = {"expected_version": 2, "source_ids": ["source_a"], "request": REQUEST}
            for replacement in [{"expected_version": True}, {"expected_version": 0}, {"source_ids": []},
                                {"source_ids": ["source_a", "source_a"]}, {"source_ids": ["../other"]},
                                {"source_ids": ["source_" + str(index) for index in range(13)]},
                                {"request": {"schema": "brainsnn.unknown.request.v1"}}, {"request": {"schema": []}},
                                {"request": {**REQUEST, "value": float("nan")}}, {"request": {**REQUEST, "padding": "x" * (1024 * 1024)}},
                                {"idempotency_key": "too_short"}]:
                with self.subTest(fields=list(replacement)), self.assertRaises(ValueError):
                    engine.run("project_a", **{**valid, **replacement})
            for project_id in ["short", "Project_a", ["project_a"], "project_a\n"]:
                with self.assertRaises(ValueError):
                    engine.run(project_id, **valid)
            for run_id in ["../other", "engrun_" + "g" * 24, "engrun_" + "a" * 32]:
                with self.assertRaises(ValueError):
                    engine.get_run(run_id)
            self.assertEqual(state["requests"], [])

    def test_robot_client_remains_separate(self):
        brain = Brain(api_key="bsnn_" + "A" * 43)
        self.assertEqual(brain._url, "http://127.0.0.1:8765/v1/")


if __name__ == "__main__":
    unittest.main()
