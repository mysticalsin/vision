# Implementation Plan: Problem room, calculator stub, and champion brief

**Branch**: `cursor/vision-speckit-pilot` (git). Spec directory `specs/001-buyer-experience` (`.specify/feature.json` points here).

**Date**: 2026-11-12

**Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/001-buyer-experience/spec.md`

## Summary

Add one synthetic problem template, one synthetic cleared proof, a buyer-editable assumption form, and a champion-brief draft that staff can release without sending anything. Unknown stays unknown. No computed result. Watch analytics stay behind Allow.

Buyer questions, calculator entries, calculator-open marks, and champion-brief text are kept 90 days from first store, then deleted fully by one function inside the daily retention job that already runs. Tony authorized implementation on this isolated branch (card t892s3372). Sentinel accepted the plan at `206f5d63`. Phase B built that plan. Gate 8 on `d63528d2` failed the screens. This delta adds the staff controls, the brief composer, the metric wording, the narrow layout, and the focus order. It adds one staff action that sets `videos.synthetic` on the server. Devin's review of that tree adds three cuts: do not mount the problem room when it is unavailable, show a draft to staff before release, and count distinct buyers in a metric that cannot take down the screening detail. Sentinel's residual R-C9-1 on `95dcc00` keeps that write, and makes it one compare-and-set that refuses a story a buyer has already been exposed to. Tony decided on 2026-11-12 at 17:26 BRT that the story flag is set on the upload that creates the story, and publish still allows it. The upload row stores that boolean until the video insert. That is local migration `0007`. No new package, cron, or binding. A brief-list failure uses the same screening-detail error state as a metric failure.

## Technical Context

**Language/Version**: TypeScript on Node 22, the version in `.nvmrc`.

**Primary Dependencies**: None added. The web app, the Worker, and the database packages already in the repo are enough. A new dependency would need a written reason, and this slice has none.

**Storage**: D1 for the new rows. R2 is unchanged. These records have no R2 object. The purge still deletes an object if a row ever stored a key. In this slice that count is zero.

**Testing**: Vitest for the state machine, the assembly rules, the retention purge, and the repository. Playwright for the buyer path. Tests are written to fail before the behaviour exists.

**Target Platform**: The existing Cloudflare Worker and the existing web app. No new service.

**Project Type**: Web application, the layout already in `apps/web`, `apps/api`, `packages/core`, and `packages/db`.

**Performance Goals**: Saving one assumption or loading the room is one request. No batch job is added for the page. The purge is one extra drain inside the daily job, bounded so the run stays under D1's statement cap.

**Constraints**: No outreach and no real send. Synthetic rooms only. No counsel step. No new cron, no new binding, no new infrastructure. No product-code change in this phase. No remote migration. No deploy. The branch is not merged.

**Scale/Scope**: One template and one proof per screening link. One saved value per buyer per assumption. One brief per buyer. Questions stay in the table they already use.

## Constitution Check

_GATE: Must pass before Phase 0 research. Re-checked after Phase 1 design._

| Principle                                   | Gate                                                                                                                                                                                                                         | Result                                                                                                                                   |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| I. Simple first                             | One template, one proof, a form, a draft. No calculator engine.                                                                                                                                                              | Pass                                                                                                                                     |
| II. No bolt-ons                             | No new dependency and no new service. The written reason is in Complexity Tracking.                                                                                                                                          | Pass                                                                                                                                     |
| III. Delete before adding                   | No parallel rights gate. The proof uses the verdict already in `packages/core/src/rooms.ts`. The purge extends `runRetention` rather than adding a second scheduler.                                                         | Pass                                                                                                                                     |
| IV. Explicit state                          | Brief status is `draft` or `released`. An unknown stored value loads as `draft`. One writer releases.                                                                                                                        | Pass                                                                                                                                     |
| V. Red first                                | tasks.md puts a failing test before every behaviour change, including the purge.                                                                                                                                             | Pass                                                                                                                                     |
| VI. Security and data                       | The section below names auth, data, consent, retention, the schedule, the statement budget, migrations, audit, providers, and Sentinel.                                                                                      | Pass as a written gate. Sentinel: ACCEPT WITH CONDITIONS at `7d096dc4`. This delta is the condition write-up. It is not a second review. |
| VII. Evidence over claims                   | SC-003 has unit, denominator, ranges, freshness, grain, empty, and error.                                                                                                                                                    | Pass                                                                                                                                     |
| VIII. Owner decisions are verbatim          | Card t892s3372 and the standing question sentence are quoted in spec.md Clarifications and marked RESOLVED.                                                                                                                  | Pass                                                                                                                                     |
| IX. One source per rule                     | This plan cites `AGENTS.md` would be cited if it existed. It does not on this tree. Consent and retention cite `docs/gdpr/`. Deploy cites `CONTRIBUTING.md` and `docs/deploy-cloudflare.md`. The constitution is not copied. | Pass                                                                                                                                     |
| Vision: consent and tracking                | No watch event on save, edit, or release. Analytics still wait for Allow.                                                                                                                                                    | Pass                                                                                                                                     |
| Vision: questions kept 90 days, then purged | This slice adds that purge for questions, calculator records, and brief text, inside the existing daily job.                                                                                                                 | Pass                                                                                                                                     |
| Vision: admin-only deploy                   | This phase does not deploy. A later deploy is an admin action.                                                                                                                                                               | Pass                                                                                                                                     |
| Vision: every change starts with a spec     | This directory is that spec.                                                                                                                                                                                                 | Pass                                                                                                                                     |

No violation. No Complexity Tracking entry is required for a new mechanism. The purge is one function in the module that already owns retention.

## Project Structure

### Documentation (this feature)

```text
specs/001-buyer-experience/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   └── problem-room.md
├── checklists/
│   └── requirements.md
└── tasks.md
```

### Source Code (repository root)

```text
apps/web/src/routes/screening-detail.tsx    staff metric on the screening
apps/web/src/routes/watch.tsx               buyer room
apps/api/src/routes/public-share.ts         buyer routes on the link
apps/api/src/routes/shares.ts               staff routes
apps/api/src/worker.ts                      existing scheduled handler, unchanged
apps/api/src/scheduled.ts                   existing daily entry, unchanged
apps/api/wrangler.jsonc                     existing cron, unchanged
packages/core/src/rooms.ts                  rights verdict, reused
packages/core/src/problem-room.ts           assembly and unknown rules
packages/core/src/problem-room-state.ts     brief status
packages/core/src/retention.ts              one purge function, three concerns
packages/db/src/repos/                       rows, including the retention store
packages/db/src/retention-store.ts          queries the purge calls
packages/db/migrations/0007_problem_room.sql
packages/core/src/*.test.ts
apps/api/test/
e2e/rooms.spec.ts
```

**Structure Decision**: The repo is already a web application. This slice adds modules beside the screening-room code. It does not add an app or a package. The purge is a function in `packages/core/src/retention.ts`, called from `runRetention`. The store methods live in `packages/db/src/retention-store.ts`, which already implements `RetentionStore`.

## Security & data

Sentinel reviewed this section at `7d096dc4ae828678b5d2542e6595fb582b5b953b` and returned ACCEPT WITH CONDITIONS (report sha256 `807e3ae8610ff1d0acd50f9120ec2463a91d40e6afcea6174bcb042a780a9739`). The nine conditions are written here and in spec.md FR-021 through FR-029. This phase still writes no product code.

### Auth

A buyer is known only after the screening link has verified them. `apps/api/src/routes/public-share.ts` already requires a viewer session for that share on every action past the landing page. This slice uses that same session for every read and write of an assumption value, an open mark, and a brief.

The server takes the viewer id from the verified session. A buyer id in the path or the body is ignored. The share token alone is not enough: a forwarded link with no verified session gets the existing unavailable-link treatment and no values and no brief. Each request checks again that the share is still active (not revoked, not expired) and that the session still belongs to that viewer. A disabled or erased viewer is refused. Staff reads use the staff session and membership of that screening, not a forwarded buyer link. Token lifetime, expiry, and revocation stay the rules the verified viewer session already has. No new session store is added.

### Data

Stored: the synthetic template (problem statement, assumption name, unit, range, approved or draft, and the `synthetic` flag), the synthetic proof binding (which existing story), the buyer's saved assumption values, calculator-open marks, the buyer's brief text and status, and the content-free first-seen keys (unique key and first-stored time only). Existing buyer questions stay in `share_questions`.

Shown: the problem, the proof, the caveats already on that proof, the buyer's own values, and unknown for the rest. No computed result and no return figure.

Not stored and not shown: any number the buyer did not enter, any real template, any real proof asset, and any watch progress from this slice. The first-seen key stores no value, unit, body, or brief text.

### Privacy and consent

Watch analytics still wait for Allow, as `docs/gdpr/consent-copy.md` describes. This slice does not copy that document and does not add a watch event on save, edit, or release.

A buyer who refuses or has not chosen can still watch and ask questions. Saving an assumption is the feature the buyer used, not covert tracking.

The privacy notes that must be updated when the code lands are `docs/gdpr/retention.md` and `docs/gdpr/privacy-notice.md`, which points at it. They state the 90-day full delete. This phase does not edit those files.

### Retention

Tony, card t892s3372: "Keep buyer calculator entries and champion-brief text 90 days, then delete them fully". Standing answer: "Keep buyer questions for 90 days". Both are 90-day retention, then a scheduled purge.

**Schedule mechanism.** The production Worker already runs one cron, `0 3 * * *`, set in `apps/api/wrangler.jsonc` under `env.production.triggers.crons`. The `scheduled` handler in `apps/api/src/worker.ts` calls `runScheduled` in `apps/api/src/scheduled.ts`, which calls `runRetention` in `packages/core/src/retention.ts`. Dev and e2e configs keep `"crons": []` and are exercised by calling `runRetention` directly, as the privacy tests already do. The buyer-content purge is one function called from `runRetention`. It is not a new cron trigger, not a new binding, and not new infrastructure. No change to `wrangler.jsonc`.

**Owner decision, recorded so it is not added.** A different clock, a second cron, a queue, or a new binding is not required for this purge. None of those is added. If a later change needed a new cron trigger in wrangler config, a new binding, or other new infrastructure, that would be a separate owner decision and would be written here before anyone added it. A new alerter is in that same category and is not added. The overdue signal uses the log and the failure path this job already has.

**One function, three concerns.** `runRetention` calls one function, `purgeBuyerRoomRecords`. Inside it, three concerns run in a fixed order: buyer questions, calculator records (assumption entries, then open marks), champion-brief text. The concerns are separate steps in that function. They are not three new jobs in the job list and not three deletes scattered through the routes. Open marks sit inside the calculator concern and have their own reserved statements, so an entry backlog cannot spend them.

**Statement budget, re-counted.** The source is `packages/core/src/retention.ts` on this branch. Re-checked against main `8426aeb`: that merge added no retention statements. The earlier count against `df6f62c4` still holds. `runRetention` does one settings read. It then drains 11 jobs through `drain`, each capped at `MAX_BATCHES_PER_TABLE` (80) statements. The twelfth job, abandoned uploads, is called through `drain` as well, but `purgeAbandonedUploads` returns at most 100 rows, which is under `RETENTION_BATCH` (500), so `drain` calls it once. Inside that call, at most 4 list statements and 4 delete statements run. R2 abort calls are not D1 statements. Worst case today: 1 + (11 × 80) + 8 = 889. The cap cited in the file is 900. Spare: 11. The earlier plan's "10 shared statements" is withdrawn. It let the first concern starve the later ones, and it left one statement of headroom.

The buyer purge adds 9 statements, reserved, not shared:

| Reserve               | Statements | Work                                                                                                                                                |
| --------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Questions             | 2          | Delete up to 500 oldest due `share_questions` rows. Delete those ids from the content-free first-seen keys.                                         |
| Calculator entries    | 2          | Same for assumption rows and their keys.                                                                                                            |
| Calculator open marks | 2          | Same for open marks and their keys. Entries cannot spend these 2.                                                                                   |
| Brief text            | 2          | Same for brief rows and their keys.                                                                                                                 |
| Observation           | 1          | One statement returns, per concern, the leftover due count and the oldest leftover `first_stored_at`. The select list is those two aggregates only. |

Planned worst case: 889 + 9 = 898. Two statements stay unused. That is the headroom. A hard stop refuses to start any statement that would make the running total exceed 898, and refuses any statement that would exceed 900 even if that stop is wrong. The existing 11 drains are not shortened.

If those earlier drains have already issued more than 889 statements, fewer than 9 remain under the hard stop. `purgeBuyerRoomRecords` does not start. Deletes the earlier drains already committed stay. The run logs `retention.buyer_purge_skipped` with the issued count only, then fails through the existing path below. No partial concern delete runs on a short budget.

**Leftovers and the alert.** Carrying a due row to the next 03:00 UTC run is not meeting the 90-day clock. After the reserved deletes, the observation statement's counts and ages are logged on `retention.done` as counts and ages only. When any leftover was first stored more than 90 days plus 24 hours ago, the run also logs `retention.overdue` with those counts and ages, then throws, the same way `runRetention` already throws after `retention.failed` so the cron history shows the error. `docs/runbook.md` already says to watch Worker error rate, if the account has that alert, and to tail `retention` around 03:00 UTC. That is the alert. No new notification, mailbox, binding, or cron is added. A leftover younger than 24 hours past the 90 days is logged and is still not called a success.

**Clock.** 90 × 24 hours from the row's first-stored time, the same day length as `READ_NOTIFICATION_RETENTION_MS` divided by 90. The admin setting `retentionMonths` is not this clock. That setting is 1 to 60 months for view events and the audit log, and a month there is 30.44 days. `first_stored_at` on the new rows, and `created_at` on `share_questions`, are immutable. A replace or an edit is an in-place update (`ON CONFLICT` updates the value, the unit, or the body, and never the first-stored column).

**First-seen key.** Table `buyer_content_clock` in migration `0007` stores the kind, the unique key, and `first_stored_at`. Kinds are the question id; the link, buyer, and assumption; the link and buyer for an open mark; the link and buyer for a brief. No value, unit, body, answer, or brief text. The first insert writes the clock row and the content row in one batch. A later save updates the content row in place. Deleting the content row by any path other than the purge or erasure batch leaves the clock row, and an insert of the same key copies `first_stored_at` from it. The clock row is deleted only inside the purge batch for a key whose time is at least 90 days ago, or inside the erasure batch, in the same batch as the content delete. After that purge batch commits, a new save may start a new period. After erasure, the erased viewer marker refuses the write.

**Delete fully.**

- Question concern: delete the `share_questions` row. That removes the identifier, link, viewer, story, body, status, answer, who answered, and the times. The btree indexes `idx_share_questions_share_id_created_at` and `idx_share_questions_viewer_id` lose the entry with the row. The meeting brief is computed from these rows in `packages/core/src/rooms.ts`. It is not stored. After the rows are gone, a later brief is empty.
- Calculator concern: delete the assumption-entry row (identifier, link, buyer, assumption, value, unit, times) and the open-mark row (link, buyer, opened time), and the matching clock rows. No derived numeric result is stored.
- Brief concern: delete the champion-brief row, including the body, and its clock row. The body is the derived brief text. Status and release metadata go with the row. There is no second stored rendering.
- Object storage: none of these rows has an R2 key. The purge deletes an object when a row carries a key, then deletes the row. This slice stores no key, so the object count is zero. The test asserts no key remains.
- Search and embeddings: `search_fts` indexes `search_chunks` (migration `0002_fts.sql`), which is story search text. It does not index `share_questions` or these new tables. This slice does not write question bodies, values, or brief text into `search_fts`, Vectorize, or embeddings. If a later index held that text, the purge would delete those entries in the same batch. None is added.
- Caches: see the cache rule below. The purge does not write a cache entry.
- Backups: D1 Time Travel keeps point-in-time history for 30 days (`docs/runbook.md`). A live delete does not remove a row from a bookmark taken earlier. "Delete fully" does not cover that window. A restore replaces the database with the bookmark. Before the restored data is served, the operator re-runs the purge and repeats every erasure completed since the bookmark. The runbook paragraph that says so is a task for when the code lands. This phase does not edit the runbook.

**Erasure.** `erase` in `packages/db/src/repos/privacy.ts` already deletes that person's `share_questions` and sets the viewer email to the erased marker, in one batch. The same batch also deletes that person's assumption entries, open marks, brief rows, and first-seen keys, without waiting for day 90. The write batch for a save or an edit includes the check that the viewer is not erased and that a first-seen key, when present, is copied rather than reset. An in-flight save cannot commit a new content row for a key the purge or the erasure batch has deleted, and cannot start a new clock for it. If erasure already removed the rows, the daily purge deletes nothing for them and does not recreate them. If the purge already removed them, erasure completes and does not recreate them. The purge does not anonymise viewers. It only deletes these rows. Erasure still anonymises the viewer row as it does today, and that marker is what refuses later writes.

### Migration

Every D1 migration this slice touches:

| Migration                                         | Action                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/db/migrations/0001_init.sql`            | Unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `packages/db/migrations/0002_fts.sql`             | Unchanged. Not extended to these rows.                                                                                                                                                                                                                                                                                                                                                                                                  |
| `packages/db/migrations/0003_seed_defaults.sql`   | Unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `packages/db/migrations/0004_share_link.sql`      | Unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `packages/db/migrations/0005_screening_rooms.sql` | Unchanged. `share_questions.created_at` stays the question clock. No question-table change. The two existing indexes stay.                                                                                                                                                                                                                                                                                                              |
| `packages/db/migrations/0007_problem_room.sql`    | The problem-room migration. Additive. Creates the problem-template, proof-binding, assumption-entry, calculator-open, champion-brief, and `buyer_content_clock` tables. Adds `videos.synthetic INTEGER NOT NULL DEFAULT 0`. Existing stories stay 0. No backfill to 1. No seed of a real template or a real proof. Does not rewrite `0001` through `0006`. `0008_synthetic_origin.sql` adds `uploads.synthetic` and is also local only. |

The down migration that drops only those new tables and the `videos.synthetic` column is written in the implementation change, before any production apply of `0007`. It must not drop `share_questions`, `viewer_consents`, `video_rights`, or `search_fts`. This phase does not write that SQL and does not apply it. No remote migration is applied. An admin applies `0007` later, under `CONTRIBUTING.md` and `docs/deploy-cloudflare.md`.

### Audit

Approving a template, binding or unbinding a proof, and releasing a brief write an audit entry with the staff actor, the screening, the action, and the time. The entry does not copy the buyer's assumption values or the brief text. The audit entry does not replace the `synthetic` check.

The daily purge logs counts, concern names, leftover due counts, and oldest leftover ages only (`retention.done`, and `retention.overdue` when the alert fires), the same rule `docs/gdpr/retention.md` already states for the other drains. An erasure audit entry records that the erasure happened and how many viewer rows matched. It does not hold a question body, an answer, an assumption value, a unit, or brief text. The existing erasure path already rewrites audit metadata so it does not keep the person's address. This slice does not put the new content into that metadata.

Error responses for these routes use a generic code. The body does not echo a question body, an answer, a value, a unit, or brief text. Exception logs follow `apps/api/src/middleware/errors.ts`: the route pattern and the error class, not the bound parameters and not the buyer content. `retention.failed` already logs the error name only, for the same reason. Tests cover failed requests, not only `retention.done` and the erasure audit row.

### Cache

Every response that can carry this content, success or error, sets `Cache-Control: private, no-store`. `private` without `no-store` is not enough. These routes do not use the Workers Cache API and are not added to a CDN cache rule. They do not answer 304 for a body fetched before a purge, a revoke, or an erasure.

### Synthetic flag

The column is named `synthetic`. It is stored on `problem_templates` and on `videos`. Default on existing stories is 0. The server sets it. A field in the client request is ignored. Approve and bind refuse unless both stored flags are 1 and the rights verdict allows the story. Every buyer or staff read of the room and the brief loads both flags and refuses unless both are still 1. Clearing either flag later has the same result as a rights block: the room and the brief are not shown as evidence.

### Release

Release sets `champion_brief.status` to `released`. It does not mean a status change on the screening link. It does not insert into `dev_outbox`, `notifications`, or any mail row an existing sender or cron would deliver. It does not call a mailbox, a CRM, an MCP, or a model.

### Provider changes

None. No mailbox, no CRM, no MCP, no model call, no new media provider, no new alerter.

### Sentinel review

ACCEPT WITH CONDITIONS at `7d096dc4ae828678b5d2542e6595fb582b5b953b`. This delta is the write-up of those conditions. Sentinel has not reviewed this delta. Tony authorized implementation on the isolated branch `cursor/vision-speckit-pilot`, not merged (card t892s3372). No implementation task starts until that plan delta is reviewed. This phase does not start those tasks.

## Rollback

This phase has no deploy and writes no product data. Rollback of the spec branch is to leave it unmerged. `main` stays `df6f62c4d2f4022021466712bd62c6822b45ab43` until Tony merges something else.

A later implementation is additive. Reverting the code returns buyers to today's screening room. New tables are unused by the old code. The down migration is written before any production apply of `0007`. It drops only the new tables and the `videos.synthetic` column. It must not drop `share_questions`, `viewer_consents`, `video_rights`, or `search_fts`. This phase does not write that SQL and does not apply it. An admin deploys, per `CONTRIBUTING.md` and `docs/deploy-cloudflare.md`. This plan does not deploy.

Rows the purge or an erasure has already deleted stay deleted. Rollback of the branch does not restore them. A D1 Time Travel restore can. After that restore the purge and the erasures are applied again before the data is served, as FR-028 requires.

## Test plan

Tests are written to fail before the implementation they constrain. tasks.md lists them. The suite that must exist before the slice is called done:

- Pure tests for the brief state machine, the rights reuse, the unknown rules, the immutable clock, the cutoff at 90 × 24 hours, and the reserved per-concern statement budget.
- Repository tests that a delete-and-reinsert reuses `first_stored_at`, that the first-seen key has no content columns, and that the migration does not rewrite `share_questions`.
- Retention tests, against the one function, that each concern keeps its reserve, that leftover counts and ages are logged with no content, that a leftover older than 90 days plus one day fails the run, that a question, an entry, an open mark, and a brief older than 90 days are deleted fully, that a younger row remains, and that no R2 key remains.
- A race test that an in-flight save does not recreate a purged or erased row.
- Route tests that a forwarded link, a different buyer, and a revoked or expired share are refused, that error bodies and logs contain no buyer content, that success and error responses are `private, no-store`, that a client `synthetic` flag is ignored, and that release inserts no outbox, notification, or email row.
- One Playwright path: unavailable room, then synthetic template and cleared proof, then a save, then unknown for the rest, then a release with no send.

`npm test` is not run in this phase. No product code changes.

## Complexity Tracking

No constitution violation.

| Addition          | Why it is not a bolt-on                                                              |
| ----------------- | ------------------------------------------------------------------------------------ |
| No new dependency | The form, the draft, the metric, and the purge use the packages already in the repo. |
| No new schedule   | The purge is one function inside `runRetention`, on the cron the Worker already has. |
