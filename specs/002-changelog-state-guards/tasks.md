# Tasks: Changelog and state guards

**Input**: Design documents from `/specs/002-changelog-state-guards/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/

**Tests**: Required. A failing test commit precedes each fix commit. One red commit and one green commit per finding, plus the changelog.

## Format: `[ID] [P?] [Story] Description`

## Phase 1: Setup

- [x] T001 Record this spec directory under `specs/002-changelog-state-guards/` without copying `.specify/`

## Phase 2: User Story 1 - Changelog (P1)

**Independent test**: `npm test -w @vision/core -- src/changelog.test.ts`

- [x] T002 [US1] Add a failing test in `packages/core/src/changelog.test.ts` that requires Unreleased pull requests 6 to 9, `df6f62c4`, `6d7ebfac`, and an Unreleased line in `CONTRIBUTING.md`. Commit it red.
- [x] T003 [US1] Add `CHANGELOG.md` and one line in `CONTRIBUTING.md`. Commit it green.

## Phase 3: User Story 4 - Sign-in code (P2, F-RT-4)

**Independent test**: `npm test -w @vision/db -- test/otp-store.test.ts` and `npm test -w @vision/core -- src/otp.test.ts`

- [x] T004 [US4] Add failing tests: consume at expiry leaves `consumed_at` null (`packages/db/test/otp-store.test.ts`, `packages/core/src/otp.test.ts`); two overlapped issues leave one open code (`packages/core/src/otp.test.ts`). Commit them red.
- [x] T005 [US4] Make `consume` require `expires_at > at` in `packages/db/src/otp-store.ts` and the memory store. Make `issueOtp` call `replaceActive` in `packages/core/src/otp.ts` and `packages/core/src/ports.ts`. Commit it green.

## Phase 4: User Story 2 - Segment subject (P1, F-RT-1)

**Independent test**: `npm test -w @vision/api -- test/segment-access.test.ts`

- [x] T006 [US2] Add failing tests in `apps/api/test/segment-access.test.ts`: a revoked screening and a disabled staff account forbid the next segment, including when the segment file is gone. Commit them red.
- [x] T007 [US2] Add `assertPlaybackSubject` in `apps/api/src/segment-access.ts` and call it from `apps/api/src/routes/playback.ts` before the segment is read. Update the one staff-disable assertion in `apps/api/test/library.test.ts`. Do not change `Cache-Control`. Commit it green.

## Phase 5: User Story 3 - Upload lease (P2, F-RT-3)

**Independent test**: `npm test -w @vision/db -- test/uploads.test.ts`

- [x] T008 [US3] Add a failing test in `packages/db/test/uploads.test.ts`: a second claim after 15 minutes succeeds, and an old unfinished claim is listed for purge. Commit it red.
- [x] T009 [US3] Add `claimed_at` in `packages/db/src/schema.ts` and the upload-claim migration. Compare-and-set the lease in `packages/db/src/repos/uploads.ts`. Finish only on that lease from `apps/api/src/routes/admin-uploads.ts`. Teach `packages/db/src/retention-store.ts` to list an expired lease. Commit it green. The migration file is `0008_upload_claim.sql` after T037.

## Phase 5b: Sentinel follow-up on the upload lease

- [x] T012 [US3] Add a failing test that `deleteAbandonedUploads` skips an id claimed after `listAbandonedUploads`. Commit it red.
- [x] T013 [US3] Make `deleteAbandonedUploads` require an unfinished row whose claim is missing or expired. Pass the clock from `packages/core/src/retention.ts`. Commit it green.
- [x] T014 [US3] Add a failing test that releasing an older claim leaves a newer claim. Commit it red.
- [x] T015 [US3] Scope `releaseCompletion` to the caller's claim time in `packages/db/src/repos/uploads.ts` and `apps/api/src/routes/admin-uploads.ts`. Commit it green.
- [x] T016 [US3] Add a failing test that the applied migration is `0007_upload_claim`. Commit it red. T037 moves the assertion to `0008_upload_claim`, then `0009_pending_upload_abort`.
- [x] T017 [US3] Rename the migration file and the journal tag to `0007_upload_claim`. Commit it green. T037 renames that file to `0008_upload_claim`.
- [x] T018 [US1] Add a failing assertion that Unreleased links pull request 10. Commit it red.
- [x] T019 [US1] Add pull request 10 to the Unreleased section of `CHANGELOG.md`. Commit it green.
- [x] T020 [US3] Add a failing test that a purge does not abort the multipart of an upload claimed after `listAbandonedUploads`. Commit it red.
- [x] T021 [US3] Abort a multipart only for an id `deleteAbandonedUploads` removed. Commit it green.
- [x] T022 [US2] Make `authorizeManifest` call `assertPlaybackSubject` and delete the copied subject check in `playback.ts`. The revoked-screening test asks for the manifest and the segment.
- [x] T023 [US3] Assert the purge records the delete before any abort. Record R-10-7 in the spec: a failed abort leaves the multipart with no row. No lifecycle rule.
- [x] T024 [US1] The changelog points at the deployment record and does not name Worker version `6d7ebfac`. That id is not in the deployment record.
- [x] T025 [US2] `authorizeSubject` calls `assertPlaybackSubject`. The copied subject check stays deleted. The revoked-screening test asks the manifest and the segment.
- [x] T026 [US3] Log `retention.uploadAbortFailed` with the key prefix (no filename segment), multipart upload id, and error class when the abort fails after the delete. No lifecycle rule. L-4, a second local-D1 purge test, stays the next slice: `uploads.test.ts` already covers the delete skip on local D1.
- [x] T027 [US3] Add a failing test: with a live claim, `DELETE /api/admin/uploads/:id` returns 409, `abortMultipart` is not called, and complete after the lease succeeds. Add a guard that fails if the abort runs while the row is still there. Commit it red.
- [x] T028 [US3] Delete the row first with `deleteIncomplete` (`DELETE … RETURNING`, incomplete and no live claim). Abort storage only when that delete removes the row. A multipart storage has already dropped is a conflict from complete, not an internal error. Commit it green.
- [x] T029 [US3] Add a failing test (D-1): when `abortMultipart` throws after `DELETE /api/admin/uploads/:id` removes the row, a pending-abort record exists, the filename is absent from the log, and the next retention run clears the record both when the retry abort succeeds and when storage reports the multipart missing. Pin the R2 missing-upload error as a plain `Error` whose message contains the fixed sentence, because the binding does not expose `NoSuchUpload`. A non-missing storage error on complete stays 500, the claim is released, and the answer is not 409. Commit it red.
- [x] T030 [US3] Add local migration `0009_pending_upload_abort` (no remote apply; it was `0008` before T037). One module, `packages/core/src/multipart-abort.ts`, remembers a failed abort for both the DELETE route and the purge, and the retention run retries it. Logs stay `uploadId`, error class, and `keyPrefix`. No lifecycle rule. Commit it green.
- [x] T031 [US3] Checked `onError` / `loggableError`. Unhandled messages are still logged. The R2 missing-upload error observed here does not contain a key or a filename, and query failures are already reduced to the driver message. No sanitizer added.
- [x] T032 [US3] Failing tests (R-10-8): a pending abort is dropped after 8 failed attempts or 7 days, logging only the upload id, the key prefix, and the reason; two overlapping retries abort a row once and count one attempt; privacy erase and video delete remove the matching `upload_aborts` rows; the retention statement count includes retries and remember-inserts and stays within 898. Commit it red.
- [x] T033 [US3] Fold `attempts` and `claimed_at` into unreleased `0009_pending_upload_abort` (no remote apply). The cap, the lease, and the drop log live in `multipart-abort.ts`. Privacy erase and video delete call the same row removal. Recount the upload job so 880 + 1 settings read + at most 17 upload statements = 898. Commit it green.
- [x] T034 [US3] Separate tests: the 8th failed attempt, and age 7 days. Each deletes the row. The drop log is only `uploadId`, `keyPrefix`, and the reason, with no filename. The key stays only while a later retry can still use it. Two overlapping retention runs: only one aborts and counts the attempt. `0008` and `0009` must be applied to production before this code deploys.
- [x] T035 [US3] Failing tests (R-10-9): a pending abort whose key `safeFilename` built from an address-bearing filename is removed when that owner is erased, a different person leaves it, and video delete still clears one by video id. The owner is an internal user id set at insert, never the email. T038 also matches that safe form when the subject is not the owner. Commit it red.
- [x] T036 [US3] `owner_id` is in unreleased `0009`. `abortOrRemember` stores the uploading user id. Erase deletes by that id. Video delete stays by video id. Commit it green.
- [x] T037 [US3] Pull request 9 now owns `0007_synthetic_origin`. Renumber this branch: `0007_upload_claim` becomes `0008_upload_claim`, and `0008_pending_upload_abort` becomes `0009_pending_upload_abort`. The name test fails first. Apply both on a fresh local D1 and on a local D1 that already has main's `0005`. Journal idx 8 and 9, after pull request 9's idx 6 and 7.
- [x] T038 [US3] `POST /api/admin/privacy/erase` for a viewer removes a pending abort whose key `safeFilename` built from a filename that contains that viewer's address, including when other words precede it. The uploader is staff, so the owner delete misses the row. The portal aborts the multipart first and does not write it back when the abort throws. Erasing the staff address stays 409. Commit it green.

## Phase 6: Polish

- [x] T010 Run `npm run typecheck`, `npm run lint`, `npm test`, and `npm run e2e:ci`. Record anything that fails outside this diff. Typecheck, lint, and `npm test` passed (1688 tests). Chromium e2e passed the playback journeys. A later WebKit run matched main `df6f62c4`: `e2e/player.spec.ts:252` (picture-in-picture) is already red on main, and the text "cannot play the video" appears 0 times. The 12 WebKit timeouts from an earlier host run did not reproduce and are not a regression of this pull request.
- [x] T011 Leave F-RT-2, F-RT-5, F-RT-6, and `docs/state-machines.md` unedited.

## Dependencies

T001 before the rest. T002 before T003. T004 before T005. T006 before T007. T008 before T009. T010 last.

## Parallel opportunities

T004 and T006 touch different packages and can be written in parallel. They are still committed as separate red commits so each finding has its own pair.

## Implementation strategy

Changelog first, then F-RT-4, F-RT-1, and F-RT-3. Each pair leaves the suite green except for the next red commit.
