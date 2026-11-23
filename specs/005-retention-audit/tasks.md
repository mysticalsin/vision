# Tasks: Retention run audit and declined tracking

**Input**: Design documents from `/specs/005-retention-audit/`

**Prerequisites**: plan.md, spec.md

**Tests**: A failing test precedes each behaviour change.

## Phase 1: The run record

- [x] T001 [US1] Failing Worker test: one audit row with counts after a successful run, one error-class row that does not quote the failure, and one row for two buyers. `apps/api/test/privacy.test.ts`
- [x] T002 [US1] Write that row from `runRetention` through `recordAudit`. Counts come from the deletes that already run. `packages/core/src/retention.ts`, `packages/db/src/retention-store.ts`, `packages/db/src/repos/audit.ts`

## Phase 2: The notice

- [x] T003 [US2] Failing tests: the retention payload quotes the daily job, and the page shows the last run or the empty state. `apps/api/test/admin-privacy-security.test.ts`, `apps/web/test/privacy-security.test.tsx`
- [x] T004 [US2] One sentence next to the 90-day clock. The API returns it and the last allowlisted run. `packages/core/src/retention.ts`, `apps/api/src/routes/admin-privacy-security.ts`, `apps/web/src/routes/admin/privacy-security.tsx`

## Phase 3: The declined row

- [x] T005 [US3] Failing page test: the row says "Declined tracking" and the figure cells are not dashes. `apps/web/src/routes/screening-detail.test.tsx`
- [x] T006 [US3] Label the row. `apps/web/src/components/share/ViewerTable.tsx`, `e2e/rooms.spec.ts`

## Phase 4: Record

- [x] T007 Constitution amendment for the 900th statement. `.specify/memory/constitution.md`
- [x] T008 Decision log and analysis. `specs/005-retention-audit/decisions.md`, `specs/005-retention-audit/analyze.md`
- [x] T009 Changelog. `CHANGELOG.md`
