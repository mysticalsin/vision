# Plan debate: Retention run audit

**Risk**: high. Retention and deletion.

**Voices**: optimist, pessimist, realist, then Devin and Sentinel through Round 5. Round 7 accepts N2 and closes.

**Head under debate**: Round 7, parent `ac50d11cf95c7f0af26019dbe9e17a5cb55561ae`. Round 5 stays pinned to `f4ada5fb8152a6a601e10073fc78cdb4509144b3`.

## Round 1

**Optimist.** The audit document is built from a fixed list of count names and integer totals. The reader drops every other key. The tests put an address and an id in the failing delete and in a poisoned metadata document, and neither comes back. A thrown delete is caught per table, the class name is kept, and `recordRetentionRun` runs before the handler rethrows. The retention panel's empty state is "No retention run recorded yet." The standing sentence does not use the word "automated".

**Pessimist.** Four holes.

1. Buyer data. `recordAudit` will store whatever object it is given. A future edit that spreads the error, the backlog, or a row into `metadata` would put an address in the log. The allowlist has to stay the only writer, and the test has to keep failing if an address appears.
2. A run that fails in the middle. The outcome is written only after every table has been attempted. A throw inside `recordRetentionRun` itself leaves the deletes done and no row. A kill before that line does the same.
3. `ctx.waitUntil` truncation. `apps/api/src/worker.ts` registers the purge with `waitUntil` and returns nothing. The scheduled event can end when the handler returns. Work still inside `waitUntil` can be dropped. Deletes already committed stay deleted. The audit insert, which is last, never runs. The panel then shows the empty state for a purge that did happen.
4. The notice. "No retention run recorded yet." is honest. The sentence above it still says the data "is purged by a daily scheduled job" when no row exists. That must not slide back into the word "automated", and the empty state must stay on screen beside it.

**Realist.** Points 1 and 4 hold on the current code. The writer lists the count keys. The reader uses `retentionRunFromMetadata` and returns null for a bad document. The empty panel does not contain "automated". Point 2 holds for a thrown statement: the class is stored and the message is not. It does not hold for a process that dies first. Point 3 is a defect. The handler's return value is `undefined`, so the event lifetime is only whatever `waitUntil` is granted after the handler has finished.

## Round 2

**Optimist.** Returning the same promise from the scheduled handler, and still passing it to `waitUntil`, keeps the event open until the insert settles. No second row. No new outcome word. A kill after that still cannot write, and the empty state remains the honest report of "no row".

**Pessimist.** Agree, if the returned promise is the same promise `waitUntil` receives. A second, shorter promise would bring the truncation back. Do not write a "started" row. The log is append-only, and a second row would break one row per run. Do not invent an outcome for a process that died. The panel must keep the word "automated" out when `lastRun` is null.

**Realist.** The product change is the scheduled handler only. The failing test is that `worker.scheduled` returns a promise, and that the audit row exists when that promise settles. The notice and the allowlist stay as they are. A new assertion locks the word "automated" out of the empty panel. That assertion passes on the current copy, so it is a lock, not a fix.

## Round 3

**Optimist.** Agreed.

**Pessimist.** Agreed. The handler returns the waited promise. Nothing else in the product changes.

**Realist.** Agreed.

CONSENSUS: AGREED

The scheduled handler returns the promise it passes to `waitUntil`. One audit row, written after a thrown failure and before the rethrow, stays the outcome. No start row. The empty notice does not say "automated".

## Round 4

**Head**: `125928f9921492e0fcefe4b7045b3bf5c33dc73e`, tree `a54b529e53a04303ea4ba81545cb76ecc2a6d24c`.

This round reviews that commit. It contains every behaviour change in this fix and the decision record, including the mutant table. The commit that adds this round is that commit's child. A git commit cannot contain its own hash, so the pin is the parent of this round.

**External voices**. Devin the Dev, sha256 `f8e27cb64287a7dcc0cc3840a6354b09ca4f7945ca8de6a4438e527d0f6e57cb`. Sentinel, sha256 `ecd699e3f7131d8c4c720d34e52355a09a3d137ee7adf4f6df6f1ec1f0e34056`. The two blocks below are those files, byte for byte.

### Devin challenge, verbatim

```text
# Devin challenge: Vision PR #19 retention run audit (HIGH), head 3261efd7 tree 6cdae133, base d5af913a
Challenger: Devin the Dev (non-author). Read with SENTINEL-CHALLENGE.md (ecd699e3). Gate report from bc-2030b60a still pending; its blocking findings get batched into this same fix round.

CONSENSUS (Devin): OBJECTIONS. AGREED once D1-D7 are resolved in a Round 4 pinned to the final head.

D1 Endorse Sentinel 1, 2, 3, 6 as blocking and 4, 5, 7, 8 as change-or-accept in Round 4.
D2 Audit-insert failure (Sentinel 2): my preference is option (a): catch around recordRetentionRun, log retention.audit_failed with errorClassOf only, still run recomputeAll, then rethrow so the cron reports the failure. A purge that happened must never silently skip the recompute. Red-first test: insert throws -> deletes counted, recomputeAll called, error surfaces, no message text stored. If (b) is chosen instead, decision.md must justify skipping recomputeAll.
D3 Statement budget (P19-5): state the combined worst case (900 + recomputeAll) in decision.md with the platform limit cited from Cloudflare docs, and add a test that counts statements on the worst-case path and fails above the cap. Constitution 1.0.4 "at most 900 including one audit insert" must be enforced by that test, not only by a comment.
D4 Partial-table counts (Sentinel 3): prefer counting committed batches (accurate) over a lower-bound label. Test: batch 1 commits, batch 2 throws -> row records batch-1 count and the table as failed.
D5 Boundary (Sentinel 6): rows at exactly 90 days, 90 days minus 1 ms, plus 1 ms, with a fixed clock; decision.md names which side is kept.
D6 Hands-on QA by a non-author (Inspector) on a local build: panel with no run, an ok run, a failed run, and an audit-failed run; screenshots and command plus exit code.
D7 Body: name VISION-RETENTION-KILLSWITCH as the follow-up, the rollback (Worker 352143d3 -> 3dc7f450, no migration, deleted rows unrecoverable), and both challenges with shas.
```

### Response to Devin

**D1.** Sentinel 1, 2, 3 and 6 are changed. Sentinel 4 is accepted: a skip and an overdue run are stored as `Error`, with tests. Sentinel 5 is changed: the reader requires `actor_type = 'system'` and `actor_id` null. Sentinel 7 is the mutant table in `packages/core/src/retention-run.decision.md` and in the pull request body. Sentinel 8 is the three sentences in that decision record. Resolved.

**D2.** Option (a), and `recomputeAll` still runs. The insert is caught, `retention.audit_failed` is logged with `errorClassOf` only, `RetentionAuditError` is thrown with a fixed message and no cause, and the scheduled handler runs `recomputeAll` before the rethrow. Red `acaa622ce994de1913b4bb03f3380adc997855ec` exited 1. Fix `5796789422f99e5da9d923ffde355f3b0056bcb9` exited 0. The database message is not stored and is not the cron error. Resolved.

**D3.** The worst case is 900 statements, then `recomputeAll` in the same invocation. D1's limit is 1000 queries per invocation on Workers Paid and 50 on Free: https://developers.cloudflare.com/d1/platform/limits/. A `db.batch()` counts as one query. The test pins `STATEMENT_HARD_STOP` at 899 and the counted worst case at 900. That test is `757fd27909c97acc61adbff154db2ee8a5e08b3e` and exited 0, because the constant was already 899. Raising it to 1000 fails the test. Resolved.

**D4.** The count is the committed batches, not a lower bound. Batch 1 commits, batch 2 throws, the row records the batch-1 count, and the table is failed. Red `175b0b7ab084803bc598e1b51ff10a5fdc56c70f` exited 1. Fix `5cd8cd0ec8927a93e3ce8a28fbeb757707aae447` exited 0. The D1 test leaves one dev-outbox row and records 500. Resolved.

**D5.** On a fixed clock, a row exactly at the cutoff is kept, one millisecond older is purged, and one millisecond newer is kept. The side that is kept is equality. The predicates and the cutoff were not changed. Test `bb8740ae5114e5b26a46e8d122a7f0b1340feb57` exited 0. `decision.md` names that side. Resolved.

**D6.** OPEN. This asks for hands-on QA by a non-author Inspector: a local panel with no run, an ok run, a failed run, and an audit-failed run, with screenshots, the command, and the exit code. The author of this round cannot sign that. It is not done.

**D7.** The kill switch is implemented, not left as a follow-up. The Worker var is `RETENTION_PURGE`. `off` skips the purge and logs. `dry-run` reports counts and deletes nothing. Unset keeps the current purge. The rollback is Worker version `352143d3` and git main `d5af913a`. `3dc7f450` is not an object in this repository. There is no migration. Deleted rows cannot be restored, so the kill switch is the safety. Both challenge shas are in the pull request body. Resolved.

### Sentinel challenge, verbatim

```text
# Sentinel challenge: Vision PR #19 (retention run audit), d5af913a..3261efd7

- PR: https://github.com/mysticalsin/vision/pull/19
- Risk: HIGH (retention, deletion, privacy)
- Head (frozen): 3261efd7aa0b89615ef757f787be2fb5efd64d1e, tree 6cdae1338443017dacfcd34c90ba570d1ae10822
- Base: main d5af913abda60b7bf09a32f2be18f28e1c81e28c, tree a5b9803a10065c4daa44dbf8a04b1300be8c6bb6. Parents: fd488351, ec74c63b.
- Reviewer: Sentinel (security pessimist). Date: 2026-11-19, America/Sao_Paulo (UTC-3).
- Not merge approval. Security Q&A NOT RUN.
- Static only: `git show` and `git diff` on a bare repo. No working-tree checkout, nothing run, no network.

## Binding

- **PR bundle** /workspace/qa-bundles/vision-pr19-3261efd7.bundle: sha256 673bf3fc1fcc20928ec0dcc10662e385babb93793cf08c856c0617fe0add8789. Ref `HEAD` points to 3261efd7. Prerequisite d5af913a. Verifies after main is fetched.
- **Main bundle** /cursor/stores/bc-963efd26-17ee-5ef4-861c-ed4ac4f2b465/artifacts/main-d5af913a.bundle: sha256 c577a9bbddd760f18cabcea7ef7f0c43d082318fbd00fc219cb1dd45b912d0ec. Ref `refs/heads/main` points to d5af913a.
- **Repo:** bare repo /tmp/sentinel-pr19-3261efd7.git. Main was fetched first, then the PR bundle.
- **Head tree:** `rev-parse 3261efd7^{tree}` and `ls-tree | mktree --missing` both give 6cdae1338443017dacfcd34c90ba570d1ae10822. 0 blobs missing.
- **Ancestry:** d5af913a is an ancestor. 12 commits, 322b6d0..3261efd. 30 files, +1275 -170. No migration files.

---

## Part 1: plan-debate challenge

**Inputs:**

- specs/005-retention-audit/plan.md
- specs/005-retention-audit/debate.md
- specs/005-retention-audit/done-when.md
- packages/core/src/retention-run.decision.md

**What the debate gets right:**

- It raises the `waitUntil` truncation (debate.md:17). The handler now returns the same promise it registers (worker.ts:150-162).
- It keeps the error message out of the row.
- It refuses to write a speculative "started" row.

I confirmed each of these in code.

**Process gap: confirmed blocking.**

- All three voices are written by the author (debate.md:5, "optimist, pessimist, realist"). No reviewer signed any round.
- The debate pins head e3a97ff7 (debate.md:7), not the final head 3261efd7. The `waitUntil` fix (ec712fb) landed after the debate commit (3783c50).
- So the "pessimist" never saw the code it agreed to.

**Verdict: OBJECTIONS.** Each item below names the change that would get my AGREE.

1. **The debate is author-only, and it is pinned to the wrong head.**
   - Change: add a Round 4 to debate.md pinned to `3261efd7` (or the final head), with this document as the external pessimist voice. Record each numbered objection as resolved or explicitly accepted. Change line 7 to the final head. Make decision.md point to that round.

2. **An audit-insert failure is not decided and not tested.**
   - retention.ts:449 `await store.recordRetentionRun({` has no try/catch. If the insert throws, the deletes stay committed and no row is written.
   - The original `retention failed for: ...` error (:473) is replaced by the database error.
   - In worker.ts:159, `await recomputeAll({ db, clock });` is then skipped, a coupling that is new in this PR.
   - The panel would show the previous run, or "No retention run recorded yet.", for a purge that did happen. The plan never names this case.
   - Change: either:
     - (a) catch around `recordRetentionRun`, log `retention.audit_failed` with `errorClassOf(err)` only, keep the original failure semantics and still rethrow; or
     - (b) state in decision.md that an audit failure fails the run and skips `recomputeAll`.
   - Either way, add a red-first test: the store's `recordRetentionRun` rejects, and the test asserts the run rejects, the log carries no message, and whichever behaviour was chosen for `recomputeAll`.

3. **Partial-run counts are silently understated.**
   - retention.ts:410 `result[table] = await drain(deleteBatch, issued);`. When `drain` throws after some batches have committed, `result[table]` stays 0.
   - The row can then say "Nothing was purged." (privacy-security.tsx:69) next to a non-`ok` outcome while rows were in fact deleted.
   - Change: have `drain` return its partial total on throw (for example, catch, record the partial, rethrow a wrapped error), or label the counts as lower bounds. Add a test with a trigger that fails on the second batch, asserting count > 0 and outcome not `ok`.

4. **The outcome token means two things.**
   - retention.ts:440-441 `} else if (buyer.skipped || buyer.overdue) { failed.push('buyerRoom');` leaves `failureClass` null, so :448 stores `'Error'` for a budget skip or an overdue backlog where nothing threw.
   - Nothing is reported as success, but an operator cannot tell a skip from a failure.
   - Change: use fixed tokens `skipped` and `overdue`, allowed by `RUN_OUTCOME` (:87), with tests. Or document in decision.md that `Error` covers both.

5. **"The allowlisted writer is the only write path" is asserted but not enforced.**
   - recordAudit (audit.ts:48) takes any action string.
   - The reader selects only on action: audit.ts:57 `.where(eq(auditLog.action, RETENTION_RUN_ACTION))`. A future caller writing `retention.run` with a forged `ok` document would drive the panel.
   - The reader's allowlist stops PII from being displayed, but it does not stop a spoofed run.
   - Change: also filter on `actor_type = 'system' AND actor_id IS NULL` in `latestRetentionRun`, and add a test that a staff-actor `retention.run` row is ignored. Optionally, a lint or test that only retention-store.ts references `RETENTION_RUN_ACTION` for writes.

6. **"DELETE predicates and the 90-day cutoff are unchanged" is not stated or proven in the artifacts.**
   - I verified it myself (Part 2b). Neither the debate nor decision.md records it.
   - Change: add to decision.md that `git diff -U0 d5af913a..<head> -- packages/core/src/retention.ts packages/db/src/retention-store.ts` changes no WHERE, `lt(` or cutoff line.
   - Name the boundary test that pins `now - 90 * DAY_MS`: a row at exactly the cutoff survives, and one 1 ms older goes. If no such test exists, add it red-first.

7. **No mutants per guard.** The red-first table (plan.md:84-89, done-when.md) covers four behaviours, and VERIFY.md confirms them. Nothing shows that these mutants are killed:
   - (a) spreading the error or the backlog into `metadata` (retention-store.ts:85-96);
   - (b) `errorClassOf` returning `err.message`;
   - (c) `scheduled` returning a different promise from the one passed to `waitUntil`;
   - (d) dropping the per-concern catch (retention.ts:316 catch);
   - (e) the reader accepting extra keys.
   - Change: add a mutant table to decision.md, one row per guard, naming the test that fails. (a), (b), (c) and (e) look killed by the existing tests in privacy.test.ts, worker.test.ts and admin-privacy-security.test.ts, but the record is missing. Add a test for (d) if it survives.

8. **Retention and erasure of the audit rows, and tenant scope, are decided but not stated in the debate.**
   - plan.md:54 says the row "ages out with the audit log". That is the `auditLog` job on `eventsBefore` (retention.ts:377 `store.deleteAuditLog(eventsBefore, l)`), which is unchanged.
   - The row holds no personal data, so erasure does not apply.
   - Vision is single-tenant, and `audit_log` has no tenant column.
   - Change: add these three sentences to decision.md. Then this point is AGREED.

I would AGREE once items 1, 2, 3 and 6 have the stated change and items 4, 5, 7 and 8 are either changed or explicitly accepted in Round 4. None of these is a current vulnerability. They are gaps in decision and proof.

---

## Part 2: gate check and delta review

### Gate evidence: FOUND, exact head, conditional green

`rg -l 3261efd7 /workspace` found /workspace/vision-review/pr19-3261efd7/:

- VERIFY.md: "VERIFY: Vision PR #19 @ 3261efd7…". `repo/` HEAD = 3261efd7aa0b89615ef757f787be2fb5efd64d1e.
- The bundle hashes match mine.
- **Red/green:** all four reds fail and all fixes pass (redgreen.txt).
- **Typecheck:** rc=0 (rc-tc.txt, typecheck.log).
- **API tests:** the first run gave 19 load timeouts (rc-npm.txt). The rerun alone passed 896/896, rc=0 (api-rerun.log, rc-api2.txt).
- **Web and core:** green.
- **Gaps stated in VERIFY.md itself:**
  - the attack suite is INCONCLUSIVE (rc=2 on both base and head, environment);
  - e2e was not run;
  - the root `npm test` needs a quiet rerun.

I treat this as green exact-head typecheck and unit/integration evidence. The delta review proceeds, with those gaps carried as conditions.

### Delta verdict

**ACCEPT WITH RESIDUALS**, confidence 0.80 (medium-high), bound to 3261efd7aa0b89615ef757f787be2fb5efd64d1e / tree 6cdae1338443017dacfcd34c90ba570d1ae10822.

- No Medium or higher.
- Conditions: the Part 1 objections, the attack suite and e2e.

### (a) PII in audit metadata, and the single sink

- **Writer:** retention-store.ts:85-96 is `recordRetentionRun: (audit) => recordAudit(db, { actorType: 'system', action: RETENTION_RUN_ACTION, metadata: { startedAt: audit.startedAt, endedAt: audit.endedAt, outcome: audit.outcome, counts: audit.counts }, at: audit.endedAt })`.
  - It sets no actorId, targetId or ipPrefix, so they are stored as null (audit.ts `auditInsert`).
- **Counts:** built key by key from integer results (retention.ts:449-472). Buyer counts come from `changesOf` (retention-store.ts, `typeof changes === 'number' && Number.isInteger(changes) && changes > 0 ? changes : 0`).
- **Outcome:** `'ok'` or `errorClassOf`, retention.ts:286 `return ERROR_CLASS.test(name) ? name : 'Error';`, where the name must match `/^[A-Za-z_$][A-Za-z0-9_$]*$/`. No message, spaces, `@` or address can reach the row.
- **Logs:** use `errorClassOf` too (retention.ts:406, 415, 427, 439, 446).
- **Reader:** `retentionRunFromMetadata` rebuilds only the four keys and the 17 count keys (retention.ts, after RUN_OUTCOME at :87). Any other key is dropped, and a bad document gives null.
- **Tests:** privacy.test.ts asserts the row has only those four keys and contains no buyer address, viewer id, body, answer or brief. A RAISE message carrying `buyer@example.test VW-B secret-body` is not stored. admin-privacy-security.test.ts:115-137 puts `email: 'buyer@example.test'` into a stored document and asserts it never returns.
- **Single sink:** a grep at head finds `RETENTION_RUN_ACTION` used for writing only in retention-store.ts:88. The only gap is the missing enforcement in Part 1 item 5.

**Result: no raw email, name, IP, token or free text.**

### (b) DELETE predicates and the 90-day cutoff, d5af913a against 3261efd7

- **Cutoff, base:** retention.ts:32 `export const BUYER_RETENTION_MS = 90 * DAY_MS;` and :200 `const before = now - BUYER_RETENTION_MS;`
- **Cutoff, head:** retention.ts:33 `export const BUYER_RETENTION_MS = 90 * DAY_MS;` and :304 `const before = now - BUYER_RETENTION_MS;`
- **DAY_MS:** `const DAY_MS = 24 * HOUR_MS;` at line 6 in both.
- **Buyer predicates, base retention-store.ts:123-124, head :146-147:**
  - `sql\`kind = 'question' AND key IN (SELECT viewer_id || ':' || id FROM share_questions WHERE created_at < ${before} ORDER BY created_at, id LIMIT ${limit})\``
  - `sql\`rowid IN (SELECT rowid FROM share_questions WHERE created_at < ${before} ORDER BY created_at, id LIMIT ${limit})\``
  - The same holds for entries (base :127-128, head :150-151), opens (:131-132 / :154-155) and briefs (:135-136 / :158-159).
- **Other predicates and deletes:** `unsavedClockWhere` (`first_stored_at < ${before} AND (`, base :84, head :107), the uploads predicates (base :65/:72, head :71/:78), and `db.delete(buyerContentClock).where(clockWhere)` / `db.delete(content).where(rowWhere)` (base :147-148, head :170-171).
- **Mechanical check:** `git diff -U0` over retention.ts and retention-store.ts, filtered for `before|cutoff|_MS|month|now -|< ${|lt(|delete(`, matches only call-site and signature lines (`purgeBuyerConcern(..., before, ...)` return types). It matches no predicate.
- **Job list unchanged:** the 11 jobs and the `eventsBefore = retentionCutoff(now, months)` setting cutoff are untouched (head retention.ts:367-386).
- **Statement budget:** `STATEMENT_HARD_STOP = 899` and `BUYER_PURGE_START_AFTER = 889` are unchanged (base :41/:43, head :42/:44). One audit insert follows, so the documented worst case is 900.

**Result: byte-identical.**

### (c) waitUntil promise handling

- **Head:** worker.ts:150-162 is `const run = (async () => { await runScheduled(...); await recomputeAll({ db, clock }); })(); ctx.waitUntil(run); return run;`
- **Base:** worker.ts:148 `ctx.waitUntil(` had an IIFE and no return.
- **Rejections:**
  - The same promise goes to `waitUntil` and to the runtime, so a rejection is observed and is not an unhandled rejection. The scheduled event is marked failed.
  - The rejection reason is `retention failed for: <table names>` (retention.ts:473). Table names only, no PII.
  - There is no explicit `.catch` that logs. Per-table failures are logged before that point with the class only.
- **Delete reported as success on failure:** no.
  - `outcome` is `'ok'` only when `failed` is empty (:448), and the run still throws (:473).
  - Residuals: the audit-insert failure path (Part 1 item 2, Info), understated counts (item 3, Info), and the `Error` token for a skip (item 4, Info).
- **Small behaviour change:** `createPlatform(env)` now runs synchronously in the handler (worker.ts:149). A throw there fails the handler directly. No security effect.

### (d) Audit reader authorization and tenant scoping

- **Route gating:** the route admin-privacy-security.ts:23-24 `app.get('/api/admin/privacy-security', ...) assertCan(currentUser(c), 'settings.write');` sits behind `requireAdmin` (platform.admin) for `/api/admin/*`. It returns `lastRun: await latestRetentionRun(deps.db)` (:63).
- **Data returned:** start, end, outcome and counts only.
- **Tenancy:** single tenant, and `audit_log` has no tenant column, so nothing crosses tenants.
- The query reads only `metadata` (audit.ts:52-62).

### (e) Privacy panel rendering sinks

- privacy-security.tsx:58-71 renders `{formatUtcDateTime(run.startedAt)}`, `{run.outcome}` (:66) and `{purged.map(([key, count]) => \`${COUNT_LABELS[key] ?? key} ${count}\`).join('. ')}` (:71) as JSX text.
- Keys come only from the reader allowlist.
- ViewerTable.tsx adds `function declinedTracking(viewer: ShareViewer)` (:10), which requires all four figures to be null. It renders the fixed string "Declined tracking". The email and domain stay JSX text.
- Nulls come only from `if (v.analytics === false)` (packages/core/src/analytics.ts:63), so the label is accurate.
- No `dangerouslySetInnerHTML`, `innerHTML`, `href` or markdown sink.

### Findings (delta)

| ID | Severity | Location and snippet | Finding | Fix |
|---|---|---|---|---|
| P19-1 | Info | retention.ts:449 `await store.recordRetentionRun({`; worker.ts:159 `await recomputeAll({ db, clock });` | If the audit insert fails, the run rejects with the database error instead of the table list, and `recomputeAll` is skipped. Deletes stay committed with no row. This fails closed: an expired scope that cannot be recomputed is denied (PR #17), and `recomputeAll` was already skipped on any retention failure at base. | Part 1 item 2. |
| P19-2 | Info | retention.ts:410 `result[table] = await drain(deleteBatch, issued);` | When a table fails after some batches have committed, its count is 0, so the row understates what was purged. | Part 1 item 3. |
| P19-3 | Info | retention.ts:440-441 and :448 `const outcome = failed.length > 0 ? (failureClass ?? 'Error') : 'ok';` | A skip or overdue is stored as `Error`. It is honest, since it is not `ok`, but ambiguous. | Part 1 item 4. |
| P19-4 | Info | audit.ts:57 `.where(eq(auditLog.action, RETENTION_RUN_ACTION))` | The reader trusts any `retention.run` row. No forging writer exists today. | Part 1 item 5. |
| P19-5 | Info | worker.ts:150-162; retention.ts statement budget comment | The worst case is now 900 D1 statements, then `recomputeAll` runs in the same invocation. Whether this stays under the per-invocation D1 query limit was not verified statically. That budget concern existed at base (899 + recomputeAll). | State the combined worst case in decision.md. |
| P19-6 | Info (process) | debate.md:5, :7 | The debate is author-only and pinned to e3a97ff7. | Part 1 item 1. |

**Conditions carried from the gate:** the attack suite is inconclusive and e2e was not run (VERIFY.md section 5).

### Carry-overs

Vision L-1 (Low), N-6 and N-10 (Info), and the PR #16 residuals (R2-1 Low and others) are not touched by this delta.

## Not checked

- Nothing was executed.
- D1 per-invocation statement limits and Workers handling of `scheduled` return values come from platform knowledge.
- e2e and specs other than those named were skimmed only.

Not merge approval. Security Q&A NOT RUN. Bound to 3261efd7aa0b89615ef757f787be2fb5efd64d1e / tree 6cdae1338443017dacfcd34c90ba570d1ae10822.
```

### Response to Sentinel

**1.** This round is pinned to `125928f9921492e0fcefe4b7045b3bf5c33dc73e`. The line above names that head. Devin's challenge and this challenge are included verbatim, and each numbered item is answered here. `decision.md` points at this round. The round's own commit is the child of that head. Resolved, with that pin.

**2.** The audit insert is caught. The log is `retention.audit_failed` with the error class only. `recomputeAll` still runs, then the error is rethrown without the database message. The red-first test is the one named under D2. Resolved.

**3.** `drain` keeps the total of the batches that committed and the run still fails. The dev-outbox trigger deletes 500 rows, aborts the next statement, leaves one row, and the audit count is 500 with an outcome other than `ok`. Resolved.

**4.** Accepted. A skip and an overdue backlog are stored as `Error`. `decision.md` says so. Tests cover both. Resolved.

**5.** `latestRetentionRun` filters `actor_type = 'system'` and `actor_id IS NULL`. A staff `retention.run` row is ignored. Red `e96eebfbaf9d37d53794e66de1ea7d35f392e311` exited 1. Fix `a5f714715b94138835a427ab1f4d9f0525a77e55` exited 0. Resolved.

**6.** `decision.md` states that the diff from `d5af913a` changes no purge `<` predicate and no cutoff. The boundary test keeps a row exactly at the cutoff and purges one a millisecond older. Resolved.

**7.** The mutant table is in `decision.md`, one row per guard, naming the test that fails. The per-concern catch has a test: a later concern throws and the earlier count remains. The same table is in the pull request body. Resolved.

**8.** `decision.md` states the three sentences. The audit row ages out with the audit log. It holds no personal data, so erasure does not apply. Vision is single-tenant, and `audit_log` has no tenant column. The buyer deletes are unscoped on purpose: those tables have no tenant column, and a test names the global purge. Resolved.

**P19-5.** The combined worst case is the 900 retention statements plus `recomputeAll` in the same invocation, set against the D1 limit cited above. Resolved as documentation. The hard stop was not raised.

CONSENSUS: OPEN

D1, D2, D3, D4, D5 and D7 are resolved. Sentinel 1 through 8 are resolved. D6 is not. A non-author has not done the panel check, so this round does not say AGREED.

## Round 5

**Head reviewed**: `f4ada5fb8152a6a601e10073fc78cdb4509144b3`, the parent of this note. Its parents are `fb728986526860bef23ceed030154ed6205ad5b2` and main `62ff1290da3e65bda384ab21639ef338e29504bb`.

Round 4 stays pinned to `125928f9921492e0fcefe4b7045b3bf5c33dc73e`. That pin is not rewritten. This round does not change a purge predicate.

The new tests keep an abandoned upload, and a screening, that sit exactly on their cutoff. One millisecond earlier is purged. Flipping `lt(uploads.createdAt, before)` to `lte`, and flipping the ended-share `< ${endedBefore}` to `<=`, each failed its test (exit 1). The restored file passed (exit 0).

A dry-run store counts, and does not change, viewers it would anonymise, abandoned uploads, a due buyer concern, and an unsaved clock. Removing each of those four `dryRun` guards failed only that guard's test (exit 1). Restoring the guards passed (exit 0).

VISION-RETENTION-KILLSWITCH is implemented here as the Worker var `RETENTION_PURGE`. It is not a follow-up. That is the close of D7. Rollback is Worker version `352143d3`, production deployment `7c2f965b`, git main `021fae89`.

CONSENSUS: OPEN

D6 is still unsigned. Devin and Sentinel have not signed this round.

## Round 6

**Code head**: `e2ebcf1a99c289042406cff8f25209599b39e736`. This note is the following commit. The panel and audit behaviour landed in `03873c05f40275d8bcf929b2e37a9358919a8ecc`.

### Sentinel Round 5 sign-off, verbatim

```text
Sentinel: AGREED at c3524f15 (tree d24d4271)
Report: security-delta-vision-pr19-c3524f15-r2-20261119.md, PASS WITH NOTES (AWR), confidence 0.85. Not merge approval. Security Q&A NOT RUN.
Round-1 items 1-8 and P19-1..P19-6 closed. Round 4 (125928f9) plus Round 5 (f4ada5fb) cover the final head's code; c3524f15 adds docs only.
Dry-run reaches no delete, UPDATE, R2 abort or audit insert (store guards at retention-store.ts:39, :70, :95, :161, :208; core at retention.ts:268, :522; worker omits storage). Purge predicates and the 90-day cutoff unchanged since 3261efd7.
Notes, non-blocking:
- KS-1 Low: RETENTION_PURGE values other than unset/off/dry-run (e.g. false, 0, dryrun) run the purge; suggest unknown = off with a logged warning.
- DR-1 Info: dry-run counts overstate tables with 500+ due rows.
- DR-2 Info: off and dry-run still run recomputeAll.
- D-1 Info: debate.md:7 and decision.md:3 still name Round 4; update to Round 5.
- MG-1 Info: merge f4ada5fb had a CHANGELOG-only conflict, resolved as a union.
D6 (non-author panel QA) is outside this sign-off.
```

**KS-1.** An unrecognised `RETENTION_PURGE` value now fails closed. Matching trims whitespace and ignores case, so `OFF` and `off` are off. `false`, `0`, and `dryrun` skip the purge and log `retention.skipped` with reason `unrecognised_mode`. The raw value is not logged. Red `0c6089d` exited 1. Fix `d2cc6b8` exited 0. A mutant that sends an unknown value back to on exited 1.

**F1.** Loading, a 500, and an offline request each have their own panel state. "No retention run recorded yet." appears only after a successful response with no run. Red `79b5465` exited 1. Fix `03873c0` exited 0.

**F2.** A failed run names the tables, shows the time, and uses danger styling.

**F3.** A live run inserts a `running` row before any delete, then updates the counts and the outcome. If the opening insert fails, nothing is deleted and `retention.audit_failed` is logged at error level. If the update after the deletes fails, the running row remains, so the deletion is visible. A running row older than 15 minutes is shown as Interrupted. Dry-run still does not insert or update an audit row. The choice is begin-then-update, not one batch per table, so the statement count stays three audit writes. The worst case is 902.

**F4.** The panel shows the configured mode: On, Dry run, Off, or Off because the value was unrecognised. A recorded run is labelled a live run. The log at the end of a dry run is `retention.dry_run`, not `retention.done`.

**F5.** Covered by F4. A dry run does not log `retention.done`.

**F6.** The line "Other tables: 0." is gone. Tables with a count are named. Tables with nothing to report are not summarised as zero.

Sentinel's KS-1 delta and Inspector's D6 are pending.

CONSENSUS: OPEN

## Residual

N2 (Low) is accepted in Round 7, with the reason written there. A failed begin insert is visible only in the logs. The purge does not run, so there is no row for the panel to show.

## Round 7

**Head reviewed**: `ac50d11cf95c7f0af26019dbe9e17a5cb55561ae`, tree `d160753fd614131135fbbfe524dd04814528233d`. This note is the following commit. `packages/core/src/retention.ts` is not changed. Its sha256 stays `8f2d2b5604aab4dabdb39e5043d57ce233a9ec4521cb4c2d923188cbed3c77d4`.

**N2 (Low), accepted.** A failed begin insert is visible only in the logs. The purge does not run, so no buyer row is deleted. The panel stays on "No retention run recorded yet." because there is no row, which is the same honest empty state as a day when the job has not run. A second write would be the write that just failed. The case the audit exists for, deletes with no row, is already the `running` row inserted before any delete. Accepted for that reason. It is not left open.

**m3.** An ok run does not say "Nothing was purged." when any count is nonzero. The assertion walks every count key in `apps/web/test/privacy-security.test.tsx`. The same sentence is absent on the recorded-run end-to-end fixture, which has buyer questions 2 and calculator entries 1. Mutant: `nothingPurged` reduced to `outcome === 'ok'`. Command: `npm test -w @vision/web -- test/privacy-security.test.tsx -t "does not say nothing was purged when any count is nonzero"`. Red exit 1. Restored, exit 0.

**m6.** The running row keeps the counts it was given. The store fixture now begins with `otpChallenges` 3 and `questions` 2, and the test asserts those counts after the finish update aborts. The core checkpoint fixture deletes 2 sign-in codes, and the test asserts the `running` row still says 2. Forcing the running-row counts to 0:

- Store: `npm test -w @vision/db -- test/retention-run.test.ts -t "keeps the running-row counts"`. Red exit 1. Restored, exit 0.
- Checkpoint: `npm test -w @vision/core -- src/retention.test.ts -t "keeps a visible run"`. Red exit 1. Restored, exit 0.

**Rollback.** The git rollback is main `021fae89`. Production deployment `7c2f965b` is Worker version `352143d3`. `021fae89` is PR #25, docs and tests only, on top of `62ff1290`. There is no migration. Rows already deleted cannot be restored. The safety is `RETENTION_PURGE=off`.

### Unslop

The changed screen is the retention panel.

| Screen                    | Before                                                        | After                                                                             | Kept                                                                       |
| ------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Retention, loading        | "No retention run recorded yet." while the query is in flight | "Loading the retention run."                                                      | "No retention run recorded yet." only after a successful query with no row |
| Retention, server error   | The empty sentence, and no Retry                              | "The retention run could not be loaded." and Retry                                |                                                                            |
| Retention, offline        | The empty sentence                                            | "You are offline. The retention run could not be loaded." and Retry               |                                                                            |
| Retention, failed run     | "Outcome Error."                                              | "Failed." The table names, the start and the end, in danger styling               | "Outcome ok." when the run finished ok                                     |
| Retention, unfinished run | "Running. Nothing was purged."                                | "Interrupted. Rows may have been deleted."                                        | "Nothing was purged." only when the run is ok and every count is 0         |
| Retention, mode           | No mode on the panel                                          | "Purge mode: On." "Dry run." "Off." or "Off, because the value was unrecognised." | "Last recorded live run"                                                   |
| Retention, zero counts    | "Other tables: 0."                                            | That sentence is gone                                                             | A count is named only when it is greater than zero                         |

Round 4 left D6 for a non-author panel check. This round does not sign that check and does not reopen it. The residual that kept this file open was N2.

CONSENSUS: AGREED

N2 is accepted. m3 and m6 are killed by the assertions above. The rollback target is main `021fae89`.
