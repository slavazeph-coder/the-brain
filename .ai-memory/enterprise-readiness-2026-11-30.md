# Enterprise readiness, 30 Nov 2026

Owner asked: "Finish the deep boil on making this an enterprise level product and unifying everything under one roof."

Shipped (PR after #349):
- Security headers on every response (`src/server/securityHeaders.js`): HSTS on HTTPS only (no subdomains/preload),
  X-Frame-Options SAMEORIGIN + CSP `frame-ancestors 'self'; base-uri 'self'; object-src 'none'` (no script CSP: inline
  bootstraps, blob workers, wasm), nosniff, referrer policy, Permissions-Policy denying only unused features (camera,
  mic, location, motion stay default: Walk and capture use them). `/.well-known/security.txt`.
- World Projects API: `GET /audit` + `/audit/pages/{cursor}` (no query params allowed in this API), `POST
  /projects/{id}/delete` with `{confirm_title}`; `project.exported` audit entries. Module
  `src/server/worldProjectGovernance.js`. Admin role gains `audit:read`, `project:delete`; old admin keys keep their
  issued scopes (audit via keys:manage, no delete). Objects removed after commit; outcome is its own audit entry.
- Sandbox parity + contract steps; SDK `audit()`, `deleteProject()`; OpenAPI 1.3.0.
- Console (`public/platform/platform-organization.mjs`): Team, Audit log (CSV), delete card (typed title).
- `/trust/` static page (api-guide.css register); Workspace tools `team-and-audit`, `security-and-trust` (Save & share);
  footer link. Docs: `docs/enterprise-readiness.md` (owner list, ranked).

Follow-up in the same PR: `/status/` (browser-side checks of /healthz and /api/world/v1/status; says it is not
independent monitoring), data location on the trust page (Railway us-west2; bucket sjc; checked with describe-environment),
bluetooth dropped from Permissions-Policy (Chrome warns on unknown features). Backups cannot be set from the MCP tools.

Owner-only, ranked: Postgres + bucket backups (no schedule seen since Nov 24), human sign-in/SSO (Workspace has no
accounts), privacy policy/terms/DPA, encryption-at-rest confirmation, dedicated worker, SOC 2, status page/SLA.

## One product pass (same day, after #351)
Owner: "Bring it all together better as one product and all look the same ... easier to understand and use the
playground." Audit: `docs/one-product-audit.md` (18 surfaces measured). Shipped: one dark register everywhere (home,
platform default dark with light toggle, API guide/trust/status), static header = React header spacing, brand cyan pill
for Agent Lab and Walk (Walk orange exception retired: cyan contrasts better), "Workspace" not "playground" in visible
UI, "How it works", three steps under the Workspace title. World SW v67 (#350 took v65, #352 v66), Walk SW v7. Next: one global app bar, Workspace
front density, owner decisions (Labs, homepage headline).
