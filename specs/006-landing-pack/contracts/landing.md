# LandingPack HTTP (Phase 1)

Staff routes need a signed-in staff session. Public routes do not. State-changing requests use the same cross-site header as the rest of the API.

## `POST /api/landings`

Body: `CreateLandingPackBody` (`videoId`, `slug`, `anonymize`, `document`).

- `201` draft: `{ id, slug, status: "draft", videoId, anonymize: { requested, pipeline: "not_run" }, document }`.
- `400` invalid document, or the video block names another id.
- `404` unknown or deleted video.
- `409` slug already used.
- `401` signed out.

No anonymise job is started.

## `POST /api/landings/:id/publish`

- `200` `{ id, status: "published", publishedAt }` when the bound video is published and has HLS.
- `409` when it is not. A draft stays a draft.
- `404` unknown pack.

## `GET /api/landings/:id/events`

Staff. `{ events: [] }` or `{ events: [{ id, packId, visitorId, email, occurredAt }] }`. No totals.

## `GET /api/public/l/:slug`

- `404` unknown or draft. No grant in the body.
- `200` `{ state: "published", slug, packId, blocks, media: { grant, exp, now, base }, consent: { policyVersion, analytics } }` when the video is playable. `analytics` is `true`, `false`, or `null`.
- `200` `{ state: "unavailable", slug, message }` when the pack is published and the video is not playable. No media, no consent prompt.

`base` is `/api/play/{grant}/`.

## `POST /api/public/l/:slug/playback-grant`

Body: `{ native?: boolean }`. Same grant rules as the page. `404` when no grant can be issued.

## `POST /api/public/l/:slug/consent`

Body: `{ email, analytics, policyVersion: "landing-view-v1" }`.

Stores the visitor and the choice. Sets `__Host-vision_landing`. Does not store a visit.

## `POST /api/public/l/:slug/events`

Body: `{ type: "view" }` only.

- `401` no session for this pack. No row.
- `403` session present, latest choice is not allow. No row.
- `201` `{ recorded: true, event: { id, packId, visitorId, occurredAt } }` after an allow.
- `400` any other event type. No row.

## Playback

`GET /api/play/:grant/master.m3u8` (and rendition playlists) refuse a landing grant that is expired, tampered, for another video or version, or for a pack that is not published. The refusal is `403`.
