# Contract: Upload claim

Additive column `uploads.claimed_at` (integer, null).

## Claim

`claimCompletion(id, at)` sets `claimed_at = at` when `completed_at` is null and `claimed_at` is null or `claimed_at + 15 minutes <= at`. It does not set `completed_at`. One caller wins.

## Finish

`finishCompletion(id, claimedAt, at)` sets `completed_at = at` when `claimed_at` is still `claimedAt` and `completed_at` is null.

## Release

`releaseCompletion(id)` clears `claimed_at` when `completed_at` is null. It does not clear a finish.

## Parts and delete

While the lease is held, a part write and a delete return false. After the lease, both are allowed again if the upload is unfinished.

## Purge

`listAbandonedUploads(before)` returns unfinished rows with `created_at < before` and (`claimed_at` null or `claimed_at < before`).
