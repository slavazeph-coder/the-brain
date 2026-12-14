"""Verify the private default and the HTTPS reverse-proxy boundary of the CLI."""

import asyncio
import sys

import httpx
import pytest
import uvicorn

from robotics.intelligence import __main__ as cli
from robotics.intelligence.ledger import Ledger
from robotics.intelligence.service import create_app


def test_trial_and_default_server_exclude_accounts(monkeypatch, tmp_path):
    for name in (
        "BRAINSNN_LAB_ORIGIN",
        "BRAINSNN_STRIPE_MODE",
        "BRAINSNN_SIGNUP_ENABLED",
        "BRAINSNN_PEER_URL",
        "BRAINSNN_WORKER_TOKEN",
        "ARENA_CHECKPOINT_REVISION",
    ):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(
        sys, "argv", ["lab", "--db", str(tmp_path / "lab.sqlite"), "serve"]
    )

    def inspect(app, **options):
        assert options["host"] == "127.0.0.1" and not options["proxy_headers"]
        assert not options["access_log"]
        paths = app.openapi()["paths"]
        assert not any("signup" in key or "billing" in key for key in paths)

    monkeypatch.setattr(uvicorn, "run", inspect)
    cli.main()


def test_require_https_and_one_exact_origin():
    origin = "https://lab.example.com"
    ledger = Ledger(":memory:")
    app = create_app(ledger, public_origin=origin)

    async def check():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app)) as client:
            for scheme, host, sender, status in (
                ("https", "lab.example.com", origin, 200),
                ("http", "lab.example.com", origin, 403),
                ("https", "other.example.com", origin, 400),
                ("https", "lab.example.com:443", origin, 403),
                ("https", "lab.example.com", "https://example.com", 403),
            ):
                result = await client.get(
                    scheme + "://lab.example.com/v1/health",
                    headers={"host": host, "origin": sender},
                )
                assert result.status_code == status
                if status == 200:
                    assert (
                        not result.json()["signup"]
                        and not result.json()["hardware_dispatch"]
                    )
                    assert result.headers["Cache-Control"] == "no-store"
            for path in (
                "signup/start",
                "signup/verify",
                "billing/checkout",
                "billing/webhook",
            ):
                assert (
                    await client.post(origin + "/v1/" + path, json={})
                ).status_code == 404

    try:
        asyncio.run(check())
    finally:
        ledger.close()


@pytest.mark.parametrize(
    "origin",
    [
        "http://lab.example.com",
        "https://*.example.com",
        "https://user@lab.example.com",
        "https://lab.example.com/",
        "https://lab.example.com:3000",
        "https://example.com?test",
        "https://lab.example.com#path",
        "https://lab.example.com\\foo",
        "https://127.0.0.1",
    ],
)
def test_no_ambiguous_proxy_origin(origin):
    ledger = Ledger(":memory:")
    try:
        with pytest.raises(ValueError):
            create_app(ledger, public_origin=origin)
    finally:
        ledger.close()
