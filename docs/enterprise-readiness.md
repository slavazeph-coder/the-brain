# Enterprise readiness

Status: 1 December 2026 (production backup configuration checked separately from CI). This is the internal record behind the public trust page (`/trust/`). Each row says what is
in place, where the code or test is, and what still needs the owner. Keep the trust page and this file in step: the
page may claim only what the "In place" rows say.

## What an enterprise buyer's security review asks, and the answer today

| Question | Answer | Evidence |
| --- | --- | --- |
| Who can reach our data? | Named API keys, one per person or system, each with one role (reader, editor, reviewer, admin) and optional narrower scopes. Stored as SHA-256 digests, shown once, expire within 366 days, revoked at once. | `src/server/worldProjectStore.js` (`ROLE_SCOPES`, `provisionKey`), `tests/world/world-project-service.test.mjs` |
| Is our data separated from other customers'? | Every row carries the workspace ID and every query is scoped to it; per-workspace storage, project and hourly request limits. | `src/server/worldProjectService.js`, `worldProjectMedia.js` |
| Can we see who did what? | Yes: one audit log of key issue/revoke, exports, deletions and every project record, with actor, role and time. API (`GET /audit`, paged) and the Workspace's Team, access and audit log (CSV download). | `src/server/worldProjectGovernance.js`, `public/platform/platform-organization.mjs`, `tests/world/world-project-service.test.mjs`, `platform-sandbox.test.mjs`, `platform-browser-smoke.mjs` |
| Can we get our data out? | Project export: one JSON with records, history, small sources and a manifest of large ones, with a SHA-256 content hash (integrity, not a signature). Each export is an audit entry. | `GET /projects/{id}/export` |
| Can we delete it? | An admin deletes a project by typing its title: rows in one transaction, then the stored objects; refused while an upload is open; the deletion and the object-removal outcome stay in the audit log. Worker-side processing files are deleted on written request. | `POST /projects/{id}/delete`, `tests/world/project-media-storage.test.mjs` |
| Is traffic protected? | HTTPS with HSTS (one year, no subdomains or preload); same-origin framing only, except the robot game page, which Hugging Face may frame (docs/huggingface.md); nosniff; strict-origin referrer policy; payment/USB/serial/HID/MIDI/screen capture switched off; processing downloads sandboxed. | `src/server/securityHeaders.js` (+ test), `projectProcessingBridge.js` |
| Where is our data? | United States: website, API and PostgreSQL in Railway's US West region (us-west2); large captures in the `sjc` bucket region. No region choice. | Railway `describe-environment`, 30 Nov |
| Is there a status page? | `/status/` checks the website, the project API and database, and large-file storage from the visitor's browser. It runs on the same system, so it is not independent monitoring; the processing worker needs a key to check. | `public/status/`, `tests/world/status-page.test.mjs` |
| How do we report a vulnerability? | `/.well-known/security.txt` (RFC 9116) and `/trust/#report`. | `securityTxt()` |
| Which third parties see data? | Railway (hosting, database, object storage), Stripe (payments), Google Gemini (only draft text submitted to Labs' Creative Engine, when configured). | `server.ts` |

## Not in place: owner decisions and actions, in order

1. **Database backups.** On 1 December the production Railway Postgres volume initially had no schedules or snapshots. Daily automatic backups were enabled and a manual backup named `BrainSNN API launch readiness` was initiated. At the first follow-up query the daily schedule was present, but no completed snapshot was listed. Verify a completed backup and execute an isolated restore drill (never restore over production as a test). Object-bucket backup/versioning and recovery are still unverified. Do not claim verified recoverability or accept enterprise production data until the recovery gates pass.
2. **Human sign-in and SSO.** The Workspace has no accounts: it runs in the browser, and the console takes a pasted API
   key. Enterprise buyers expect SSO (SAML or OpenID Connect) with roles mapped from their identity provider. The key
   model maps cleanly onto it (a signed-in person gets a short-lived key for their role), but choosing a provider
   (a broker such as WorkOS, or Auth0, or building OIDC directly) is a cost and vendor decision.
3. **Legal documents.** There is no privacy policy, terms of service or data processing agreement on the site. They need
   a lawyer; the facts in this file are the input.
4. **Encryption at rest.** Not claimed, because it is not verified. Confirm it for the Railway Postgres volume and the
   bucket, then add it to the trust page.
5. **Processing isolation.** The GPU worker is shared and does not run a process per customer (the pilot SOW says so).
   A dedicated worker per enterprise customer is the usual ask.
6. **SOC 2.** Usually the first document an enterprise procurement team requests. It needs written policies, an
   auditor and months of evidence; a compliance platform shortens the work.
7. **Uptime commitment and independent monitoring.** `/status/` and `/healthz` exist, but nothing outside Railway watches
   the site and nobody is paged. An external monitor (and a Railway deployment-failure webhook to Slack or email) needs a
   destination only the owner can give. No contractual SLA.
8. **HSTS for every subdomain, and preload.** Commits every subdomain of brainsnn.com to HTTPS for a year. Decide once
   no subdomain needs plain HTTP.
9. **Data region choice and a penetration test.** Usually later asks.

## Compatibility notes

- `audit:read` and `project:delete` were added to the admin role. Scopes are fixed on a key when it is issued, so admin
  keys issued earlier read the audit log (through `keys:manage`) but cannot delete. Issue a new admin key to delete.
  This is deliberate: no existing key gains a destructive permission silently.
- The sandbox (`public/platform/platform-sandbox.mjs`) implements the audit log and deletion; the contract test holds it
  to the real handlers.
- World Projects API OpenAPI is 1.3.0 (adds `/audit`, `/audit/pages/{cursor}`, `/projects/{id}/delete`).

## Under one roof

Everything an organisation's admin needs opens inside the Workspace, under Save & share:
- **Team, access and audit log**: the console's Team view (who has live access), Audit log and, on each project, Delete.
- **Security and trust**: the public trust page.

Both are also linked from the site footer, so a security reviewer who never opens the Workspace still finds them.
