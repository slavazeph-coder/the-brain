"""Dependency-free Python client for the BrainSNN private simulation service."""

from __future__ import annotations

import base64
import hashlib
import json
import math
import re
import secrets
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from .engine import Engine, EngineError, PreparedEngineRun


class BrainError(Exception):
    def __init__(self, status, code, idempotency_key=None):
        super().__init__(f"BrainSNN {status} {code}")
        self.status, self.code, self.idempotency_key = status, code, idempotency_key


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def _id(value):
    if not isinstance(value, str) or not re.fullmatch(
        r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", value
    ):
        raise ValueError("Invalid identifier")
    return value


def _check_result(receipt):
    raw = json.dumps(
        receipt["result"],
        allow_nan=False,
        sort_keys=True,
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode()
    if hashlib.sha256(raw).hexdigest() != receipt["result_sha256"]:
        raise ValueError("Plan data changed")


class Brain:
    def __init__(self, *, api_key: str, base_url="http://127.0.0.1:8765", timeout=30):
        parts = urlsplit(base_url)
        if (
            not parts.hostname
            or parts.scheme not in ("https", "http")
            or (
                parts.scheme == "http"
                and parts.hostname not in {"localhost", "127.0.0.1", "::1"}
            )
            or parts.path not in ("", "/")
            or parts.port == 0
            or parts.query
            or parts.fragment
            or parts.username is not None
            or any(ord(c) <= 32 for c in base_url)
            or "\\" in base_url
        ):
            raise ValueError("Expected HTTPS or loopback service origin")
        if not isinstance(api_key, str) or not re.fullmatch(
            r"bsnn_[A-Za-z0-9_-]{43}", api_key
        ):
            raise ValueError("Expected a BrainSNN key")
        if not math.isfinite(timeout) or not 0 < timeout <= 120:
            raise ValueError("Invalid timeout")
        self._api_key = api_key
        self._url = base_url.rstrip("/") + "/v1/"
        self._timeout = timeout
        self._opener = build_opener(ProxyHandler({}), _NoRedirect())

    def _request(self, path, body=None, token=None, *, csv=False):
        headers = {"Authorization": "Bearer " + self._api_key}
        data = None
        if body is not None:
            if token is None:
                token = secrets.token_hex(16)
            if not re.fullmatch(r"[a-zA-Z0-9._:-]{1,128}", token):
                raise ValueError("Invalid idempotency key")
            headers.update(
                {"Content-Type": "application/json", "Idempotency-Key": token}
            )
            data = json.dumps(body, allow_nan=False, separators=(",", ":")).encode()
        req = Request(self._url + path, data=data, headers=headers)
        try:
            with self._opener.open(req, timeout=self._timeout) as r:
                raw = r.read(6_000_001)
        except HTTPError as exc:
            with exc:
                try:
                    code = json.loads(exc.read(4096))["error"]
                except (TypeError, KeyError, ValueError):
                    code = "http_error"
            raise BrainError(exc.code, code, token) from None
        except OSError:
            raise BrainError(0, "transport_error", token) from None
        if len(raw) > 6_000_000:
            raise BrainError(0, "response_too_large", token)
        return raw.decode() if csv else json.loads(raw)

    def connect(self, *, robot, environment):
        if robot not in ("tabletop", "piper", "mobile", "panda-libero"):
            raise ValueError("Robot has no compatible simulation profile")
        return Robot(self, robot, _id(environment))

    def models(self):
        return self._request("models")

    def fleet(self, limit=50):
        """Summarize recent plans and operator reports for current site revisions."""
        if type(limit) is not int or not 1 <= limit <= 100:
            raise ValueError("Fleet limit must be 1 to 100 plans")
        return self._request(f"fleet?limit={limit}")

    def usage(self):
        return self._request("usage")

    def usage_csv(self, after=0):
        if type(after) != int or after < 0:
            raise ValueError("Invalid cursor")
        return self._request(f"usage.csv?after={after}", csv=True)


class Robot:
    def __init__(self, brain, robot, site):
        self._brain, self.robot, self.site_id = brain, robot, site

    def save_scene(self, scene, *, expected_revision, idempotency_key=None):
        return self._brain._request(
            "sites/" + self.site_id,
            {"scene": scene, "expected_revision": expected_revision},
            idempotency_key,
        )

    def scene(self, revision=None):
        if revision is not None and (type(revision) != int or revision < 1):
            raise ValueError("Invalid revision")
        return self._brain._request(
            "sites/" + self.site_id + (f"?revision={revision}" if revision else "")
        )

    def plan(self, task, *, revision, idempotency_key=None, **inputs):
        if inputs.keys() & {"site_id", "robot"}:
            raise ValueError("Robot and site are fixed at connection")
        for key in ("frame", "agentview", "wrist"):
            if isinstance(inputs.get(key), bytes):
                inputs[key] = base64.b64encode(inputs[key]).decode()
        receipt = self._brain._request(
            "plans",
            dict(
                inputs,
                task=task,
                site_id=self.site_id,
                revision=revision,
                robot=self.robot,
            ),
            idempotency_key,
        )
        self._check(receipt)
        return receipt

    def _check(self, receipt):
        _check_result(receipt)
        if (
            receipt["site_id"] != self.site_id
            or receipt["result"]["robot"] != self.robot
        ):
            raise ValueError("Wrong site or robot for receipt")

    def get_plan(self, plan_id):
        row = self._brain._request("plans/" + _id(plan_id))
        self._check(row)
        return row

    def simulate(self, receipt):
        self._check(receipt)
        return self._brain._request(
            "plans/" + _id(receipt["plan_id"]) + "/simulate",
            {"result_sha256": receipt["result_sha256"]},
        )

    def record(
        self, receipt, *, status, source, notes="", idempotency_key=None, **fields
    ):
        self._check(receipt)
        # The result digest alone does not bind it to a particular plan or site.
        stored = self.get_plan(receipt["plan_id"])
        for field in (
            "plan_id", "site_id", "robot", "revision", "model",
            "request_sha256", "result_sha256", "scene_sha256",
        ):
            if stored[field] != receipt.get(field):
                raise ValueError("Receipt does not match the stored plan")
        return self._brain._request(
            "plans/" + _id(stored["plan_id"]) + "/outcomes",
            dict(fields, status=status, source=source, notes=notes),
            idempotency_key,
        )

    def history(self):
        return self._brain._request("sites/" + self.site_id + "/history")
