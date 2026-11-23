# Implementation Plan: Changelog and state guards

**Branch**: `cursor/vision-changelog-statemachines-2` | **Date**: 2026-11-12 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/002-changelog-state-guards/spec.md`

## Summary

Write a short Keep a Changelog from main's first-parent merges. Then close three Sentinel findings on main, each as one failing test commit and one fix commit: segment requests re-check the subject before reading bytes (F-RT-1), an upload claim is a leased column distinct from the finish time (F-RT-3), and a sign-in code cannot be consumed after expiry while a new code replaces the slot in one store call (F-RT-4).

## Technical Context

**Language/Version**: TypeScript on Node 22. Workers vitest for the API and database packages. Node vitest for core.

**Primary Dependencies**: Existing workspace. No new dependency.

**Storage**: Local D1 through the vitest migrations. One additive column on `uploads`. No remote D1 or R2.

**Testing**: One red commit and one green commit per finding, then `npm run typecheck`, `npm run lint`, `npm test`, and `npm run e2e:ci`.

**Target Platform**: The existing Worker. No new infrastructure.

**Project Type**: Web service plus a root changelog.

**Performance Goals**: A segment does one indexed read, then the file read it already did.

**Constraints**: No live requests. Synthetic data only. Ordinary pushes. Draft pull request. F-RT-2, F-RT-5 and F-RT-6 are not changed. No edit to `docs/state-machines.md`.

**Scale/Scope**: Changelog, contributing line, one segment check module, the upload claim writer, one migration, the sign-in store.

## Constitution Check

_GATE: Must pass before Phase 0 research. Re-check after Phase 1 design._

Constitution read from `cursor/vision-speckit-pilot:.specify/memory/constitution.md` (1.0.0, ratified 2026-11-12). It is not copied onto this branch.

| Principle                 | Gate                                                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| I. Simple first           | The changelog is a short list. The segment check is the check the manifest already uses.                                 |
| II. No bolt-ons           | The segment check is a function the route calls. The claim is a column on the upload row, not a second table.            |
| III. Delete before adding | No new dependency. No reducer for machines that already have a single guarded write and no finding.                      |
| IV. Explicit state        | Compare-and-set on the sign-in accept and on the upload claim. The inventory file is not edited; this plan points at it. |
| V. Red first              | tasks.md puts a failing test before each fix.                                                                            |
| VI. Security and data     | Filled below.                                                                                                            |
| VII. Evidence over claims | Anything not run is NOT RUN.                                                                                             |
| VIII. Owner decisions     | Sentinel's report is the finding list. No new question.                                                                  |
| IX. One source per rule   | The constitution and the inventory are referenced, not copied.                                                           |

Post-design: the same gates hold. The upload change is an additive column because the task asks for a distinct claim. It is not a second status machine beside `completed_at`.

## Security & data

### Auth

Segment playback re-reads the staff account or the screening before the file. A missing or disabled account, a revoked screening, an expired screening, or a video that is no longer on that screening is forbidden. The grant signature and expiry stay as they are. Who may request a sign-in code is unchanged.

### Data

The changelog stores no personal data. `uploads.claimed_at` is an epoch millisecond or null. Existing finish times stay. Sign-in rows still store a hash, not the code.

### Privacy and consent

None on this branch. F-RT-2 is specified and left to pull request 7.

### Retention

Unfinished uploads, including a claim whose lease is already older than the purge cutoff, stay on the abandoned-upload list. A claim newer than that cutoff is left for the client to retry. Finished uploads are not listed. No new retention period.

### Migration

`ALTER TABLE uploads ADD COLUMN claimed_at`. Null on every existing row. No backfill. Rows that the old claim already marked finished stay finished, and cannot be told apart from a real finish.

### Audit

No new audit action. A lost upload claim writes nothing.

### Provider changes

None.

### Sentinel review

The attached red-team report is the input. A second Sentinel pass on this branch is NOT RUN.

## Project Structure

### Documentation (this feature)

```text
specs/002-changelog-state-guards/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
├── checklists/requirements.md
├── tasks.md
└── analysis.md
```

### Source

```text
CHANGELOG.md
CONTRIBUTING.md
apps/api/src/segment-access.ts
apps/api/src/routes/playback.ts
apps/api/src/routes/admin-uploads.ts
apps/api/test/segment-access.test.ts
apps/api/test/library.test.ts
packages/db/migrations/0008_upload_claim.sql
packages/db/migrations/0009_pending_upload_abort.sql
packages/db/src/schema.ts
packages/db/src/repos/uploads.ts
packages/db/src/retention-store.ts
packages/db/test/uploads.test.ts
packages/core/src/otp.ts
packages/core/src/otp.test.ts
packages/core/src/ports.ts
packages/core/src/changelog.test.ts
packages/db/src/otp-store.ts
packages/db/test/otp-store.test.ts
```

**Structure Decision**: The segment rule lives in `segment-access.ts` so `playback.ts` gains one call. Pull request 8's cache-header edit stays in `playback.ts` and is not repeated. The upload lease stays on the upload row.

## Reported overlaps

- `apps/api/src/routes/playback.ts` is also edited by pull request 8. That branch calls `authorizeManifest` in the segment handler and sets `Cache-Control: private, no-store`. This branch calls `assertPlaybackSubject` in that handler and from `authorizeManifest`, and does not change the cache header. The copied subject check is gone. Landing order is pull request 9, then 8, then this one, so the rebase keeps `authorizeManifest` on the segment route and `private, no-store`.
- `apps/api/test/library.test.ts` is also edited by pull request 8. This branch changes one assertion: after a staff account is disabled, the current segment is forbidden. Pull request 8 changes that same assertion, plus the cache-header expectations and the archived-video segment test.
- `packages/db/src/schema.ts`, `packages/db/migrations/meta/_journal.json`, and `packages/db/src/retention-store.ts` are also edited by pull request 9 (`0006_problem_room` and `0007_synthetic_origin`). This branch adds `0008_upload_claim` and `0009_pending_upload_abort`. Until this branch is rebased onto pull request 9, `0006` and `0007` are absent. Tests and Wrangler apply `*.sql` by filename, so a missing number is skipped. When all four files are present they run `0006`, `0007`, `0008`, then `0009`. When only this branch is present, `0008` and `0009` run after `0005`. The statements touch different tables. Apply `0008` and `0009` to production before this code deploys.
- `deleteAbandonedUploads` gains the clock it uses to judge the lease and returns the ids it removed. Pull request 9 rewrites `purgeAbandonedUploads` in `packages/core/src/retention.ts` and the same call. This branch adds the clock argument, deletes first, and aborts only the returned ids (`retention.ts` delete, then abort). That branch still aborts every listed upload before the delete. On the rebase, keep this branch's order. The purge test fails if an abort is recorded before the delete.

## Phase 0 and Phase 1

See [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), and [quickstart.md](./quickstart.md).
