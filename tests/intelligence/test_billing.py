"""Loopback only. Exercise the actual API perimeter, signing protocol and SQLite ledger."""

import hashlib
import hmac
import json
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from urllib.parse import parse_qs

import httpx
import pytest

from robotics.intelligence.billing import Billing
from robotics.intelligence.ledger import Ledger, LedgerError
from robotics.intelligence.service import create_app
from tests.intelligence.test_service import serve

CHECKOUT = "/v1/billing/checkout"
WEBHOOK = "/v1/billing/webhook"


class Provider:
    def __init__(self):
        self.account = "acct_sandbox"
        self.sessions = {}
        self.url = "https://checkout.stripe.com/c/pay/"
        self.fail_once = False

    def __call__(self, request):
        assert request.headers["authorization"].startswith("Basic ")
        if request.method == "GET":
            assert str(request.url) == "https://api.stripe.com/v1/account"
            return httpx.Response(200, json={"id": self.account})
        assert (
            request.method == "POST"
            and str(request.url) == "https://api.stripe.com/v1/checkout/sessions"
        )
        params = parse_qs(request.content.decode())
        reference = request.headers["idempotency-key"]
        assert params["client_reference_id"] == [reference]
        assert params["success_url"] == ["https://lab.example.com/lab/?checkout=return"]
        assert params["line_items[0][price_data][unit_amount]"] == ["500"]
        assert params["line_items[0][price_data][currency]"] == ["usd"]
        assert params["mode"] == ["payment"] and params["payment_method_types[0]"] == [
            "card"
        ]
        assert "customer" not in str(params) and "bsnn_" not in str(params)
        sid = f"cs_test_{len(self.sessions) + 1}"
        row = self.sessions.setdefault(
            reference,
            {
                "mode": "payment",
                "id": sid,
                "currency": "usd",
                "amount_total": 500,
                "status": "open",
                "client_reference_id": reference,
                "object": "checkout.session",
                "livemode": False,
                "url": self.url + sid,
            },
        )
        if self.fail_once:
            self.fail_once = False
            raise httpx.ReadTimeout("provider timeout")
        return httpx.Response(200, json=row)

    def event(self, index=0):
        paid = dict(
            list(self.sessions.values())[index],
            payment_status="paid",
            status="complete",
            payment_intent="pi_" + str(index),
        )
        return {
            "object": "event",
            "livemode": False,
            "type": "checkout.session.completed",
            "data": {"object": paid},
            "id": f"evt_paid{index}",
        }


def send_event(client, config, event, delta=0, change_body=False, duplicate=False):
    raw = json.dumps(event, indent=2).encode()
    stamp = str(int(time.time()) + delta)
    signature = hmac.new(
        config.webhook_secret.encode(), stamp.encode() + b"." + raw, hashlib.sha256
    ).hexdigest()
    header = ("Stripe-Signature", f"t={stamp},v1=old,v1={signature}")
    return client.post(
        WEBHOOK,
        content=raw + (b" " if change_body else b""),
        headers=[("Content-Type", "application/json"), header]
        + ([header] if duplicate else []),
    )


def buy(client, key, token="first", body=None):
    return client.post(
        CHECKOUT,
        json={} if body is None else body,
        headers={"Authorization": "Bearer " + key, "Idempotency-Key": token},
    )


@pytest.fixture
def setup(tmp_path):
    provider = Provider()
    config = Billing(
        provider.account,
        "sk_test_" + "a" * 32,
        "whsec_" + "b" * 32,
        500,
        "https://lab.example.com",
        transport=httpx.MockTransport(provider),
    )
    db = Ledger(tmp_path / "billing.sqlite")
    key = db.provision("alpha", 9)
    with (
        serve(create_app(db, billing=config, price_microusd=5)) as url,
        httpx.Client(base_url=url, trust_env=False) as client,
    ):
        yield db, config, client, key, provider
    db.close()


def test_config_is_opt_in_and_scope_is_pinned(setup, monkeypatch):
    db, cfg, _, key, _ = setup
    monkeypatch.delenv("BRAINSNN_STRIPE_MODE", raising=False)
    assert Billing.from_env() is None
    with (
        serve(create_app(db)) as url,
        httpx.Client(base_url=url, trust_env=False) as local,
    ):
        assert buy(local, key).status_code == 404
        assert local.post(WEBHOOK, json={}).status_code == 404
    monkeypatch.setenv("BRAINSNN_STRIPE_MODE", "test")
    for name, value in {
        "ACCOUNT": cfg.account,
        "KEY": cfg.key,
        "AMOUNT_CENTS": "500",
        "WEBHOOK_SECRET": cfg.webhook_secret,
    }.items():
        monkeypatch.setenv("BRAINSNN_STRIPE_" + name, value)
    monkeypatch.setenv("BRAINSNN_LAB_ORIGIN", cfg.origin)
    assert Billing.from_env().public() == {
        "amount_cents": 500,
        "currency": "usd",
        "livemode": False,
    }
    assert cfg.key not in repr(cfg) and cfg.webhook_secret not in repr(cfg)
    monkeypatch.setenv("BRAINSNN_STRIPE_MODE", "live")
    with pytest.raises(ValueError, match="activation"):
        Billing.from_env()
    monkeypatch.setenv("BRAINSNN_STRIPE_ENABLE_LIVE", "YES")
    with pytest.raises(ValueError, match="mismatched"):
        Billing.from_env()
    monkeypatch.setenv("BRAINSNN_STRIPE_KEY", "sk_live_" + "z" * 32)
    with pytest.raises(ValueError, match="separate"):
        create_app(db, billing=Billing.from_env(), price_microusd=5)
    with pytest.raises(ValueError, match="separate"):
        create_app(db, billing=replace(cfg, account="acct_other"), price_microusd=5)
    monkeypatch.setenv("BRAINSNN_LAB_ORIGIN", "http://localhost:8765")
    with pytest.raises(ValueError, match="mismatched"):
        Billing.from_env()


def test_retry_and_parallel_webhooks_credit_once(setup):
    db, cfg, client, key, provider = setup
    assert buy(client, "bad").status_code == 401
    assert buy(client, key, body={"amount_total": 1}).status_code == 422
    assert buy(client, key, "a/b").status_code == 422
    provider.fail_once = True
    assert buy(client, key).status_code == 502
    assert buy(client, key).json() == {"url": provider.url + "cs_test_1"}
    assert buy(client, key).json() == {"url": provider.url + "cs_test_1"}
    assert len(provider.sessions) == 1 and db.usage(key)["cap_microusd"] == 9
    evt = provider.event()
    with ThreadPoolExecutor(max_workers=4) as pool:
        codes = list(
            pool.map(lambda _: send_event(client, cfg, evt).status_code, range(8))
        )
    assert codes == [200] * 8
    assert (
        send_event(
            client,
            cfg,
            dict(evt, id="evt_other", type="checkout.session.async_payment_succeeded"),
        ).status_code
        == 200
    )
    assert db.usage(key)["cap_microusd"] == 5_000_009
    assert buy(client, key).status_code == 409
    assert db.usage(key)["plans"] == 0


def test_scope_and_replay_protection(setup):
    db, cfg, client, key, provider = setup
    other = db.provision("other", 0)
    assert buy(client, key).status_code == 200 and buy(client, other).status_code == 200
    event = provider.event()
    for opts in [
        {"delta": -301},
        {"delta": 320},
        {"change_body": True},
        {"duplicate": True},
    ]:
        assert send_event(client, cfg, event, **opts).status_code == 400
    assert (
        send_event(
            client, replace(cfg, webhook_secret="whsec_" + "j" * 32), event
        ).status_code
        == 400
    )
    for override in [{"account": "acct_mismatch"}, {"livemode": True}, {"livemode": 0}]:
        assert send_event(client, cfg, dict(event, **override)).status_code == 400
    alternate = provider.event(1)
    for override in [
        {"currency": "cad"},
        {"mode": "subscription"},
        {"status": "open"},
        {"amount_total": 500.0},
        {"amount_total": 50},
        {"livemode": True},
        {"id": "cs_test_other"},
        {"payment_status": "no_payment_required"},
        {"client_reference_id": alternate["data"]["object"]["client_reference_id"]},
    ]:
        invalid = provider.event()
        invalid["data"]["object"].update(**override)
        assert send_event(client, cfg, invalid).status_code == 409
    event["data"]["object"]["payment_status"] = "unpaid"
    assert send_event(client, cfg, event).status_code == 200
    assert db.usage(key)["cap_microusd"] == 9 and db.usage(other)["cap_microusd"] == 0
    assert send_event(client, cfg, provider.event()).status_code == 200
    alternate["data"]["object"]["payment_intent"] = "pi_0"
    assert send_event(client, cfg, alternate).status_code == 409
    assert db.usage(other)["cap_microusd"] == 0


@pytest.mark.parametrize(
    "kind,resource",
    [
        ("charge.refunded", "charge"),
        ("charge.dispute.created", "dispute"),
        ("refund.created", "refund"),
    ],
)
def test_reversal_order_and_inflight_plans(setup, kind, resource):
    db, cfg, client, key, provider = setup
    other = db.provision("other", 0)
    assert buy(client, key).status_code == 200 and buy(client, other).status_code == 200
    assert send_event(client, cfg, provider.event()).status_code == 200
    reversal = {
        "object": "event",
        "type": kind,
        "id": "evt_dispute",
        "livemode": False,
        "data": {"object": {"object": resource, "payment_intent": "pi_0"}},
    }
    db.put_site(key, "foo", 0, {}, "s1")

    def in_flight(_):
        assert send_event(client, cfg, reversal).status_code == 200
        return {}

    with pytest.raises(LedgerError, match="plan_expired"):
        db.plan(key, "foo", 1, {}, "charge", 2, in_flight)
    assert send_event(client, cfg, reversal).status_code == 200
    assert send_event(client, cfg, provider.event()).status_code == 200
    assert buy(client, key, "next").status_code == 409
    with pytest.raises(LedgerError, match="billing_review_required"):
        db.plan(key, "foo", 1, {}, "charge2", 2, lambda _: {})
    assert db.usage(key)["plans"] == 0
    # Re-delivery of an already reconciled event cannot reopen the same hold.
    with db._tx(True) as conn:
        conn.execute("DELETE FROM billing_holds WHERE tenant='alpha'")
    assert send_event(client, cfg, reversal).status_code == 200
    with db._tx() as conn:
        assert not conn.execute("SELECT 1 FROM billing_holds").fetchone()
    assert send_event(client, cfg, dict(reversal, id="evt_new")).status_code == 200
    assert buy(client, key, "newer").status_code == 409
    reversal["id"] = "evt_other"
    reversal["data"]["object"]["payment_intent"] = "pi_1"
    assert send_event(client, cfg, reversal).status_code == 200
    assert send_event(client, cfg, provider.event(1)).status_code == 200
    assert db.usage(other)["cap_microusd"] == 0


def test_invalid_profile_or_redirect_never_exposes_url(setup):
    db, cfg, client, key, provider = setup
    provider.account = "acct_wrong"
    assert buy(client, key).status_code == 502
    assert not provider.sessions
    provider.account = cfg.account
    provider.url = "https://checkout.stripe.com.example.com/"
    failure = buy(client, key, "two")
    assert failure.status_code == 502 and provider.url not in failure.text
    assert db.usage(key)["cap_microusd"] == 9


def test_changed_offer_or_expired_key_cannot_create_new_payment(setup):
    db, cfg, client, key, provider = setup
    assert buy(client, key).status_code == 200
    with pytest.raises(LedgerError, match="checkout_key_used"):
        replace(cfg, amount_cents=800).checkout(db, key, "first")
    with db._tx(True) as conn:
        conn.execute("UPDATE billing_orders SET created=created-86400")
    assert buy(client, key).status_code == 409
    assert len(provider.sessions) == 1
    # A valid webhook for an earlier offer is settled at the original price.
    event = provider.event()
    raw = json.dumps(event).encode()
    stamp = str(int(time.time())).encode()
    sig = hmac.new(
        cfg.webhook_secret.encode(), stamp + b"." + raw, hashlib.sha256
    ).hexdigest()
    replace(cfg, amount_cents=800).accept(
        db, raw, ["t=" + stamp.decode() + ",v1=" + sig]
    )
    assert db.usage(key)["cap_microusd"] == 5_000_009


def test_rate_limited_new_orders_and_config_discovery(setup):
    db, cfg, client, key, provider = setup
    models = client.get("/v1/models", headers={"Authorization": "Bearer " + key}).json()
    assert models["billing"] == cfg.public() and models["payments"] is False
    for i in range(5):
        assert buy(client, key, str(i)).status_code == 200
    assert buy(client, key, "sixth").status_code == 429
    assert buy(client, key, "0").status_code == 200
    assert len(provider.sessions) == 5
    assert db.usage(key)["cap_microusd"] == 9
