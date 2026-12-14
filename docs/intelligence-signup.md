# Robot Lab email signup

The service can issue personal Robot Lab keys after Supabase verifies an email code. It starts with registration disabled. The temporary `trial` command and downloaded recordings never request email or contact Supabase.

## Operator setup

1. Choose a Supabase project for the pilot. Keep its URL and user directory stable. Use a dedicated project if changing templates would break an existing magic-link flow.
2. Follow [Supabase email OTP setup](https://supabase.com/docs/guides/auth/auth-email-passwordless). Enable email confirmation and new signups. Include `{{ .Token }}` in **both** the Confirm sign up and Magic link or OTP templates. Configure an expiry of ten minutes or less, a 6–10 digit code, the sender and provider rate limits. An operator should test delivery before inviting users.
3. Configure the following values on the service. Store the secret separately from its database. Use a different secret for each deployment. Do not place secrets in frontend files.

| Variable | Value |
| --- | --- |
| `BRAINSNN_SIGNUP_ENABLED` | `true` to register both endpoints |
| `SUPABASE_URL` | The HTTPS project origin with no path or port |
| `SUPABASE_ANON_KEY` | Project [publishable key or legacy anon JWT](https://supabase.com/docs/guides/getting-started/api-keys) |
| `BRAINSNN_SIGNUP_SECRET` | An independent high-entropy secret of at least 32 printable characters. Generate one with `python -c 'import secrets; print(secrets.token_urlsafe(32))'` |
| `BRAINSNN_SIGNUP_CAP_MICROUSD` | Optional nonnegative integer. Defaults to zero. Assigned once to each new account. |
| `BRAINSNN_LAB_ORIGIN` | For a hosted service, set the canonical HTTPS origin of the lab. A trusted local reverse proxy must replace forwarded headers with the actual scheme and client address. |

Use a nonzero per-plan rate when an allowance must limit usage. A zero-cost proposal consumes no allowance, even with the initial cap set to zero. Enforce operator-approved traffic, storage and compute limits before offering public access. The service never sets a payment method during signup.

## What users receive

1. Send `POST /v1/signup/start` with a JSON object containing only `email`. The reply `{"ok":true}` means the provider accepted the request. Check the inbox for delivery.
2. Send `POST /v1/signup/verify` with `email` and a string `code` preserving leading zeroes. The response contains `tenant` and `api_key`. Store the key securely immediately. A lost response requires another code.
3. Supply that key as a Bearer credential for the [Robot Lab API](robot-intelligence.md). It grants access to every site within the personal account. It cannot access separately provisioned accounts or World Projects.

**Signing in again replaces the account key.** Existing clients must reconnect. Pending reservations are cancelled. Existing usage, allowances, site history and billing holds remain intact. The verified Supabase project origin and user UUID identify the account. Changing the email for the same user preserves the binding. Deleting and recreating a Supabase user produces a new identity. Review provider-side abuse and repeat-signup controls before granting free allowances.

The email code is the only authentication factor supported here. Verified additional factors reported by Supabase stop key issuance. Keep accounts requiring stronger authentication on a separately managed path. The CLI command `python -m robotics.intelligence revoke TENANT` disables both the existing key and self-service renewal until an operator calls `rotate`. Disabling Supabase signup or deleting the user there does not revoke a previously issued Robot Lab key.

## Traffic and privacy

The service checks one outstanding code request per email with a 60-second resend delay, a ten-minute window and five verification attempts. It permits up to 12 starts and 48 verification requests per client address in each one-hour window, and up to 80 starts and 240 verification requests across the database. Repeated email codes are blocked locally for ten minutes after use. Supabase must also enforce single use. The client address comes from the server's request context. Set appropriate rate limits at the ingress too.

The provider receives the email and code. The service retains a digest of the provider identity, a randomly generated account ID and a digest of its API key. Challenge, cooldown and replay data are keyed digests with expired rows removed on later signup traffic. Rotating the signup secret invalidates pending codes and resets local rate counters. Keep request and response bodies out of access logs, analytics and support captures.

Run `python -m pytest -q tests/intelligence/test_signup.py` in the service environment. The tests use a local HTTP transport double and real SQLite transactions. They cover replay, concurrent verification, revoked accounts, key rotation, quotas, provider errors and account isolation. They do not send mail or confirm a live provider setup.
