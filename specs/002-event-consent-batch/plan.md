# Implementation Plan: Consent and watch-history erasure

**Branch**: `cursor/vision-consent-withdrawal` | **Date**: 2026-11-12 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/002-event-consent-batch/spec.md`

**Note**: This template is filled in by the plan command. Rule B stays inside the existing `recordConsent` function. No second function, no schema change, no migration.

## Summary

A denial or withdrawal already appends a `viewer_consents` row and stops later watches, because `recordEvent` only writes when `latestAnalyticsSql` is allow. Rule B adds the missing half: that same denial erases the viewer's existing `view_events` and `view_stats`. Allow still only inserts the receipt. The receipt, one `audit_log` row, and the deletes commit in one D1 batch. The receipt is the first statement. The audit row is next, while the watch rows are still there, so its counts match the deletes that follow. An in-flight event cannot reappear after the erasure. If the audit insert fails, the batch rolls back: the denial is not stored, the history stays, and a retry is not swallowed by the identical-choice return.

## Technical Context

**Language/Version**: TypeScript 6 on Node 22, Workers runtime for the API

**Primary Dependencies**: Drizzle ORM on the D1 binding, Hono for `POST /consent`, Vitest with the Workers pool, Playwright for the viewer flow

**Storage**: Cloudflare D1 (SQLite). Tables already exist: `viewer_consents`, `view_events`, `view_stats`, `viewers`, `audit_log`. No new column and no migration. The erasure audit is a row in `audit_log`, written with `auditInsert`.

**Testing**: Vitest in `@vision/db` (`packages/db/test/repos.test.ts`) and `@vision/api` (`apps/api/test/rooms.test.ts`). Playwright `e2e/viewer.spec.ts` for the viewer withdrawal flow. Tests that currently expect history to remain on deny are changed first and must fail before the production change.

**Target Platform**: Cloudflare Workers and local Miniflare D1 (`cloudflare:test`)

**Project Type**: Web service plus the viewer web app. This slice changes the service rule and the privacy wording. It does not change the Allow / No thanks controls.

**Performance Goals**: The denial path adds two deletes to the consent write. They run in the one batch with the insert, scoped to one viewer id. No extra request and no table scan of other viewers.

**Constraints**: One `recordConsent` function and one rule. Keep identical-choice dedupe, the denial's exemption from `CONSENT_POSTS_PER_HOUR`, the `latestAnalyticsSql = 1` re-check inside the event batch, and the required `when` argument on `viewStatUpsert` and `upsertViewStat`. The receipt, the audit insert, and the two deletes are one batch, with the receipt statement first. The audit names the viewer by `sha256Hex(viewerId)` only. No remote migration, no workflow edit, no deploy.

**Scale/Scope**: One viewer on one share per call. A viewer row is unique per share and email, so `viewer_id` is that viewer and that share. Other viewers are other ids.

## Constitution Check

_GATE: Must pass before Phase 0 research. Re-check after Phase 1 design._

No project constitution file is present. `memory/constitution.md` and `.specify/memory/constitution.md` were both absent on 2026-11-12. There is no constitution MUST to satisfy and no gate to fail.

Re-checked after Phase 1: still no constitution file. The design does not add a project, a new writer, or a migration.

## Project Structure

### Documentation (this feature)

```text
specs/002-event-consent-batch/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/consent.md
├── checklists/requirements.md
├── spec.md
└── tasks.md
```

### Source Code (repository root)

```text
packages/db/src/repos/rooms.ts          # recordConsent: the one rule, including the audit insert
packages/db/src/repos/audit.ts          # auditInsert; optional SQL metadata so the counts are computed in the batch
packages/db/src/repos/viewers.ts        # recordEvent batch, latestAnalyticsSql gate (unchanged)
packages/db/src/repos/stats.ts          # required `when` on the stat upsert (unchanged)
packages/db/src/repos/shares.ts         # latestAnalyticsSql (unchanged)
apps/api/src/routes/public-share.ts     # POST /consent calls recordConsent; deny skips the allow budget (unchanged)
packages/db/test/repos.test.ts          # db tests, including the in-flight race
apps/api/test/rooms.test.ts             # HTTP tests for denial, limits, and other viewers
docs/gdpr/consent-copy.md               # internal note of deny behaviour
docs/gdpr/privacy-notice.md             # customer-facing notice, kept in step with the page
apps/web/src/components/viewer/PrivacyNotice.tsx
docs/state-machines.md                  # refused state
```

**Structure Decision**: The monorepo already holds the consent write in `packages/db/src/repos/rooms.ts`. The route stays a caller. Privacy erasure of a whole email (`packages/db/src/repos/privacy.ts`) is a different operation and is not reused.

## Complexity Tracking

No constitution violations. The erasure is not a new function: a denial's receipt, its audit row, and the two deletes are one batch inside `recordConsent`. Allow keeps the single insert it has today. `metadataSql` on the existing audit helper is how the counts are computed inside that batch; it is not a new table or a second writer.
