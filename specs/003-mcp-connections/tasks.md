---
description: 'Task list for MCP connections and privacy settings'
---

# Tasks: MCP Connections and Privacy Settings

**Input**: Design documents from `/specs/003-mcp-connections/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/

**Tests**: Required. Write each test task, run it, and see it fail before the implementation task in the same story.

**This run**: the boxes below are the implementation record. The red commits are named in the pull request.

## Format: `[ID] [P?] [Story] Description`

## Phase 1: Setup

**Purpose**: Folders only. No behaviour.

- [x] T001 Create `packages/core/src/connections/`, `packages/cf/src/connections/`, and `apps/api/src/routes/admin-connections.ts` as empty modules that typecheck
- [x] T002 [P] Export the core module from `packages/core/src/index.ts` only after T003 exists; until then leave the folder unexported

---

## Phase 2: Foundational (blocks every story)

**Purpose**: Schema, sealer, allowlist rules, status machine. No routes yet.

### Tests first

- [x] T003 [P] Failing unit tests for the status machine in `packages/core/src/connections/status.test.ts` (every row of the plan's event table, including rejected tests while disabled)
- [x] T004 [P] Failing unit tests for the allowlist in `packages/core/src/connections/allowlist.test.ts` (https only, no userinfo, no IP, no private host, origin match)
- [x] T005 [P] Failing unit tests for read-only and client-facing rejection in `packages/core/src/connections/permissions.test.ts`
- [x] T006 [P] Failing unit tests for attribution with null title, date, and URL in `packages/core/src/connections/attribution.test.ts`
- [x] T007 [P] Failing round-trip test for seal and open in `packages/cf/src/connections/seal.test.ts`, asserting the ciphertext does not contain the token string

### Implementation

- [x] T008 Implement `packages/core/src/connections/status.ts` using `packages/core/src/state-machine.ts` until T003 passes
- [x] T009 [P] Implement `allowlist.ts`, `permissions.ts`, and `attribution.ts` until T004, T005, and T006 pass
- [x] T010 Implement `packages/cf/src/connections/seal.ts` until T007 passes
- [x] T011 Add `MCP_CREDENTIAL_KEY` to `apps/api/src/config.ts` and `apps/api/src/env.ts` with the existing 32-character secret rule, and to the local test env only (not a real value in git)
- [x] T012 Migration `packages/db/migrations/0006_mcp_connections.sql` and Drizzle tables in `packages/db/src/schema.ts` for `mcp_connections`, `mcp_allowlist`, `mcp_test_results`
- [x] T013 Repository `packages/db/src/repos/connections.ts` with tests in `packages/db/test/` that insert a row and read it back without the ciphertext in the public mapper
- [x] T014 Add the `connection.*` actions to `packages/core/src/audit.ts` and a group in `apps/web/src/lib/admin.ts`

**Checkpoint**: Machine, sealer, and tables exist. No HTTP yet.

---

## Phase 3: User Story 1 - List (Priority: P1)

**Goal**: An administrator sees cards or an honest empty or error state. A member does not.

**Independent Test**: API list and the page, with zero rows and with one row of each status.

### Tests first

- [x] T015 [P] [US1] Failing API test `apps/api/test/admin-connections.test.ts` for `GET /api/admin/connections`: empty list, one synthetic row, member receives 403, response has no token field
- [x] T016 [P] [US1] Failing UI test for empty, error, and "Never" times in `apps/web/test/mcp-connections.test.tsx`

### Implementation

- [x] T017 [US1] `GET` handler in `apps/api/src/routes/admin-connections.ts` and mount it in `apps/api/src/app.ts`
- [x] T018 [US1] Page `apps/web/src/routes/admin/integrations-mcp.tsx`, route in `apps/web/src/router.tsx`, nav item in `apps/web/src/components/shell/nav.ts`

**Checkpoint**: Empty list is shippable on its own.

---

## Phase 4: User Story 2 - Add (Priority: P1)

**Goal**: Allowlist plus a read-only connection. Token write-only.

### Tests first

- [x] T019 [P] [US2] Failing API tests: empty allowlist rejects create; allowlisted https origin creates; non-read-only permission rejected; token absent from response and from `audit_log`
- [x] T020 [P] [US2] Failing UI test: the add form does not show the token after save

### Implementation

- [x] T021 [US2] Allowlist routes and create route per `contracts/connections.md`
- [x] T022 [US2] Add form on the integrations page

**Checkpoint**: A connection can be stored and is Not connected.

---

## Phase 5: User Story 3 - Enable, disable, test (Priority: P1)

**Goal**: Status machine is reachable over HTTP. Test uses the fake transport.

### Tests first

- [x] T023 [P] [US3] Failing API tests with a fake transport: success, 401, timeout, redirect off-origin, disable, enable, test while disabled. Assert the fake is not called for a rejected host
- [x] T024 [P] [US3] Failing unit test that the fetch adapter is not imported by `packages/core`

### Implementation

- [x] T025 [US3] Fake and the `fetch` adapter in `packages/cf/src/connections/transport.ts`. Bind the fake in tests and in `ENVIRONMENT` of `development` and `e2e`. The production adapter exists but is only invoked when an administrator presses Test
- [x] T026 [US3] Enable, disable, credential replace, and test routes
- [x] T027 [US3] Result region on the card, including milliseconds and "not returned"

**Checkpoint**: MVP connection behaviour is complete.

---

## Phase 6: User Story 4 - Data sources and client-facing lock (Priority: P1)

### Tests first

- [x] T028 [P] [US4] Failing API test: `clientFacingAllowed: true` and allowed use `client_facing` are 400 and do not change the row. Selected data sources round-trip

### Implementation

- [x] T029 [US4] Validation in the create and patch handlers, and the source list on the card

---

## Phase 7: User Story 5 - Privacy area shell (Priority: P1)

### Tests first

- [x] T030 [P] [US5] Failing UI test: seven parts render, member loader 404s, `?tab=retention` and `?tab=domains` land on the new parts

### Implementation

- [x] T031 [US5] `apps/web/src/routes/admin/privacy-security.tsx` and redirects from `apps/web/src/routes/admin/settings.tsx`

---

## Phase 8: User Story 6 - Cookies state the consent rule (Priority: P1)

### Tests first

- [x] T032 [P] [US6] Failing UI test: the cookies part says there is no banner, that a Deny or a withdrawal stops future tracking, and that it erases that viewer's past watch history. The test fails if the page says past watch history is kept. Assert no new banner component is mounted
- [x] T033 [P] [US6] Note the dependency on PR #7 in the test name. Do not add an assertion that an event remains after No, thanks. Do not edit the consent module in this feature

### Implementation

- [x] T034 [US6] Read-only cookies part fed by `GET /api/admin/privacy-security`, with `refusalErasesStoredEvents: true` rendered as the rule, after PR #7 has landed. The handler does not delete watch rows

---

## Phase 9: User Story 7 - Video access, staff domains, email (Priority: P1)

### Tests first

- [x] T035 [P] [US7] Failing API test that domain create still audits `allowed_domain.create` when invoked from the new page's client call
- [x] T036 [P] [US7] Failing UI test: video access and email parts have no save button

### Implementation

- [x] T037 [US7] Move `DomainsTab` into the staff-access part. Leave its mutations on the current domain routes
- [x] T038 [US7] Read-only video-access and email parts from the privacy payload

---

## Phase 10: User Story 8 - Retention, consents, audit link (Priority: P1)

### Tests first

- [x] T039 [P] [US8] Failing test: privacy notice receives 12 months when the setting is 12, in `apps/web` notice test and the payload's `retention.months`
- [x] T040 [P] [US8] Failing API test for `GET /api/admin/privacy-security/consents`: a refusal receipt is listed, the list has no delete route, an erased viewer has no row
- [x] T041 [P] [US8] Failing UI test: buyer questions are described as 90 days then a scheduled purge, and calculator entries and champion-brief text as 90 days then full deletion once they exist. The test does not require the purge job to exist in this branch

### Implementation

- [x] T042 [US8] Pass resolved months into `apps/web/src/components/viewer/PrivacyNotice.tsx` instead of the hardcoded constant
- [x] T043 [US8] Consent list handler reading `viewer_consents` only
- [x] T044 [US8] Move `RetentionTab` into the retention part and link audit to `/admin/audit`

---

## Phase 11: Polish

- [x] T045 [P] Add the connection machine to `docs/state-machines.md` as a new row, after the behaviour exists
- [x] T046 Confirm `npm run typecheck`, `npm run lint`, `npm run format:check`, and `npm test`
- [x] T047 Walk `quickstart.md` against the e2e fake. Do not add a live origin
- [ ] T048 Deferred: a route that deletes a connection. The review asked for it and this change does not add it. Disable remains the way to stop a connection.

---

## Dependencies

- Phase 2 blocks 3–6.
- Stories 1–4 are sequential on the same route file. Tests marked [P] can be written together.
- Stories 5–8 depend on Phase 2 only for nothing in core connections; they can start after Phase 1 in parallel with Phase 2, except T014's audit labels which they do not need.
- Story 6 must not edit the consent module. It waits for PR #7 and surfaces it.
- Story 8 states the 90-day target and does not add the purge job. That job is a separate change.

## Parallel example: Phase 2 tests

```text
T003 status.test.ts
T004 allowlist.test.ts
T005 permissions.test.ts
T006 attribution.test.ts
T007 seal.test.ts
```

## Implementation strategy

Ship story 1 before the form, so the empty state is real. Ship stories 5–8 without waiting for a live MCP server: they do not call one. Stop after story 4 if the privacy section slips; the connection MVP is stories 1–4. Do not start V2 tasks. They are not in this file.
