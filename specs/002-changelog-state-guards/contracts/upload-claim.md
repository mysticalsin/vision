# Contract: Upload claim

Additive column `uploads.claimed_at` (integer, null).

## Claim

`claimCompletion(id, at)` sets `claimed_at = at` when `completed_at` is null and `claimed_at` is null or `claimed_at + 15 minutes <= at`. It does not set `completed_at`. One caller wins.

## Finish

`finishCompletion(id, claimedAt, at)` sets `completed_at = at` when `claimed_at` is still `claimedAt` and `completed_at` is null.

## Release

`releaseCompletion(id, claimedAt)` clears `claimed_at` when it is still `claimedAt` and `completed_at` is null. A newer claim is left in place. It does not clear a finish.

## Parts and delete

While the lease is held, a part write and a delete return false. `DELETE /api/admin/uploads/:id` aborts storage only after that delete removes the row, so a live claim keeps its parts and complete after the lease still succeeds. After the lease, both are allowed again if the upload is unfinished. A multipart storage has already dropped is a conflict from complete, and the claim is released.

## Purge

`listAbandonedUploads(before)` returns unfinished rows with `created_at < before` and (`claimed_at` null or `claimed_at < before`).

`deleteAbandonedUploads(ids, at)` deletes those ids only when `completed_at` is null and (`claimed_at` is null or `claimed_at` is at least 15 minutes before `at`). It returns the ids it removed. A claim taken after the list, and still inside its lease at `at`, stays.

The purge aborts a multipart only for an id that delete returned. It does not abort an id the delete left in place. A failed abort, from the purge or from `DELETE /api/admin/uploads/:id`, inserts `upload_aborts` through one module. The next retention run leases that row, aborts that multipart, and deletes the record when the abort succeeds, storage reports it missing, the attempt count reaches 8, or the row is 7 days old. A second run does not lease a row this run still holds. The retry log is the key prefix, the upload id, and the error class. The drop log is the upload id, the key prefix, and the reason. Privacy erase deletes rows whose owner is that user's id. Video delete removes rows under that video's id.
