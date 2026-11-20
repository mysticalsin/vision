# Tasks: Re-check access on every video segment

**Input**: Design documents from `specs/006-segment-revoke/`

**Prerequisites**: plan.md, spec.md

**Tests**: Tests are required. The failing test commit precedes the production change.

**Organization**: One story, because the three routes share one authorisation function. The cases are separate tests so a mutant that drops one case fails that test.

## Format: `[ID] [P?] [Story] Description`

## Phase 1: Spec

**Purpose**: Record the serving path and the grant checks before any test or fix.

- [x] T001 Write the findings, the three stories, and the requirements in `specs/006-segment-revoke/spec.md`
- [x] T002 Write the live-check decision, the security section, the rollback, and the test plan in `specs/006-segment-revoke/plan.md`
- [x] T003 Point `.specify/feature.json` at `specs/006-segment-revoke`

---

## Phase 2: User Story 1–3 - Refuse a still-valid grant (Priority: P1)

**Goal**: A segment, and a manifest where it still plays, is refused after viewer removal, share expiry, room close, video archive, video delete, and domain-lock removal. The refusal is one status and one body. The other viewer, an invite, and an admin preview of an archived video keep playing.

**Independent Test**: `npm test -w @vision/api -- test/segment-revoke.test.ts`

### Tests

- [x] T004 [US1] Add `apps/api/test/segment-revoke.test.ts`. Synthetic shares, viewers, and videos only. Each denial test asserts 403, the body `{ "error": { "code": "forbidden", "message": "Invalid or expired playback grant" } }`, and `Cache-Control: no-store`, for the segment and both manifests, while `verifyGrant` still accepts the token. Include the passing controls: live cache headers, the other viewer, admin preview after archive, and (once green) the invite exception.
- [x] T005 [US1] Run T004 and commit it red. Save the verbatim vitest output, with the failed and passed counts, as `specs/006-segment-revoke/red-failure.txt`. Result: Test Files 1 failed (1). Tests 10 failed | 2 passed (12). Nine cases received segment 200 with master and rendition already 403. The domain-lock case received 200 for the segment, the master, and the rendition.

### Implementation

- [x] T006 [US1] Widen `viewers.grantContext` with `domain_lock`, the viewer email, and the `share_recipients` count. Same joins. No migration.
- [x] T007 [US1] In `apps/api/src/routes/playback.ts`, call `authorizeManifest` on the segment route before any R2 read. Apply `shareState` and `domainLockAllows` in `authorizeSubject`. Throw one forbidden error, with no `details`, from `grantOf`, `authorizeSubject`, and `authorizeAdminPreview`.
- [x] T008 [US1] Update the two `library.test.ts` cases that expect a segment to keep playing after a disabled user or an archived video. Update attack check D3.c so a revoked grant's segment is 403. Correct the revocation-lag paragraph in `docs/runbook.md` and row 23 in `docs/state-machines.md`.
- [x] T009 [US1] Add the median timing of `findPublished` plus `grantContext` (50 samples, local D1, fail at 30 ms) to the new test file. Write the measured median into `plan.md`. Add the CHANGELOG line. Measured median: 3 ms.

**Checkpoint**: The new file passes. A successful segment is still `private, max-age=60`. A successful manifest is still `private, no-store`.

---

## Phase 3: Mutants and proof

**Purpose**: Show each check is necessary, then prove the head.

- [x] T010 Delete one check at a time, run the new file (and the library characterization for the disabled-user check), restore the check. Record failed and passed counts per mutant in `plan.md`. Do not commit a mutant. The disabled-user kill is the new file's staff test (1 failed, 12 passed). Library characterization was updated in T008 and was not re-run per mutant.
- [x] T011 On the restored head, run `npm run typecheck`, `npm run lint`, `npm test` twice, the new file 50 times, and `e2e/player.spec.ts`, `e2e/share.spec.ts`, `e2e/viewer.spec.ts`. If `a11y.spec.ts:259` appears, record it and do not edit that spec. Results are in plan.md. The a11y spec was not run.
- [x] T012 Confirm `packages/core/src/rate-limit.ts` and `packages/db/src/rate-limiter.ts` are byte-identical to the base. Build the git bundle parts and the manifest under `/opt/cursor/artifacts`. Open the draft pull request.

## Dependencies & Execution Order

T001–T003 before T004. T004 and T005 before T006. T006 before T007. T007 before T008 and T009. T010 after the suite is green. T011 on the final head, with no mutant left in the tree. T012 last.

The rate-limiter files are not a task. They are not edited.
