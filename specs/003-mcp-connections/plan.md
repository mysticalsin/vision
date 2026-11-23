# Implementation Plan: MCP Connections and Privacy Settings

**Branch**: `cursor/vision-mcp-connections` | **Date**: 2026-11-18 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/003-mcp-connections/spec.md`

## Summary

Administrators get two settings areas. Integrations → MCP Connections is a new module: list, add, seal a service token, allowlist, read-only permission, selected data sources, enable, disable, and a tool-list test with attribution. Privacy and security surfaces cookies, the consent rule, domain lock, staff domains, email normalisation, retention, consent receipts, and the audit log.

The consent rule is Tony's: a Deny or a withdrawal stops future tracking and erases that viewer's past watch history. The page depends on PR #7 and does not reimplement it. Buyer questions are kept 90 days and then purged on a schedule. Calculator entries and champion-brief text follow the same 90 days and are then deleted fully, once those records exist. That purge is a separate change. This plan does not add the job. No workflow calls a connection. No cookie banner is added.

## Technical Context

**Language/Version**: TypeScript on Node 22, Workers runtime, the existing monorepo

**Primary Dependencies**: Hono, Drizzle, React, Vite, Zod, Vitest, the existing AES-GCM helper pattern. No new npm dependency.

**Storage**: D1 tables in `packages/db`, next migration `0006`. One new Worker secret for the sealing key. Tokens are ciphertext. Allowlist and connection metadata are ordinary rows.

**Testing**: Vitest, red first. The transport port is a fake in every automated test. No live MCP call. Playwright only if the UI ships in a later run; this run ships no UI.

**Target Platform**: Cloudflare Workers for the API, the existing React admin SPA

**Project Type**: Web application, monorepo

**Performance Goals**: List and save are ordinary admin reads and writes. A test call is capped at 10 seconds and reports the elapsed milliseconds. The page does not poll.

**Constraints**: No new paid service, no deploy, no remote migration, no secret in git, no real customer data, EU D1 for the ciphertext. Outbound https only, allowlisted.

**Scale/Scope**: Tens of connections, not thousands. One allowlist for the workspace. Consent list is paged like the audit log.

## Constitution Check

_GATE: Must pass before Phase 0 research. Re-checked after Phase 1 design._

| Principle                                  | Result                                                                                                            |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| I. Fit the architecture, or stop           | Pass. New domain folder, new tables, new admin route, new pages. Inventory records the fit. No prior refactor.    |
| II. One rule, one module                   | Pass. Consent, retention, domains, and audit keep their writers. Settings reads or re-homes the existing editors. |
| III. Spec before code                      | Pass. This run stops at analyze.                                                                                  |
| IV. Test first                             | Pass. `tasks.md` puts a failing test before each behaviour.                                                       |
| V. Secrets stay in a vault boundary        | Pass. Write-only credential, AES-GCM, Worker secret, semgrep rule already covers logs.                            |
| VI. Explain the number                     | Pass. Status, milliseconds, absolute times, explicit "not returned".                                              |
| VII. Quiet interface                       | Pass. No taglines in the spec.                                                                                    |
| VIII. Client-facing output is an allowlist | Pass. The flag cannot be turned on, and nothing reads connections from a public route.                            |
| IX. No new infrastructure                  | Pass. Key Vault and Secrets Store are rejected for this build in `research.md`.                                   |

Post-design: the same nine pass. Complexity Tracking is empty.

## Project Structure

### Documentation (this feature)

```text
specs/003-mcp-connections/
├── constitution.md
├── spec.md
├── clarify.md
├── decisions.md
├── inventory.md
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── connections.md
│   └── privacy-settings.md
├── tasks.md
├── analyze.md
└── checklists/
    └── requirements.md
```

### Source Code (repository root)

```text
packages/core/src/connections/
├── status.ts              # state machine
├── allowlist.ts           # host rules
├── permissions.ts         # read-only gate
├── attribution.ts         # citation shape
└── *.test.ts

packages/db/src/repos/connections.ts
packages/db/migrations/0006_mcp_connections.sql

packages/cf/src/connections/
├── seal.ts                # AES-GCM adapter
└── transport.ts           # fetch adapter, not used by tests

apps/api/src/routes/admin-connections.ts
apps/api/test/admin-connections.test.ts

apps/web/src/routes/admin/integrations-mcp.tsx
apps/web/src/routes/admin/privacy-security.tsx
```

Existing files that move or gain a redirect, and nothing else: `apps/web/src/routes/admin/settings.tsx` (drop the domains and retention tabs, redirect those query values), `apps/web/src/router.tsx`, `apps/web/src/components/shell/nav.ts`, `apps/api/src/app.ts` (mount the router), `apps/api/src/config.ts` and `apps/api/src/env.ts` (the new secret), `packages/core/src/audit.ts` (new action names), `apps/web/src/components/viewer/PrivacyNotice.tsx` (read the saved months).

**Structure Decision**: Follow the monorepo boundaries above. Do not put SQL in the route file or `fetch` in `packages/core`.

## Phase 0 and Phase 1

Phase 0 is `research.md`. Phase 1 is `data-model.md`, `contracts/`, and `quickstart.md`. No `NEEDS CLARIFICATION` remains in the technical context. Open product choices are defaults in `decisions.md`.

## Connection status machine

Pure function in `packages/core`, on `state-machine.ts`. The stored status is the state. Illegal moves return a rejection and do not change the row.

States, shown with these exact labels:

| State                 | Label               |
| --------------------- | ------------------- |
| `not_connected`       | Not connected       |
| `connected`           | Connected           |
| `connection_error`    | Connection error    |
| `expired_credentials` | Expired credentials |
| `disabled`            | Disabled            |

Events:

| Event                  | From                                                                    | To                    | Notes                                                                 |
| ---------------------- | ----------------------------------------------------------------------- | --------------------- | --------------------------------------------------------------------- |
| `create` with active   | —                                                                       | `not_connected`       | Active does not mean connected                                        |
| `create` with inactive | —                                                                       | `disabled`            |                                                                       |
| `disable`              | any except `disabled`                                                   | `disabled`            |                                                                       |
| `enable`               | `disabled`                                                              | `not_connected`       | A new test is required                                                |
| `replace_credential`   | any except `disabled`                                                   | `not_connected`       | Disabled stays disabled; the secret still changes                     |
| `test_succeeded`       | `not_connected`, `connection_error`, `expired_credentials`, `connected` | `connected`           | Sets last success, last request, and the tool names                   |
| `test_unauthenticated` | those same four                                                         | `expired_credentials` | HTTP 401. Sets last request only. Tools stay                          |
| `test_failed`          | those same four                                                         | `connection_error`    | Timeout, HTTP error including 403, bad response, redirect. Tools stay |
| `test_*`               | `disabled`                                                              | rejected              | Enable first                                                          |
| `server_url_changed`   | any except `disabled`                                                   | `not_connected`       | Disabled stays disabled. Tools are cleared                            |
| `origin_disallowed`    | any except `disabled`                                                   | `connection_error`    | Disabled stays disabled. Tools are cleared                            |

`connected` without a last-success time is not a state the reducer can produce. Callers persist the effect and the times in one write.

There is no clock that moves a row to `expired_credentials` by itself in the MVP. Expiry is the result of a failed authentication on test. A scheduled expiry check is V2.

## Privacy behaviour this plan will not reimplement

| Rule                                         | Owner to call or render                                                                        |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Allow gate                                   | `analyticsAllowed` in `packages/core/src/rooms.ts`                                             |
| Receipt insert                               | `recordConsent` in `packages/db/src/repos/rooms.ts`                                            |
| Allow gate and erasure of past watch history | The consent module in PR #7. This page reads the outcome and does not delete the rows.         |
| Hide figures after a refusal                 | `summarizeViewers` in `packages/core/src/analytics.ts`, until PR #7 replaces that presentation |
| Domain lock                                  | `domainLockAllows` in `packages/core/src/rooms.ts`, edited on the screening                    |
| Staff domains                                | existing domains routes and `DomainsTab`                                                       |
| Email form                                   | `EmailSchema`                                                                                  |
| Retention period                             | `PUT /api/admin/settings` and `RetentionTab`                                                   |
| Consent list                                 | read `viewer_consents`                                                                         |
| Audit                                        | existing `/admin/audit`                                                                        |
| Erase                                        | existing privacy erase                                                                         |

The notice text in `PrivacyNotice.tsx` currently hardcodes 24 months. The implementation passes the resolved `retentionMonths` into that view. It does not add a second setting.

## Test strategy (red first)

For each story in `tasks.md`, the test file is written and run so it fails, then the production code is written. Order inside a story: core unit tests, repository tests, API tests, then UI tests.

API tests use the existing in-memory D1 test app. The transport is a fake that can return tools, 401, a timeout, or a redirect. The sealer is the real AES-GCM function with a test key. Assertions:

- Response JSON and audit metadata do not contain the fixture token.
- A member receives 403 on `/api/admin/connections` (the admin middleware) and the web loader 404s.
- A viewer route has no connection handler.
- `clientFacingAllowed: true` is 400 and the row stays false.
- Permission other than `read_only` is 400.
- A host that fails `allowlist.ts` never reaches the fake transport (the test counts calls).
- This feature does not edit the consent tests. It does not add an assertion that watch history remains after No, thanks. Erasure is proved in PR #7.
- The cookies part text states both halves of the rule once PR #7 has landed.
- Retention notice test: setting 12 months renders "12 months" for viewing activity. Buyer questions are described as 90 days, then a scheduled purge. This suite does not implement that purge.

No test uses a network fixture that dials a real MCP host. The Cloudflare transport adapter has a unit test with a mocked `fetch` only.

## UI

Two admin pages, same shell as Settings.

**Integrations → MCP Connections** (`/admin/integrations/mcp`): empty, error, and the card list. Add is a page or a dialog with one column of fields: name, URL, token, data sources, responsible person, active, allowed uses. No helper paragraph under the title. Test is a button on the card; the result replaces a region under the card, including milliseconds and attribution.

**Privacy and security** (`/admin/privacy-security`): six parts, a tab or a short side list. Cookies, video access, and email checks are text. Staff domains and retention are the current components. Consent records is a table. Audit is a link to `/admin/audit`.

Copy states the fact. Example: "No, thanks stops future tracking and erases that viewer's past watch history."

## Complexity Tracking

No constitution violation.
