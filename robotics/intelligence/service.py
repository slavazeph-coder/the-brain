"""Private, same-origin simulation API. No physical command route."""

from __future__ import annotations

import hmac
import json
from contextlib import contextmanager
from pathlib import Path
from threading import BoundedSemaphore
from typing import Annotated

from fastapi import Body, Depends, FastAPI, Header, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from fastapi.security import HTTPBearer
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware

from .contracts import Mobile, Outcome, Panda, Piper, Proposal, SceneWrite, Tabletop
from .engine import Engine, validate_scene
from .ledger import Ledger, LedgerError
from .providers import propose


def _error(status, text):
    return JSONResponse(
        {"error": text}, status_code=status, headers={"Cache-Control": "no-store"}
    )


def _reject_constant(value):
    raise ValueError("Nonfinite JSON")


def _object(items):
    obj = dict(items)
    if len(obj) != len(items):
        raise ValueError("Duplicate JSON key")
    return obj


def create_app(
    ledger: Ledger,
    engine: Engine | None = None,
    *,
    price_microusd=0,
    worker_secret=None,
    hosts=("localhost", "127.0.0.1"),
    parallelism=2,
    signup=None,
    billing=None,
    public_origin=None,
):
    if type(price_microusd) != int or not 0 <= price_microusd < 2**53:
        raise ValueError("Invalid usage rate")
    if worker_secret is not None and (
        len(worker_secret) < 32
        or not worker_secret.isascii()
        or not worker_secret.isprintable()
        or worker_secret.startswith("bsnn_")
    ):
        raise ValueError("Use a dedicated policy secret of at least 32 characters")
    if not hosts or any("*" in host for host in hosts):
        raise ValueError("Explicit hosts required")
    if public_origin is not None:
        from urllib.parse import urlsplit
        import re

        target = urlsplit(public_origin)
        if (
            target.scheme != "https"
            or not target.hostname
            or public_origin != f"https://{target.hostname}"
            or len(target.hostname) > 253
            or not re.fullmatch(
                r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]",
                target.hostname,
            )
        ):
            raise ValueError("Use one canonical HTTPS origin without a port or path")
        hosts = (target.hostname,)
    engine = engine or Engine()
    app = FastAPI(
        title="BrainSNN Robot Intelligence",
        version="1.0.0",
        docs_url=None,
        redoc_url=None,
        redirect_slashes=False,
    )
    capacity = BoundedSemaphore(parallelism)

    @contextmanager
    def slot():
        if not capacity.acquire(blocking=False):
            raise LedgerError(429, "worker_busy")
        try:
            yield
        finally:
            capacity.release()

    bearer = Depends(HTTPBearer(auto_error=False))

    def auth(request: Request, credentials=bearer):
        value = request.headers.get("authorization", "")
        if not value.startswith("Bearer "):
            raise LedgerError(401, "invalid_key")
        key = value[7:]
        ledger.authenticate(key)
        return key

    def retry(idempotency_key: Annotated[str, Header(min_length=1, max_length=128)]):
        return idempotency_key

    @app.middleware("http")
    async def perimeter(request, call_next):
        headers = request.headers
        if any(
            len(headers.getlist(k)) > 1
            for k in (
                "authorization",
                "idempotency-key",
                "origin",
                "host",
                "content-length",
            )
        ):
            return _error(400, "duplicate_headers")
        if public_origin and (
            request.url.scheme != "https"
            or f"https://{headers.get('host', '')}" != public_origin
        ):
            return _error(403, "public_origin_required")
        if (
            "origin" in headers
            and headers["origin"] != f"{request.url.scheme}://{headers.get('host', '')}"
        ):
            return _error(403, "same_origin_only")
        if request.method == "POST":
            if (
                headers.get("content-type", "").split(";")[0].strip().lower()
                != "application/json"
            ):
                return _error(415, "expected_json")
            n = headers.get("content-length", "")
            if (
                not n.isdecimal()
                or len(n) > 7
                or not 0 < int(n) <= 2_200_000
                or "transfer-encoding" in headers
            ):
                return _error(413, "expected_bounded_body")
            try:
                raw = await request.body()
                if len(raw) != int(n):
                    return _error(400, "length_mismatch")
                # Refuse ambiguous JSON before request validation or receipt hashing.
                obj = json.loads(
                    raw.decode("utf-8"),
                    object_pairs_hook=_object,
                    parse_constant=_reject_constant,
                )
                if not isinstance(obj, dict):
                    return _error(400, "expected_object")
                json.dumps(obj, ensure_ascii=False, allow_nan=False).encode()
            except (RecursionError, OverflowError, ValueError, UnicodeError):
                return _error(400, "invalid_json")
        response = await call_next(request)
        response.headers.update(
            {
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff",
                "Referrer-Policy": "no-referrer",
                "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'; style-src 'self' 'unsafe-inline'",
            }
        )
        return response

    app.add_middleware(
        TrustedHostMiddleware, allowed_hosts=list(hosts), www_redirect=False
    )

    @app.exception_handler(LedgerError)
    async def known(request, exc):
        return _error(exc.status, exc.code)

    @app.exception_handler(RequestValidationError)
    async def invalid(request, exc):
        # Do not echo a frame, credential, or an operator-supplied note.
        return _error(422, "invalid_request_check_profile_and_fields")

    @app.exception_handler(ValueError)
    async def refused(request, exc):
        return _error(422, "invalid_scene_observation_or_trajectory")

    @app.exception_handler(RuntimeError)
    @app.exception_handler(ImportError)
    async def unavailable(request, exc):
        return _error(503, "inference_unavailable")

    @app.get("/v1/health")
    def health():
        return {
            "service": "brainsnn-intelligence",
            "version": 1,
            "hardware_dispatch": False,
            "signup": signup is not None,
        }

    @app.get("/v1/models")
    def models(key: str = Depends(auth)):
        return {
            **engine.models(),
            "price_microusd": price_microusd,
            "payments": billing is not None and billing.public()["livemode"],
            "billing": billing.public() if billing is not None else None,
        }

    if signup is not None:
        from .signup import register_signup

        register_signup(app, ledger, signup)

    if billing is not None:
        from .billing import register_billing

        register_billing(app, ledger, billing, auth)

    @app.get("/v1/sites/{site_id}")
    def site(site_id: str, revision: int | None = None, key: str = Depends(auth)):
        return ledger.site(key, site_id, revision)

    @app.post("/v1/sites/{site_id}")
    def put_site(
        site_id: str,
        body: SceneWrite,
        key: str = Depends(auth),
        idem: str = Depends(retry),
    ):
        return ledger.put_site(
            key, site_id, body.expected_revision, validate_scene(body.scene), idem
        )

    @app.get("/v1/sites/{site_id}/history")
    def history(site_id: str, limit: int = 20, key: str = Depends(auth)):
        return ledger.history(key, site_id, limit)

    @app.post("/v1/plans")
    def plan(
        body: Annotated[Tabletop | Piper | Panda | Mobile, Body(discriminator="robot")],
        key: str = Depends(auth),
        idem: str = Depends(retry),
    ):
        body.check_clock()
        with slot():
            saved = ledger.plan(
                key,
                body.site_id,
                body.revision,
                body.model_dump(),
                idem,
                price_microusd,
                lambda scene: engine.compute(
                    scene,
                    body,
                    prior=(
                        ledger.get_plan(key, body.reuse_grasp_from)
                        if isinstance(body, Tabletop) and body.reuse_grasp_from
                        else None
                    ),
                ),
                before_commit=body.check_clock,
            )
        return saved

    @app.get("/v1/plans/{plan_id}")
    def get_plan(plan_id: str, key: str = Depends(auth)):
        return ledger.get_plan(key, plan_id)

    @app.post("/v1/plans/{plan_id}/simulate")
    def simulate(plan_id: str, body: dict, key: str = Depends(auth)):
        """Read-only recheck against the exact stored proposal. Never call a peer twice."""
        record = ledger.get_plan(key, plan_id)
        if not record["current"]:
            raise LedgerError(409, "stale_revision")
        if body != {"result_sha256": record["result_sha256"]}:
            raise LedgerError(409, "receipt_mismatch")
        old = record["result"]
        if old["robot"] == "panda-libero":
            raise LedgerError(409, "requires_libero_rollout")
        if not old["actions"]:
            return {**old, "recomputed": False}
        site = ledger.site(key, record["site_id"])
        if (
            site["revision"] != record["revision"]
            or site["scene_sha256"] != record["scene_sha256"]
        ):
            raise LedgerError(409, "stale_revision")
        common = {
            "site_id": site["site_id"],
            "revision": site["revision"],
            "robot": old["robot"],
            "start": old["start"],
            "task": old["task"],
        }
        if old["robot"] in ("tabletop", "piper"):
            spec = Tabletop
            if old["robot"] == "piper":
                common["base_m"] = old["base_m"]
                spec = Piper
            req = spec(
                **common,
                model="replay",
                actions=old["actions"],
                controller=old["controller"],
                mass_kg=old["mass_kg"],
                friction=old["friction"],
            )
        else:
            req = Mobile(**common, goal=old["goal"], radius_m=old["radius_m"])
        with slot():
            result = engine.compute(site["scene"], req)
        if not ledger.get_plan(key, plan_id)["current"]:
            raise LedgerError(409, "stale_revision")
        if result["actions_sha256"] != old["actions_sha256"]:
            raise LedgerError(409, "trajectory_changed")
        return {
            **result,
            "recomputed": True,
            "original_plan_id": plan_id,
            "same_verdict": old["passed"] == result["passed"],
        }

    @app.post("/v1/plans/{plan_id}/outcomes")
    def report(
        plan_id: str,
        body: Outcome,
        key: str = Depends(auth),
        idem: str = Depends(retry),
    ):
        return ledger.outcome(key, plan_id, body.model_dump(), idem)

    @app.get("/v1/fleet")
    def fleet(limit: int = 50, key: str = Depends(auth)):
        """Current revisions only. Latest report per source among each plan's last 16 reports."""
        return ledger.fleet(key, limit)

    @app.get("/v1/usage")
    def usage(key: str = Depends(auth)):
        return ledger.usage(key)

    @app.get("/v1/usage.csv")
    def invoice(after: int = 0, limit: int = 1000, key: str = Depends(auth)):
        return Response(ledger.invoice_csv(key, after, limit), media_type="text/csv")

    if worker_secret:

        @app.post("/v1/policy")
        def policy(body: Proposal, request: Request):
            if not hmac.compare_digest(
                request.headers.get("authorization", "").encode(),
                ("Bearer " + worker_secret).encode(),
            ):
                raise LedgerError(401, "invalid_peer")
            with slot():
                return propose(body)

    public = Path(__file__).resolve().parents[2] / "brainsnn-r3f-app" / "public"
    if (public / "platform/robot-lab/index.html").is_file():
        app.mount(
            "/lab", StaticFiles(directory=public / "platform/robot-lab", html=True)
        )
        app.mount("/brand", StaticFiles(directory=public / "brand"))
    return app
