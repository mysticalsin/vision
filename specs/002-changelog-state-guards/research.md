# Research: Changelog and state guards

## Decision: Changelog sources

**Decision**: Released sections come from `git log --first-parent` on main and merged pull requests 1 to 5. Unreleased lists open pull requests 6 to 9. The `df6f62c4` section points at the deployment record for the live site and does not name a Worker version.

**Rationale**: The deployment record describes the live site and does not contain a Worker version. Naming one would be an unverified deployment fact. No request is sent to the live site.

**Alternatives considered**: A semver section per merge. Rejected: `package.json` stays `0.1.0` and was not bumped per merge.

## Decision: Re-check the subject, do not add a revocation epoch

**Decision**: Each segment calls the same subject rule the manifest already uses: one read of the staff row, or one join of the screening, the viewer, and the video. Forbidden before the file is read.

**Rationale**: A revocation epoch stored in the grant still needs one indexed read per segment to compare the current epoch, and it needs a new column plus a new grant claim. The re-check is one indexed read and leaves the grant format alone. That is the cheaper change per request. The cost is one D1 read per segment, on top of the file read that already happens.

**Alternatives considered**: Calling the full manifest authorisation, which also re-reads the published version and the admin role. Rejected for this finding: it is a second read, and pull request 8 already does that on its own branch together with the cache-header change. This branch does not take that extra read and does not change `Cache-Control`.

## Decision: Lease column, not a second table

**Decision**: Add nullable `uploads.claimed_at` in `0007_upload_claim.sql`. Claim sets it only while `completed_at` is null and the previous lease is missing or older than 15 minutes. Finish and release both compare-and-set on the claim time this caller holds. The purge lists unfinished rows whose `created_at` and `claimed_at` (when set) are older than the cutoff. The delete repeats that rule with the lease: `completed_at` null, and `claimed_at` null or at least 15 minutes older than the clock passed into the delete.

**Rationale**: The task asks for a distinct claim and an additive migration. The purge cutoff is the existing `before` argument, so the retention interface does not grow a new clock parameter. A live lease is newer than a 7-day cutoff, so a finish in progress is not purged. A crashed claim older than the cutoff is listed.

**Alternatives considered**: Replacing `completed_at` with a status string. Rejected: that rewrites every reader. A separate claims table. Rejected: one row already exists.

## Decision: Abort parts only after the guarded delete

**Decision**: `deleteAbandonedUploads` returns the ids its `DELETE … RETURNING` removed. The purge aborts a multipart only for those ids, after that delete. A claim taken between the list and the delete keeps its row and its parts.

**Rationale**: Aborting every listed id first drops parts for a row the guarded delete then leaves in place. Returning the deleted ids keeps one delete statement. Re-checking each row before the abort is a second read and still loses if the claim lands between that read and the abort.

**Alternatives considered**: Abort, then delete, and ignore a skipped id. Rejected: the parts are already gone. One delete per id so a count of 0 or 1 says which row went. Rejected: a run may list 100 uploads, and the purge budget is one delete per batch.

## Decision: Sign-in accept checks the window, and issue is one store call

**Decision**: `consume` updates a row only when it is unused and `expires_at` is still ahead of the time passed in. `issueOtp` calls one store method that clears the slot and inserts the new row before it returns.

**Rationale**: `verifyOtp` reads the clock once and refuses an already-expired code before `consume`. The store still accepts a time that is not inside the window. That is the edge the finding names, and a direct store test shows it. Two issues can both leave a row open when the second runs after the first clear and before the first insert. One store method removes that gap in the caller. The database batch is one round trip. This repository's own retention comment says D1 batches are not a general transaction against other batches. If a concurrent test on local D1 still shows two open rows, that residual is recorded rather than papered over with a unique index that would also constrain admin links.

**Alternatives considered**: A partial unique index on open staff and viewer codes. Not done in this change. It is the follow-up if the batch is not enough under concurrency, and it must exclude `admin_link` because more than one unused emergency link is allowed.

## Decision: What is not changed

**Decision**: F-RT-2 is specified in `contracts/consent-race.md` and not coded. F-RT-5 and F-RT-6 are left on pull requests 8 and 9. The state-machine inventory file is not edited.

**Rationale**: The follow-up says those three are owned elsewhere, and the inventory file is already on two open pull requests.
