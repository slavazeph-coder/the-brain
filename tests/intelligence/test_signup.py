"""The pilot key issuer is exercised against an isolated HTTP transport."""

import base64
import json
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from threading import Event
from uuid import uuid4

import httpx
import pytest

from robotics.intelligence import signup
from robotics.intelligence.ledger import Ledger, LedgerError
from robotics.intelligence.service import create_app
from robotics.intelligence.signup import Signup
from tests.intelligence.test_service import serve

URL = "https://project.supabase.co"
PUBLIC = "sb_publishable_" + "P" * 30
EMAIL = "pilot@example.org"
UID = "824daf8e-6a7c-4e1b-89b5-b7388868a97d"
START = "/v1/signup/start"
VERIFY = "/v1/signup/verify"


def identity(**extra):
    return {
        "access_token": "discard-me",
        "token_type": "bearer",
        "user": {
            "email": EMAIL,
            "id": UID,
            "email_confirmed_at": "2026-01-01T04:03:02Z",
            **extra,
        },
    }


class Provider:
    def __init__(self):
        self.clock = 2000000000
        self.calls = []
        self.session = identity()

    def __call__(self, request):
        assert request.method == "POST"
        assert request.headers["apikey"] == PUBLIC
        assert "authorization" not in request.headers
        body = json.loads(request.content)
        self.calls.append(body)
        if request.url == URL + "/auth/v1/otp":
            assert body == {"email": EMAIL, "create_user": True}
            return httpx.Response(200, json={})
        assert request.url == URL + "/auth/v1/verify"
        assert body == {"email": EMAIL, "type": "email", "token": body["token"]}
        if body["token"] == "000000":
            return httpx.Response(403, json={"message": EMAIL})
        return httpx.Response(200, json=self.session)


@contextmanager
def client(db, handler, *, cap=100):
    options = Signup(URL, PUBLIC, "s" * 40, cap, httpx.MockTransport(handler))
    with (
        serve(create_app(db, signup=options)) as base_url,
        httpx.Client(base_url=base_url, trust_env=False) as endpoint,
    ):
        yield endpoint


@pytest.fixture
def lab(tmp_path, monkeypatch):
    provider = Provider()

    # Avoid changing the global clock seen by HTTP transports and test timeouts.
    class Clock:
        @staticmethod
        def time():
            return provider.clock

    monkeypatch.setattr(signup, "time", Clock)
    db = Ledger(tmp_path / "lab.sqlite")
    try:
        with client(db, provider) as api:
            yield db, provider, api
    finally:
        db.close()


def start(api):
    response = api.post(START, json={"email": EMAIL.upper()})
    assert response.status_code == 200 and response.json() == {"ok": True}


def verify(api, code="123456"):
    return api.post(VERIFY, json={"email": EMAIL, "code": code})


def test_opt_in(monkeypatch):
    monkeypatch.delenv("BRAINSNN_SIGNUP_ENABLED", raising=False)
    assert Signup.from_env() is None
    ledger = Ledger(":memory:")
    with (
        serve(create_app(ledger)) as base_url,
        httpx.Client(base_url=base_url, trust_env=False) as api,
    ):
        assert not api.get("/v1/health").json()["signup"]
        assert api.post(START, json={"email": EMAIL}).status_code == 404
    ledger.close()
    monkeypatch.setenv("BRAINSNN_SIGNUP_ENABLED", "true")
    monkeypatch.setenv("SUPABASE_URL", URL + "/")
    monkeypatch.setenv("SUPABASE_ANON_KEY", PUBLIC)
    monkeypatch.setenv("BRAINSNN_SIGNUP_SECRET", "s" * 40)
    monkeypatch.setenv("BRAINSNN_SIGNUP_CAP_MICROUSD", "10000")
    options = Signup.from_env()
    assert options.url == URL and options.cap_microusd == 10000
    assert PUBLIC not in repr(options)
    for key, bad in [
        ("SUPABASE_URL", "http://project.supabase.co"),
        ("SUPABASE_URL", URL + "/path"),
        ("BRAINSNN_SIGNUP_SECRET", "short"),
        ("BRAINSNN_SIGNUP_CAP_MICROUSD", "-1"),
        ("SUPABASE_ANON_KEY", "sb_secret_" + "X" * 40),
    ]:
        with monkeypatch.context() as m:
            m.setenv(key, bad)
            with pytest.raises(ValueError):
                Signup.from_env()

    def jwt(role):
        raw = (
            base64.urlsafe_b64encode(json.dumps({"role": role}).encode())
            .decode()
            .rstrip("=")
        )
        return f"header.{raw}.signature"

    Signup(URL, jwt("anon"), "s" * 40)
    with pytest.raises(ValueError):
        Signup(URL, jwt("service_role"), "s" * 40)


def test_first_issue_rotation_revocation_and_privacy(lab, caplog):
    db, provider, api = lab
    operator = db.provision("su_" + UID.replace("-", ""), 700)
    assert api.get("/v1/health").json()["signup"]
    assert verify(api).status_code == 401 and not provider.calls
    start(api)
    assert verify(api, "000000").status_code == 401
    reply = verify(api)
    assert reply.headers["cache-control"] == "no-store"
    assert reply.status_code == 200 and set(reply.json()) == {"tenant", "api_key"}
    key, tenant = reply.json()["api_key"], reply.json()["tenant"]
    assert db.authenticate(key) == tenant != db.authenticate(operator)
    assert verify(api).status_code == 401
    db.put_site(key, "shop", 0, {}, "new")
    db.plan(key, "shop", 1, {"model": "auto"}, "req", 7, lambda _: {"ok": True})
    provider.clock += 61
    with client(db, provider, cap=1000) as other:
        start(other)
        assert verify(other).status_code == 401
        second = verify(other, "223455").json()
    assert second["tenant"] == tenant and second["api_key"] != key
    with pytest.raises(LedgerError, match="invalid_key"):
        db.authenticate(key)
    usage = db.usage(second["api_key"])
    assert usage["spent_microusd"] == 7 and usage["cap_microusd"] == 100
    db.revoke(tenant)
    provider.clock += 61
    start(api)
    assert verify(api, "330000").status_code == 403
    assert db.authenticate(operator) != tenant
    db.rotate(tenant)
    provider.clock += 61
    start(api)
    assert verify(api, "440000").json()["tenant"] == tenant
    with db._tx() as conn:
        dump = "\n".join(conn.iterdump())
    for secret in (EMAIL, UID, "discard-me", key, second["api_key"]):
        assert secret not in dump and secret not in caplog.text
    assert "discard-me" not in reply.text


@pytest.mark.parametrize(
    "invalid",
    [
        {"id": "not-a-uuid"},
        {"email": "other@example.org"},
        {"email_confirmed_at": None},
        {"is_anonymous": True},
        {"factors": [{"status": "verified"}]},
    ],
)
def test_unbound_identity_cannot_issue(lab, invalid):
    db, provider, api = lab
    start(api)
    provider.session = identity(**invalid)
    response = verify(api)
    assert response.status_code == 401 and EMAIL not in response.text
    with db._tx() as conn:
        assert not conn.execute("SELECT * FROM accounts").fetchall()


def test_another_identity_cannot_claim_the_old_account(lab):
    db, provider, api = lab
    start(api)
    first = verify(api).json()
    provider.clock += 61
    provider.session = identity(id=str(uuid4()))
    start(api)
    assert verify(api, "100000").json()["tenant"] != first["tenant"]
    assert db.authenticate(first["api_key"]) == first["tenant"]


def test_reject_overposting_and_failed_guess_exhaustion(lab):
    _, provider, api = lab
    for extra in (
        {"tenant": "admin"},
        {"cap_microusd": 99999},
        {"email": "user@example.com\n"},
    ):
        response = api.post(START, json={"email": EMAIL, **extra})
        assert response.status_code == 422 and EMAIL not in response.text
    assert not provider.calls
    start(api)
    assert api.post(START, json={"email": EMAIL}).status_code == 429
    for _ in range(5):
        assert verify(api, "000000").status_code == 401
    assert verify(api).status_code == 401
    assert len(provider.calls) == 6
    provider.clock += 61
    start(api)
    provider.clock += 600
    assert verify(api).status_code == 401


def test_sending_quota_ignores_spoofed_forwarding_headers(lab):
    _, provider, api = lab
    for _ in range(12):
        provider.clock += 61
        start(api)
    provider.clock += 61
    assert (
        api.post(
            START, json={"email": EMAIL}, headers={"X-Forwarded-For": "1.2.3.4"}
        ).status_code
        == 429
    )
    assert len(provider.calls) == 12


def test_inflight_verification_exclusion_and_resend(lab):
    db, provider, api = lab
    entered, release = Event(), Event()

    def delayed(req):
        entered.set()
        assert release.wait(10)
        return provider(req)

    with ThreadPoolExecutor(1) as workers, client(db, delayed) as other:
        start(api)
        future = workers.submit(verify, other)
        try:
            assert entered.wait(5)
            assert verify(api).status_code == 401
            provider.clock += 61
            start(api)
        finally:
            release.set()
        assert future.result(timeout=5).status_code == 401
    assert verify(api, "654321").status_code == 200
    with db._tx() as conn:
        assert conn.execute("SELECT count(*) FROM accounts").fetchone()[0] == 1


@pytest.mark.parametrize(
    "failure", ["timeout", "oversize", "redirect", "invalid-json", "rate"]
)
def test_provider_errors_dont_expose_details(lab, failure):
    db, provider, api = lab

    def failing(req):
        assert req.url.host == "project.supabase.co"
        if failure == "timeout":
            raise httpx.ReadTimeout(EMAIL)
        if failure == "oversize":
            return httpx.Response(200, json={"large": "x" * 65536})
        if failure == "redirect":
            return httpx.Response(302, headers={"location": "https://example.org"})
        if failure == "rate":
            return httpx.Response(429, json={"error": EMAIL})
        return httpx.Response(200, content=EMAIL)

    with client(db, failing) as other:
        response = other.post(START, json={"email": EMAIL})
        assert response.status_code == (429 if failure == "rate" else 503)
        assert EMAIL not in response.text
    assert verify(api).status_code == 401 and not provider.calls
