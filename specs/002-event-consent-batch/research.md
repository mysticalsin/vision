# Research: Consent and watch-history erasure

## Decision: Erase inside `recordConsent`, and only on a new denial

**Rationale**: The route already records every choice through `recordConsent`. Putting the erasure there means Allow, Deny, and a repeated choice share one gate: the identical-choice return. A new denial is the only path that erases. A repeated denial returns before any write, which matches FR-004. Allow never reaches the deletes, which matches FR-003.

**Alternatives considered**: A second function called by the route after `recordConsent`. Rejected: two calls can commit apart, and a later caller can record a denial and forget the erasure. The task also asks for one function and one rule. Reusing `privacy.erase` was rejected: that anonymises the person, deletes questions and choice records, and keeps aggregate totals. Rule B deletes this viewer's watch events and totals and leaves the person, the questions, and the choice records.

## Decision: One D1 batch, receipt statement first, then the audit, then the two deletes

**Rationale**: D1 runs `db.batch` as one transaction, so other statements cannot land between the receipt and the deletes. The receipt is the first statement so the safe order is still there if the statements are ever run one after another: once the denial is the latest row, `latestAnalyticsSql = 1` is false and `recordEvent` cannot insert. The deletes then remove anything stored before the denial, including a play that committed first. The other order (delete, then a separate receipt insert) lets `recordEvent` insert in the gap and leaves that row behind, because nothing deletes again. The test runs those statements with a real gap after the receipt and asserts the receipt is first, so reversing the array fails the test.

**Alternatives considered**: Delete first, then insert the receipt, as separate commits. Rejected: the in-flight play reappears. Delete only, and rely on the fast-path allow check inside `recordEvent`. Rejected: that check already happens before `db.batch`, which is the gap PR #7 closed with the predicate. The predicate stays; it is not a substitute for the erasure.

## Decision: Record the erasure with `auditInsert` in that same batch, and roll it all back if the audit insert fails

**Rationale**: `audit_log` already stores actor, action, target, JSON metadata, and `created_at`. No new table. The row's actor id and target id are `sha256Hex` of the viewer id, never the raw id or the email. Metadata is `viewerIdHash`, `viewEvents`, and `viewStats`. `created_at` is the denial time. The counts have to be true inside the transaction, so the metadata is a SQL `json_object` whose subqueries count `view_events` and `view_stats` after the receipt and before the deletes. `auditInsert` gains an optional `metadataSql` for that expression. A plain object would have to be counted in an earlier query, and a play could commit in between. The audit insert is the second statement. If it fails, D1 rolls the receipt and the deletes back with it. The denial has not been recorded, so the identical-choice return does not swallow a retry, and the next call erases. That is the same "stand or fall together" rule `privacy.erase` already uses for its audit row.

**Alternatives considered**: Write the audit after the batch, and ignore a failure so the erasure still stands. Rejected: the receipt would already be committed, and a repeated denial returns before any write, so the missing audit would never be retried. A new table for erasure events. Rejected: `audit_log` already has the columns. Putting the raw viewer id in `actor_id`, as `viewer.verify` does. Rejected: this record must not keep the identifier. Counting in JavaScript before `db.batch`. Rejected: that count can miss a play that commits before the batch, and the audit would under-report the rows the deletes remove.

## Decision: Delete by `viewer_id` only

**Rationale**: `viewers` is unique on `(share_id, email)`. A viewer id is one person on one share. `view_events` and `view_stats` for that id are that viewer's watch history on that share. Other viewers have other ids, so their rows stay (FR-007). The same email on another share is another viewer id and is not selected.

**Alternatives considered**: Also filter by `share_id` after a lookup. It matches the same rows and adds a read before the batch. Not needed for correctness. Deleting every row for the email was rejected: that would cross screenings.

## Decision: A denial sets `viewers.last_seen_at` to the deny time

**Rationale**: The earlier visit time is part of the watch history rule B erases. The column stays on the viewer row and stays `NOT NULL`, so staff lists can still order by it. The denial batch sets it to the same time as the consent receipt. That time is the consent event, not an earlier visit. The in-flight event's `last_seen_at` update is guarded by `latestAnalyticsSql = 1`, so a play that loses the race does not move it to the in-flight time. A repeated denial returns before the batch and leaves the time where the first denial put it.

**Alternatives considered**: Leave the earlier visit time in place. That keeps history the notice says is erased, and staff would still show it. Setting it to NULL was rejected: the column is `NOT NULL`, and a NULL write would abort the denial batch. Setting it back to `first_verified_at` was rejected: that is still an earlier visit time.

## Decision: Leave the shipped guards in place

**Rationale**: Dedupe is the early return in `recordConsent`. The allow budget exemption is the `if (body.analytics)` check before `enforceConsentLimit` in `POST /consent`. The event batch re-checks `latestAnalyticsSql`. `viewStatUpsert` and `upsertViewStat` already require `when`. None of these need a new shape for rule B. Touching them would risk the protections this slice is required to keep.

**Alternatives considered**: Fold the rate-limit exemption into `recordConsent`. Rejected: the limit is a route concern, the erasure is a storage concern, and moving it is a wider change than the rule needs.
