# Contract: Segment subject

No new route. `GET /api/play/:grant/:rendition/:segment` calls `assertPlaybackSubject` after the grant signature and expiry check, and before any storage read. The manifest's subject check is that same function. `playback.ts` does not keep a second copy.

## Rule

- Staff grant (`user:{id}`): the user row exists and `disabled_at` is null.
- Viewer grant (`viewer:{id}` plus `shareId`): the screening exists, is not revoked, is not expired, the viewer belongs to it, and the video is still on it.
- Anything else: forbidden, message `Playback is no longer available`.

## Cost

One indexed D1 read per segment. A staff grant reads `users` by primary key. A viewer grant reads one join of `shares`, `viewers`, and `share_items`. The file read is unchanged. A revocation epoch would also be one indexed read, plus a migration and a new grant field, so it is not used.

## Not in this contract

`Cache-Control` stays `private, max-age=60` on a successful segment. Pull request 8 changes that header.
