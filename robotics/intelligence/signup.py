"""Optional Supabase email verification for isolated Robot Lab accounts."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import time
from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

import httpx
from fastapi import Request
from pydantic import Field, field_validator

from .contracts import Contract
from .ledger import LedgerError

_TABLES = (
    """CREATE TABLE IF NOT EXISTS signup_accounts (
        subject TEXT PRIMARY KEY, tenant TEXT UNIQUE NOT NULL REFERENCES accounts)""",
    """CREATE TABLE IF NOT EXISTS signup_challenges (
        mailbox TEXT PRIMARY KEY, nonce TEXT NOT NULL, expires INTEGER NOT NULL,
        ready INTEGER NOT NULL, attempts INTEGER NOT NULL)""",
    """CREATE TABLE IF NOT EXISTS signup_limits (
        bucket TEXT PRIMARY KEY, expires INTEGER NOT NULL, hits INTEGER NOT NULL)""",
    """CREATE TABLE IF NOT EXISTS signup_used (
        digest TEXT PRIMARY KEY, expires INTEGER NOT NULL)""",
)
_HOST = r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}"


class _Start(Contract):
    email: str = Field(min_length=6, max_length=254, repr=False)

    @field_validator("email")
    @classmethod
    def email_address(cls, value):
        local, _, domain = value.partition("@")
        if not (
            re.fullmatch(r"[A-Za-z0-9_+%-]+(?:\.[A-Za-z0-9_+%-]+)*", local)
            and len(local) <= 64
            and domain.isascii()
            and re.fullmatch(_HOST, domain.lower())
        ):
            raise ValueError("Invalid email")
        return value.lower()


class _Verify(_Start):
    code: str = Field(pattern=r"^[0-9]{6,10}$", repr=False)


def _public_key(key):
    # Reject a secret/service role key accidentally supplied as the application key.
    if re.fullmatch(r"sb_publishable_[A-Za-z0-9_-]{16,256}", key):
        return True
    if len(key) > 4096 or not re.fullmatch(r"[\w-]+\.[\w-]+\.[\w-]+", key, re.ASCII):
        return False
    try:
        claims = json.loads(base64.urlsafe_b64decode(key.split(".")[1] + "==="))
        return isinstance(claims, dict) and claims.get("role") == "anon"
    except (ValueError, RecursionError):
        return False


@dataclass(frozen=True, repr=False)
class Signup:
    url: str
    anon_key: str
    secret: str
    cap_microusd: int = 0
    transport: httpx.BaseTransport | None = None

    @classmethod
    def from_env(cls) -> Signup | None:
        enabled = os.getenv("BRAINSNN_SIGNUP_ENABLED", "").lower()
        if enabled in ("", "0", "false"):
            return None
        if enabled not in ("true", "1"):
            raise ValueError("Invalid BRAINSNN_SIGNUP_ENABLED")
        cap = os.getenv("BRAINSNN_SIGNUP_CAP_MICROUSD", "0")
        if not re.fullmatch("[0-9]{1,16}", cap):
            raise ValueError("Invalid signup allowance")
        return cls(
            os.getenv("SUPABASE_URL", "").removesuffix("/").lower(),
            os.getenv("SUPABASE_ANON_KEY", ""),
            os.getenv("BRAINSNN_SIGNUP_SECRET", ""),
            int(cap),
        )

    def __post_init__(self):
        if (
            len(self.url) > 262
            or not re.fullmatch(r"https://" + _HOST, self.url)
            or not _public_key(self.anon_key)
            or not re.fullmatch(r"[!-~]{32,512}", self.secret)
            or self.secret == self.anon_key
            or type(self.cap_microusd) is not int
            or not 0 <= self.cap_microusd < 2**53
        ):
            raise ValueError("Invalid signup configuration")

    def digest(self, *parts):
        payload = "\0".join((self.url, *parts))
        return hmac.new(
            self.secret.encode(), payload.encode(), hashlib.sha256
        ).hexdigest()

    def post(self, path, body):
        # No provider credentials, codes or response bodies appear in public errors.
        try:
            with (
                httpx.Client(
                    transport=self.transport,
                    trust_env=False,
                    follow_redirects=False,
                    timeout=5,
                    headers={"apikey": self.anon_key, "Accept-Encoding": "identity"},
                ) as client,
                client.stream(
                    "POST", self.url + "/auth/v1/" + path, json=body
                ) as response,
            ):
                if response.status_code == 429:
                    raise LedgerError(429, "signup_rate_limited")
                if path == "verify" and response.status_code in (400, 403, 422):
                    raise LedgerError(401, "invalid_or_expired_code")
                if response.status_code != 200:
                    raise LedgerError(503, "signup_unavailable")
                data = bytearray()
                for chunk in response.iter_bytes():
                    if len(data) + len(chunk) > 65536:
                        raise ValueError()
                    data.extend(chunk)
                result = json.loads(data)
                if not isinstance(result, dict) or "error" in result:
                    raise ValueError()
                return result
        except (httpx.HTTPError, ValueError, RecursionError):
            raise LedgerError(503, "signup_unavailable") from None

    def subject(self, email, code):
        session = self.post("verify", {"email": email, "type": "email", "token": code})
        try:
            user = session["user"]
            if not (
                session["token_type"] == "bearer"
                and isinstance(session["access_token"], str)
                and session["access_token"]
                and not user.get("is_anonymous")
                and user["email"].isascii()
                and user["email"].lower() == email
                and datetime.fromisoformat(user["email_confirmed_at"]).tzinfo
                is not None
                and not any(
                    f.get("status") == "verified" for f in user.get("factors", [])
                )
            ):
                raise ValueError()
            uid = str(UUID(user["id"]))
        except (KeyError, TypeError, AttributeError, ValueError):
            raise LedgerError(401, "invalid_or_expired_code") from None
        # Mapping survives email and rate-limit-secret changes. The provider URL
        # namespaces UUIDs independently of operator-selected account names.
        return hashlib.sha256(f"{self.url}\0{uid}".encode()).hexdigest()


def _issue(db, subject, cap):
    account = db.execute(
        "SELECT tenant,credential FROM signup_accounts JOIN accounts USING(tenant) WHERE subject=?",
        (subject,),
    ).fetchone()
    key = "bsnn_" + secrets.token_urlsafe(32)
    digest = hashlib.sha256(key.encode()).hexdigest()
    if account:
        if account["credential"] is None:
            raise LedgerError(403, "signup_revoked")
        tenant = account["tenant"]
        db.execute("UPDATE accounts SET credential=? WHERE tenant=?", (digest, tenant))
        db.execute("DELETE FROM leases WHERE tenant=?", (tenant,))
    else:
        tenant = "su_" + secrets.token_hex(16)
        db.execute(
            "INSERT INTO accounts (tenant,credential,cap) VALUES (?,?,?)",
            (tenant, digest, cap),
        )
        db.execute("INSERT INTO signup_accounts VALUES (?,?)", (subject, tenant))
    return {"api_key": key, "tenant": tenant}


def register_signup(app, ledger, signup: Signup):
    with ledger._tx(True) as db:
        for statement in _TABLES:
            db.execute(statement)

    def limit(request, mailbox, action):
        # Use the direct peer, never a caller-supplied forwarding header.
        peer = request.client.host if request.client else "unknown"
        per_peer, total = (12, 80) if action == "start" else (48, 240)
        limits = [
            (signup.digest("ip", peer, action), per_peer, 3600),
            (signup.digest("all", action), total, 3600),
        ]
        if action == "start":
            limits.append((mailbox, 1, 60))
        now = int(time.time())
        with ledger._tx(True) as db:
            for table in ("signup_limits", "signup_challenges", "signup_used"):
                db.execute(f"DELETE FROM {table} WHERE expires<=?", (now,))
            for bucket, maximum, ttl in limits:
                if not db.execute(
                    """INSERT INTO signup_limits VALUES (?,?,1)
                       ON CONFLICT(bucket) DO UPDATE SET hits=hits+1 WHERE hits<?""",
                    (bucket, now + ttl, maximum),
                ).rowcount:
                    raise LedgerError(429, "signup_rate_limited")

    @app.post("/v1/signup/start")
    def start(body: _Start, request: Request):
        mailbox = signup.digest("mailbox", body.email)
        limit(request, mailbox, "start")
        nonce = secrets.token_hex(16)
        with ledger._tx(True) as db:
            db.execute(
                "INSERT OR REPLACE INTO signup_challenges VALUES (?,?,?,0,0)",
                (mailbox, nonce, int(time.time()) + 600),
            )
        signup.post("otp", {"email": body.email, "create_user": True})
        with ledger._tx(True) as db:
            db.execute(
                "UPDATE signup_challenges SET ready=1 WHERE mailbox=? AND nonce=?",
                (mailbox, nonce),
            )
        return {"ok": True}

    @app.post("/v1/signup/verify")
    def verify(body: _Verify, request: Request):
        mailbox = signup.digest("mailbox", body.email)
        used = signup.digest("code", body.email, body.code)
        limit(request, mailbox, "verify")
        with ledger._tx(True) as db:
            row = db.execute(
                """UPDATE signup_challenges SET ready=0, attempts=attempts+1
                   WHERE mailbox=? AND ready=1 AND attempts<5 AND expires>?
                   AND NOT EXISTS (SELECT 1 FROM signup_used WHERE digest=?)
                   RETURNING nonce""",
                (mailbox, int(time.time()), used),
            ).fetchone()
            if not row:
                raise LedgerError(401, "invalid_or_expired_code")
        nonce = row["nonce"]
        try:
            subject = signup.subject(body.email, body.code)
        except LedgerError:
            with ledger._tx(True) as db:
                db.execute(
                    "UPDATE signup_challenges SET ready=1 WHERE mailbox=? AND nonce=?",
                    (mailbox, nonce),
                )
            raise
        # Recheck the same challenge after network I/O. A resend or expiry
        # invalidates even an in-flight successful response.
        with ledger._tx(True) as db:
            now = int(time.time())
            if not db.execute(
                "DELETE FROM signup_challenges WHERE mailbox=? AND nonce=? AND expires>?",
                (mailbox, nonce, now),
            ).rowcount:
                raise LedgerError(401, "invalid_or_expired_code")
            db.execute("INSERT INTO signup_used VALUES (?,?)", (used, now + 600))
            return _issue(db, subject, signup.cap_microusd)
