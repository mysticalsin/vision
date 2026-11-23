# Data Model: Consent and watch-history erasure

No new table, column, or migration. The rule changes which rows a denial deletes.

## Viewer

- **Table**: `viewers`
- **Identity**: `id`. Unique `(share_id, email)`. One row is one person on one screening.
- **Fields that matter here**: `share_id`, `email`, `first_verified_at`, `last_seen_at`.
- **On denial**: The row stays. `last_seen_at` becomes the deny time, in the same batch as the receipt and the deletes, scoped to this `viewer_id`. An in-flight watch must not move it to the in-flight time. A repeated denial does not move it again.
- **Validation**: A choice record references `viewer_id`. A denial for an unknown viewer still fails the existing foreign key. This slice does not add a check.

## Choice record

- **Table**: `viewer_consents`
- **Identity**: `id` from `newId(decided_at)`.
- **Fields**: `viewer_id`, `analytics` (boolean; allow is 1, denial is 0), `policy_version`, `decided_at`.
- **Lifecycle**: Append-only. The latest row for `policy_version = viewer-analytics-v1`, ordered by `decided_at` then `id`, is the choice. An older policy version is not a current choice.
- **Transitions**:
  - No current row, or only an older policy → undecided. Watches are not stored.
  - New row with `analytics` true, and it is not a repeat of the latest row → allowed. Existing watch history stays.
  - New row with `analytics` false, and it is not a repeat → refused. That viewer's watch events and totals are deleted in the same batch as this insert. The batch order is receipt, erasure audit, delete `view_events`, delete `view_stats`.
  - Repeat of the latest `policy_version` and `analytics` → no insert and no delete.
- **Validation**: `policy_version` must be the current wording before `recordConsent` is called (existing route check). This slice does not relax it.

## Watch event

- **Table**: `view_events`
- **Identity**: `id`
- **Fields**: `share_id`, `viewer_id`, `video_id`, `type` (`open`, `play`, `progress`, `complete`), `position_ms`, `watched_ms`, `created_at`.
- **On denial**: Every row with this `viewer_id` is deleted.
- **Write rule, unchanged**: An insert is `INSERT ... SELECT ... WHERE latestAnalyticsSql = 1`, in the same batch as the total upsert and the `last_seen_at` update.

## Watch total

- **Table**: `view_stats`
- **Identity**: primary key `(share_id, viewer_id, video_id)`
- **Fields**: `opens`, `plays`, `watched_ms`, `max_position_ms`, `completed`, `last_at`.
- **On denial**: Every row with this `viewer_id` is deleted.
- **Write rule, unchanged**: `viewStatUpsert` and `upsertViewStat` take a required `when` SQL predicate. `recordEvent` passes `latestAnalyticsSql = 1`. Counter tests pass `sql\`1\``. There is no call that omits `when`.

## Question

- **Table**: `share_questions`
- **On denial**: Not deleted. A question the viewer asked before the denial remains.

## Erasure audit

- **Table**: `audit_log` (existing). No new column.
- **Written by**: `auditInsert`, as the second statement of the denial batch.
- **Action**: `viewer.watch_erasure`.
- **Actor**: `actor_type = viewer`, `actor_id` = SHA-256 hex of `viewer_id`. Not the raw id. Not the email.
- **Target**: `target_type = viewer`, `target_id` = the same hash.
- **Metadata**: JSON `{ viewerIdHash, viewEvents, viewStats }`. The counts are SQL subqueries evaluated in that statement, before the deletes. `ip_prefix` stays null.
- **Time**: `created_at` is the denial's `decided_at`.
- **When it is absent**: Allow does not write it. A repeated denial returns before the batch and does not write another. If the insert fails, the batch rolls back, so this row, the new receipt, and the deletes are all absent.
- **Not a substitute for** `privacy.erase`, which anonymises the person and keeps aggregate totals. This rule does not call it.

## What is not watch history

`viewer_sessions`, `otp_challenges`, `notifications`, and `share_recipients` are not deleted by this rule. `audit_log` gains the erasure row above and is not otherwise changed. Admin privacy erase (`privacy.erase`) is a different operation.
