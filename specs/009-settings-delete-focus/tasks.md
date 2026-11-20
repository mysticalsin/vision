# Tasks: Settings delete focus

**Input**: `specs/009-settings-delete-focus/`

**Tests**: A failing test precedes the helper. No test is optional.

## Phase 1: Spec

- [x] T001 Write `specs/009-settings-delete-focus/spec.md`, `plan.md`, and `tasks.md`

## Phase 2: Failing tests

- [x] T002 Component tests in `apps/web/src/components/admin/settings/list-focus.test.tsx` for Customers, service lines, Not a customer, sign-in domains, and roles: middle row, last row, only row, Cancel, and Escape
- [x] T003 Service-line case where the row stays inactive and focus returns to the opener
- [x] T004 One Playwright spec in `e2e/settings-delete-focus.spec.ts`
- [x] T005 Commit T002–T004 before the helper exists

## Phase 3: Helper

- [x] T006 Add `apps/web/src/components/admin/list-focus.ts` and use it from each list caller
- [x] T007 Teach `apps/web/src/components/admin/ConfirmDialog.tsx` to restore the opener unless a successor was chosen

## Phase 4: Check

- [x] T008 `npm run typecheck`, `npm run lint`, `npm test` twice, the new component tests 50 times with workers 1 and retries 0
- [x] T009 Settings Playwright spec, `e2e/admin-settings.spec.ts`, and `e2e/a11y.spec.ts` on Chromium and WebKit
- [x] T010 One changelog line. No new UI text.
