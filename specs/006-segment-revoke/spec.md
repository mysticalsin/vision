# Feature Specification: Re-check access on every video segment

**Feature Branch**: `cursor/vision-segment-revoke`

**Created**: 2026-11-20

**Status**: Draft

**Input**: Backlog SEGMENT-REVOKE / RB-1, originally red-team finding F-RT-1 (Medium). Base `b5e59df16b8ef67ea81becefa5affe56afcfa583`.

## Findings

Playback is a signed grant in the URL. The Worker never hands out a storage URL. Three routes issue a grant, and three routes serve bytes. Only the byte routes are in this defect. Line numbers are from that base commit.

### Who issues a grant

A grant is `base64url(JSON claims).base64url(HMAC-SHA256)`. The claims are `sub`, `videoId`, `versionId`, optional `shareId`, and `exp` (`packages/core/src/playback-grant.ts`). `verifyGrant` checks the signature in constant time and that `now < exp`. It does not read the database.

| Caller | Route | Subject | Lifetime |
| --- | --- | --- | --- |
| Staff library | `POST /api/videos/:id/playback-grant` (`apps/api/src/routes/library.ts`) | `user:{id}` of the signed-in member. No `shareId`. | `PLAYBACK_GRANT_TTL_SECONDS` (300), or the video length plus 30 minutes, capped at 4 hours, when the body says `native: true`. |
| Admin preview | `POST /api/admin/versions/:versionId/playback-grant` (`apps/api/src/routes/admin-review.ts`) | `user:{id}` of an admin, for one version that need not be published. | Same TTL rule. |
| Viewer | `POST /api/public/s/:token/videos/:videoId/playback-grant` (`apps/api/src/routes/public-share.ts`) | `viewer:{id}` plus `shareId`. Issued only after `viewerContext`: the share is active, the viewer session is live, and `mayOpen` allows the address (domain lock, or an invitation). | The same TTL, and never past the viewer session. The session itself ends at the share's expiry. |

A grant minted by the viewer route therefore cannot outlive that share's expiry. A grant that was signed earlier, or re-signed in a test with a later `exp`, can. Native grants are the long case in production: up to 4 hours, and the player cannot refresh them.

### Who serves the bytes

All three live in `playbackRoutes` (`apps/api/src/routes/playback.ts`). The grant is the only credential. There is no cookie check.

| Route | What it checks today |
| --- | --- |
| `GET /api/play/:grant/master.m3u8` | `grantOf` (signature and `exp`), then `authorizeManifest`. |
| `GET /api/play/:grant/:rendition/index.m3u8` | Same, after the rendition name matches `/^\d{3,4}p$/`. |
| `GET /api/play/:grant/:rendition/:segment` | `grantOf`, then the rendition and `seg_NNNNN.ts` shape. It does **not** call `authorizeManifest` or `authorizeSubject`. |

`authorizeManifest` loads the published video (`library.findPublished`: primary key, status `published`, published version id). If that row is missing or the version id differs, it falls through to `authorizeAdminPreview` (active admin, version belongs to the video, video status is not `deleted`, HLS prefix matches the claims). Otherwise it calls `authorizeSubject`.

`authorizeSubject` (`playback.ts`, the comment above the function states the gap):

- `user:{id}`: the user row exists and `disabledAt` is null.
- `viewer:{id}` with a `shareId`: `viewers.grantContext` returns a row and `shareState` is `active`.
- Anything else, including a viewer grant with no share, is refused.

`grantContext` (`packages/db/src/repos/viewers.ts`) is one statement: `shares` by primary key, inner join `viewers` on `(id, share_id)`, inner join `share_items` on `(share_id, video_id)`. It returns `expiresAt` and `revokedAt`, or null when the viewer is gone or the share no longer lists the video. It does not return the domain lock or the viewer's address.

`shareState` (`packages/core/src/shares.ts`) is the one definition of a share: revoked wins, then `expiresAt <= now`, otherwise active.

Manifest responses set `Cache-Control: private, no-store`. A successful segment sets `Cache-Control: private, max-age=60`. API answers that do not set a policy, including JSON errors, get `no-store` from `securityHeaders`.

### What already stops, and what keeps playing

Measured by the existing tests and by reading the two authorisation functions. "Stops" means the next request is 403. "Plays" means a still-unexpired grant receives 200.

| Change | Master and rendition manifest | Segment |
| --- | --- | --- |
| Viewer row removed | Stops. `grantContext` is null. | Plays. |
| Share past `expiresAt` | Stops. `shareState` is `expired`. | Plays. |
| Screening room closed (`shares.revoked_at` set; this is what `POST /api/shares/:id/revoke` writes) | Stops. `shareState` is `revoked`. | Plays. |
| Video archived, or any non-published status, for a viewer or a member | Stops. Not published, and they are not an admin preview. | Plays. The library test names this: segments are served on the grant alone. |
| Video deleted, including an admin's grant | Stops. Admin preview rejects `deleted`. | Plays. |
| Video archived, admin preview grant | Still plays. Preview of a non-deleted version is intentional. | Plays. |
| Staff user `disabled_at` set | Stops. | Plays. The library test names this too. |
| Share no longer lists the video | Stops. The `share_items` join is empty. | Plays. |
| Domain lock no longer allows that address, and they are not invited | **Plays.** `mayOpen` runs at grant issue and on the room. Neither manifest nor segment calls it. | Plays. |
| Grant `exp` reached | Stops. | Stops. `verifyGrant` rejects it. |
| Bad signature | Stops, 403, message "Invalid or expired playback grant". | Same. |

There is no `rooms.disabled` column. The screening room is the share. Closing it sets `revoked_at`. The problem-room calculator (`assembleRoom`) can be unavailable while the reel still plays. Rights status `revoked` blocks putting a story on a **new** link. The rights function says existing links are not re-judged. This fix does not add that re-judgment.

Staff sign-in domains (`allowed_domains`) are checked when a code is issued, not on a playback grant. A grant is bound to a user id. Removing a domain does not disable the user. That removal is not a playback check today, and this fix does not invent one. Disabling the user is the staff cutoff, and the segment route currently ignores it.

The manifest and the segment already disagree about the denial text when the manifest does refuse: "Playback is no longer available" versus "Invalid or expired playback grant". Those two bodies tell a caller whether the signature was bad or the access row changed.

The pentest recorded the segment hole as residual R-03 and as attack check D3.c (the check passes on any status). `docs/runbook.md` tells an operator that playback continues until the grant expires, up to 4 hours for a native grant.

## Clarifications

### Session 2026-11-20

- **Q: What is "room disable"?** → A: There is no second flag. Closing the screening room is `shares.revoked_at`, written by `POST /api/shares/:id/revoke` and by the disable-user batch. The problem-room calculator becoming unavailable is not a video access check.
- **Q: What is "viewer revoke"?** → A: That viewer row is gone. The share can stay active for everyone else. There is no separate revoke-viewer route; the row is the access.
- **Q: What is "video disable"?** → A: Status `archived`. "Video delete" is status `deleted`. An admin preview of an archived, non-deleted version keeps working, matching the manifest. A deleted video stops for the admin too.
- **Q: Is domain removal applicable?** → A: Yes, for a share domain lock. The lock is already enforced when the grant is issued. It is not enforced on the manifest or the segment. Removing an `allowed_domains` sign-in domain is not a playback check.
- **Q: Live re-check, or a revocation version on the grant?** → A: Live re-check. See the plan. No migration.

## User Scenarios & Testing

### User Story 1 - A withdrawn viewer cannot fetch the next segment (Priority: P1)

A viewer has a grant that has not reached `exp`. Their access is then withdrawn: they are removed, the share expires, or the screening room is closed. The next segment request is refused. The next manifest request stays refused. Another viewer of a still-open room keeps playing.

**Why this priority**: This is F-RT-1. A native grant is a bearer URL for up to 4 hours.

**Independent Test**: Issue a viewer grant against synthetic data, apply one of the three changes, request `GET /api/play/:grant/720p/seg_00000.ts` with no cookie. The grant still verifies. The response is the uniform refusal.

**Acceptance Scenarios**:

1. **Given** two viewers of one live screening and a grant for each, **When** the first viewer row is deleted, **Then** that grant's segment, master, and rendition are refused, and the second viewer's segment is still served.
2. **Given** a grant whose own `exp` is still in the future, **When** the clock reaches the share's `expiresAt`, **Then** the segment is refused.
3. **Given** a live grant, **When** the share's `revoked_at` is set, **Then** the segment is refused, including a `Range` request.

### User Story 2 - An unpublished or deleted video stops (Priority: P1)

Archiving or deleting the video stops segments for a viewer and for a member. Deleting it stops an admin as well. Archiving it does not stop an admin preview.

**Why this priority**: The manifest already stops the non-admin cases. The segment does not, so a player that holds the playlist never learns the video was withdrawn.

**Independent Test**: Same shape as story 1, with `videos.status` set to `archived` or `deleted`.

**Acceptance Scenarios**:

1. **Given** a viewer grant or a member grant, **When** the video is archived or deleted, **Then** the segment is refused while the grant's `exp` is still in the future.
2. **Given** an admin grant, **When** the video is deleted, **Then** the segment is refused.
3. **Given** an admin grant, **When** the video is archived and the version is still the one in the grant, **Then** the segment and both manifests are still served.

### User Story 3 - A domain lock is enforced on the bytes (Priority: P1)

The lock already decides who may open the room and who may be issued a grant. After the grant exists, removing that viewer's domain, when they are not an invited recipient, refuses the segment and both manifests. Adding them to the invite list lets the same grant play again.

**Why this priority**: This is the case the manifest does not already cover. A caller can tell the routes apart today.

**Independent Test**: Domain lock `buyer.test`, viewer `ada@buyer.test`, not invited. Change the lock to `other.test`. Request the segment, the master, and the rendition.

**Acceptance Scenarios**:

1. **Given** a grant issued while the lock allowed the domain, **When** the lock no longer lists that domain and the address is not invited, **Then** the segment, the master, and the rendition are refused with the same status and body.
2. **Given** that refusal, **When** the address is inserted into `share_recipients`, **Then** the same grant's segment is served again.

### Edge Cases

- A grant at or past `exp` is refused for the manifest and the segment, as today.
- A bad signature is refused with the same status and body as a withdrawn grant.
- A well-signed grant whose access still holds, and whose path is not `seg_NNNNN.ts` under a rendition, stays a validation error.
- A missing segment object, when access still holds, stays 404.
- A `Range` that cannot be satisfied, when access still holds, stays 416 with `no-store`.
- Successful segments keep `Cache-Control: private, max-age=60`. Successful manifests keep `private, no-store`. Refusals are `no-store`.
- Staff `allowed_domains` removal does not, by itself, stop a grant.
- A rights record of `revoked`, and a problem room that is not available, do not by themselves stop a segment of a published video on a live share.

## Requirements

### Functional Requirements

- **FR-001**: Every segment request and every manifest request MUST re-check the live access state after the signature and `exp` succeed.
- **FR-002**: A viewer segment MUST be refused when the viewer row is gone, the share is revoked, the share is expired, the share no longer lists the video, or the video is not the published version in the grant.
- **FR-003**: A viewer or member segment MUST be refused when the video is archived or deleted. An admin segment MUST be refused when the video is deleted, and MUST still be served for a non-deleted version that is no longer published.
- **FR-004**: A staff segment MUST be refused when that user is missing or `disabled_at` is set.
- **FR-005**: A viewer segment and both manifests MUST apply the same domain lock as grant issuance: exact domain, or an invited recipient. An empty lock allows the holder.
- **FR-006**: Every access refusal on these three routes MUST use one status and one JSON body, with no `details` and no reason that differs by cause. That includes a bad signature, an expired grant, and each live-state cause.
- **FR-007**: Refusals MUST be `Cache-Control: no-store`. Successful segments MUST keep `private, max-age=60`. Successful manifests MUST keep `private, no-store`.
- **FR-008**: The check MUST be the existing indexed reads (share, viewer, share item, published video, user). No new table, column, or dependency.
- **FR-009**: Tests use synthetic rows and the in-process API. They do not call production.

### Key Entities

- **Playback grant**: Signed claims. `exp` is necessary and not sufficient.
- **Screening room**: A `shares` row. Closed means `revoked_at` is set. Expired means `expiresAt <= now`.
- **Viewer**: A row on that share. Removing the row withdraws that person only.
- **Domain lock**: `shares.domain_lock`, plus `share_recipients` as the invite exception.
- **Video**: `published` is playable by holders. `archived` is an admin preview only. `deleted` is nobody.

## Success Criteria

### Measurable Outcomes

- **SC-001**: For each of viewer removal, share expiry, room close, video archive, video delete, and domain-lock removal, a segment request with a grant that still verifies is refused.
- **SC-002**: The refusal status and JSON body are identical across those causes and across a bad signature.
- **SC-003**: The other viewer, an invited address, and an admin preview of an archived video still receive the segment.
- **SC-004**: The added reads are primary-key lookups. The test records their median time on the local database.

## Assumptions

- "Room disable" is `shares.revoked_at`. A new disabled column is not added.
- "Viewer revoke" is the absence of that viewer row, not a new status.
- Admin preview of a non-deleted unpublished version stays.
- The 60-second private cache on a segment the browser already holds is unchanged. A new request is what this feature refuses.
- In-process Hono tests against the local D1 and R2 are the API integration tests this repository already uses.
