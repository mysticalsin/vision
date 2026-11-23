# Decision record: retention run audit

**Debate**: Round 7 is AGREED. N2 is accepted there. Full text: `specs/005-retention-audit/debate.md`.

**Risk**: high. Retention and deletion.

**Result**. One audit row per run, counts only. A thrown delete stores the error class and not the message. The scheduled handler returns the promise it passes to `waitUntil`, so the event stays open until that row is written. No second "started" row. When no run is recorded, the retention panel does not say "automated".

**Predicates and cutoff**. Unchanged. `git diff` from main `d5af913a` shows no change to a `created_at <`, `first_stored_at <`, `window_start <`, `read_at <`, or `lt(` purge predicate, and no change to `BUYER_RETENTION_MS` or `STATEMENT_HARD_STOP`. The comparison stays strict `<`. On a fixed clock, a row exactly at the cutoff is kept, and a row one millisecond older is purged. A row one millisecond newer is kept. The 90-day paths use `now - 90 * 24 hours`. The other paths use the cutoff they already had: 24 hours, 7 days, or `retentionCutoff(now, 24 months)`. Test: `apps/api/test/retention-boundary.test.ts`.

**Tenant**. Vision is single-tenant. `share_questions`, `assumption_entries`, `calculator_opens`, `champion_briefs`, and `buyer_content_clock` have no tenant column. A global purge is intended. The buyer deletes stay unscoped. Test: the same file, "the purge is global".

**Audit insert**. `runRetention` awaits `recordRetentionRun` and does not return until that insert settles. Test: `packages/core/src/retention.test.ts`, "does not return until the audit insert has finished". If the insert throws, the run logs `retention.audit_failed` with `errorClassOf` only, throws `RetentionAuditError` (fixed message, no cause, so the database text is not the cron error), and the scheduled handler still runs `recomputeAll` before rethrowing. Test: `apps/api/test/worker.test.ts`, "recomputes access after an audit-insert failure".

**Partial counts**. When batch 1 commits and batch 2 throws, the run fails and the audit count is the committed batch, not zero. The same holds for abandoned uploads. Tests: `packages/core/src/retention.test.ts` and `apps/api/test/retention-batch.test.ts`.

**Skip and overdue**. A budget skip and an overdue backlog are stored as `Error`. They are not `ok`, and they do not get a separate token. Tests: `packages/core/src/retention.test.ts`.

**Reader**. `latestRetentionRun` keeps a row only when `action` is `retention.run`, `actor_type` is `system`, and `actor_id` is null. A staff row is ignored. Test: `packages/db/test/retention-run.test.ts`.

**Audit-row retention**. The row ages out with the audit log, on the `auditLog` job. It holds no personal data, so erasure does not apply. The scope is the one tenant.

**Statement budget**. The purge hard stop stays 899. One audit insert follows, so the accounted worst case is 900 statements. `recomputeAll` then runs in the same Worker invocation and is not inside that 900. Cloudflare D1 allows 1000 queries per Worker invocation on Workers Paid and 50 on the Free plan: https://developers.cloudflare.com/d1/platform/limits/. A `db.batch()` counts as one query against that limit. The four buyer concerns each send two deletes in one batch, so those eight statements are four queries. The accounted 900 is therefore at most 900 queries. After a full purge, Workers Paid has at most 100 queries left for `recomputeAll` before `Too many API requests by single Worker invocation`. The Free plan's 50 is already below a full purge. Production runs on Workers Paid. The hard stop was not raised. Test: `packages/core/src/retention.test.ts`, "pins the hard stop at 899".

**Kill switch and dry-run**. VISION-RETENTION-KILLSWITCH is implemented here. It is not a follow-up. The plain Worker var is `RETENTION_PURGE`. It is not a binding. Matching trims whitespace and ignores case. Unset, blank, and `on` keep today's purge. `off`, `OFF`, and `off` skip it and log `retention.skipped` with reason `kill_switch`. Any other non-empty value, such as `false`, `0`, or `dryrun`, fails closed: the purge is skipped and the log reason is `unrecognised_mode`. The raw value is not logged. `dry-run` reports the counts in `retention.dry_run`, writes no audit row, aborts no upload, and deletes nothing. It does not also log `retention.done`. Store-level tests cover viewer anonymisation, abandoned uploads, buyer concerns, and unsaved clocks (`apps/api/test/retention-dry-run.test.ts`).

**Audit before delete**. A live run inserts a `running` row before any delete, checkpoints the counts, then sets the outcome. If the opening insert fails, nothing is deleted, and `retention.audit_failed` is logged at error level. If the later update fails, the `running` row remains, so the deletion is not invisible. A `running` row older than 15 minutes is shown as Interrupted. Dry-run still does not insert or update an audit row. The purge hard stop stays 899. The three audit statements make the worst case 902, still under D1's 1000 queries per invocation on Workers Paid (https://developers.cloudflare.com/d1/platform/limits/).

**Rollback**. The git rollback is main `021fae89`. Production deployment `7c2f965b` is Worker version `352143d3`. `021fae89` is PR #25, docs and tests only, on top of `62ff1290`, so the Worker version stays `352143d3`. The receipt for that version is deploy receipt #6, sha256 `14888e84b454d544521b8eb6e85f36bb89a1fd5a65639bd9dd99b504dbc51303`, dated 2026-11-19T16:12-03:00: `worker.js` sha256 `de4646cbbeda487267c1e7dd1fe6e9692bdfd982d287d96f1f79113ba3dbd34b`, `index.html` `4f2dfe3e`, `index-kfXdf6dq.js` `72e630d6`. Deleted rows cannot be restored. The safety is `RETENTION_PURGE=off`.

**Unslop**. The changed screen is the retention panel. The table is in `specs/005-retention-audit/debate.md`, Round 7. "Nothing was purged." stays only for an ok run whose counts are all zero. "Other tables: 0." is gone. Loading, a server error, and offline each have their own sentence.

**TEST COMMAND**:

```bash
npm run format:check && npm run lint && npm run typecheck && npm test && cd services/media && uv run pytest
```

**Commits**. Failing test, then the change. Exit codes are the test command for that commit.

| Change                                            | Red                                        | Red exit | Fix                                        | Fix exit |
| ------------------------------------------------- | ------------------------------------------ | -------- | ------------------------------------------ | -------- |
| Count-only audit row                              | `412bf972471996f612ca8d8f96d2257e15cd8d44` |          | `85c1a293cc2f65dcc06964e0c2cf8049b7a7480f` |          |
| Notice and last run                               | `d0994bdfe5aa5c0b3312fbbef2c785db79218b50` |          | `4a1eafe814bce455fcb4c86679b9b3db38f62bc6` |          |
| Declined tracking label                           | `437c2cad6ce8c3b46af494e3a96fd732eb9ad963` |          | `80d48857244e415d3317e27dc69cddf121296282` |          |
| Scheduled event stays open until the audit insert | `e07386156595964157c0133a233371ddc6754ecb` |          | `ec712fbf7dc1a6377a9ba81b000275e946946895` |          |
| Exact cutoff on every purge path                  | `bb8740ae5114e5b26a46e8d122a7f0b1340feb57` | 0        | none; the predicates were already `<`      |          |
| Audit insert failure                              | `acaa622ce994de1913b4bb03f3380adc997855ec` | 1        | `5796789422f99e5da9d923ffde355f3b0056bcb9` | 0        |
| Hard stop pinned at 899                           | `757fd27909c97acc61adbff154db2ee8a5e08b3e` | 0        | none; the constant was already 899         |          |
| Committed batch count                             | `175b0b7ab084803bc598e1b51ff10a5fdc56c70f` | 1        | `5cd8cd0ec8927a93e3ce8a28fbeb757707aae447` | 0        |
| System actor with a null actor id                 | `e96eebfbaf9d37d53794e66de1ea7d35f392e311` | 1        | `a5f714715b94138835a427ab1f4d9f0525a77e55` | 0        |
| Dry-run and kill switch                           | `4322f3e93f46c7e3cfc502027966ea0a14d361ce` | 1        | `f508885be8a41fac8cb6aa6b8fec55fb64fdac2c` | 0        |
| Overdue is Error; later concern keeps counts      | `d7e254ccf04178e3fe7cf36448b4f730584ab564` | 0        | none; that behaviour was already there     |          |
| Budget skip is Error                              | `a491ad61a0dddc9da39a782a518d821b5389be73` | 1        | `dedbbf860841efce02638df61c1a87bb4aa80f65` | 0        |

**Mutants**. One row per guard. The named test fails if the guard is removed.

| Guard                                                                | Test that fails                                                                                                                             |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Metadata is only startedAt, endedAt, outcome, counts                 | `apps/api/test/privacy.test.ts` records one audit row; `apps/api/test/admin-privacy-security.test.ts` drops an email key                    |
| `errorClassOf` does not return the message                           | `apps/api/test/privacy.test.ts` records an error class; `packages/core/src/retention.test.ts` logs `{ error: 'Error' }` and not the message |
| `scheduled` returns the promise passed to `waitUntil`                | `apps/api/test/worker.test.ts` keeps the scheduled event open until the audit row is written                                                |
| A buyer concern has its own catch                                    | `packages/core/src/retention.test.ts` keeps counts from concerns that committed                                                             |
| The reader drops extra keys                                          | `apps/api/test/admin-privacy-security.test.ts` does not return `buyer@example.test`                                                         |
| Each purge comparison stays `<`                                      | `apps/api/test/retention-boundary.test.ts`                                                                                                  |
| The audit insert is awaited                                          | `packages/core/src/retention.test.ts` does not return until the audit insert has finished                                                   |
| An audit-insert failure still recomputes, and the log has no message | `apps/api/test/worker.test.ts` recomputes access after an audit-insert failure                                                              |
| `STATEMENT_HARD_STOP` stays 899 and the worst case is 900            | `packages/core/src/retention.test.ts` pins the hard stop at 899                                                                             |
| A later batch keeps the committed count                              | `packages/core/src/retention.test.ts` and `apps/api/test/retention-batch.test.ts`                                                           |
| The reader requires `actor_type = system` and `actor_id` null        | `packages/db/test/retention-run.test.ts`                                                                                                    |
| `dry-run` deletes nothing                                            | `apps/api/test/worker.test.ts` reports a scheduled dry run                                                                                  |
| `RETENTION_PURGE=off` skips the purge                                | `apps/api/test/worker.test.ts` skips the scheduled purge                                                                                    |
| Abandoned-upload `lt(createdAt, before)` stays strict                | `apps/api/test/retention-boundary.test.ts` keeps an upload at the 7-day cutoff                                                              |
| Ended-share `< endedBefore` stays strict                             | `apps/api/test/retention-boundary.test.ts` keeps a screening that ended exactly at the cutoff                                               |
| Dry-run does not anonymise, delete uploads, purge buyers, or clocks  | `apps/api/test/retention-dry-run.test.ts`. Removing each guard fails only that test                                                         |
| An ok run with any nonzero count does not say "Nothing was purged."  | `apps/web/test/privacy-security.test.tsx`. Setting `nothingPurged` from `outcome === 'ok'` alone exited 1                                   |
| A running row keeps the counts it was given                          | `packages/db/test/retention-run.test.ts` and `packages/core/src/retention.test.ts`. Forcing those counts to 0 exited 1                      |

**Features touched**.

- Daily retention run (`packages/core/src/retention.ts`, `packages/db/src/retention-store.ts`, `apps/api/src/worker.ts`)
- Privacy and security retention notice (`apps/api/src/routes/admin-privacy-security.ts`, `apps/web/src/routes/admin/privacy-security.tsx`)
- Screening viewer row (`apps/web/src/components/share/ViewerTable.tsx`)
- Worker var `RETENTION_PURGE` (`apps/api/src/env.ts`). No new binding.
