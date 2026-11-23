# Data model: Changelog and state guards

`docs/state-machines.md` on main stays the inventory. This file does not copy it. Pull requests 8 and 9 already edit that file.

## Upload claim

| Field                                                   | Meaning                                                                                                                     |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `completed_at` null, `claimed_at` null                  | Open. Parts and delete are allowed.                                                                                         |
| `completed_at` null, `claimed_at` inside 15 minutes     | Leased. A second claim, a part, and a delete are refused. Storage is not aborted.                                           |
| `completed_at` null, `claimed_at` older than 15 minutes | Lease expired. A new claim may take it. The purge may list it when `created_at` and `claimed_at` are older than the cutoff. |
| `completed_at` set                                      | Finished. Claim, parts, delete, and purge leave it alone.                                                                   |

`claimed_at` is null on every row that exists before the migration. The purge and the admin delete abort stored parts only for a row the guarded delete removed. A live claim keeps the row and its parts.

`upload_aborts` (`0009_pending_upload_abort`, local file only) is the multipart left behind when that abort throws. `0008_upload_claim` adds `uploads.claimed_at`. Pull request 9 owns `0006` and `0007`, so these two files are `0008` and `0009`. Apply both to production before deploying the code that reads them. The row stores the object key only while a later retry will pass it to abort, the storage upload id, and `owner_id` (the uploading user's id, never an email). Logs do not store the key. A retention run leases the row (`claimed_at`) and adds one to `attempts`. The run deletes the row, key included, when the abort succeeds, storage reports the upload missing, `attempts` reaches 8, or `created_at` is 7 days old. The drop log is `uploadId`, `keyPrefix`, and the reason. Privacy erase deletes rows whose `owner_id` is that user's id, and rows whose filename is the safe form of the erased address (`@` is already `-`). It does not read a raw email out of the key. The portal aborts those multiparts before the delete and does not write a failed abort back. Video delete removes rows under that video's prefixes. No lifecycle rule.

## Sign-in code

Accept moves an open row to used only when the accept time is still before `expires_at`. Issue clears every open row in the slot and inserts the new row in one store call.

## Segment subject

Not a stored status. Each segment reads either the staff row (`disabled_at` null and the row exists) or the screening join (not revoked, not expired, video still listed, viewer belongs to it). One of those reads. Then the file.

## Machines seen on main that are not in the inventory

Recorded for the inventory's writers. Not given new reducers here.

| Machine             | Where                                    | States                                      |
| ------------------- | ---------------------------------------- | ------------------------------------------- |
| Notification read   | `packages/db/src/repos/notifications.ts` | unread, read. The first read keeps the time |
| Admin sign-in link  | `packages/db/src/repos/admin-links.ts`   | open, used, expired. One update             |
| Staff sign-in steps | `apps/web/src/routes/sign-in.tsx`        | email, code, signed-in. Client only         |
| Viewer landing      | `apps/web/src/routes/viewer.tsx`         | loading, landing, room, ended, session lost |
| Theme               | `apps/web/src/lib/theme.tsx`             | light, dark, system                         |
| Share compose       | `apps/web/src/routes/screening-new.tsx`  | steps until submit                          |
| Source file         | `packages/db/src/repos/source-files.ts`  | present, removed                            |
| Rate-limit window   | `packages/db/src/rate-limiter.ts`        | counting, reset                             |
| Retention pass      | `packages/core/src/retention.ts`         | one pass per table                          |

## Machines on the open branches (not edited)

| Branch | Machine                  | States                      | Guard                                                                                                  |
| ------ | ------------------------ | --------------------------- | ------------------------------------------------------------------------------------------------------ |
| PR #9  | Champion brief           | draft, released             | Compare-and-set on draft                                                                               |
| PR #9  | Buyer-content clock      | first seen, due, purged     | Daily purge. Edits do not move the clock                                                               |
| PR #7  | Consent allow / withdraw | undecided, allowed, refused | Append-only. A repeat writes no row. The event write re-reads the receipt and still inserts afterwards |
| PR #8  | Version hand-off         | existing                    | A lost compare-and-set does not move the video                                                         |
| PR #8  | Segment authorisation    | existing                    | That branch also re-checks the manifest and sets `private, no-store`                                   |

## Residual risk

| Risk                                                                                                 | Why it stays                                                                                                                                                                                                                                                                                                     |
| ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F-RT-2 consent race                                                                                  | Routed to pull request 7. Test spec only                                                                                                                                                                                                                                                                         |
| Segment `Cache-Control: private, max-age=60`                                                         | F-RT-5, pull request 8                                                                                                                                                                                                                                                                                           |
| Synthetic flag on a real story                                                                       | F-RT-6, pull request 9                                                                                                                                                                                                                                                                                           |
| Staff role change without disablement still serves preview segments until the grant expires (R-10-1) | This check matches the manifest's subject rule: present and not disabled. The published-version and admin-role reads stay on the manifest, and on pull request 8's segment path                                                                                                                                  |
| Old rows with `completed_at` set by a crashed claim                                                  | Indistinguishable from a finish. No backfill                                                                                                                                                                                                                                                                     |
| Two sign-in issues in two concurrent database batches (R-10-3)                                       | One store call closes the gap in the caller. A partial unique index, excluding admin links, is the follow-up if a concurrent batch still leaves two open rows                                                                                                                                                    |
| R-10-6                                                                                               | Not changed in this follow-up. The review left it as a residual alongside the demoted-admin preview and the sign-in index                                                                                                                                                                                        |
| A failed multipart abort after the row is deleted (R-10-7, R-10-8)                                   | The upload row stays gone. `upload_aborts` is what the next retention run leases and retries, once per row. It is deleted after success, a missing upload, 8 failed attempts, or 7 days. The drop log is the upload id, the key prefix, and the reason. A storage lifecycle rule needs approval and is not added |
| Several live viewer sessions for one person and one screening                                        | Writers are on pull requests 7 and 9                                                                                                                                                                                                                                                                             |
| Pipeline continues after a lost processing claim                                                     | Writers are on pull request 8. Stopping the old run needs a workflow generation                                                                                                                                                                                                                                  |
| Inventory file not updated                                                                           | Pull requests 8 and 9 own `docs/state-machines.md`                                                                                                                                                                                                                                                               |
