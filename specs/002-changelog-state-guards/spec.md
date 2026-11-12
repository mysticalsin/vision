# Feature Specification: Changelog and state guards

**Feature Branch**: `cursor/vision-changelog-statemachines-2`

**Created**: 2026-11-12

**Status**: Draft

**Input**: User description: "Add a Keep a Changelog from real history. Fold Sentinel's red-team findings on main df6f62c4 into red-then-green fixes. Do not fix F-RT-2, F-RT-5, or F-RT-6."

## User Scenarios & Testing _(mandatory)_

### User Story 1 - A reader can see what is released and what is not (Priority: P1)

A contributor opens the changelog and can tell which work is in the production release and which open pull requests are still pending.

**Why this priority**: The production release and the open pull requests are easy to mix up.

**Independent Test**: Read the changelog. The pending section names pull requests 6, 7, 8 and 9 and says they are not released. Each released line names a commit or a merged pull request on main.

**Acceptance Scenarios**:

1. **Given** main at `df6f62c4`, **When** a reader opens the changelog, **Then** Unreleased lists pull requests 6, 7, 8 and 9 as pending and not released.
2. **Given** the merged history, **When** a reader checks a released line, **Then** that line names a commit or a merged pull request.
3. **Given** the contributing guide, **When** a contributor prepares a pull request, **Then** one line tells them to update the Unreleased section.
4. **Given** this pull request, **When** a reader opens Unreleased, **Then** pull request 10 is listed with 6, 7, 8 and 9, and it is still not released.

---

### User Story 2 - A revoked screening stops on the next segment (Priority: P1)

A viewer who already has a playback grant loses the screening (it is revoked or expires) or a staff member is disabled. The next segment request is refused, and the video bytes are not read.

**Why this priority**: Sentinel F-RT-1. A grant today keeps serving segments until it expires. For native playback that window can be hours.

**Independent Test**: Issue a grant, revoke the screening or disable the staff member, request a segment. The answer is forbidden. The same answer is forbidden when the segment file is already gone, which shows the check happens before the file is read.

**Acceptance Scenarios**:

1. **Given** a live viewer grant, **When** the screening is revoked and a segment is requested, **Then** the answer is forbidden and the file is not the reason for the answer.
2. **Given** a staff grant, **When** that account is disabled and a segment is requested, **Then** the answer is forbidden.
3. **Given** a grant whose time has passed, **When** a segment is requested, **Then** the answer stays forbidden.
4. **Given** a revoked screening, **When** the manifest and the segment are both requested, **Then** both are forbidden with the same answer. The manifest calls the segment rule. It does not keep a second copy.

---

### User Story 3 - A crashed upload can be retried or purged (Priority: P2)

An upload that was claimed and then the worker died is not stuck forever. After a short lease the same upload can be claimed again. The daily purge still sees it when it was never finished.

**Why this priority**: Sentinel F-RT-3. The claim and the done mark are the same field, so a crash looks like success and the purge skips it.

**Independent Test**: Claim an upload and do not finish it. A second claim during the lease fails. A second claim after the lease succeeds. A claim older than the purge cutoff is listed for purge.

**Acceptance Scenarios**:

1. **Given** a claimed upload that was not finished, **When** the lease has passed, **Then** a new claim succeeds and parts can be written again.
2. **Given** that same unfinished upload is older than the purge cutoff and the lease has passed, **When** the purge lists abandoned uploads, **Then** the row is included.
3. **Given** that listed row, **When** another caller claims it before the delete, **Then** the delete leaves the row.
4. **Given** a newer claim, **When** the caller of the older claim releases it, **Then** the newer claim stays.
5. **Given** a claim that is still inside its lease, **When** another caller tries to claim, record a part, or delete the upload, **Then** they are refused.
6. **Given** a finished upload, **When** the lease would have passed, **Then** the row stays finished and is not purged.
7. **Given** an abandoned upload the purge has listed, **When** another caller claims it before the delete, **Then** the purge does not abort that upload's parts.

---

### User Story 4 - An expired sign-in code is not accepted (Priority: P2)

A sign-in code whose window has passed is not marked used. Two overlapping issues of a code for the same person do not leave two live codes.

**Why this priority**: Sentinel F-RT-4. The accept write does not look at the window, and issuing a code is two separate writes.

**Independent Test**: Accept a code at the moment it expires and see that it stays unused. Overlap two issues so the second starts after the first has cleared old codes but before it stores the new one, and see a single open code.

**Acceptance Scenarios**:

1. **Given** an open code, **When** it is accepted at or after its expiry, **Then** it stays unused.
2. **Given** two issues for the same slot that overlap between the clear and the store, **When** both finish, **Then** one open code remains.
3. **Given** a code that is still inside its window, **When** it is accepted, **Then** it is used once.

### Edge Cases

- A segment for a staff preview still requires the account to exist and not be disabled. A change of role, short of disablement, is not part of this check.
- Pull request 8 also edits the segment route, to stop caching the bytes. This change does not touch that cache header.
- Rows already marked finished by the old claim cannot be told apart from real finishes. They stay as they are.
- A claim taken after the list keeps the row and the parts already stored for it. The purge aborts parts only for an id the delete removed.
- `DELETE /api/admin/uploads/:id` uses that same compare-and-set. A live claim is 409 and storage is not touched, so complete after the lease still assembles the parts. Abort runs only after the delete removes the row.
- A demoted admin who is not disabled can still fetch preview segments until the grant expires (R-10-1). A partial unique index on one open sign-in code, excluding admin links, is not added (R-10-3). R-10-6 stays as recorded in the design notes.
- If the multipart abort fails after the row is deleted, the parts stay in storage with no upload row (R-10-7). The DELETE route and the purge both leave one `upload_aborts` row, through `multipart-abort.ts`, and the next retention run retries the abort. One run leases the row, so a second run does not work it at the same time, and the attempt is counted once. The row is cleared when the abort succeeds, storage reports the multipart missing, or the row has had 8 failed attempts or is 7 days old, whichever comes first. A retry warning carries the key prefix, the multipart upload id, and the error class. A drop log carries the upload id, the key prefix, and the reason (`attempts` or `age`) only. The filename segment is not logged. Privacy erase deletes a row by the uploading user's id, not by the key. Video delete removes rows under that video's id. No storage lifecycle rule is added.
- An emergency admin link is a different purpose and is not part of the sign-in slot batch.
- F-RT-2 (a watch event can land after consent is withdrawn) is not fixed here. The failing test is specified below and is not added to the suite.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: The changelog MUST follow Keep a Changelog and MUST live at the repository root.
- **FR-002**: Every released line MUST trace to a commit on main or to a merged pull request.
- **FR-003**: Unreleased MUST list open pull requests 6, 7, 8, 9 and 10 and MUST say they are not released.
- **FR-004**: The production section MUST identify main `df6f62c4` and MUST point at the deployment record for the live site. It MUST NOT name a Worker version. The deployment record does not contain one.
- **FR-005**: The contributing guide MUST say, in one line, that every pull request updates the Unreleased section.
- **FR-006**: A segment request MUST re-check that a staff account is still present and not disabled, or that the viewer's screening is still live and still lists the video, before any file is read. Cost is one database read per segment. The manifest subject check MUST call that same function. `playback.ts` MUST NOT keep a second copy of the rule.
- **FR-007**: The segment cache header MUST stay as it is on main. Pull request 8 owns that change.
- **FR-008**: An upload claim MUST be a separate field from the finish time, held as a lease, and taken with compare-and-set. The migration MUST only add a column. Its file is `0008_upload_claim`. Pull request 9 owns `0006_problem_room` and `0007_synthetic_origin`. The pending-abort table is `0009_pending_upload_abort`. Apply `0008` and `0009` before that code deploys.
- **FR-009**: After the lease, the same unfinished upload MUST be claimable again, and the purge MUST be able to see it. The delete MUST itself require `completed_at` unset and (`claimed_at` unset or the lease expired), so a claim taken after the list is not removed. The purge and `DELETE /api/admin/uploads/:id` MUST abort stored parts only for a row that delete removed. A live claim MUST be left in place, parts included, and complete after the lease MUST still succeed. A multipart that storage has already dropped MUST be a conflict, not an internal error. A failed abort after the row is gone MUST be stored in `upload_aborts` by one shared module and retried by the next retention run. A retry MUST lease the row, count one attempt for that lease, and MUST NOT run alongside another run's lease of the same row. The retry log MUST carry the upload id, the error class, and the key prefix, and MUST NOT carry the filename. After 8 failed attempts or 7 days, whichever comes first, the run MUST log only the upload id, the key prefix, and the reason, then delete the row. The object key MUST remain on the row only while a later retry will use it. Two overlapping retention runs MUST NOT both abort the same row or count two attempts. Privacy erase MUST delete `upload_aborts` rows by the uploading user's id and MUST NOT match the key. Video delete MUST remove rows under that video's id.
- **FR-010**: A finished upload MUST NOT be reopened by a later claim or by the purge. Releasing a claim MUST clear only the claim time that caller holds.
- **FR-011**: Accepting a sign-in code at or after its expiry MUST leave it unused.
- **FR-012**: Issuing a sign-in code MUST clear the old codes in that slot and store the new code as one store operation.
- **FR-013**: F-RT-2, F-RT-5 and F-RT-6 MUST NOT be changed on this branch.
- **FR-014**: `docs/state-machines.md` MUST NOT be edited. Pull requests 8 and 9 already change it. New machines and residual risks are recorded in the design notes.

### Key Entities

- **Changelog entry**: A released change or a pending pull request.
- **Playback grant**: A signed capability. Each segment re-reads whether that person may still watch.
- **Upload claim**: A lease (`claimed_at`) distinct from the finish time (`completed_at`).
- **Sign-in code slot**: One purpose, one email, one screening or none.

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-001**: A reader can name the pending pull requests 6, 7, 8, 9 and 10 from the Unreleased section and see that they are not the production release.
- **SC-002**: Every released bullet names a commit or a merged pull request.
- **SC-003**: After a revoke or a disable, the next segment is forbidden in every covered case, including when the file is already gone.
- **SC-004**: A crashed claim can be taken again after the lease in every covered case, and an old unfinished claim appears in the purge list.
- **SC-005**: An accept at expiry leaves the code unused in every covered case, and an overlapped issue leaves one open code.
- **SC-006**: Each finding has one commit that adds a failing test and a later commit that makes that test pass.

## Assumptions

- The deployment record describes the live site. It does not name a Worker version. The changelog points at that record and does not add one. No live request is made.
- Re-checking the subject costs the same one indexed read as comparing a revocation epoch, and it does not change the grant format. That is the cheaper change. The per-segment cost is that one read.
- The upload lease is 15 minutes. A finish compares the lease it took, so a later claim cannot be closed by the first caller.
- Sentinel F-RT-2 stays with pull request 7. The test spec is in `contracts/consent-race.md`. It is not committed as a failing test.
- F-RT-5 stays with pull request 8. F-RT-6 stays with pull request 9.
- Spec Kit templates were read from `cursor/vision-speckit-pilot`. The `.specify/` tree is not copied, because pull request 9 adds it.

## F-RT-2 test spec (not implemented)

Name: `recordEvent.does_not_store_after_withdrawal_commit`.

Setup: a viewer with a current Allow receipt, and one stored play from that period. After the route has read Allow and before the event insert commits, a withdrawal receipt is committed with a later decision time.

Action: record a play dated after that withdrawal.

Expected: no new watch event and no change to the watch totals. The earlier play remains.

On main the route check is outside the insert, so this fails. Pull request 7 re-reads the receipt inside `recordEvent` and still inserts in a later batch, so a narrower gap remains. This branch does not add the test and does not change those files.
