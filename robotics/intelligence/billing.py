"""Opt-in prepaid robot plans. Only a signed, paid Checkout session credits a tenant."""

from __future__ import annotations

import hmac
import json
import os
import re
import secrets
import time
from dataclasses import dataclass, field
from typing import Annotated
from urllib.parse import urlsplit

import httpx
from fastapi import Depends, Header, Request
from starlette.concurrency import run_in_threadpool

from .ledger import LedgerError, _account, _int, _retry, _time

_ORDERS = """CREATE TABLE IF NOT EXISTS billing_orders (
    reference TEXT PRIMARY KEY, tenant TEXT NOT NULL REFERENCES accounts,
    retry TEXT NOT NULL, cents INTEGER NOT NULL, created INTEGER NOT NULL,
    session TEXT UNIQUE, intent TEXT UNIQUE, paid_event TEXT UNIQUE, credited_at TEXT,
    UNIQUE(tenant,retry))"""
_SCOPE = """CREATE TABLE IF NOT EXISTS billing_scope (
    id INTEGER PRIMARY KEY CHECK (id=1), account TEXT NOT NULL, live INTEGER NOT NULL)"""
_REVERSALS = """CREATE TABLE IF NOT EXISTS billing_reversals (
    intent TEXT NOT NULL, event TEXT PRIMARY KEY, reason TEXT NOT NULL, seen_at TEXT NOT NULL)"""
_REVIEW = {
    "charge.dispute.created": "dispute",
    "charge.dispute.funds_withdrawn": "dispute",
    "charge.refunded": "charge",
    "refund.created": "refund",
}
_PAID = {"checkout.session.completed", "checkout.session.async_payment_succeeded"}


def _valid_id(value, prefix):
    return isinstance(value, str) and re.fullmatch(
        prefix + r"[a-zA-Z0-9]{1,200}", value
    )


@dataclass(frozen=True)
class Billing:
    account: str
    key: str = field(repr=False)
    webhook_secret: str = field(repr=False)
    amount_cents: int
    origin: str
    livemode: bool = False
    transport: httpx.BaseTransport | None = field(default=None, repr=False)

    @classmethod
    def from_env(cls):
        mode = os.getenv("BRAINSNN_STRIPE_MODE", "off")
        if mode == "off":
            return None
        if mode not in {"test", "live"}:
            raise ValueError("Invalid BRAINSNN_STRIPE_MODE")
        if mode == "live" and os.getenv("BRAINSNN_STRIPE_ENABLE_LIVE") != "YES":
            raise ValueError("Live checkout needs explicit operator activation")
        cents = os.getenv("BRAINSNN_STRIPE_AMOUNT_CENTS", "")
        if not re.fullmatch("[0-9]{2,8}", cents):
            raise ValueError("Configure a credit amount in integer USD cents")
        return cls(
            account=os.getenv("BRAINSNN_STRIPE_ACCOUNT", ""),
            key=os.getenv("BRAINSNN_STRIPE_KEY", ""),
            webhook_secret=os.getenv("BRAINSNN_STRIPE_WEBHOOK_SECRET", ""),
            amount_cents=int(cents),
            origin=os.getenv("BRAINSNN_LAB_ORIGIN", ""),
            livemode=mode == "live",
        )

    def __post_init__(self):
        mode = "live" if self.livemode else "test"
        origin = urlsplit(self.origin)
        if (
            type(self.livemode) is not bool
            or not _valid_id(self.account, "acct_")
            or not re.fullmatch(rf"sk_{mode}_[a-zA-Z0-9]{{20,256}}", self.key)
            or not re.fullmatch(r"whsec_[a-zA-Z0-9]{20,256}", self.webhook_secret)
            or type(self.amount_cents) is not int
            or not 50 <= self.amount_cents <= 99_999_999
            or not re.fullmatch(r"https?://[A-Za-z0-9.-]+(:[0-9]+)?", self.origin)
            or not origin.hostname
            or origin.port == 0
            or (
                origin.scheme != "https"
                and (self.livemode or origin.hostname not in ("localhost", "127.0.0.1"))
            )
        ):
            raise ValueError("Invalid or mismatched Robot Lab billing settings")

    def public(self):
        return {
            "currency": "usd",
            "amount_cents": self.amount_cents,
            "livemode": self.livemode,
        }

    def _create(self, reference):
        # Contact a fixed origin directly. A browser never supplies product, price or redirect URLs.
        form = {
            "mode": "payment",
            "client_reference_id": reference,
            "payment_method_types[0]": "card",
            "adaptive_pricing[enabled]": "false",
            "line_items[0][quantity]": "1",
            "line_items[0][price_data][currency]": "usd",
            "line_items[0][price_data][unit_amount]": str(self.amount_cents),
            "line_items[0][price_data][product_data][name]": "BrainSNN Robot Lab credits",
            "success_url": self.origin + "/lab/?checkout=return",
            "cancel_url": self.origin + "/lab/?checkout=cancelled",
        }
        try:
            with httpx.Client(
                base_url="https://api.stripe.com/v1/",
                auth=(self.key, ""),
                timeout=10,
                trust_env=False,
                transport=self.transport,
                follow_redirects=False,
            ) as client:
                account = client.get("account").raise_for_status().json()
                if account["id"] != self.account:
                    raise ValueError()
                data = (
                    client.post(
                        "checkout/sessions",
                        data=form,
                        headers={"Idempotency-Key": reference},
                    )
                    .raise_for_status()
                    .json()
                )
                url = data["url"]
                if (
                    not self._matches(data, reference, self.amount_cents)
                    or data.get("status") != "open"
                    or not re.fullmatch(r"https://checkout\.stripe\.com/[^\s\\]+", url)
                ):
                    raise ValueError()
                return data["id"], url
        except (httpx.HTTPError, KeyError, ValueError, TypeError, RecursionError):
            raise LedgerError(502, "checkout_unavailable") from None

    def _matches(self, data, reference, cents):
        mode = "live" if self.livemode else "test"
        return (
            data.get("object") == "checkout.session"
            and _valid_id(data.get("id"), f"cs_{mode}_")
            and data.get("livemode") is self.livemode
            and data.get("client_reference_id") == reference
            and data.get("mode") == "payment"
            and data.get("currency") == "usd"
            and type(data.get("amount_total")) is int
            and data["amount_total"] == cents
        )

    def checkout(self, ledger, key, identifier):
        retry, now = _retry(identifier), int(time.time())
        with ledger._tx(True) as db:
            account = _account(db, key)
            tenant = account["tenant"]
            if db.execute(
                "SELECT 1 FROM billing_holds WHERE tenant=?", (tenant,)
            ).fetchone():
                raise LedgerError(409, "billing_review_required")
            _int(account["cap"] + self.amount_cents * 10_000)
            prior = db.execute(
                "SELECT * FROM billing_orders WHERE tenant=? AND retry=?",
                (tenant, retry),
            ).fetchone()
            if prior:
                if (
                    prior["paid_event"]
                    or prior["cents"] != self.amount_cents
                    or now - prior["created"] >= 23 * 3600
                ):
                    raise LedgerError(409, "checkout_key_used")
                reference = prior["reference"]
            else:
                count = db.execute(
                    "SELECT COUNT(*) FROM billing_orders WHERE tenant=? AND created>?",
                    (tenant, now - 60),
                ).fetchone()[0]
                if count >= 5:
                    raise LedgerError(429, "checkout_busy")
                reference = "bs_" + secrets.token_hex(24)
                db.execute(
                    "INSERT INTO billing_orders(reference,tenant,retry,cents,created) VALUES (?,?,?,?,?)",
                    (reference, tenant, retry, self.amount_cents, now),
                )
        # Persist the retry binding before network I/O. Stripe idempotency covers lost responses.
        session, url = self._create(reference)
        with ledger._tx(True) as db:
            _account(db, key)
            if not db.execute(
                """UPDATE billing_orders SET session=? WHERE reference=?
                           AND (session IS NULL OR session=?) AND paid_event IS NULL
                           AND NOT EXISTS(SELECT 1 FROM billing_holds WHERE tenant=?)""",
                (session, reference, session, tenant),
            ).rowcount:
                raise LedgerError(409, "checkout_unavailable")
        return {"url": url}

    def accept(self, ledger, raw, signatures):
        if len(signatures) != 1 or len(signatures[0]) > 2048:
            raise LedgerError(400, "invalid_stripe_signature")
        parts = [s.strip().partition("=") for s in signatures[0].split(",")]
        times = [s for k, _, s in parts if k == "t"]
        if (
            len(times) != 1
            or not re.fullmatch("[0-9]{1,12}", times[0])
            or abs(time.time() - int(times[0])) > 300
        ):
            raise LedgerError(400, "invalid_stripe_signature")
        expected = hmac.digest(
            self.webhook_secret.encode(), times[0].encode() + b"." + raw, "sha256"
        ).hex()
        if not any(
            k == "v1" and sig.isascii() and hmac.compare_digest(sig, expected)
            for k, _, sig in parts
        ):
            raise LedgerError(400, "invalid_stripe_signature")
        # The shared JSON perimeter rejects duplicate keys, non-finite constants and oversized bodies.
        event = json.loads(raw)
        kind, eid = event.get("type"), event.get("id")
        if (
            event.get("object") != "event"
            or not _valid_id(eid, "evt_")
            or not isinstance(kind, str)
            or event.get("livemode") is not self.livemode
            or event.get("account", self.account) != self.account
            or not isinstance(event.get("data"), dict)
            or not isinstance(event["data"].get("object"), dict)
        ):
            raise LedgerError(400, "invalid_stripe_event")
        obj = event["data"]["object"]
        if kind not in _PAID and kind not in _REVIEW:
            return
        intent = obj.get("payment_intent")
        with ledger._tx(True) as db:
            if kind in _REVIEW:
                if obj.get("object") != _REVIEW[kind] or not _valid_id(intent, "pi_"):
                    raise LedgerError(400, "invalid_reversal")
                if not db.execute(
                    """INSERT INTO billing_reversals VALUES(?,?,?,?)
                           ON CONFLICT(event) DO NOTHING""",
                    (intent, eid, kind, _time()),
                ).rowcount:
                    return  # A retry must not restore a manually reconciled hold.
                row = db.execute(
                    "SELECT tenant FROM billing_orders WHERE intent=?", (intent,)
                ).fetchone()
                if row:
                    db.execute(
                        "INSERT OR IGNORE INTO billing_holds VALUES(?,?)",
                        (row["tenant"], intent),
                    )
                    db.execute("DELETE FROM leases WHERE tenant=?", (row["tenant"],))
                return
            reference = obj.get("client_reference_id")
            if not isinstance(reference, str) or not re.fullmatch(
                r"bs_[a-f0-9]{48}", reference
            ):
                return  # Another product on this Stripe account.
            row = db.execute(
                "SELECT * FROM billing_orders WHERE reference=?", (reference,)
            ).fetchone()
            if (
                not row
                or not self._matches(obj, reference, row["cents"])
                or obj["id"] != row["session"]
            ):
                raise LedgerError(409, "checkout_mismatch")
            if (
                obj.get("payment_status") == "unpaid"
                and kind == "checkout.session.completed"
            ):
                return
            if (
                obj.get("status") != "complete"
                or obj.get("payment_status") != "paid"
                or not _valid_id(intent, "pi_")
            ):
                raise LedgerError(409, "payment_not_verified")
            if row["paid_event"]:
                if row["intent"] != intent:
                    raise LedgerError(409, "checkout_mismatch")
                return
            if db.execute(
                "SELECT 1 FROM billing_reversals WHERE intent=?", (intent,)
            ).fetchone():
                return
            if db.execute(
                "SELECT 1 FROM billing_orders WHERE intent=? OR paid_event=?",
                (intent, eid),
            ).fetchone():
                raise LedgerError(409, "duplicate_payment")
            tenant = row["tenant"]
            cap = db.execute(
                "SELECT cap FROM accounts WHERE tenant=?", (tenant,)
            ).fetchone()[0]
            db.execute(
                "UPDATE accounts SET cap=? WHERE tenant=?",
                (_int(cap + row["cents"] * 10_000), tenant),
            )
            db.execute(
                "UPDATE billing_orders SET intent=?,paid_event=?,credited_at=? WHERE reference=?",
                (intent, eid, _time(), reference),
            )


def register_billing(app, ledger, billing, auth):
    with ledger._tx(True) as db:
        for sql in (_SCOPE, _ORDERS, _REVERSALS):
            db.execute(sql)
        db.execute(
            "CREATE INDEX IF NOT EXISTS reversed_intents ON billing_reversals(intent)"
        )
        scope = (billing.account, int(billing.livemode))
        db.execute("INSERT OR IGNORE INTO billing_scope VALUES (1,?,?)", scope)
        if (
            tuple(db.execute("SELECT account,live FROM billing_scope").fetchone())
            != scope
        ):
            raise ValueError("Use a separate ledger for each Stripe account and mode")

    @app.post("/v1/billing/checkout")
    def checkout(
        body: dict, idempotency_key: Annotated[str, Header()], key: str = Depends(auth)
    ):
        if body:
            raise LedgerError(422, "expected_empty_checkout")
        return billing.checkout(ledger, key, idempotency_key)

    @app.post("/v1/billing/webhook")
    async def webhook(request: Request):
        await run_in_threadpool(
            billing.accept,
            ledger,
            await request.body(),
            request.headers.getlist("stripe-signature"),
        )
        return {"received": True}
