"""Optional Adamo account adapter. No retries, redirects, arbitrary URLs or CLI start.

Construction requires a trusted server authorizer and an exact deployment
allowlist. This adapter never converts a chat-model answer into joint commands.
"""
from __future__ import annotations

from dataclasses import dataclass, field
import http.client
import ssl
import threading
from typing import Callable
from urllib.parse import quote

from robotics.physical_intelligence.contracts import digest, json_bytes, parse, text
from .contracts import Binding, ident, integer, name, number, require

ORIGIN = "https://api.adamohq.com"
HOST = "api.adamohq.com"
BASE_PATH = "/api/inference"
MAX_RESPONSE = 1024 * 1024


class AdamoError(RuntimeError):
    def __init__(self, code, *, outcome_unknown=False):
        self.code, self.outcome_unknown = code, outcome_unknown
        super().__init__(code)


@dataclass(frozen=True)
class Deployment:
    """Trusted tenant configuration, including the declared upstream revision.

    Adamo start/status does not attest checkpoint hashes. The configured binding
    therefore remains a declaration until a host verifies the upstream artifact.
    """

    binding: Binding
    robot_name: str
    policy: str
    camera_keys: tuple[str, ...]
    state_keys: tuple[str, ...]
    action_keys: tuple[str, ...]
    frame_rate_hz: int

    def __post_init__(self):
        require(isinstance(self.binding, Binding), "Typed policy binding required")
        ident(self.robot_name); name(self.policy)
        integer(self.frame_rate_hz, 1, 1000)
        for key in ("camera_keys", "state_keys", "action_keys"):
            values = getattr(self, key)
            require(isinstance(values, (tuple, list)) and 1 <= len(values) <= 64, "Bounded input mapping required")
            values = tuple(name(value) for value in values)
            require(len(set(values)) == len(values), "Duplicate input mapping")
            object.__setattr__(self, key, values)


@dataclass(frozen=True)
class Run:
    tenant_id: str
    binding_sha256: str
    inference_id: str


@dataclass(frozen=True)
class HttpReply:
    status: int
    content_type: str
    body: bytes = field(repr=False)


def _https_request(method, path, headers, body, timeout):
    """Use one TLS connection to the fixed API host; http.client never redirects."""
    connection = http.client.HTTPSConnection(HOST, 443, timeout=timeout, context=ssl.create_default_context())
    try:
        connection.request(method, path, body=body, headers=headers)
        response = connection.getresponse()
        raw = response.read(MAX_RESPONSE + 1)
        return HttpReply(response.status, response.getheader("Content-Type", ""), raw)
    finally:
        connection.close()


class AdamoClient:
    """One tenant/account per instance; all lifecycle calls are explicitly requested.

    authorize(binding, operation) must check trusted current entitlement, approved
    observation sharing, run budgets and task authority. It must raise to refuse.
    Stop authorization should remain available after payment or authority expires.
    It must return exactly True to permit. There is no permissive default.
    """

    def __init__(self, *, tenant_id: str, api_key: str, deployments: tuple[Deployment, ...],
                 authorize: Callable[[Binding, str], bool], origin=ORIGIN, timeout_seconds=15,
                 transport=None):
        ident(tenant_id)
        require(origin == ORIGIN, "Only the configured official Adamo origin is supported")
        require(isinstance(api_key, str) and 8 <= len(api_key) <= 1024
                and all(33 <= ord(c) <= 126 for c in api_key), "Invalid provider credential")
        require(callable(authorize), "Trusted server authorizer required")
        require(isinstance(deployments, (tuple, list)) and 1 <= len(deployments) <= 128, "Deployment allowlist required")
        require(all(isinstance(x, Deployment) and x.binding.tenant_id == tenant_id for x in deployments), "Tenant configuration mismatch")
        require(len({x.binding.digest for x in deployments}) == len(deployments), "Duplicate deployment binding")
        number(timeout_seconds, .1, 60)
        self.tenant_id, self._api_key = tenant_id, api_key
        self._deployments = {deployment.binding.digest: deployment for deployment in deployments}
        self._authorize = authorize
        self._timeout = float(timeout_seconds)
        self._transport = transport or _https_request
        self._runs: dict[str, Run] = {}
        self._start_attempts: set[str] = set()
        self._lock = threading.Lock()

    def __repr__(self):
        return f"AdamoClient(tenant_id={self.tenant_id!r}, deployments={len(self._deployments)})"

    def _deployment(self, binding):
        require(isinstance(binding, Binding) and binding.tenant_id == self.tenant_id, "Tenant binding mismatch")
        deployment = self._deployments.get(binding.digest)
        require(deployment is not None and deployment.binding == binding, "Deployment not permitted")
        return deployment

    def _request(self, method, path, payload=None):
        body = None if payload is None else json_bytes(payload)
        headers = {"X-API-Key": self._api_key, "Accept": "application/json", "Content-Type": "application/json"}
        mutating = method == "POST"
        try:
            reply = self._transport(method, path, headers, body, self._timeout)
        except Exception:
            # Never echo provider response bodies, arguments, credentials or raw
            # exception strings; a timeout can happen after the side effect.
            raise AdamoError("provider-transport-failed", outcome_unknown=mutating) from None
        if not isinstance(reply, HttpReply):
            raise AdamoError("provider-response-invalid", outcome_unknown=mutating)
        if 300 <= reply.status < 400:
            raise AdamoError("provider-redirect-refused", outcome_unknown=mutating)
        if not 200 <= reply.status < 300:
            raise AdamoError(f"provider-http-{reply.status}", outcome_unknown=mutating)
        if not isinstance(reply.body, bytes) or not 0 < len(reply.body) <= MAX_RESPONSE:
            raise AdamoError("provider-response-size", outcome_unknown=mutating)
        if reply.content_type.split(";", 1)[0].strip().lower() != "application/json":
            raise AdamoError("provider-response-type", outcome_unknown=mutating)
        try:
            result = parse(reply.body, MAX_RESPONSE)
            require(isinstance(result, dict), "Object required")
        except (ValueError, TypeError, UnicodeError):
            raise AdamoError("provider-response-json", outcome_unknown=mutating) from None
        return result

    def start(self, binding: Binding, *, task: str) -> Run:
        deployment = self._deployment(binding)
        text(task, 2000)
        require(digest(task.encode("utf-8")) == binding.task_sha256, "Task differs from the authorized binding")
        require(self._authorize(binding, "start") is True, "Provider operation not authorized")
        with self._lock:
            require(binding.digest not in self._start_attempts, "Start already attempted for this task binding; reconcile before a new task")
            # A timeout can follow successful dispatch. Keep the reservation even
            # on error; neither a retry nor an unknown response starts it again.
            self._start_attempts.add(binding.digest)
        arguments = {"task": task, "images": list(deployment.camera_keys), "state": list(deployment.state_keys),
                     "action": list(deployment.action_keys), "frame_rate": deployment.frame_rate_hz}
        result = self._request("POST", BASE_PATH + "/start", {
            "robot_name": deployment.robot_name, "policy": deployment.policy, "arguments": arguments,
        })
        try:
            inference_id = ident(result.get("inference_id"))
            require(inference_id not in self._runs, "Duplicate inference identity")
        except ValueError:
            raise AdamoError("provider-inference-id", outcome_unknown=True) from None
        run = Run(self.tenant_id, binding.digest, inference_id)
        self._runs[inference_id] = run
        return run

    def _owned(self, run):
        require(isinstance(run, Run) and run.tenant_id == self.tenant_id
                and self._runs.get(run.inference_id) == run, "Unknown or cross-tenant run")
        return self._deployments[run.binding_sha256].binding

    def status(self, run: Run):
        binding = self._owned(run)
        require(self._authorize(binding, "status") is True, "Provider operation not authorized")
        return self._request("GET", BASE_PATH + "/status?inference_id=" + quote(run.inference_id, safe=""))

    def stop(self, run: Run):
        binding = self._owned(run)
        require(self._authorize(binding, "stop") is True, "Provider operation not authorized")
        return self._request("POST", BASE_PATH + "/stop", {"inference_id": run.inference_id})
