# Tasks: Problem room, calculator stub, and champion brief

**Input**: Design documents from `/specs/001-buyer-experience/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/problem-room.md, quickstart.md

**Tests**: Tests are required. A failing test task precedes each implementation task. Tests are never optional. Tony authorized implementation on `cursor/vision-speckit-pilot`, not merged, in card t892s3372. Sentinel accepted Security & data at `7d096dc4` with conditions. Those conditions are FR-021 through FR-029. Sentinel then accepted the plan at `206f5d63`. Implementation is on this branch and is not merged. See plan.md.

**Backlog**: VISION-BUYER-EXPERIENCE-PLAN

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to
- A test task is never optional. It is written to fail before the implementation task it constrains

## Phase 1: Setup

**Purpose**: Confirm the slice adds no dependency and no new schedule.

- [x] T001 Record in the implementation PR that `package.json`, the lockfile, and `apps/api/wrangler.jsonc` are unchanged, per plan.md. This is a check, not a behaviour change. No new package, cron, or binding is added.

---

## Phase 2: Foundational (blocks all stories)

**Purpose**: The state machine, the assembly rules, and the additive tables. The migration does not touch `share_questions`.

**Independent of a story**: no buyer-facing behaviour until a story phase lands.

### Tests (required; must fail before the matching implementation)

- [x] T002 [P] Write a failing test in `packages/core/src/problem-room-state.test.ts` for FR-010's status rules: `edit` stays `draft`, `release` moves `draft` to `released`, a second `release` is refused, a buyer event cannot release, an unknown stored status loads as `draft`.
- [x] T004 [P] Write a failing test in `packages/core/src/problem-room.test.ts` for FR-001, FR-002 and FR-012: no template means unavailable; an illustrative, unreviewed, revoked, expired, stale, internal-only or channel-excluded proof is refused; a cleared proof is allowed; a later block means the proof is not evidence.
- [x] T006 [P] Write a failing test in `packages/db/src/problem-room.test.ts` that `0007_problem_room.sql` creates the template, binding, assumption, calculator-open and brief tables and `buyer_content_clock`, each with a first-stored time, adds `videos.synthetic`, and that applying it does not insert, delete, or alter `share_questions`.

### Implementation (only after the named test is red)

- [x] T003 Implement the pure transition in `packages/core/src/problem-room-state.ts` after T002 has failed. One writer of `released`, as data-model.md describes. (depends on T002)
- [x] T005 Implement assembly rules in `packages/core/src/problem-room.ts` after T004 has failed. Call the existing `rightsVerdict`. Do not add a second rights decision. (depends on T004)
- [x] T007 Add `packages/db/migrations/0007_problem_room.sql` and the matching `packages/db/src/schema.ts` tables after T006 has failed. Do not rewrite `0001` through `0006`. Do not add a column to `share_questions`. (depends on T006)
- [x] T008 Write a failing repository test in `packages/db/src/repos/problem-room.test.ts` that a replaced in-range assumption keeps one row per buyer (FR-004, FR-005), that the replace is an in-place update, that `first_stored_at` does not move, and that a missing row is not stored as zero. This test is listed after T007 because it needs the tables. (depends on T007)
- [x] T032 Write a failing test in `packages/db/src/repos/problem-room.test.ts` for FR-022: deleting a content row and inserting the same key again reuses `first_stored_at` from `buyer_content_clock`; that clock row has no value, unit, body, or brief text; a content delete that is not the purge or erasure leaves the clock row. (depends on T007)
- [x] T009 Implement `packages/db/src/repos/problem-room.ts` after T008 and T032 have failed. Upserts update value columns only. (depends on T007, T008, T032)

**Checkpoint**: Core rules and tables exist. No route is public yet. The purge is not in yet.

---

## Phase 3: User Story 4 - One 90-day full purge (Priority: P1)

**Goal**: One function inside the existing daily job deletes buyer questions, calculator entries, calculator-open marks, and champion-brief text 90 days after each row was first stored. Erasure does the same immediately for one person. Logs and audit hold no content.

**Independent Test**: spec.md User Story 4, scenarios 1 through 12. Call `runRetention` directly. Do not add a cron.

### Tests for User Story 4 (required; write them to fail first)

- [x] T026 [P] [US4] Write a failing test in `packages/core/src/retention.test.ts` for FR-009, FR-016 and SC-007: one function runs three concerns in order (questions, calculator records, brief text); a row first stored 90 × 24 hours and one millisecond ago is due; a row one millisecond younger is not; replacing a value or editing brief text does not move the clock; the function is invoked from `runRetention` and is not a second scheduler.
- [x] T031 [US4] Extend `packages/core/src/retention.test.ts` with a failing test for FR-021 and SC-007: questions, entries, open marks, and briefs each keep a reserve of 2 delete statements, and a question backlog does not reduce the others; one observation statement logs leftover due counts and oldest ages with no content; a leftover older than 90 days plus 24 hours logs `retention.overdue` and fails the run the way `retention.failed` already does; if earlier drains have used more than 889 statements the buyer purge does not start and those earlier deletes remain; the running total never starts a statement past 898. Same file as T026. (depends on T026)
- [x] T027 [P] [US4] Write a failing test in `apps/api/test/privacy.test.ts` for FR-014, FR-017, FR-018, FR-019 and FR-028: the purge deletes the question row (body and answer), the assumption row (value and unit), the open mark, and the brief row (body text); the two `share_questions` indexes no longer return it; `search_fts` is unchanged and the new tables are not in it; no R2 key remains; a younger row of each kind remains; erasure before day 90 deletes that person's rows and clock keys immediately; a later purge does not recreate them; erasure after the purge does not recreate them; the purge log and the erasure audit entry contain counts, concern names, and ages only, and contain no question body, answer, assumption value, or brief text. Asking, answering, and confirming are not what deletes the row. (depends on T007)
- [x] T035 [US4] Write a failing race test in `apps/api/test/privacy.test.ts` for FR-025: a save in flight against the purge batch does not leave a content row and does not write a newer `first_stored_at`; a save in flight against erasure does not either; a save that starts only after the purge batch has committed may start a new period; a save after erasure is refused. The write and the delete are each one D1 batch. (depends on T007, T027)
- [x] T029 [US4] Extend `packages/core/src/retention.test.ts` with a failing test that `docs/gdpr/retention.md` states the 90-day full delete for buyer questions, calculator entries, and champion-brief text (FR-020). Same file as T026. It fails until that page says so.
- [x] T038 [US4] Extend `packages/core/src/retention.test.ts` with a failing test that `docs/runbook.md` says a D1 Time Travel restore (30-day window) is not served until the buyer-content purge and the erasures since the bookmark have been applied again (FR-028). It fails until that page says so. Same file as T026.

### Implementation for User Story 4

- [x] T028 [US4] Implement `purgeBuyerRoomRecords` in `packages/core/src/retention.ts` and the store queries in `packages/db/src/retention-store.ts` after T026, T027, T031 and T035 have failed. Call it once from `runRetention`. Reserved statements as plan.md states: 2 per table and 1 observation statement, worst case 898, hard stop before 899. Extend `erase` in `packages/db/src/repos/privacy.ts` so the same batch deletes that person's calculator entries, open marks, brief rows, and first-seen keys, and the write batch checks the erased viewer. Do not edit `apps/api/wrangler.jsonc`, `apps/api/src/worker.ts`, or `apps/api/src/scheduled.ts`. Do not add an alerter. (depends on T007, T026, T027, T031, T035)
- [x] T030 [US4] Update `docs/gdpr/retention.md` and the pointer in `docs/gdpr/privacy-notice.md` after T029 has failed and T028 has passed. Cite the code. Do not copy the constitution into those pages. (depends on T028, T029)
- [x] T039 [US4] Update `docs/runbook.md` after T038 has failed and T028 has passed. Cite the existing Time Travel paragraph. Do not claim the live delete already covers the backup. (depends on T028, T038)

**Checkpoint**: The purge and the erasure path meet FR-009 and FR-016 through FR-029 for retention, the clock, the race, the indexes, and the backup residual. Saves are not exposed yet.

---

## Phase 4: User Story 1 - Approved problem and cleared proof (Priority: P1)

**Goal**: A buyer sees a problem room only when one synthetic template is approved and one cleared synthetic proof is bound. There is no counsel step.

**Independent Test**: No template shows an unavailable room. A synthetic cleared proof shows the problem and the recorded caveats. A non-synthetic record is refused.

### Tests for User Story 1 (required; write them to fail first)

- [x] T010 [P] [US1] Write a failing test in `apps/api/test/problem-room.test.ts` for FR-001, FR-002, FR-003, FR-012 and FR-015: unavailable without a template; bind refused for a proof that is not cleared; a cleared synthetic proof returns the problem and the caveats; a non-synthetic record is refused and no counsel state is required; approve and bind write an audit entry that does not contain a buyer value.
- [x] T037 [US1] Extend `apps/api/test/problem-room.test.ts` with a failing test for FR-027: the stored columns are `problem_templates.synthetic` and `videos.synthetic`; a client boolean is ignored; approve, bind, and a later read each refuse unless both stored flags are set; clearing either flag hides the room and the brief. Same file as T010, so write it in that file's test pass rather than as a parallel edit.
- [x] T012 [P] [US1] Write a failing test in `apps/web/src/components/viewer/problem-room.test.tsx` for SC-004 and FR-003: unavailable copy is the existing unavailable room, and an available room shows the problem and the caveats with no extra tagline.

### Implementation for User Story 1

- [x] T011 [US1] Extend `apps/api/src/routes/shares.ts` and `apps/api/src/routes/public-share.ts` with the staff approve/bind actions and the buyer read, after T010 and T037 have failed. The server sets `synthetic`. The read checks both stored flags. (depends on T003, T005, T009, T010, T037)
- [x] T013 [US1] Show the problem and the proof in `apps/web/src/routes/viewer/ScreeningRoom.tsx` after T012 has failed. No new tagline. (depends on T011, T012)

**Checkpoint**: User Story 1 is testable with synthetic data. The calculator does not save yet.

---

## Phase 5: User Story 2 - Assumptions stay unknown until the buyer saves them (Priority: P2)

**Goal**: An in-range save is remembered for that buyer. Everything else stays unknown. No result is computed. The screening metric matches SC-003. The row is eligible for the purge from Phase 3.

**Independent Test**: The calculator scenarios in spec.md User Story 2, plus the metric's empty and error states.

### Tests for User Story 2 (required; write them to fail first)

- [x] T014 [P] [US2] Extend `apps/api/test/problem-room.test.ts` with a failing test for FR-004, FR-005, FR-006, FR-007, FR-008, FR-009 and SC-006: an in-range save is stored and a replace does not move the first-stored time; an out-of-range save leaves the stored value unchanged; the other buyer receives no value; a refused-analytics buyer can save and no watch event is written; these actions do not insert or delete `share_questions` (FR-014).
- [x] T033 [US2] Extend `apps/api/test/problem-room.test.ts` with a failing test for FR-023 and SC-008: a forwarded share token with no verified session is refused and returns no value and no brief; a body that names another buyer is ignored and that buyer's row is not read or written; a revoked share and an expired share are refused on the next request; the viewer id comes from the session. Same file as T014.
- [x] T034 [US2] Extend `apps/api/test/problem-room.test.ts` with a failing test for FR-024: a validation error and a handler failure return a generic code, and neither the response body nor the exception log contains the assumption value, the unit, or the brief text.
- [x] T036 [US2] Extend `apps/api/test/problem-room.test.ts` with a failing test for FR-026: the success response and the error response send `Cache-Control: private, no-store`, and a fetch after the row is gone is not a 304 of the old body.
- [x] T016 [P] [US2] Extend `apps/web/src/components/viewer/problem-room.test.tsx` with a failing test for FR-006 and SC-002: an unsaved assumption renders as unknown, and no result and no return figure are rendered.
- [x] T018 [P] [US2] Write a failing test in `apps/web/src/routes/screening-detail.test.tsx` for FR-013 and SC-003: error shows no number; a window with no opens shows "no rooms in this window" and no rate; a window with opens and no saves shows 0 and the denominator; 30-day and 90-day figures are separate; the as-of time is shown. The figure is not asserted on `apps/web/src/routes/admin/analytics.tsx`.

### Implementation for User Story 2

- [x] T015 [US2] Implement assumption save and replace, and the calculator-open mark, in `apps/api/src/routes/public-share.ts` and `packages/db/src/repos/problem-room.ts` after T014, T033, T034 and T036 have failed. The write is an in-place upsert authorized from the verified viewer session, and it checks the share again. The first-stored time is set once, on the clock row. (depends on T011, T014, T028, T033, T034, T036)
- [x] T017 [US2] Implement the assumption form in `apps/web/src/routes/viewer/ScreeningRoom.tsx` after T016 has failed. (depends on T015, T016)
- [x] T019 [US2] Implement the metric on `apps/web/src/routes/screening-detail.tsx` and the staff read in `apps/api/src/routes/shares.ts` after T018 has failed. Do not add it to the watch-analytics page. Rows the purge has deleted are not counted. (depends on T015, T018)

**Checkpoint**: User Stories 1, 2 and 4 work for the calculator. The brief is not released yet.

---

## Phase 6: User Story 3 - Champion brief without a send (Priority: P3)

**Goal**: The buyer edits a draft. Staff release that buyer's brief. Nothing is sent. The body is deleted with the row by the purge from Phase 3.

**Independent Test**: Another viewer cannot see the draft. Release leaves the dev outbox unchanged. A second release is refused.

### Tests for User Story 3 (required; write them to fail first)

- [x] T020 [P] [US3] Extend `apps/api/test/problem-room.test.ts` with a failing test for FR-007, FR-010, FR-011, FR-012, FR-029 and SC-005: the buyer edits a draft and an edit does not move the first-stored time; the other viewer does not receive it; staff release once and the status changes on the brief row; the dev-outbox count, the notification count, and the email-row count stay the same; a second release is refused; the buyer cannot release; a later rights block means the brief is not returned as evidence; the audit entry for release contains no brief text.
- [x] T040 [US3] Write a failing test in `apps/api/test/problem-room.test.ts` for FR-029 that counts `dev_outbox` and `notifications` before and after release and asserts neither grew, and that no mailer function was called. Same file as T020, so it extends that test rather than running as a second editor. (depends on T020)
- [x] T022 [P] [US3] Extend `apps/web/src/components/viewer/problem-room.test.tsx` with a failing test for FR-011: the owner sees the draft, and a payload for a different buyer does not render it.

### Implementation for User Story 3

- [x] T021 [US3] Implement draft edit and staff release in `apps/api/src/routes/public-share.ts` and `apps/api/src/routes/shares.ts` after T020 and T040 have failed. Release calls the pure transition from T003. It changes the brief status only. It does not insert an outbox, notification, or email row, and it does not call a mailer. (depends on T015, T020, T028, T040)
- [x] T023 [US3] Implement the draft and released brief in `apps/web/src/routes/viewer/ScreeningRoom.tsx` after T022 has failed. (depends on T021, T022)

**Checkpoint**: All four stories are independently testable with synthetic data.

---

## Phase 7: Cross-cutting

- [x] T024 [P] Add the brief machine to the inventory in `docs/state-machines.md` as a new row that references `packages/core/src/problem-room-state.ts`. Do not copy `STATE-MACHINE-STANDARD.md` or the existing inventory into the spec. Do this in the implementation change, not in the spec-only commit. (depends on T003)
- [x] T025 Run the journey in `specs/001-buyer-experience/quickstart.md`, including the existing `e2e/rooms.spec.ts` question path and the purge steps, and record each step as pass or NOT RUN. (depends on T013, T017, T019, T023, T028, T030, T039)
- [x] T041 Write a failing test in `packages/db/src/problem-room.test.ts` that the down migration for `0007` drops only the new tables and `videos.synthetic`, and does not drop `share_questions`, `viewer_consents`, `video_rights`, or `search_fts`. (depends on T007)
- [x] T042 Write that down migration after T041 has failed, and do not apply it. It is written before any production apply of `0007`. (depends on T007, T041)

---

## Dependencies & Execution Order

### Phase Dependencies

- Setup has no code dependency.
- Foundational blocks every story.
- User Story 4 depends on the tables from T007 and on the existing `share_questions` rows. It does not depend on the room UI.
- User Story 1 has no dependency on User Story 2 or 3. It does not have to wait for the purge, because a template is not buyer content.
- User Story 2 depends on the buyer read from User Story 1 and on the purge from T028, so a save is not shipped without the delete.
- User Story 3 depends on the buyer row from User Story 2 and on T028, so the brief body has a purge before it is stored.
- T025 depends on the stories it exercises.

### Within Each User Story

- A failing test MUST precede each implementation task. Tests are never optional.
- T003 after T002. T005 after T004. T007 after T006. T008 after T007. T009 after T008.
- T026, T027, T031 and T035 are the failing purge tests. T031 and T038 extend the same file as T026. T035 extends the same file as T027. T028 after T026, T027, T031 and T035. T029 after T028. T030 after T028 and T029. T039 after T038 and T028. T042 after T041.
- T011 after T010 and T037. T013 after T012. T015 after T014, T028, T033, T034 and T036. T017 after T016. T019 after T018. T021 after T020, T028 and T040. T023 after T022.

### Parallel Opportunities

- T002, T004 and T006 touch different files and may run together.
- T026 may run before the tables exist, because it uses a stand-in store. T027 may run after T007. T026 and T027 may run together once T007 is done.
- T010 and T012 may run together. T014, T016 and T018 may run together. T020 and T022 may run together.

## Implementation Strategy

The retention floor is User Story 4: one purge inside the job that already runs. The room MVP is User Story 1. User Story 2 adds the calculator only after that purge exists. User Story 3 adds the brief. Do not deploy. An admin deploys, and only after Sentinel has reviewed Security & data. The branch is not merged.

## Notes

- No new cron, no new binding, and no new infrastructure. T001 and T028 both say so.
- The typo from the first draft is ignored. No task asserts it or assigns it a meaning.
- Tony authorized the build (card t892s3372). Sentinel accepted `7d096dc4` with conditions, then accepted the plan at `206f5d63`. The build followed that acceptance. The branch is not merged.
- The statement arithmetic is the re-count in plan.md: 889 today, plus 9 reserved, hard stop at 898. Do not bring back the shared budget of 10.

## Deviations recorded during the build

These are recorded here. The plan was not rewritten.

- T006 now names `buyer_content_clock` and `videos.synthetic`, as Sentinel's build residual required. The schema assertion reads the applied D1 tables, because the workerd test runtime cannot read files under `packages/db/migrations`.
- Another member's screening is refused with the existing 404 from `visibleShare`. The Q&A said 403. The plan does not name a status code. The test asserts 404.
- The Worker error-rate alert is not configured in `apps/api/wrangler.jsonc` or the CI workflows. `docs/runbook.md` says it must be on so `retention.overdue` shows up. No alerter was added.
- T016 was not a separate red commit. The unknown rendering was already in the component from T013, so the new assertion passed on the first run.
- T035 was red before T028 (`t035-red.txt` expected a batch of length at least 2 and got none). That failing test was not committed until after the purge commit, so the git history does not show a red commit for it. The assertion is a batch-length spy plus a save after a completed purge and a save after erasure. A concurrent interleave is not forced.
- T041's prescribed file cannot read `packages/db/down` under workerd. The assertion is `packages/core/src/down-0007.test.ts`. The down SQL is `packages/db/down/0007_problem_room.sql` and it is not applied.
- T034 asserts the 400 validation path. It does not force a 500. `loggableError` still strips failed-query parameter text.
- The green retention unit test calls `purgeBuyerConcern` once per concern (two deletes inside that call) and `observeBuyerBacklog` once. The red commits still show the earlier eight-method assertions failing.
- Erasure is not under the 898 cap. The hard stop applies only to `runRetention`.
- Each purge concern is two DELETE statements in one D1 batch (clock row, then content), with the selection inside the DELETE, plus one shared observation query.
- The calculator-open mark is written by the assumption save. The room read does not write it. Phase 8 changes that: T049 and T050 record the open on the available room read as well.
- T045 offered release for every viewer. T062 and T063 replace that with release only on a draft the staff can see.
- T057 removes the open rows after the first batch instead of running the full 90-day purge. A full purge would also delete the assumption, so the save would stop before a second batch. The gap under test is that second batch.
- T059 marks the story synthetic before the buyer opens the link. A buyer who has already verified is exposure under FR-038, so marking after that open would be refused. The videos-gone check still happens before approve and bind.
- Sentinel's delta on `62e2c24` asks the synthetic write to refuse a published story, and the publish write to refuse a story already marked synthetic. Neither predicate was added then. Tony later decided the flag is set when the story is created and publish stays allowed. Archive and a tombstone can leave a non-published story on a screening. That does not open a later mark.
- Kept Spec Kit files: `.specify/memory/constitution.md`, `.specify/templates/overrides/plan-template.md`, `.specify/templates/overrides/tasks-template.md`, `.specify/templates/spec-template.md`, `.specify/integration.json`, `.specify/feature.json`, and `.specify/scripts/bash/`. `feature.json` stays on `specs/003-mcp-connections`. `spec-template.md` is allowed because `create-new-feature.sh` reads it. `integration.json` is allowed because `common.sh` reads it. Removed because nothing in those scripts reads them: `.specify/templates/constitution-template.md`, `.specify/init-options.json`, `.specify/integrations/speckit.manifest.json`, `.specify/.gitignore`, and `.specify/memory/.constitution-template.json`.

## Phase 8: Gate 8 screens

Gate 8 failed the screens on `d63528d2`. These tasks follow that failure. Each test task is committed red, then the following task is committed green.

- [x] T043 Write a failing test that `POST /api/shares/:id/videos/:videoId/synthetic` sets `videos.synthetic` from the server, ignores a client boolean, requires a staff session that may change the screening, requires the story on that screening, and requires the caller to own the story or hold `video.write`. The audit entry names the screening and the story and holds no client boolean. (FR-031)
- [x] T044 Implement that action after T043 has failed. Do not add a permission, a package, or a migration. (depends on T043)
- [x] T045 Write a failing test that the screening page can approve, bind, mark synthetic, and release, and that release is offered per viewer. (FR-030, FR-032)
- [x] T046 Add those controls on the screening page after T045 has failed. They call the existing approve, bind, and release routes plus the action from T044. They send nothing. (depends on T044, T045)
- [x] T047 Write a failing test that an available room with no brief still offers a draft composer, and that a released brief shows the status and the text in separate elements. (FR-033)
- [x] T048 Implement that composer after T047 has failed. (depends on T047)
- [x] T049 Write a failing test that the metric shows a local from–to date, the day count, the save numerator, and the room denominator, and that an available room read records an open with no assumption value. (FR-034)
- [x] T050 Implement the metric wording and record the open on the available room read after T049 has failed. The open stays in the existing purge and erasure. (depends on T049)
- [x] T051 Write a failing test that the centered play control is not shown below the small breakpoint, and that "Watching as" is shown at that width. (FR-035)
- [x] T052 Implement that layout after T051 has failed. (depends on T051)
- [x] T053 Write a failing test that Allow comes before the player in the focus order when the consent card is visible. (FR-036)
- [x] T054 Put the consent card before the player in the focus order after T053 has failed. Do not move focus if the viewer has already focused another control. (depends on T053)
- [x] T055 Write a failing test that a forced 500 on a room route returns exactly `{ "error": { "code": "internal" } }`, sends `Cache-Control: private, no-store`, and logs none of the thrown buyer content. (FR-024)
- [x] T056 Make that failure log generic after T055 has failed. (depends on T055)
- [x] T057 Write a failing test, red on its parent, that a purge committed between the assumption batch and a later open batch does not leave a new open clock. (FR-025)
- [x] T058 Put the open mark in the same batch as the assumption save after T057 has failed. (depends on T057)
- [x] T059 Add an end-to-end walk: staff mark the story synthetic, approve, and bind; the buyer saves and starts a brief; staff see that draft and release it; nothing is sent. Before the template exists, a playing video does not show the videos-gone headline. (depends on T046, T048, T050, T061, T063)
- [x] T060 Write a failing test that a playing video with an unavailable room does not show "These videos are no longer available". (FR-037)
- [x] T061 Leave the problem room unmounted when it is unavailable, and do not use that headline for a failed room read, after T060 has failed. A 401 or 410 still uses the existing session handling. (depends on T060)
- [x] T062 Write a failing test that staff see a draft's text and that release is absent when there is no draft, and that the screening detail returns that draft. (FR-032)
- [x] T063 Show those drafts on the screening and offer release only for a draft, after T062 has failed. The detail read is the existing staff read. Release still sends nothing. (depends on T062)
- [x] T064 Write a failing test that one buyer with three assumptions counts as one save, and that a metric failure leaves the screening detail successful with the metric error and no number. (FR-034)
- [x] T065 Count distinct buyers and isolate that query after T064 has failed. (depends on T064)

## Phase 9: Sentinel residual R-C9-1

Sentinel's delta on `95dcc00` is ACCEPT WITH RESIDUALS. R-C9-1 is low and is policy. The compare-and-set is chosen over setting the flag at story creation, because creation would replace the staff action and the upload path.

- [x] T066 Write a failing test that a story with a viewer, a story with a watch event, or a story on another screening cannot be marked synthetic. The flag stays unset. The refusal is generic and does not name the buyer or the blocking fact. (FR-038)
- [x] T067 Put that guard in the same D1 batch as the write, as one compare-and-set, after T066 has failed. (depends on T066)

## Phase 10: Brief list failure

Devin's review of `62e2c24`. A throw from the brief list must not take down the screening detail.

- [x] T068 Write a failing test that a brief-list failure leaves the screening detail successful, with the metric error state and no brief text. (FR-034)
- [x] T069 Move that read into the same guard as the metric after T068 has failed. (depends on T068)

## Phase 11: Origin flag at upload

Tony decided R-C9-1 on 2026-11-12 at 17:26 BRT. The flag is set when the story is created. Publish stays allowed.

- [x] T070 Write failing tests that a new story stores the upload's synthetic boolean, that a story created without it stays unset, that the screening can no longer mark a story synthetic, and that the upload screen offers the control with no extra sentence. (FR-031, FR-038)
- [x] T071 Set the flag in `createWithFirstVersion` from the upload row, thread it through the upload API, the upload screen, and the fixtures, and remove the later mark path, after T070 has failed. Publish still allows a synthetic story. (depends on T070)

## Phase 12: Deterministic audit checks

Devin's pre-merge run on `0dc02790` failed because two problem-room checks rejected the substring `14` anywhere in JSON. An id can contain those characters. The client value stays absent from the stored fields.

- [x] T072 Assert the problem-room audit metadata and the metric error on their own fields. The client value `14` stays absent. An id may contain those characters. Test only.
- [x] T073 Keep those field checks, and also reject a client sentinel that no id or timestamp can contain (`leak-sentinel`) anywhere in the serialized audit rows and anywhere in the screening detail. Devin's review of `f39f689`. Test only.

## Phase 13: Main 8426aeb

`0006` is the connection tables. The problem room is `0007`. The upload flag is `0008`. The viewer page uses the storage guard already on main: nothing is written before Allow, and No or Withdraw clears those keys.

- [x] T074 Write a failing test that a denial leaves that viewer's calculator entries, open mark, brief text, and those clocks, and that the room count includes a buyer who denied. A buyer with no receipt still counts. Questions stay.
- [x] T075 Delete those rows in the denial batch, and leave denied or withdrawn buyers out of the room count, after T074 has failed. The notice says the 90-day delete is what the job does. (depends on T074)
