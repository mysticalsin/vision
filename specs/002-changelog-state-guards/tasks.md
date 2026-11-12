# Tasks: Changelog and state guards

**Input**: Design documents from `/specs/002-changelog-state-guards/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/

**Tests**: Required. A failing test commit precedes each fix commit. One red commit and one green commit per finding, plus the changelog.

## Format: `[ID] [P?] [Story] Description`

## Phase 1: Setup

- [ ] T001 Record this spec directory under `specs/002-changelog-state-guards/` without copying `.specify/`

## Phase 2: User Story 1 - Changelog (P1)

**Independent test**: `npm test -w @vision/core -- src/changelog.test.ts`

- [ ] T002 [US1] Add a failing test in `packages/core/src/changelog.test.ts` that requires Unreleased pull requests 6 to 9, `df6f62c4`, `6d7ebfac`, and an Unreleased line in `CONTRIBUTING.md`. Commit it red.
- [ ] T003 [US1] Add `CHANGELOG.md` and one line in `CONTRIBUTING.md`. Commit it green.

## Phase 3: User Story 4 - Sign-in code (P2, F-RT-4)

**Independent test**: `npm test -w @vision/db -- test/otp-store.test.ts` and `npm test -w @vision/core -- src/otp.test.ts`

- [ ] T004 [US4] Add failing tests: consume at expiry leaves `consumed_at` null (`packages/db/test/otp-store.test.ts`, `packages/core/src/otp.test.ts`); two overlapped issues leave one open code (`packages/core/src/otp.test.ts`). Commit them red.
- [ ] T005 [US4] Make `consume` require `expires_at > at` in `packages/db/src/otp-store.ts` and the memory store. Make `issueOtp` call `replaceActive` in `packages/core/src/otp.ts` and `packages/core/src/ports.ts`. Commit it green.

## Phase 4: User Story 2 - Segment subject (P1, F-RT-1)

**Independent test**: `npm test -w @vision/api -- test/segment-access.test.ts`

- [ ] T006 [US2] Add failing tests in `apps/api/test/segment-access.test.ts`: a revoked screening and a disabled staff account forbid the next segment, including when the segment file is gone. Commit them red.
- [ ] T007 [US2] Add `assertPlaybackSubject` in `apps/api/src/segment-access.ts` and call it from `apps/api/src/routes/playback.ts` before the segment is read. Update the one staff-disable assertion in `apps/api/test/library.test.ts`. Do not change `Cache-Control`. Commit it green.

## Phase 5: User Story 3 - Upload lease (P2, F-RT-3)

**Independent test**: `npm test -w @vision/db -- test/uploads.test.ts`

- [ ] T008 [US3] Add a failing test in `packages/db/test/uploads.test.ts`: a second claim after 15 minutes succeeds, and an old unfinished claim is listed for purge. Commit it red.
- [ ] T009 [US3] Add `claimed_at` in `packages/db/migrations/0006_upload_claim.sql` and `packages/db/src/schema.ts`. Compare-and-set the lease in `packages/db/src/repos/uploads.ts`. Finish only on that lease from `apps/api/src/routes/admin-uploads.ts`. Teach `packages/db/src/retention-store.ts` to list an expired lease. Commit it green.

## Phase 6: Polish

- [ ] T010 Run `npm run typecheck`, `npm run lint`, `npm test`, and `npm run e2e:ci`. Record anything that fails outside this diff.
- [ ] T011 Leave F-RT-2, F-RT-5, F-RT-6, and `docs/state-machines.md` unedited.

## Dependencies

T001 before the rest. T002 before T003. T004 before T005. T006 before T007. T008 before T009. T010 last.

## Parallel opportunities

T004 and T006 touch different packages and can be written in parallel. They are still committed as separate red commits so each finding has its own pair.

## Implementation strategy

Changelog first, then F-RT-4, F-RT-1, and F-RT-3. Each pair leaves the suite green except for the next red commit.
