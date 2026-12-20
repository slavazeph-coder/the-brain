"""Dependency-free client for the BrainSNN project engine API.

This API uses provisioned ``bsk_`` project keys. The separate robot simulation
``Brain`` client and its ``bsnn_`` keys keep their existing interface.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import json
import math
import re
import secrets
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener


MAX_REQUEST_BYTES = 1024 * 1024
MAX_RESPONSE_BYTES = 5 * 1024 * 1024
_KEY = re.compile(r"bsk_[A-Za-z0-9_-]{43}\Z")
_ID = re.compile(r"[a-z][a-z0-9_-]{7,63}\Z")
_RUN_ID = re.compile(r"engrun_[a-f0-9]{24}\Z")
_TOKEN = re.compile(r"[A-Za-z0-9:_-]{16,128}\Z")
_ENGINE_CONTRACTS = {
    "brainsnn.spatial-engine.request.v1": (
        "brainsnn.spatial-engine.receipt.v1", "brainsnn-spatial-engine", "1.0.0"),
    "brainsnn.site-campaign.request.v1": (
        "brainsnn.site-campaign.receipt.v1", "brainsnn-site-campaign", "1.0.0"),
    "brainsnn.operations-crew.request.v1": (
        "brainsnn.operations-crew.receipt.v1", "brainsnn-operations-crew", "1.0.0"),
}


class EngineError(Exception):
    """A bounded API or transport error, with the key needed for explicit retry."""

    def __init__(self, status, code, message, *, request_id=None, idempotency_key=None):
        super().__init__(f"BrainSNN Engine {status} {code}: {message}")
        self.status = status
        self.code = code
        self.request_id = request_id
        self.idempotency_key = idempotency_key


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def _identifier(value, *, run=False):
    pattern = _RUN_ID if run else _ID
    if not isinstance(value, str) or not pattern.fullmatch(value):
        raise ValueError("Invalid engine run identifier" if run else "Invalid resource identifier")
    return value


def _base_url(value):
    if not isinstance(value, str) or len(value) > 2048 or any(ord(c) <= 32 for c in value) or "\\" in value:
        raise ValueError("Expected an HTTPS API URL or loopback HTTP URL")
    try:
        parts = urlsplit(value)
        valid = (
            parts.hostname
            and (parts.scheme == "https" or (parts.scheme == "http" and parts.hostname in {"localhost", "127.0.0.1", "::1"}))
            and parts.port != 0
            and parts.username is None
            and parts.password is None
            and not parts.query
            and not parts.fragment
            and not any(segment in {".", ".."} for segment in parts.path.split("/"))
        )
    except ValueError:
        valid = False
    if not valid:
        raise ValueError("Expected HTTPS or loopback HTTP without URL credentials, query or fragment")
    return value.rstrip("/") + "/engine/"


def _json_bytes(value):
    try:
        data = json.dumps(value, allow_nan=False, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    except (TypeError, ValueError, UnicodeError) as error:
        raise ValueError("Engine requests must contain finite, serializable JSON data") from error
    if len(data) > MAX_REQUEST_BYTES:
        raise ValueError("Engine request exceeds the 1 MiB HTTP envelope limit")
    return data


def _reject_constant(value):
    raise ValueError("Non-finite JSON number")


@dataclass(frozen=True)
class PreparedEngineRun:
    """One immutable body/key pair. Call ``run`` again only for explicit retry."""

    idempotency_key: str
    _client: "Engine" = field(repr=False)
    _body: bytes = field(repr=False)
    _project_id: str = field(repr=False)
    _receipt_contract: tuple[str, str, str] = field(repr=False)

    def run(self):
        response = self._client._request("runs", data=self._body, token=self.idempotency_key)
        self._client._check_run(response, project_id=self._project_id,
                                receipt_contract=self._receipt_contract, token=self.idempotency_key)
        return response


class Engine:
    """Client for ``/api/world/v1/engine``; never follows redirects or retries.

    ``base_url`` is the World API base, for example
    ``https://www.brainsnn.com/api/world/v1``. ``capabilities`` is public and
    sends no credential. ``run`` and ``get_run`` require a provisioned project
    key with the corresponding processing and project-read scopes.
    """

    def __init__(self, *, api_key="", base_url="https://www.brainsnn.com/api/world/v1", timeout=30,
                 max_response_bytes=MAX_RESPONSE_BYTES):
        if not isinstance(api_key, str) or (api_key and not _KEY.fullmatch(api_key)):
            raise ValueError("Expected a provisioned bsk_ project API key")
        if type(timeout) not in (int, float) or not math.isfinite(timeout) or not 0 < timeout <= 120:
            raise ValueError("Timeout must be greater than zero and at most 120 seconds")
        if type(max_response_bytes) is not int or not 1 <= max_response_bytes <= MAX_RESPONSE_BYTES:
            raise ValueError("Response limit must be between 1 byte and 5 MiB")
        self._url = _base_url(base_url)
        self._api_key = api_key
        self._timeout = timeout
        self._max_response_bytes = max_response_bytes
        self._opener = build_opener(ProxyHandler({}), _NoRedirect())

    def clear_api_key(self):
        """Forget the stored credential; previously prepared runs then fail closed."""
        self._api_key = ""

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.clear_api_key()

    def _request(self, path, *, data=None, token=None, public=False):
        if not public and not self._api_key:
            raise EngineError(0, "missing_api_key", "Connect a provisioned project key first", idempotency_key=token)
        headers = {"Accept": "application/json"}
        if not public:
            headers["Authorization"] = "Bearer " + self._api_key
        if data is not None:
            headers.update({"Content-Type": "application/json", "Idempotency-Key": token})
        req = Request(self._url + path, data=data, headers=headers, method="POST" if data is not None else "GET")
        try:
            with self._opener.open(req, timeout=self._timeout) as response:
                if response.headers.get_content_type() != "application/json":
                    raise EngineError(response.status, "invalid_response", "Expected a JSON engine response", idempotency_key=token)
                raw = response.read(self._max_response_bytes + 1)
        except HTTPError as error:
            with error:
                try:
                    payload = json.loads(error.read(16384), parse_constant=_reject_constant)
                    detail = payload.get("error", {}) if isinstance(payload, dict) else {}
                    if not isinstance(detail, dict):
                        detail = {}
                except (ValueError, UnicodeError):
                    detail = {}
            code = detail.get("code")
            if not isinstance(code, str) or not re.fullmatch(r"[A-Za-z0-9_.-]{1,128}", code):
                code = "http_error"
            message = detail.get("message")
            if not isinstance(message, str):
                message = "Engine request failed"
            if self._api_key:
                message = message.replace(self._api_key, "[redacted]")
                code = code.replace(self._api_key, "[redacted]")
            request_id = detail.get("request_id")
            if not isinstance(request_id, str) or not re.fullmatch(r"[A-Za-z0-9:_-]{8,128}", request_id):
                request_id = None
            if request_id == self._api_key:
                request_id = None
            raise EngineError(error.code, code, message[:512], request_id=request_id, idempotency_key=token) from None
        except OSError:
            raise EngineError(0, "transport_error", "Check run status before retrying the same prepared request", idempotency_key=token) from None
        if len(raw) > self._max_response_bytes:
            raise EngineError(0, "response_too_large", "Engine response exceeded its byte limit", idempotency_key=token)
        try:
            result = json.loads(raw, parse_constant=_reject_constant)
            if not isinstance(result, dict):
                raise ValueError("Expected a JSON object")
        except (ValueError, UnicodeError):
            raise EngineError(0, "invalid_response", "Engine returned invalid JSON", idempotency_key=token) from None
        return result

    @staticmethod
    def _check_run(response, *, project_id=None, run_id=None, receipt_contract=None, token=None):
        row = response.get("run")
        result = row.get("result") if isinstance(row, dict) else None
        engine = result.get("engine") if isinstance(result, dict) else None
        actual_contract = (result.get("schema"), engine.get("id"), engine.get("version")) if isinstance(engine, dict) else None
        if (not isinstance(row, dict) or not isinstance(row.get("id"), str)
                or not _RUN_ID.fullmatch(row["id"])
                or (project_id is not None and row.get("project_id") != project_id)
                or (run_id is not None and row["id"] != run_id)
                or actual_contract not in _ENGINE_CONTRACTS.values()
                or (receipt_contract is not None and actual_contract != receipt_contract)):
            raise EngineError(0, "invalid_response", "Engine run identity or result did not match", idempotency_key=token)

    def capabilities(self):
        """Read the public deployment catalog without sending the API key."""
        return self._request("capabilities", public=True)

    def prepare_run(self, project_id, *, expected_version, source_ids, request, idempotency_key=None):
        """Freeze a submitted source-bound request for an explicit retry.

        Source upload is handled by the World Projects API. At least one listed
        retained source must match ``request.acquisition.source.sha256``.
        """
        project_id = _identifier(project_id)
        if type(expected_version) is not int or not 1 <= expected_version <= 2**53 - 1:
            raise ValueError("Expected a positive safe-integer project version")
        if not isinstance(source_ids, (list, tuple)) or not 1 <= len(source_ids) <= 12:
            raise ValueError("Provide 1–12 retained source identifiers")
        source_ids = [_identifier(value) for value in source_ids]
        if len(set(source_ids)) != len(source_ids):
            raise ValueError("Source identifiers must be unique")
        if not isinstance(request, dict):
            raise ValueError("Provide a supported engine request object")
        schema = request.get("schema")
        contract = _ENGINE_CONTRACTS.get(schema) if isinstance(schema, str) else None
        if contract is None:
            raise ValueError("Use a supported spatial-engine, site-campaign or operations-crew request schema")
        token = idempotency_key if idempotency_key is not None else "engine_" + secrets.token_hex(24)
        if not isinstance(token, str) or not _TOKEN.fullmatch(token):
            raise ValueError("Use a 16–128 character safe Idempotency-Key")
        body = _json_bytes({"project_id": project_id, "expected_version": expected_version,
                            "source_ids": source_ids, "request": request})
        return PreparedEngineRun(token, self, body, project_id, contract)

    def run(self, project_id, *, expected_version, source_ids, request, idempotency_key=None):
        """Execute once. An uncertain response is never retried automatically."""
        return self.prepare_run(project_id, expected_version=expected_version, source_ids=source_ids,
                                request=request, idempotency_key=idempotency_key).run()

    def get_run(self, run_id):
        """Read a durable run with a recognized receipt schema and engine identity."""
        run_id = _identifier(run_id, run=True)
        response = self._request("runs/" + run_id)
        self._check_run(response, run_id=run_id)
        return response
