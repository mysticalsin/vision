# Implementation Plan: Settings delete focus

**Branch**: `fix/settings-delete-focus` | **Date**: 2026-11-20 | **Spec**: [spec.md](./spec.md)

## Summary

One helper chooses the element that should take focus after a confirmed row delete. Customers, the taxonomy list (service lines, offers, use cases), Not a customer, sign-in domains, and roles call it. The shared confirm dialog keeps the opener and returns focus there on Cancel and Escape, unless the helper has chosen a successor.

## Technical Context

**Language/Version**: TypeScript, React 19, Vitest, Playwright

**Primary Dependencies**: The existing confirm dialog. No new package.

**Storage**: N/A. Nothing is stored.

**Testing**: Vitest component tests and one Playwright spec. Synthetic rows only.

**Target Platform**: The staff web app.

**Performance Goals**: Focus moves in the same turn as the dialog closing.

**Constraints**: No new UI text. No deploy, no remote migration, no production access.

**Scale/Scope**: Five list callers. Offers and use cases share the taxonomy caller.

## Constitution Check

- Fits the web app. No domain rule moves.
- Spec, plan, and tasks land before the production change. Tests are committed failing first.
- No new secret, number, or retention rule.
- Copy is unchanged.
- No new infrastructure.

Re-check after the helper: the helper only reads the open list and calls `focus`. It passes.

## Security & data

### Auth

None. Who may delete a row is unchanged.

### Data

None stored. Fixtures use synthetic names.

### Privacy and consent

None. No tracking, no cookie.

### Retention

None.

### Migration

None.

### Audit

None. Existing delete audits stay as they are.

### Provider changes

None.

### Sentinel review

NOT RUN.

## Rollback

Revert the branch. No records are written by this change. An administrator deploys a rollback; this plan does not.

## Test plan

Failing component tests, one per caller, for the middle row, the last row, and the only row, plus Cancel and Escape. One extra taxonomy case: the row stays inactive, focus returns to the opener. One Playwright spec on service lines. No `skip`, `only`, or `xfail`.

TEST COMMAND: npm test -w @vision/web -- src/components/admin/settings/list-focus.test.tsx

E2E COMMAND: npx playwright test e2e/settings-delete-focus.spec.ts e2e/admin-settings.spec.ts e2e/a11y.spec.ts --retries=0 --workers=1

`unslop-ui` is not in this repository. The screens gain no text and no control.

## Project Structure

```text
specs/009-settings-delete-focus/
├── spec.md
├── plan.md
└── tasks.md

apps/web/src/components/admin/list-focus.ts
apps/web/src/components/admin/ConfirmDialog.tsx
apps/web/src/components/admin/settings/list-focus.test.tsx
e2e/settings-delete-focus.spec.ts
```

**Structure Decision**: The helper sits next to the confirm dialog, which every list already uses. Research, data model, and contracts are omitted: there is no new data and no new route.

## Complexity Tracking

None.
