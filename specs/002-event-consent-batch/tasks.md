# Tasks: Consent and watch-history erasure

**Input**: Design documents from `/specs/002-event-consent-batch/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/consent.md, quickstart.md

**Tests**: Required. The tests that still expect watch history to survive a denial are rewritten first and must fail before `recordConsent` changes. One production change covers US1, US2, and US3.

**Organization**: Tasks are grouped by user story. The erasure is one batch inside `recordConsent`, so the stories are tested separately and implemented once.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (US1, US2, US3, US4)
- Include exact file paths in descriptions

## Phase 1: Setup

**Purpose**: Confirm the slice does not grow the schema

- [x] T001 Confirm `packages/db/src/schema.ts` needs no new table or column for rule B, and add no file under `packages/db/migrations/`

---

## Phase 2: Foundational

**Purpose**: Keep one writer. No user story starts a second consent function.

- [x] T002 Keep the denial's receipt and its erasure inside `recordConsent` in `packages/db/src/repos/rooms.ts`. Do not add a function, and do not delete watch history from `apps/api/src/routes/public-share.ts` or `packages/db/src/repos/privacy.ts`

**Checkpoint**: The route stays a caller of `recordConsent`. Admin privacy erase stays a different operation.

---

## Phase 3: User Story 1 - A denial erases that viewer's watch history (Priority: P1)

**Goal**: A new denial removes that viewer's watches and totals, records the choice, and leaves an earlier allow record unchanged. An allow does not erase. A denial with no history still records the choice.

**Independent Test**: Allow, store one play, deny. Events and totals for that viewer are 0, both choice records remain, and a later play is not stored. A denial with no play stores one choice record and leaves counts at 0. A second identical allow leaves the play in place.

### Tests for User Story 1

- [x] T003 [US1] Rewrite the withdrawal test in `packages/db/test/repos.test.ts` so the play stored while allowed is gone after the denial, and add the no-history denial test in the same file, including a second identical denial that adds no choice record. The erasure assertions fail while `recordConsent` only inserts.
- [x] T004 [P] [US1] Rewrite `follows the latest choice` and `records a withdrawal as a new receipt` in `apps/api/test/rooms.test.ts` so watch events and totals are 0 after the denial, while both choice records remain and the earlier one is unchanged.
- [x] T005 [US1] Add a regression in `packages/db/test/repos.test.ts`: an allow, a stored play, and the same allow again leave that play and its total in place and do not add a second choice record.

### Implementation for User Story 1

US1, US2, and US3 share one production change. That change is T009, after the failing tests, so it is not listed ahead of T006, T007, or T008.

**Checkpoint**: The US1 tests fail until T009. They do not need a second writer.

---

## Phase 4: User Story 2 - Another viewer's history stays (Priority: P1)

**Goal**: Erasure matches `viewer_id` only. The other viewer's events and totals stay. A question the denying viewer asked stays.

**Independent Test**: Two viewers each store a play. One denies. The other viewer's event and total remain. The denying viewer's question count stays 1.

### Tests for User Story 2

- [x] T006 [US2] Add a test in `packages/db/test/repos.test.ts` that a denial erases only the denying viewer's events and totals; the other viewer on the same share keeps one play and a total of 1.
- [x] T007 [P] [US2] Add a test in `apps/api/test/rooms.test.ts` that the buyer's events and totals are 0 after withdrawal, the colleague's stay at 1, and the buyer's question row remains.

### Implementation for User Story 2

T009 covers this story. The deletes use `viewer_id` only, which is one person on one share (`uq_viewers_share_email` in `packages/db/src/schema.ts`). No second code change.

**Checkpoint**: US2 passes on the same `recordConsent` change as US1.

---

## Phase 5: User Story 3 - A watch in flight cannot come back (Priority: P1)

**Goal**: A play that passed the allow check cannot be present after the denial, and cannot be inserted in a gap between a standalone delete and the receipt.

**Independent Test**: Store a play, then run `recordEvent` whose batch records the denial before the event statements. If a `DELETE FROM view_events` runs as its own statement, a play is attempted immediately after it. Afterwards that viewer has no events and no totals, and `last_seen_at` is the deny time, not the in-flight time.

### Tests for User Story 3

- [x] T008 [US3] Rewrite the in-flight withdrawal test in `packages/db/test/repos.test.ts` so the earlier play and the racing play are both absent, `last_seen_at` is the deny time rather than the allowed play's time or the in-flight time, and a play attempted after a standalone `view_events` delete cannot remain when the receipt is not yet stored.

### Implementation for User Story 3

T009, next, covers this story. One batch, receipt first, plus the existing `latestAnalyticsSql = 1` predicate in `packages/db/src/repos/viewers.ts`. Do not remove that predicate.

**Checkpoint**: US3 passes on the same change. The predicate files are untouched.

---

## Phase 6: Implementation for User Stories 1 to 3

**Purpose**: One rule in one function, after the failing tests exist.

- [x] T009 [US1] In `packages/db/src/repos/rooms.ts`, on a new denial, insert the `viewer_consents` row and delete that `viewer_id` from `view_events` and `view_stats` in one `db.batch`, receipt statement first. A new allow stays a single insert. The identical-choice return stays before either write. Depends on T003, T004, T006, T007, and T008 failing first. This is also the implementation for US2 and US3.

**Checkpoint**: US1, US2, and US3 pass. `apps/api/src/routes/public-share.ts` is unchanged.

---

## Phase 7: User Story 4 - Allow and the allow limit stay as they are (Priority: P2)

**Goal**: Thirty allows still block another allow. A denial in that hour is still stored. A watch total still cannot be written without the required `when` predicate.

**Independent Test**: The existing hourly-limit test and the arity test pass after T009 without edits to those guards.

### Tests for User Story 4

- [x] T010 [US4] After T009, re-run the existing cases in `apps/api/test/rooms.test.ts` (`stores a withdrawal after the hourly allow limit is spent`, `does not store another receipt when the same choice is posted again`) and the arity case in `packages/db/test/repos.test.ts` (`requires the consent predicate on both upsert functions`). Do not edit `apps/api/src/routes/public-share.ts` or `packages/db/src/repos/stats.ts`.

**Checkpoint**: The shipped guards still fail closed.

---

## Phase 8: Polish

**Purpose**: The notes that describe a denial say that stored viewing activity is erased.

- [x] T011 [P] Update `docs/gdpr/consent-copy.md`, `docs/gdpr/privacy-notice.md`, and `apps/web/src/components/viewer/PrivacyNotice.tsx` so a withdrawal erases viewing activity already stored for that viewer on that screening. Update the matching expectation in `apps/web/test/viewer-components.test.tsx`.
- [x] T012 [P] Update the refused state in `docs/state-machines.md` so a refusal erases that viewer's existing watch history on that screening.
- [x] T013 Run the commands in `specs/002-event-consent-batch/quickstart.md` and record the real counts in the pull request.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: No code dependency. Confirms no migration.
- **Foundational (Phase 2)**: Constrains every later edit. No new function.
- **User Stories (Phases 3–5)**: Test tasks T003–T008 are written and fail before T009.
- **Implementation (Phase 6)**: T009 is the only production change and serves US1, US2, and US3.
- **US4 (Phase 7)**: Verification after T009. No production edit.
- **Polish (Phase 8)**: After T009, because the notice should match the behaviour that ships.

### User Story Dependencies

- **User Story 1 (P1)**: Test tasks stand alone. Implementation is T009.
- **User Story 2 (P1)**: Tests stand alone. Implementation is the `viewer_id` scope inside T009.
- **User Story 3 (P1)**: Test stands alone. Implementation is the batch order inside T009 plus the existing predicate.
- **User Story 4 (P2)**: No new behaviour. Runs after T009.

### Within Each User Story

- Tests are committed while they fail, then T009 makes them pass.
- Models and migrations are not part of this slice.
- `recordConsent` is the only service change. The route is not edited.

### Parallel Opportunities

- T003, T004, and T005 touch two test files; T004 is a different file from T003 and T005.
- T006 and T007 are different files.
- T011 and T012 are different files. T011's page and `docs/gdpr/privacy-notice.md` land in the same commit.

---

## Parallel Example: User Story 1 and User Story 2

```bash
# Failing tests can be written together, then committed once, before T009:
# packages/db/test/repos.test.ts  (T003, T005, T006, T008)
# apps/api/test/rooms.test.ts     (T004, T007)
```

---

## Implementation Strategy

### MVP First (User Story 1)

1. Finish T001 and T002 (no schema change, one function).
2. Write T003 and T004 and see them fail.
3. Implement T009.
4. Stop and check US1: the denying viewer's history is gone, the choice records remain, an allow did not erase.

### Incremental Delivery

1. Add T006, T007, and T008 with the other failing tests, still before T009.
2. T009 turns US1, US2, and US3 green together. They are one rule, not three writers.
3. T010 confirms the allow budget, the dedupe, and the required `when` argument.
4. T011 and T012 update the notes that describe a denial.

### Parallel Team Strategy

Not split across people. One function means one editor of `packages/db/src/repos/rooms.ts` after the failing tests are committed.

---

## Notes

- [P] tasks are different files.
- T009 is listed once, under US1, and is the implementation for US2 and US3 as well.
- Commit the failing tests (T003–T008) before T009. Do not force-push.
- Do not deploy, do not run a remote migration, and do not edit `.github/workflows/`.

---

## Phase 9: Review notes on the erasure

**Purpose**: Lock the receipt-first order with a real gap, and record the erasure in `audit_log` without a new table.

**Independent test for the race**: The denial batch is receipt, audit, delete `view_events`, delete `view_stats`. The test runs the receipt, then `recordEvent` and `upsertViewStat`, then the rest. No watch rows remain. The expected statement order fails if the deletes are moved ahead of the receipt.

**Independent test for the audit**: A denial writes one `viewer.watch_erasure` row whose ids are `sha256Hex(viewerId)`, whose metadata counts match the deleted rows, and whose time is the denial time. Allow writes none. A second identical denial writes none. A trigger that aborts that insert leaves the play and the earlier allow in place; dropping the trigger and denying again erases and writes the row.

### Tests

- [x] T014 [US3] Replace the in-flight test in `packages/db/test/repos.test.ts` so it reads the batch statements, requires the receipt first and both deletes after it, runs `recordEvent` and `upsertViewStat` after the receipt and before the deletes, and expects no watch rows afterwards.
- [x] T015 [US5] In `packages/db/test/repos.test.ts` and `apps/api/test/rooms.test.ts`, expect the hashed erasure audit on a new denial (with history, without history, and for one viewer of two) and expect no such row on allow or on a repeated denial. Expect a failed audit insert to roll the denial back.

### Implementation

- [x] T016 [US5] In `packages/db/src/repos/audit.ts`, let `auditInsert` take an optional SQL metadata expression. In `packages/db/src/repos/rooms.ts`, extend the denial batch to receipt, `auditInsert` (`viewer.watch_erasure`, hash, SQL counts), delete `view_events`, delete `view_stats`. Do not add a table, a migration, or a second function. Depends on T014 and T015 failing first.
- [x] T017 Update `docs/gdpr/consent-copy.md`, `docs/gdpr/privacy-notice.md`, `docs/state-machines.md`, `apps/web/src/components/viewer/PrivacyNotice.tsx`, and the matching expectation in `apps/web/test/viewer-components.test.tsx` so a denial records the erasure without the email or the viewer id, and a failed record means the denial was not saved. Add `viewer.watch_erasure` to `packages/core/src/audit.ts` and the label in `apps/web/src/lib/admin.ts`.
