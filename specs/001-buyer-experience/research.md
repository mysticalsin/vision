# Research: Problem room

Phase 0 for `specs/001-buyer-experience`, updated after card t892s3372. Decisions below are fixed by main `df6f62c4d2f4022021466712bd62c6822b45ab43` or by Tony's answers in spec.md Clarifications. No answer is invented. Where a sentence below is a reading of his words, it says so.

## Decision: This slice is the problem template, one cleared proof, the calculator stub, the champion brief, and the 90-day purge

**Rationale**: Private buyer questions are already on main. `packages/core/src/rooms.ts` groups questions and the meeting brief, `packages/core/src/question-state.ts` is the transition, `packages/db/migrations/0005_screening_rooms.sql` creates `share_questions`, and `apps/api/src/routes/public-share.ts` plus `apps/api/src/routes/shares.ts` expose ask, answer and resolve. `e2e/rooms.spec.ts` covers a private question answered by staff and confirmed by the buyer. Retro-specifying that asking would describe shipped work. The roadmap's next unbuilt step that does not send mail is the problem room. Tony's standing answer, "Keep buyer questions for 90 days", and card t892s3372, "Keep buyer calculator entries and champion-brief text 90 days, then delete them fully", put the purge in this same slice. The first pass left the purge out. That gap is closed here.

**Alternatives considered**: A separate spec for the question purge. Rejected after the owner answers. The three stores share one retention rule and one job. Spec Outlook send. Rejected. This pilot sends nothing, and the roadmap lists send after the brief.

## Decision: Reuse the existing rights verdict

**Rationale**: `rightsVerdict` in `packages/core/src/rooms.ts` already blocks revoked, expired, stale, internal-only, channel-excluded and, when the gate is enforce, unreviewed stories. Illustrative stories are labelled and are not client evidence. Binding a proof requires a cleared story that this function does not block. A second rights engine would be a bolt-on.

**Alternatives considered**: A new "curated catalog" object beside `video_rights`. Rejected. The catalog is the approved template plus one binding. The rights record stays the source.

## Decision: One brief per buyer, no merge

**Rationale**: The roadmap says calculator edits are buyer-owned, and questions on main are already private to the asking viewer. Merging two buyers' numbers into one brief would invent a combined case. Each buyer has their own entries and their own brief. Staff release that buyer's brief.

**Alternatives considered**: One link-level brief that staff compose from every viewer. Rejected. It shows one buyer another buyer's numbers, which FR-007 forbids.

## Decision: Keep the three buyer records 90 days, then delete them fully, on the job that already runs

**Rationale**: Card t892s3372 and the standing question sentence both say 90 days. The production Worker already runs `0 3 * * *` (`apps/api/wrangler.jsonc`, production triggers). `apps/api/src/worker.ts` handles `scheduled`, `apps/api/src/scheduled.ts` calls `runRetention`, and `packages/core/src/retention.ts` is the one module that owns the drains. Adding a cron, a binding, or another worker would be new infrastructure. It is not required, and it is not added.

The new work is one function, `purgeBuyerRoomRecords`, called once from `runRetention`. Inside it, three concerns run in order: questions, calculator records (entries, then open marks), brief text. They are not three jobs and not three deletes in the routes.

Re-counted from `packages/core/src/retention.ts`: 1 settings read + 11 drains × 80 + at most 8 upload statements = 889. The shared budget of 10 is withdrawn. Each of questions, entries, open marks, and briefs has 2 reserved delete statements, plus 1 observation statement: 9. Worst case 898. Two statements stay unused. A hard stop refuses a statement past 898. Carrying a row to the next day is not meeting the 90-day clock. A leftover older than 90 days plus 24 hours fails the run through the existing `retention.failed` path. No new alerter.

**Alternatives considered**: A new cron in wrangler. Rejected. The existing daily handler is enough, and a new trigger would be an owner decision this plan does not take. Three separate drains of 80 statements. Rejected. That would pass the 900-statement cap, and the user asked for one function with separate concerns.

## Decision: The clock is 90 × 24 hours from first store, and it does not move

**Rationale**: Tony said "90 days", not "3 months". `READ_NOTIFICATION_RETENTION_MS` is already 90 × 24 hours. `retentionMonths` is a different setting (1 to 60 months, a month of 30.44 days) for view events and the audit log. Using it here would change his period. The clock starts when the row is first stored. A later edit does not move it. That is the reading of "then delete them fully" that does not let edits keep the text indefinitely. It is not a second sentence from Tony. spec.md Assumptions says so.

**Alternatives considered**: Reset the clock on every edit. Rejected. A buyer who keeps editing would never be purged. Start the clock at `answered_at` for questions. Rejected. The answer is content of the same row, and the row would then outlive 90 days from the ask.

## Decision: Delete fully means the row, the derived text, and any object or cache

**Rationale**: Questions live only in D1 `share_questions`. The meeting brief is computed in `packages/core/src/rooms.ts` and is not stored. Champion-brief text will be the body column of the new brief row. Assumption values will be the value column. No R2 key exists for any of them, and the share routes that show this kind of text are uncached. "Delete fully" still deletes an object when a row has a key, then deletes the row. This slice stores no key, so the object count is zero. After the row is gone, the next read has nothing to cache.

**Alternatives considered**: Blank the body and keep the row. Rejected. Tony said delete fully, not anonymise. Anonymising is what the daily job already does to viewer rows, and that is a different concern.

## Decision: Erasure is immediate, and the daily purge does not undo it

**Rationale**: `erase` in `packages/db/src/repos/privacy.ts` already deletes that person's question rows at once, and it rewrites audit metadata so the address is not kept. The same erasure deletes that person's calculator entries, open marks, and brief rows, without waiting for day 90. Whichever of erasure and the purge runs second finds nothing to delete and does not recreate the rows. Audit and `retention.done` carry counts and concern names only.

**Alternatives considered**: Make erasure wait for the daily job. Rejected. A person who asks to be erased should not wait up to 90 days. Skip questions in erasure because the purge will get them. Rejected. Erasure already deletes them, and removing that would weaken a path that exists on main.

## Decision: The metric lives on the screening, not on the watch-analytics page

**Rationale**: `apps/web/src/routes/admin/analytics.tsx` is the watch-analytics report, which is optional and consent-gated. A count of explicit saves is a different figure. Placing it there would blur Allow. Staff already open the screening at `apps/web/src/routes/screening-detail.tsx`. Rows the purge has deleted are not in the count.

**Alternatives considered**: Add the rate to the org analytics page. Rejected for this slice. The grain is the link, and the org page is where watch figures live.

## Decision: No new dependency and no provider call

**Rationale**: Principle III. The UI, the database and the test runner already exist. Release does not call a mailbox. `docs/deploy-cloudflare.md` already says that with the mailer disabled, staff copy the link. This slice does not change that.

**Alternatives considered**: A templating library for the brief. Rejected. The brief quotes four known parts. String assembly in the existing core package is enough.

## Decision: Unknown brief status loads as draft

**Rationale**: A corrupt status must not look released. The question thread loads an unknown status as resolved so it cannot be answered again. The safe closed state for a brief is the opposite: unreleased. The pure function lives beside the question one, in its own file, for the reason in plan.md.

**Alternatives considered**: Load unknown as released. Rejected. It would show a brief nobody released.

## Decision: The typo is ignored

**Rationale**: Tony, card t892s3372: "\"6 6 6\" is a typo, ignore it". It is not a value, a score, a range, or a string the tests must preserve or forbid by name.

**Alternatives considered**: Keep a test that the string is absent. Rejected. That would keep the typo in the spec.

## Decision: Synthetic rooms only, and no counsel step

**Rationale**: Tony, card t892s3372: "Only synthetic test rooms for now; no real template or proof asset yet" and "No legal sign-off needed, as I said before". A template or proof that is not a synthetic test is refused. There is no legal-review state. Tests use synthetic stories, the same boundary `CONTRIBUTING.md` already sets for fictional data. Production rows are not seeded.

**Alternatives considered**: A counsel-approved flag on the template. Rejected. He said no legal sign-off is needed. Pick a sample problem from the roadmap journey. Rejected. That journey is labelled illustrative, and he said there is no real asset yet.

## Decision: Implementation is authorized on this branch, and this phase does not build

**Rationale**: Tony, card t892s3372: "Yes, implement the buyer-experience slice on an isolated branch, not merged". The branch is `cursor/vision-speckit-pilot`. Sentinel has not reviewed Security & data. This phase updates the spec, the plan, and the tasks. It does not change product code.

**Alternatives considered**: Start the writer in the same change as the spec update. Rejected. The phase instruction is to stop after the spec update, and Sentinel reviews the plan before any build.

## Unresolved on purpose

None. The five questions and the standing question sentence are RESOLVED in spec.md Clarifications. The first-stored clock is a reading of those sentences, labeled as such in spec.md Assumptions, not an open owner question.
