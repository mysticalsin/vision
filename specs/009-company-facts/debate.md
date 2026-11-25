# Plan debate: Company facts register

Risk: high. The slice adds migration 0015 and permission checks. Software Factory requires a debate. Three reviewers, at most three rounds.

| Role      | Model       | Round 1 | Round 2 |
| --------- | ----------- | ------- | ------- |
| Optimist  | Claude Opus | OBJECT  | AGREE   |
| Pessimist | GPT         | OBJECT  | AGREE   |
| Realist   | Gemini      | OBJECT  | AGREE   |

CONSENSUS: AGREED (36d52666cf6b578938facab9f3c8da0643f5e975)

Round 2 closed the blocks. No third round.

## Round 1 blocks, and the change that cleared each

- Unverified or overdue facts must not count as ready. `registerFillBlock` returns unverified or overdue unless `verifiedAt` is set and `reviewDueAt` is not before now. A value edit clears `verifiedAt` in the same batch as the revision.
- `/api/bids/facts` was an unknown path and would 404 even for a person with `bid`. `bidAccess` allows that prefix after the `bid` check. Section paths such as `/api/bids/pricing` stay exact.
- A validate call needs a citation the server slices. This slice stores the source. The next slice slices it. The fact value is at most 500 characters so it fits a 500-character citation window.
- Reads and writes of a fact require the owner section or platform admin, and the row's tenant is `local`. Another tenant id is not returned. Rate cards are not copied into a draft by this slice.
- `subject`, `value`, `source` and `owner_section` are non-empty. `instr(source, value) > 0` is not enough on its own, because `instr` of an empty string is 1.
- The migration creates and drops only its two tables. It does not touch `role_sections` or `knowledge_fts`. Numbers 0012, 0013 and 0014 are not files.
- Audit metadata and validation messages do not contain the value or the source. These routes do not log the body.
- A successful later validation sets the field status to filled, so a coverage meter can move. This slice does not render that meter.

## Not adopted

A second tenant system. The app already has one upload tenant, `local`. A negative test inserts another tenant id and expects it to be invisible. That is the check. It is not a new product.

## Failing test, before the fix

`packages/core/src/facts/register.test.ts`

`apps/api/test/facts.test.ts`

`apps/api/test/facts-migration.test.ts`

`apps/web/test/facts-route.test.tsx`

The nav expectation in `apps/web/src/components/shell/nav.test.ts` names Company facts before the item exists.

## Delete

Risk: high. A deletion path plus the permission check. Tony decided: "Add delete for company facts in this version".

| Role      | Round |
| --------- | ----- |
| Optimist  | AGREE |
| Pessimist | AGREE |
| Realist   | AGREE |

CONSENSUS: AGREED (36d52666cf6b578938facab9f3c8da0643f5e975)

- Optimist: the same people who can edit a fact can delete it. The screen asks first, and cancel leaves the fact. One batch is enough. No new table.
- Pessimist: a tombstone would keep the previous value after the fact is gone. That keeps the value the audit is not allowed to store. Hard delete removes the fact and every revision together. The audit row stores ids and time only. If that insert fails, the delete rolls back.
- Realist: the foreign key already cascades revisions when the fact goes, and the batch deletes them explicitly as well. Another tenant id is not deleted. A missing id is 404. Someone with `bid` but not the owner section is 404, the same body as a missing id. `loadManaged` returns that 404. Without `bid`, the route stays 404.

Not adopted: a revision tombstone. The previous value is the thing a later reader must not keep.

## Sign-off

Sentinel:

Inspector:

## Cache re-bind

The reviewed commits are not on any remote branch. After `git fetch origin '+refs/heads/*:refs/remotes/origin/*'`, `git branch -r --contains` found no ref for `9ef3e583`, `cf0cb139`, or `6daa600a`. GitHub returns 422 for each of those SHAs. This section re-creates that debate. It is not those commits, and Devin and Sentinel have not signed this copy.

The decision those commits recorded is pending re-review. Sentinel did not sign this copy. The only Sentinel sign-off on this pull request is the note at `0527baf5`, and that note is conditional on a facts-code delta check of the new head.

pending re-review

The list page re-bind must drop the deleted id from the client facts-list cache and the overdue cache with `setQueryData`. It cancels those reads first, so a payload still in flight cannot put the row back. The detail query stays removed only once its page is gone. The test that pins this fails before the re-bind and passes after it, including 50 repeats.

Not adopted: leaving the list and overdue caches to a refetch alone. That keeps the deleted row on screen until the read returns, and a late payload can restore it.
