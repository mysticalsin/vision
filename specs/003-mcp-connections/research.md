# Research: MCP Connections and Privacy Settings

**Date**: 2026-11-18
**Spec**: [spec.md](spec.md)

No technical item is left as NEEDS CLARIFICATION. Tony settled every open product choice on 2026-11-18 by taking the recommendation. The record is [decisions.md](decisions.md).

## D1. Credential storage

**Decision**: Seal each token in D1 with AES-GCM. The key is SHA-256 of a new Worker secret `MCP_CREDENTIAL_KEY` (minimum 32 characters, same `loadConfig` rule as the other secrets). Stored form matches share links: `base64url(iv).base64url(ciphertext)` with a 12-byte IV (`packages/core/src/shares.ts:93-99`). The row stores ciphertext, `credential_set_at`, and `credential_set_by`. It does not store a hint, a last-four, or a hash that would allow an offline check of a guessed token.

**Rationale**: The repository already has this pattern, D1 is already in the EU, and an administrator can paste a token in the UI without a new account or a deploy. A credential port (`put`, `delete`, `open` for the transport only) keeps Azure Key Vault as a later adapter (`docs/deploy-azure.md:22`) without a schema change. `open` is only callable from the test handler on the server. It is not a route.

**Alternatives rejected**:

- Worker secrets as the token store. They are deploy-time (`apps/api/wrangler.jsonc:10-12`) and would put every customer token in the Worker environment.
- Cloudflare Secrets Store. Creating a secret is an account API call, and the Worker reads it through a binding fixed at deploy. Confirmed against Cloudflare's Secrets Store docs on 2026-11-18 (Workers integration and the create-secret API). It does not fit a token entered on a settings form.
- Azure Key Vault now. New infrastructure and spend. The constitution forbids that inside this spec. The port is the seam.

**Rotation**: Replacing a credential writes new ciphertext and moves status to `not_connected` (or leaves `disabled`). There is no history of old ciphertext.

## D2. Authentication method

**Decision**: `token` only. The outbound call sets `Authorization: Bearer <token>` and nothing else. OAuth is a named method the API rejects with a validation error.

**Rationale**: Outline's MCP documentation (retrieved 2026-11-18) describes OAuth as the default and an API key as `Authorization: Bearer <key>`. A bearer token is enough for the first real server and does not need a redirect URI. Outlook needs OAuth and is out of the MVP because no Outlook MCP is configured here (`docs/entra-id.md` is sign-in only, and it is not implemented).

## D3. Transport and allowlist

**Decision**: The adapter uses the Workers `fetch`. It accepts `https` URLs whose origin is on the allowlist. It sends `Accept: application/json, text/event-stream` and a JSON-RPC `initialize` followed by `tools/list`, which is the minimum needed to know the server answered and which tools it advertises. The body returned to the client is the tool names and the elapsed milliseconds, not the raw payload.

**Rejected**: stdio transports, arbitrary public hosts, following a redirect to a different origin, IP literals, and hosts that resolve only after the request (the check is on the URL the administrator saved). Private, loopback, and link-local addresses are rejected by the text of the host, before `fetch`. The same textual check rejects well-known rebinding and metadata names: `nip.io`, `sslip.io`, `localtest.me`, `lvh.me`, `*.localhost`, `metadata.goog`, and `metadata.google.internal`. The checks do not resolve DNS. A name that is not on that list can still point at a private address. Workers egress is the platform backstop. The allowlist of exact public origins is the product control, and the MVP does not call any host until an administrator adds it.

**Tests**: never bind the real adapter. A fake implements the same port.

## D4. Example servers

**Decision**: No seeds. Evidence is the table in [inventory.md](inventory.md) section 3. Public Outline MCP existing does not mean Amaris runs one, and this run did not look up a private host.

## D5. Administrator

**Decision**: `requireAdmin` plus `assertCan(role, 'settings.write')`, the same pair settings already uses (`apps/api/src/routes/admin-settings.ts:38`). New audit actions are added to `AUDIT_ACTIONS`. No new role.

## D6. Client-facing guarantee

**Decision**: Column `client_facing_allowed` integer not null default 0. The write schema is `z.literal(false)`. Routes live under `/api/admin/connections`, so the existing admin middleware applies (`apps/api/src/app.ts:62`). Public and viewer routers are not given a connection import. A regression test requests `GET /api/public/s/:token/connections` and expects 404.

Profiles, and any filter of internal notes versus approved case studies, wait until a surface emits client-facing text. Specifying a prompt rule now would not be a guarantee.

## D7. Consent and cookies

**Decision**: The rule is Tony's ruling of 12 November 2026. A Deny or a withdrawal stops future tracking and erases that viewer's past watch history. PR #7 (`cursor/vision-consent-withdrawal`) owns the module. This settings page depends on that pull request, surfaces it, and does not reimplement the delete. Do not add a cookie banner. Do not describe main's current keep-history gap as the rule. On `df6f62c4` that gap is `apps/api/test/rooms.test.ts:994-1008`.

## D8. Retention copy

**Decision**: View events and the audit log stay on `retentionMonths`, resolved by `resolveRetentionMonths`. The notice stops hardcoding `RETENTION = '24 months'` for viewing activity (`PrivacyNotice.tsx:4-5`) and receives that number.

Buyer questions are kept 90 days and then removed by a scheduled purge. Calculator entries and champion-brief text are kept 90 days and then deleted fully, once those records exist. The privacy notes state this. Main does not purge `share_questions` (`docs/gdpr/retention.md` has no such job; `PrivacyNotice.tsx:106-107` still says questions stay until an erase). That purge is a separate change. This feature does not add it and does not keep the old sentence as the rule.

Read notifications stay at 90 days (`docs/gdpr/retention.md:24`). That period is a different rule and is labelled as such.

## D9. Settings information architecture

**Decision**: Add two destinations. Do not rebuild Workspace, Knowledge, or AI as empty sections.

- `/admin/integrations/mcp` new.
- `/admin/privacy-security` new, and it hosts the existing domains and retention editors.
- `/admin/settings?tab=domains` and `?tab=retention` redirect to the new parts.
- `/admin/audit` and `/admin/privacy` stay. The new area links to them.
- Taxonomy, customers, screening rooms, and the AI banner stay on `/admin/settings`.

This avoids a second writer and avoids a navigation rewrite of screens this feature does not change.
