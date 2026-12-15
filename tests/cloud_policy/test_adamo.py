"""Provider protocol checks use an injected fake transport; no paid API calls."""
from dataclasses import replace
from concurrent.futures import ThreadPoolExecutor
import json
import unittest

from robotics.cloud_policy.adamo import AdamoClient, AdamoError, Deployment, HttpReply, MAX_RESPONSE, Run
from robotics.cloud_policy.examples import TASK, example_configuration


class ProviderTests(unittest.TestCase):
    def make_client(self, authorize=None, transport=None):
        binding, _, _ = example_configuration()
        deployment = Deployment(binding, "customer-arm", "customer/policy-immutable-r1",
                                ("front", "wrist"), ("proprioception/joints",), ("control/joints",), 20)
        calls = []

        def fake(method, path, headers, body, timeout):
            calls.append({"method": method, "path": path, "headers": dict(headers),
                          "body": None if body is None else json.loads(body), "timeout": timeout})
            return HttpReply(200, "application/json", b'{"inference_id":"run:one","policy":"ready"}')

        client = AdamoClient(tenant_id=binding.tenant_id, api_key="private-test-key-not-a-real-credential",
                             deployments=(deployment,), authorize=authorize or (lambda *_: True),
                             transport=transport or fake)
        return client, binding, deployment, calls

    def test_exact_start_status_stop_requests_and_header_isolation(self):
        client, binding, _, calls = self.make_client()
        run = client.start(binding, task=TASK)
        self.assertEqual(client.status(run)["policy"], "ready")
        client.stop(run)
        self.assertEqual([call["method"] for call in calls], ["POST", "GET", "POST"])
        self.assertEqual([call["path"] for call in calls], ["/api/inference/start", "/api/inference/status?inference_id=run%3Aone", "/api/inference/stop"])
        self.assertEqual(calls[0]["body"], {"robot_name": "customer-arm", "policy": "customer/policy-immutable-r1",
                         "arguments": {"task": TASK, "images": ["front", "wrist"], "state": ["proprioception/joints"],
                                       "action": ["control/joints"], "frame_rate": 20}})
        self.assertEqual(calls[2]["body"], {"inference_id": "run:one"})
        self.assertNotIn("private-test", repr(client))
        self.assertFalse(any("private-test" in call["path"] for call in calls))

    def test_denied_entitlement_never_calls_provider(self):
        for answer in (False, None, 1):
            client, binding, _, calls = self.make_client(authorize=lambda *_, answer=answer: answer)
            with self.assertRaisesRegex(ValueError, "not authorized"):
                client.start(binding, task=TASK)
            self.assertEqual(calls, [])

    def test_different_task_or_revision_is_refused_before_transmission(self):
        client, binding, _, calls = self.make_client()
        with self.assertRaisesRegex(ValueError, "Task differs"):
            client.start(binding, task=TASK + " Also perform another task.")
        with self.assertRaisesRegex(ValueError, "Deployment not permitted"):
            client.start(replace(binding, model_revision_sha256="f" * 64), task=TASK)
        self.assertEqual(calls, [])

    def test_origin_and_credentials_cannot_expand_authority(self):
        _, binding, deployment, _ = self.make_client()
        for origin in ("http://api.adamohq.com", "https://api.adamohq.com.evil.example", "https://api.adamohq.com/",
                       "https://evil.example", "https://user@api.adamohq.com", "https://api.adamohq.com#suffix"):
            with self.assertRaises(ValueError):
                AdamoClient(tenant_id=binding.tenant_id, api_key="test-only-key", deployments=(deployment,),
                            authorize=lambda *_: True, origin=origin)
        with self.assertRaises(ValueError):
            AdamoClient(tenant_id=binding.tenant_id, api_key="test\r\ninjected", deployments=(deployment,), authorize=lambda *_: True)
        with self.assertRaises(ValueError):
            AdamoClient(tenant_id="another-tenant", api_key="test-only-key", deployments=(deployment,), authorize=lambda *_: True)

    def test_known_handles_are_required_for_read_and_stop(self):
        client, binding, _, calls = self.make_client()
        run = client.start(binding, task=TASK)
        for forged in (replace(run, tenant_id="other"), replace(run, binding_sha256="a" * 64),
                       Run(binding.tenant_id, binding.digest, "someone-elses-run")):
            with self.assertRaises(ValueError): client.status(forged)
            with self.assertRaises(ValueError): client.stop(forged)
        self.assertEqual(len(calls), 1)

    def test_stop_can_remain_authorized_after_payment_is_revoked(self):
        paid = [True]
        client, binding, _, calls = self.make_client(authorize=lambda _, operation: paid[0] or operation == "stop")
        run = client.start(binding, task=TASK)
        paid[0] = False
        with self.assertRaises(ValueError): client.status(run)
        client.stop(run)
        self.assertEqual([call["method"] for call in calls], ["POST", "POST"])

    def test_timeout_is_unknown_and_never_retries_or_echoes_secrets(self):
        calls = []
        def timeout(*args):
            calls.append(args[0])
            raise TimeoutError("private-test-key-not-a-real-credential response text")
        client, binding, _, _ = self.make_client(transport=timeout)
        with self.assertRaises(AdamoError) as caught:
            client.start(binding, task=TASK)
        self.assertTrue(caught.exception.outcome_unknown)
        self.assertNotIn("private-test", str(caught.exception))
        with self.assertRaisesRegex(ValueError, "already attempted"):
            client.start(binding, task=TASK)
        self.assertEqual(calls, ["POST"])

    def test_redirects_errors_and_malformed_json_are_not_followed_or_retried(self):
        for reply in (HttpReply(307, "text/html", b"redirect"), HttpReply(429, "application/json", b'{}'),
                      HttpReply(200, "text/html", b'{}'), HttpReply(200, "application/json", b'{"x":1,"x":2}'),
                      HttpReply(200, "application/json", b'{"x":NaN}'), HttpReply(200, "application/json", b'[]'),
                      HttpReply(200, "application/json", b' ' * (MAX_RESPONSE + 1)),
                      HttpReply(200, "application/json", b'{"inference_id":"bad/id"}')):
            calls = []
            def respond(*args):
                calls.append(args[0]); return reply
            client, binding, _, _ = self.make_client(transport=respond)
            with self.assertRaises(AdamoError): client.start(binding, task=TASK)
            self.assertEqual(calls, ["POST"])

    def test_concurrent_identical_starts_emit_one_request(self):
        client, binding, _, calls = self.make_client()
        def start(_):
            try:
                return client.start(binding, task=TASK)
            except ValueError:
                return None
        with ThreadPoolExecutor(max_workers=4) as pool:
            result = list(pool.map(start, range(4)))
        self.assertEqual(sum(item is not None for item in result), 1)
        self.assertEqual(len(calls), 1)


if __name__ == "__main__":
    unittest.main()
