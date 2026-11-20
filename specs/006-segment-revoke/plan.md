# Implementation Plan: Re-check access on every video segment

**Branch**: `cursor/vision-segment-revoke` | **Date**: 2026-11-20 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/006-segment-revoke/spec.md`

## Summary

After a grant is signed, `GET /api/play/:grant/:rendition/:segment` trusts it until `exp`. Manifests already call `authorizeManifest`. The segment route stops at `verifyGrant`. The share domain lock is checked when the grant is issued and is not checked on either byte route.

The fix calls the same authorisation on the segment route, and extends the viewer lookup the manifest already does so the domain lock is on that path. Every refusal on the three play routes uses one status and one body. No new column, no new dependency.

## Technical Context

**Language/Version**: TypeScript, Node 22, Cloudflare Workers (the API tests run in workerd).

**Primary Dependencies**: Hono, Drizzle, the existing `@vision/core` helpers `verifyGrant`, `shareState`, `domainLockAllows`. None added.

**Storage**: D1 tables that already exist: `shares`, `viewers`, `share_items`, `share_recipients`, `videos`, `video_versions`, `users`. R2 holds the HLS objects and is unchanged.

**Testing**: Vitest, `@cloudflare/vitest-plugin`, in-process `createApp` against local D1 and R2. Synthetic addresses only.

**Target Platform**: The Vision Worker. No deploy in this change.

**Performance Goals**: The new work on a segment is the lookup the manifest already pays: one join on primary keys for a viewer, plus the published-video read. A staff grant reads the user by primary key and the same video read. The green test records the median of those reads.

**Constraints**: Uniform refusal body. `no-store` on refusals and manifests. `private, max-age=60` stays on a successful segment. Production rate-limiter source stays byte-identical. No remote migration.

**Scale/Scope**: Three play routes, one query widened by columns it already joins, one domain rule that already exists.

## Constitution Check

_GATE: Must pass before Phase 0 research. Re-check after Phase 1 design._

| Principle | Result |
| --- | --- |
| I. Fit the architecture | Pass. HTTP stays in `apps/api/src/routes/playback.ts`. The lookup stays in `packages/db`. The domain rule stays `domainLockAllows` in `packages/core`. |
| II. One rule, one module | Pass. Share liveness stays `shareState`. The lock stays `domainLockAllows`. The route does not reimplement either. |
| III. Spec before code | Pass. This directory is the spec. `.specify/feature.json` points here. |
| IV. Test first | Pass. The red commit is the API tests, failing, before the route changes. |
| V. Secrets stay in a vault | Pass. Tests use the existing test peppers. No secret in the diff. |
| VI. Explain the number | Pass. The median is the time of the indexed reads, on the local D1, over a fixed sample. It is not a production latency promise. |
| VII. Quiet interface | Pass. No UI copy. |
| VIII. Client-facing allowlist | Not applicable. No new client-facing field. |
| IX. No new infrastructure | Pass. No migration, no new service, no deploy. |
| X. A rule before a model | Pass. No model. |
| XI. Do not invent | Pass. Room close is the existing `revoked_at`. Staff sign-in domains are not turned into a playback rule. Rights `revoked` is not newly applied to old links. |

Re-check after design: the same. No violation to track.

## Design

### Rejected: a revocation version inside the grant

A counter bumped on revoke, archive, delete, and domain edits, stored in the claims and compared on each request, needs a new column and a write on every path that withdraws access. A missed writer fails open. Share expiry is a timestamp, not an event: the request still has to read `expiresAt` or the counter is late. Once the request reads the share row, the counter is a second copy of facts that row already holds. Native grants would all have to be reissued to carry the counter, and the old shape would need a policy. That is a migration and a compatibility rule for a check the row can answer itself.

### Chosen: re-check the live row

`authorizeManifest` is the security boundary the manifest already uses. The segment handler calls it after the path shape check and before any R2 read, including `Range`.

`viewers.grantContext` is the viewer half of that boundary. It already joins `shares`, `viewers`, and `share_items` on primary keys (`shares.id`, `viewers.id`, `share_items (share_id, video_id)`). The same statement gains three values from those rows and one correlated count:

- `shares.domain_lock`
- `viewers.email`
- `COUNT(*)` from `share_recipients` on its primary key `(share_id, email)`, as the invite bit

`authorizeSubject` then:

1. Missing row: refuse. That is the viewer removed, or the video dropped from the share.
2. `shareState !== 'active'`: refuse. That is room close (`revoked_at`) and share expiry, in the order `shareState` already defines.
3. `domainLockAllows(lock, email, invited)` is false: refuse.

Staff grants keep the user read: the row exists and `disabledAt` is null. `findPublished` plus `authorizeAdminPreview` keep the video rules, including admin preview of a non-deleted unpublished version and refusal of `deleted`.

The published-video read and the user read are primary keys (`videos.id`, `users.id`, `video_versions.id`). No new index.

### One refusal

`grantOf`, `authorizeSubject`, and `authorizeAdminPreview` throw one `AppError('forbidden', 'Invalid or expired playback grant')` and no `details`. The HTTP body is `{ "error": { "code": "forbidden", "message": "Invalid or expired playback grant" } }` with status 403. A bad signature, an expired grant, a removed viewer, an expired share, a closed room, a domain lock, a disabled user, an archived video, and a deleted video are the same bytes.

A bad path stays 400. A missing object, when access still holds, stays 404. An unsatisfiable range, when access still holds, stays 416. Those are not access denials. The access check runs before the object read, so a withdrawn grant cannot use 404 or 416 to learn whether the object exists.

`securityHeaders` already sets `no-store` on an API response that did not set a policy. The refusal does not set one. The manifest helper keeps `private, no-store`. The segment success headers keep `private, max-age=60`.

### Overhead

The segment path gains the reads the manifest path already does, plus the invite count on the same statement as `grantContext`. The green test times `findPublished` and `grantContext` together, 50 times, on the local D1, and records the median. That median is the added database work, not the R2 read the segment already did.

Measured on this run: **median 3 ms** over 50 calls (`segment-revoke access lookup median 3.000 ms`). The local timer reported whole milliseconds. The test fails if that median reaches 30 ms. This is not a production latency promise.

### What this does not change

- Grant issuance, TTL, and the native cap.
- Admin preview of an archived or unpublished, non-deleted version.
- The 60-second private cache of a segment response the browser already stored. A new request is refused. A cached one is not a request.
- Problem-room availability, and rights `revoked` on an existing link.
- `allowed_domains` at sign-in.
- The production rate limiter. Its source is not edited.

## Security & data

### Auth

The holder of a still-signed, unexpired grant may fetch a segment or a manifest only while the live row says they may. A viewer needs the share active, their own row, the video still on the share and still the published version, and the domain lock (or an invite). A member needs an enabled user and the published version. An admin needs an enabled admin and a version of a video that is not deleted. Everyone else, and every bad signature, receives the same 403 body. The grant stays a bearer URL. It is not newly bound to the cookie.

### Data

No new column and no new row. The lookup reads `revoked_at`, `expires_at`, `domain_lock`, the viewer's email, the invite count, the video status, and the user `disabled_at`. The refusal body contains none of those values.

### Privacy and consent

Watch analytics are untouched. A refusal does not write a view event. Consent is not a playback gate.

### Retention

No new record. Nothing new to purge.

### Migration

None. The down migration is not required. Nothing is applied remotely.

### Audit

No new audit row. Revoke, archive, delete, and domain edits keep the audits they already write. A refused segment is not an audit event: it would record that a bearer URL was presented, on the hot path, and the body must not become a log line that names the cause.

### Provider changes

None. No mail, no AI, no MCP, no R2 API change.

### Sentinel review

The Sentinel HIGH debate is pending. No Sentinel review has been run.

## Rollback

Revert the commit that changes `playback.ts` and `grantContext`. No row was written by this feature, so there is nothing to migrate back. After the revert, a grant that has not reached `exp` can fetch segments again until `exp`, which is the behaviour this change removes. Manifests go back to refusing the cases they already refused, and to ignoring the domain lock. An administrator deploys a rollback. This plan does not deploy it. Rotating `PLAYBACK_SECRET` still invalidates every outstanding grant immediately, before or after the revert.

## Test plan

The red commit adds `apps/api/test/segment-revoke.test.ts` and does not change the route. Each denial test issues a real grant through the API, checks `verifyGrant` still accepts it, then expects segment, master, and rendition to be 403 with the one body and `no-store`. On this base they are not: the segment is 200. The domain case is 200 on the manifests as well. The verbatim vitest output, including the failed and passed counts, is `red-failure.txt` in this directory.

Command:

```bash
npm test -w @vision/api -- test/segment-revoke.test.ts
```

The green commit makes that file pass, updates the two library tests that pin the old segment behaviour, and adds the median measurement to the same file.

Controls that must keep passing: the other viewer, the invited address after a domain removal, the admin preview of an archived video, a successful segment's `private, max-age=60`, a successful manifest's `private, no-store`, a bad path at 400, a missing segment at 404.

Mutants, after green, are edits that delete one check. Each listed test must fail. The edits are not committed.

### Mutant record

Command for each: `npm test -w @vision/api -- test/segment-revoke.test.ts`, then the file was restored. Base file is 13 passed.

| Mutant | Edit | Result |
| --- | --- | --- |
| Viewer join | `grantContext` joins any viewer of the share, not the granted viewer id | 1 failed, 12 passed. Killed by "viewer is removed". |
| Missing row | `if (!share) return` instead of refusing | 2 failed, 11 passed. Killed by "viewer is removed" and "share no longer lists the video". |
| Share state | Delete the `shareState` call | 2 failed, 11 passed. Killed by "share expires" and "screening room is closed". |
| Expiry | Keep `revokedAt` only | 1 failed, 12 passed. Killed by "share expires". |
| Room close | Keep `expiresAt` only | 1 failed, 12 passed. Killed by "screening room is closed". |
| Domain lock | Delete the `domainLockAllows` call | 1 failed, 12 passed. Killed by "domain lock drops the viewer". |
| Published gate | A video that is not the published version calls `authorizeSubject` and returns, skipping admin preview | 4 failed, 9 passed. Killed by viewer archive, member archive, viewer delete, and admin delete. Admin preview of an archived video still passed. |
| Deleted status | Remove `videoStatus === 'deleted'` inside admin preview | 1 failed, 12 passed. Killed by "video is deleted for an admin". Archive tests still passed. |
| Staff disabled | `if (user) return`, ignoring `disabledAt` | 1 failed, 12 passed. Killed by "staff account is disabled". |

Room close and expiry share `shareState` in the committed code, because that function is the one definition of a share. The two partial mutants show each arm is required. The first published-gate attempt (`if (false)`) also crashed the admin-preview control on a null row (5 failed). That edit was discarded. The row above is the edit that removes the gate and still runs.

Proof on the final head, not on a mutant:

- `npm run typecheck`
- `npm run lint`
- `npm test` twice (every workspace unit suite)
- the new file 50 times
- the playback end-to-end specs: `e2e/player.spec.ts`, `e2e/share.spec.ts`, `e2e/viewer.spec.ts`

`e2e/a11y.spec.ts:259` (theme settle) is a known flake on main and is fixed elsewhere. If it appears, record it. Do not change that spec here.

Anything not run is NOT RUN, named in the pull request.

### Proof record

Run on `c2d8d16591c90eb866ab89311afb175426890692`. The commit after it only writes this record. Product code is unchanged.

- `npm run typecheck`: pass.
- `npm run lint`: pass.
- `npm test` twice. Each run: api 936, web 407, cf 117, core 622, db 111, root checks 31. All passed.
- `apps/api/test/segment-revoke.test.ts` fifty times: 50 pass, 0 fail.
- `e2e/player.spec.ts`, `e2e/share.spec.ts`, `e2e/viewer.spec.ts` on Chromium and WebKit: 97 passed, 2 skipped. The skips are `player.spec.ts` screenshots. `e2e/a11y.spec.ts` was not run, so the theme-settle flake at line 259 was not seen.

`packages/core/src/rate-limit.ts` sha256 `71980382d6cde149ed31ba208a8ddbcd2308d4357c5dbf9932148a1e31b7edf8`. `packages/db/src/rate-limiter.ts` sha256 `ed53a16caf9f511d81787a45eb94e29166cfa7297536e1fd7f556d21c2e12d40`. Both match the base. The attack script was not executed against a live server. NOT RUN.

## Project Structure

### Documentation (this feature)

```text
specs/006-segment-revoke/
├── spec.md
├── plan.md
├── tasks.md
└── red-failure.txt    # written with the red commit
```

### Source Code (repository root)

```text
apps/api/src/routes/playback.ts          # segment calls authorizeManifest; one refusal
packages/db/src/repos/viewers.ts         # grantContext returns the lock, the email, the invite bit
apps/api/test/segment-revoke.test.ts     # red, then green
apps/api/test/library.test.ts            # characterization updated in the green commit
docs/runbook.md                          # the revocation-lag sentence
docs/state-machines.md                   # row 23
CHANGELOG.md
```

**Structure Decision**: The monorepo layout above. No new package.

## Complexity Tracking

No constitution violation. Nothing to justify here.
