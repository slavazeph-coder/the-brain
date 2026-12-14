# Robot Lab prepaid usage

Checkout is off by default. A trial runs entirely locally. A configured [Robot Lab](robot-intelligence.md) can sell a fixed US dollar amount of plan allowance through [Stripe Checkout](https://docs.stripe.com/api/checkout/sessions/create). Each paid session increases one tenant's lifetime cap. The current plan rate applies when each proposal is made. The lab never receives card details or initiates automatic replenishment.

## Configure an isolated test

Use a dedicated test account and a fresh private database. Supply the following settings through the operator's environment. Do not put keys in a browser, source tree or report.

| Variable | Value |
|---|---|
| `BRAINSNN_STRIPE_MODE` | `test` for a sandbox. The default is `off`. |
| `BRAINSNN_STRIPE_ACCOUNT` | Direct Stripe account ID beginning with `acct_`. Connected accounts are outside this integration. |
| `BRAINSNN_STRIPE_KEY` | Account secret key for that mode. The service checks the account before creating a session. |
| `BRAINSNN_STRIPE_WEBHOOK_SECRET` | Signing secret for this specific webhook destination, beginning with `whsec_`. |
| `BRAINSNN_STRIPE_AMOUNT_CENTS` | Integer amount in USD cents. For example, `500` buys US$5 of usage. |
| `BRAINSNN_LAB_ORIGIN` | Canonical HTTPS origin, without a path or trailing slash. Local test forwarding can use `http://127.0.0.1:8765` for the default port. |

Start the service with a positive per-plan price. For example, `python -m robotics.intelligence --db /private/path/test.sqlite serve --price-microusd 1000` estimates US$0.001 per saved proposal. The first billing-enabled startup pins a database to one account and mode. Use a separate database, credentials and signing destination for every environment. Never move sandbox balances into production.

Configure [signed Stripe snapshot events](https://docs.stripe.com/webhooks) at `/v1/billing/webhook` for the following event types.

- `checkout.session.completed` and `checkout.session.async_payment_succeeded`
- `charge.refunded` and `refund.created`
- `charge.dispute.created` and `charge.dispute.funds_withdrawn`

Forward the original JSON bytes, Content-Length and Stripe-Signature header. Keep the server clock synchronized. The service verifies a v1 HMAC within five minutes of the signed timestamp. The endpoint accepts no browser-supplied credit decision. Delivery errors need investigation and redelivery. Until a valid event arrives, the balance remains unchanged.

## Verify a purchase

1. Connect to the private lab with a test tenant key. Check `GET /v1/models` for currency, amount and mode under `billing`. Check the starting balance in `GET /v1/usage`.
2. Request checkout in the lab. The client sends `POST /v1/billing/checkout` with the tenant bearer key, an Idempotency-Key and the empty JSON object `{}`. The server chooses the price and return address. Open the returned hosted checkout link only for the intended purchase.
3. Complete a sandbox transaction and refresh usage. A US$5 payment increases the cap by 5,000,000 micro-USD. A return to the lab alone cannot grant credit. Cancelled and unpaid sessions do not change the cap.
4. Redeliver the event, then test a refund or dispute in the sandbox. Verify that repeated payments for the same session leave the balance unchanged and a reversal blocks new plans.

Retry a lost checkout response with the same key. The local order keeps its random reference for [Stripe idempotency](https://docs.stripe.com/api/idempotent_requests). Reuse of an expired key, a completed order or a changed offer is rejected. Up to five new orders per tenant per minute are accepted. A signed payment must match the saved session, reference, mode, amount and currency. Recording the payment intent and increasing the cap happen in one SQLite transaction. No checkout URLs, webhook bodies or card details are saved in the billing tables.

## Reconcile reversals

A refund, partial refund or dispute recorded before payment settlement prevents credit for the affected intent. After settlement, the event puts the account on hold and cancels pending reservations. New paid plans and checkouts return `billing_review_required`. Already settled usage and historical records are preserved. The displayed cap can still include a reversed purchase while held.

The operator must review all linked `billing_orders` and `billing_reversals` against the provider and current usage, including partial refunds and any other outstanding disputes. Keep spending blocked while any amount remains unresolved. Reconcile the cap using the [operator controls](intelligence-ledger.md) and record the decision. An authorized database operator can then clear the tenant's `billing_holds` entry after verifying in the same transaction that the reviewed payments and reversals have not changed. Retain the order and event history. Repeated deliveries of the same event cannot reopen a cleared hold. A new event can trigger another review. There is no automated refund issuance or dispute adjudication.

## Validation boundary

Run `python -m pytest -q tests/intelligence/test_billing.py` with the lab and SDK installed. Tests exercise real loopback HTTP, isolated SQLite ledgers and signed events using a simulated provider. They do not contact Stripe. Confirm provider compatibility, webhook deliveries, reconciliation, pricing and deployment controls separately before enabling payments. Live operation requires `BRAINSNN_STRIPE_MODE=live`, `BRAINSNN_STRIPE_ENABLE_LIVE=YES`, HTTPS and matching live credentials. No live mode is enabled by the repository.
