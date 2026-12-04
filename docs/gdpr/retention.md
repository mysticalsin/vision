# Retention

What Vision deletes, when, and how. Source of truth: `packages/core/src/retention.ts` (rules) and `packages/db/src/retention-store.ts` (queries). If this page disagrees with them, the code wins.

## How it runs

- A cron trigger runs the job daily at **03:00 UTC** (`"crons": ["0 3 * * *"]` in `apps/api/wrangler.jsonc`). It does not run in the `dev` and `e2e` environments.
- Each job works in batches of **500 rows**, up to **80 batches per job per run** (40,000 rows). There are 11 jobs of that kind, plus one settings read and at most 8 list/delete statements for abandoned uploads: **889** when no multipart is retried. A run that retries pending aborts adds at most 9 statements (a capped drop, a lease, up to three finish statements, and one remember-insert per batch), so those earlier jobs can reach **898**. The buyer purge reserves **10** more, so the hard stop is **908**. Three audit statements follow. The worst case with storage before scope decisions is **911**, and a run without storage stays at **902**. Scope decisions are one more job of at most 80 batches after that buyer reserve, so the counted worst case is **991**. A buyer statement that would pass 908 is not started. The scope-decision batches are not inside that hard stop. Erasure is a separate request and is not under this cap. A bigger backlog drains over the following days.
- A failing table is logged by name (`retention.failed`, with the error class only) and skipped. The others still run. The run then fails so the cron history shows it. The next run retries.
- Logs carry table names and counts, never row content (`retention.done`).
- Each run also writes one `audit_log` row, action `retention.run`: start, end, outcome (`ok` or the error class), and purged counts per table. The row has no buyer body, address, or id. A skipped or overdue buyer purge is stored as `Error`. The row ages out with the audit log. It holds no personal data, so erasure does not apply.
- `RETENTION_PURGE` is a plain Worker var. Leave it unset and the purge runs. Set it to `off` to skip the scheduled purge and log `retention.skipped`. Set it to `dry-run` to log the counts and delete nothing. Deleting a row cannot be undone, so `off` is the way to stop the job. The purge itself stays within 908 statements before scope decisions. After the job (or after a skipped purge), `recomputeAll` runs in the same invocation; failures are logged as `scope.recompute_failed` with counts, not messages. D1 allows 1000 queries per invocation on Workers Paid and 50 on the Free plan (https://developers.cloudflare.com/d1/platform/limits/).
- Check it: `cd apps/api && npx wrangler tail vision --search retention`.

## The rules

| Data (table) | Deleted when | Default |
|---|---|---|
| Sign-in codes and admin links (`otp_challenges`) | Created more than 24 hours ago | 24 hours |
| Staff sessions (`sessions`) | Absolute expiry reached, or not seen for the idle limit | 7 days absolute, 8 hours idle |
| Viewer sessions (`viewer_sessions`) | `expires_at` reached: the screening's end or 7 days, whichever is first | up to 7 days |
| Rate-limit counters (`rate_limits`) | Window started more than 24 hours ago (keys can hold email addresses and network prefixes) | 24 hours |
| Dev outbox (`dev_outbox`) | Created more than 7 days ago. Development and e2e only. | 7 days |
| Viewing events (`view_events`) | Older than the retention setting | **24 months** |
| Audit log (`audit_log`) | Older than the retention setting | **24 months** |
| Read notifications (`notifications`) | Read more than 90 days ago. **Unread ones are kept.** | 90 days |
| Viewers (`viewers`): email and domain | The screening **ended** (expired or revoked, whichever came first) more than `retentionMonths` ago. The row is **anonymised**, not deleted: email becomes `erased:<viewer id>`, domain becomes `erased`. | **24 months** after the screening ended |
| Invited addresses (`share_recipients`) | Same rule: the screening ended more than `retentionMonths` ago. Deleted. | **24 months** after the screening ended |
| Viewer sessions of ended screenings (`viewer_sessions`) | Same rule. (Sessions normally die within 7 days; this also removes sessions of a screening that was revoked.) | **24 months** after the screening ended |
| Abandoned uploads (`uploads`): the row, with the file name, and its R2 multipart upload | Started more than 7 days ago and never completed, and not held by a live claim. The row is deleted first. A failed abort is stored in `upload_aborts` and retried, then dropped after 8 failures or 7 days. At most 80 abandoned rows and 20 retries per run. Completed uploads are not touched: their file name belongs to a video. | 7 days |
| Buyer questions (`share_questions`) | `created_at` is older than 90 × 24 hours. The row is deleted fully: body, answer, and the index entries for `idx_share_questions_share_id_created_at` and `idx_share_questions_viewer_id`. Answering does not move the clock. | 90 × 24 hours |
| Calculator entries (`assumption_entries`) and opens (`calculator_opens`) | `first_stored_at` is older than 90 × 24 hours. The value, the unit, and the open mark are deleted fully. Replacing a number does not move the clock. | 90 × 24 hours |
| Champion-brief text (`champion_briefs`) | `first_stored_at` is older than 90 × 24 hours. The body is deleted fully. Editing the draft does not move the clock. | 90 × 24 hours |
| Scope decisions (`scope_decisions`): location, team and Power BI inputs | `computed_at` is older than 902 days. That column is the decision time. The table has no created column. A row at exactly 902 days is kept. One a second older is deleted. The inputs and the result go with the row. | **902 days** |

The buyer clock row (`buyer_content_clock`) holds the kind, the key, and `first_stored_at` only. It is deleted in the same batch as its content, and a clock whose content was never saved, or is already gone, is deleted once that clock is older than 90 × 24 hours. A clock that still has its content stays until that content is deleted. Erasure deletes the clock with the content. These tables are not in `search_fts`. This slice stores no R2 object for them. In short: buyer questions, calculator entries, and champion-brief text are deleted fully after 90 × 24 hours.

A leftover whose first-stored time is older than 90 days plus 24 hours is logged as `retention.overdue` (concern, leftover count, oldest time) and the run fails. The log has no question body, answer, value, or brief text. If the earlier jobs have already issued more than 898 statements, the buyer purge does not start and those earlier deletes stay.

### The retention setting

One setting, `retentionMonths`, drives viewing events and the audit log. Admin portal: **Settings** > **Retention**. Allowed range 1 to 60 months. A missing or out-of-range stored value falls back to 24. A month is counted as 30.44 days (365.25 / 12). Changes are audited (`settings.update`) and apply at the next daily run. A shorter setting deletes older rows at that run.

### Extending a screening after the purge

The purge is not undone. If a screening that ended more than the retention period ago is extended later (`share.extend` lifts a lapsed or revoked screening), its viewers stay anonymised and its invite list stays deleted. New viewers are recorded as usual.

### What stays

- **Aggregate totals** (`view_stats`: opens, plays, watch time, furthest point, completion per viewer per video) are kept when events are deleted and when the viewer is anonymised. Totals carry no timeline and, after anonymisation, no address. The screening's headline numbers do not change.
- Screenings, their items, and the library itself.

## Not purged by the daily job

These stay until someone deletes them:

| Data | Why it matters | What ends it |
|---|---|---|
| Viewers and invited addresses of a screening that **never ends** (no expiry, not revoked) | The screening is still live, so its audience is still in use | Revoke or let it expire, then the rule above applies; or a privacy erase |
| `shares` (title, personal message) | The message can name people | Not deleted automatically |
| Staff `users` rows | Needed for ownership and audit | Manual, see [dsar-procedure.md](dsar-procedure.md) |

Viewing **events** are deleted after the retention period whether or not the screening ended. For a screening that never ends the viewer's address stays with the live screening; the privacy notice says viewing activity is deleted after 24 months, and that holds for events, which are the activity. Prefer an expiry date when creating screenings for customers.

## Deleting a video

Deleting a video (admin) removes its metadata and its R2 files, and keeps a tombstone row so screenings show "no longer available". Share items stay. Search chunks and vectors are removed. R2 deletion is permanent: there is no restore.

## Backups

D1 Time Travel keeps 30 days of history. A live delete does not remove that backup copy, so "deleted fully" does not cover the backup window. A restore brings back rows the job deleted, up to 30 days back. Do not serve the restored database until the buyer-content purge has been applied again and every erasure since the bookmark has been applied again. The daily job also runs on its own at 03:00 UTC. See [runbook.md](../runbook.md#backups).

## Erased viewers and analytics

An erase deletes that person's viewing events. Period analytics are computed from events, so counts for past periods can go down after an erase. The analytics page says so. Totals in `view_stats` and the per-screening headline numbers do not change.
