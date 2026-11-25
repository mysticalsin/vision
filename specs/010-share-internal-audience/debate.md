# Plan debate: Existing share links and an internal audience

Risk: high. The change decides what a public buyer link may still show. Software Factory requires a debate. The buyer poster sends `Cache-Control: private, no-cache` so a reload asks the server again. Segments stay `private, max-age=60`.

| Role     | Round 1 | Round 2 |
| -------- | ------- | ------- |
| Devin    | AGREED  |         |
| Sentinel | AGREED  |         |

CONSENSUS: AGREED

## Context and owner decision

A buyer link used to re-check publish status when it was opened, and not the audience. A video placed on the link while it was external stayed on that link after the audience became internal. The page, the picture, the stream, and the segments still worked.

Tony, 19 Nov 2026, 22:24 BRT, verbatim: "Yes, existing share links should stop showing a video once it's internal-only."

The earlier decision stays. A video with audience `internal` remains in the Library for every signed-in member. This debate is only the buyer link.

The predicate is `buyerShareVisible` in `packages/core/src/rooms.ts:68`. It returns false only when the audience is `internal`. `named_client`, `external`, null, and a missing row stay visible. `rightsVerdict` calls it at `packages/core/src/rooms.ts:94`, so a new link is still refused. The share rows are not deleted, so setting the audience back shows the same link.

## Threat and abuse

- A buyer keeps a link created last week. Staff mark one story internal. The buyer reloads and still receives the title, the duration, the poster, or the media.
- The buyer, or anyone who saved a video id from the old playlist, requests that id on the live token and learns from a distinct status or message that this id is the internal one.
- A playlist of two stories hides one by leaving a blank row, a count of hidden items, or the word internal.
- A playback URL saved before the change keeps delivering new bytes after the change.
- A question asked about the story, or a chapter line, still carries the title after the change.
- The same rule is copied once per route, and one copy is dropped.

## Not adopted

Revoking the link when the audience changes. The owner asked to stop showing the video, not to end the screening. Other stories on the same link stay. The rows stay, so the link works again when the audience is no longer internal.

A 403 with a reason. Forbidden says the story is there and this caller may not have it. The mutants that returned 403 died. The answer is the not-found already used for a video the link does not contain.

A placeholder tile. A grey row, a missing title, or a count of omitted stories says the story existed. The playlist omits the row. The landing count does not include it.

A creation-time snapshot of the audience. That is the defect. The check is at view time. The mutant that left only the creation check died: `itemCount` stayed 2.

A 410 on the video routes, matching an unknown share token. That status is what the viewer treats as the whole screening ending, and it would differ from the 404 of a video id that was never on the link. The video routes use the 404.

## Design

One predicate. Callers do not write `audience === 'internal'`.

`buyerShareVisible` is used by:

- `rightsVerdict` at `packages/core/src/rooms.ts:94`, for a new link and for the problem room.
- `buyerShareFacts` at `packages/db/src/repos/viewers.ts`, for the landing count and the buyer title. The audience column is on the same read as the share rows. The filter is the predicate, not a second SQL copy.
- The reel at `apps/api/src/routes/public-share.ts:432`.
- `playableItem` at `apps/api/src/routes/public-share.ts:461`. The poster, the playback grant, and watch events call it. `itemOf` already left-joins `video_rights` (`packages/db/src/repos/viewers.ts:245`), so the denial is not a second query.
- Question list at `apps/api/src/routes/public-share.ts:606` and question create at `apps/api/src/routes/public-share.ts:620`.
- `assertBuyerShareAudience` at `apps/api/src/routes/playback.ts:49`. Manifests call it from `authorizeManifest` at `apps/api/src/routes/playback.ts:91`. Segments call it at `apps/api/src/routes/playback.ts:162`, before any byte is read. A grant whose subject starts with `viewer:` is checked. A `user:` grant is the signed-in app and is not checked.

## Routes

Buyer routes. A share token or a viewer cookie is enough.

| Route                                                  | File:line                                                                                                                                                                      | Predicate                                                                                                                                                                                                                                           |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/public/s/:token` landing count               | `apps/api/src/routes/public-share.ts` uses `buyerShareFacts`                                                                                                                   | Yes. Count only the visible rows. A title the sender typed stays. A title generated from the video names is rebuilt from the visible rows. The stored screening title is unchanged.                                                                 |
| `GET /api/public/s/:token/reel` room playlist          | `apps/api/src/routes/public-share.ts:407`, filter at `:432`                                                                                                                    | Yes. The internal row is omitted, including title, duration, poster URL, and chapters.                                                                                                                                                              |
| `GET /api/public/s/:token/videos/:id/poster` thumbnail | `apps/api/src/routes/public-share.ts:468` calls `playableItem` at `:470`                                                                                                       | Yes. Internal throws before the picture is read.                                                                                                                                                                                                    |
| `POST /api/public/s/:token/videos/:id/playback-grant`  | `apps/api/src/routes/public-share.ts:484` calls `playableItem` at `:486`                                                                                                       | Yes. No grant is minted after the flip. The subject is `viewer:` at `:497`.                                                                                                                                                                         |
| `POST /api/public/s/:token/events` analytics           | `apps/api/src/routes/public-share.ts:511` calls `playableItem` at `:516`                                                                                                       | Yes. The throw is before `recordEvent` at `:522`. No new watch row.                                                                                                                                                                                 |
| `GET /api/public/s/:token/questions`                   | `apps/api/src/routes/public-share.ts:595`, redact at `:606`                                                                                                                    | Yes. The buyer's words stay. `videoId` and `videoTitle` become null.                                                                                                                                                                                |
| `POST /api/public/s/:token/questions`                  | `apps/api/src/routes/public-share.ts:614`, check at `:620`                                                                                                                     | Yes. Same validation error as a video the link does not contain.                                                                                                                                                                                    |
| `POST /api/public/s/:token/otp/request`                | `apps/api/src/routes/public-share.ts:317`                                                                                                                                      | Does not call the predicate. It does not read a video id. The only title it can mail is the screening title (`:350`), after the response, and only for a live link. The body is the same neutral sentence for every address.                        |
| `POST /api/public/s/:token/otp/verify`                 | `apps/api/src/routes/public-share.ts:357`                                                                                                                                      | Does not call the predicate. A dead token fails `isActive` at `:364` before a session is created. The body is `{ ok: true }` or the same invalid-code error. No video.                                                                              |
| `GET /api/play/:grant/master.m3u8`                     | `apps/api/src/routes/playback.ts:129` calls `authorizeManifest` at `:131`, which calls the predicate at `:91`                                                                  | Yes, for a `viewer:` grant.                                                                                                                                                                                                                         |
| `GET /api/play/:grant/:rendition/index.m3u8`           | `apps/api/src/routes/playback.ts:142` calls `authorizeManifest` at `:146`                                                                                                      | Yes, for a `viewer:` grant.                                                                                                                                                                                                                         |
| `GET /api/play/:grant/:rendition/:segment`             | `apps/api/src/routes/playback.ts:154`, predicate at `:162`, `Cache-Control: private, max-age=60` at `:166`                                                                     | Yes, for a `viewer:` grant, before a full read and before a range read (`:170`). HEAD is not a separate route. Hono dispatches HEAD to this GET and drops the body (`node_modules/hono/dist/hono-base.js:257`), so the predicate runs for HEAD too. |
| `GET /api/public/s/:token/room` problem room           | `apps/api/src/routes/public-share.ts:156` calls `roomFor`. The verdict is `packages/db/src/repos/problem-room.ts:390`, which calls `rightsVerdict`, which calls the predicate. | Yes. An internal proof returns `{ available: false, evidence: false }` at `problem-room.ts:394`. No statement, no video id, no brief body.                                                                                                          |
| `POST /api/public/s/:token/room/assumptions`           | `apps/api/src/routes/public-share.ts:181`                                                                                                                                      | Does not call the predicate. The body is `{ stored: true }`. It does not read a video title, duration, chapter, or picture. It can still store a number after the proof is hidden. That number is not returned while `GET .../room` is unavailable. |
| `POST /api/public/s/:token/room/brief`                 | `apps/api/src/routes/public-share.ts:205`                                                                                                                                      | Does not call the predicate. The response is `{ stored: true }`. The text is the buyer's own draft. `GET .../room` does not return it while the proof is internal.                                                                                  |

Routes that do not serve the story on a share token.

| Route                                      | File:line                                                                                                                                                                                                                                                                                                                                       | Why it cannot leak the story to a buyer link                                                                                                                                                                                       |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Captions and transcripts as their own URLs | No route. `GET .../videos/:id/captions` and `.../transcript` fall through to the API 404. The test compares that body with the same path on an unknown token (`apps/api/test/share-internal-audience.test.ts:417`). Chapters are the only caption text on the buyer playlist, and they leave with the omitted reel row (`public-share.ts:441`). | There is no handler to forget the predicate.                                                                                                                                                                                       |
| Download                                   | No buyer download route. `GET .../videos/:id/download` is the same 404 as an unknown token (same test). Source download is `GET /api/admin/sources/:id/download` at `apps/api/src/routes/admin-sources.ts:15`, behind admin auth. The player sets `controlsList="nodownload"`.                                                                  | A share token does not reach the source file.                                                                                                                                                                                      |
| Thumbnail other than the poster            | No `.../thumbnail` route. Same 404 comparison as the caption paths. The poster is the thumbnail, and it uses `playableItem`.                                                                                                                                                                                                                    |                                                                                                                                                                                                                                    |
| In-app transcript, chapters, and poster    | `GET /api/videos/:id` at `apps/api/src/routes/library.ts:81` returns the transcript at `:93`. `GET /api/videos/:id/poster` at `:98`. `POST /api/videos/:id/playback-grant` at `:112` mints `sub: user:` at `:124`.                                                                                                                              | `requireUser` at `library.ts:43`. A viewer cookie is not a staff session. The Library decision is that a signed-in member still sees an internal video. The test reads the title and the transcript as that member after the flip. |
| Staff screening detail                     | `GET /api/shares/:id` items at `apps/api/src/routes/shares.ts:373`                                                                                                                                                                                                                                                                              | Staff session. The seller still sees the story they put on the link. Not a buyer path.                                                                                                                                             |
| Staff question brief                       | `GET /api/shares/:id/questions` at `apps/api/src/routes/shares.ts:464`                                                                                                                                                                                                                                                                          | Staff session. The title stays for the person who answers. The buyer list is the one that redacts.                                                                                                                                 |
| Page meta and OG                           | `apps/web/index.html:5` is viewport, color scheme, theme color, and a fixed description. No `og:` or `twitter:` tags. `useViewerDocument` at `apps/web/src/lib/viewer.ts:235` sets the title to `Vision · Mantu` and `noindex, nofollow`. It does not read the video.                                                                           | A share URL's HTML shell does not contain the story title.                                                                                                                                                                         |
| `GET /api/public/meta`                     | `apps/api/src/routes/public-share.ts:129`                                                                                                                                                                                                                                                                                                       | Privacy contact, auth provider, retention. No video.                                                                                                                                                                               |
| `POST /api/public/s/:token/consent`        | `apps/api/src/routes/public-share.ts:538`                                                                                                                                                                                                                                                                                                       | Records allow or withdraw. It does not name a video.                                                                                                                                                                               |
| `POST .../questions/:id/resolve`           | `apps/api/src/routes/public-share.ts:638`                                                                                                                                                                                                                                                                                                       | Returns the question id and `resolved`. It does not return a title.                                                                                                                                                                |

## Existence leak

Compared on head `680c82e`, in `apps/api/test/share-internal-audience.test.ts`.

A video that became internal, requested on the live token, against a video id that was never on that link:

- Poster, playback grant, and events: same status `404`, same body `{ error: { code: "not_found", message: "Video not available" } }`, same headers. The test snapshots status, body, and the full header list.
- `Cache-Control` on a denial is `no-store`. That is also the cache header of an unknown share token.

## 404 and 410

An internal-only video is byte-equal to a video not in the share. Same status, same body, same headers. The test snapshots them.

A dead token's 410 comes before any video id is read. `viewerContext` throws `gone` at `apps/api/src/routes/public-share.ts:106` when the share lookup is not active. That lookup is the token hash only (`:105`). The video id is not read. The body is `{ error: { code: "gone", message: "This screening has ended" } }`. That difference from the video 404 is acceptable. Copying the 410 onto one video id of a live link would mark that id as special, and the viewer page treats 410 as the whole screening ending.

- Timing. The unknown token returns after the share lookup. The live token always resolves the viewer session, then `itemOf`. Internal and not-on-the-link take that same path. The audience is a column of that query (`viewers.ts:245`), not a query that runs only when the audience is internal. The rate-limit hit on events happens for both, and for neither unknown token. No watch row is written (`view_events` stays 1, the event stored before the flip).
- Manifest and segment of a grant minted before the flip match a missing playlist and a missing segment: `404`, body `Not found`, `Cache-Control: no-store`. They do not match a bad grant, which is `403`. A bad grant fails the signature and does not touch the database, so it is faster. An internal viewer grant checks the signature, reads the audience once, and returns before storage. A missing segment on a still-visible video does that same audience read and then a storage miss. The audience read is on every viewer segment, not only the internal one. The early return before storage is the remaining timing difference between "internal" and "file missing". It does not return the title, the duration, or a byte of media.
- Landing. An unknown token is `{ state: "ended" }`. A live link stays `{ state: "active" }` with `itemCount` equal to the stories still visible. A title the sender typed stays. A title Vision generated from the video names is rebuilt from the videos the buyer can still see (`buyerFacingShareTitle`), so it does not name an internal story or count it in "+ N more". The row stored for staff is the original title. A link whose only story is now internal shows a count of 0. That is the omission, not a hidden-count field.
- Playlist. The JSON of the hidden title, the chapter `LX1 hidden chapter`, the transcript line, and the video id is absent. There is no placeholder and no match for hidden, unavailable, or internal.
- Problem room. Unavailable and a link with no template share `{ available: false, evidence: false }`. The proof's statement is not added.

## Side effects

Watch events and analytics. An event for the hidden video is rejected by `playableItem` before `recordEvent`. Rows stored before the flip stay. Consent is per viewer, not per video, and is unchanged. Staff analytics for the screening still exist. They are not a buyer response.

Cached manifests. A manifest answer sets `Cache-Control: private, no-store` at `apps/api/src/routes/playback.ts:125`. A denial is `no-store` from the error path. A manifest fetched before the flip is not a stored copy the browser is allowed to reuse.

Cached segments. A successful segment keeps `Cache-Control: private, max-age=60` at `apps/api/src/routes/playback.ts:166`. Devin accepts that residual. The bound is 60 seconds. The manifest is `private, no-store`, so no new playback can start from a stored manifest. Bytes already received cannot be recalled. A shared cache is not allowed to store a `private` response.

Buyer poster. The success header is `Cache-Control: private, no-cache` at `apps/api/src/routes/public-share.ts:479`. The browser must revalidate before showing the picture again. `private, max-age=300` was the defect: a reload within five minutes could show the picture after the audience became internal, without asking the server. The library poster is still `private, max-age=300`, because a signed-in member still sees an internal video.

A grant issued before the flip. See the next section. Its lifetime does not skip the audience check. The default buyer grant is 300 seconds (`apps/api/src/config.ts:17`). A native grant is the duration plus 30 minutes, capped at 4 hours (`packages/core/src/playback-grant.ts:104`), and also capped by the viewer session (`public-share.ts:494`).

## A playback token from before the flip

No. A new request does not keep streaming.

The grant in the test is minted while the audience is still external (`share-internal-audience.test.ts:263`). The master playlist and `seg_00000.ts` return 200 (`:269` and `:273`). The audience is then set to internal (`:294`). The same grant's master playlist, rendition playlist, full segment, and `Range: bytes=0-3` are `404` (`:387` to `:414`). The segment body does not contain the media. The other video's grant, minted the same way, still returns 200 (`:396`). A signed-in member's `user:` grant still plays (`:485`).

The code path is `assertBuyerShareAudience` (`playback.ts:49`). The buyer grant's subject is `viewer:` (`public-share.ts:497`), so the check runs. It runs inside `authorizeManifest` (`playback.ts:91`) for both playlists, and at `playback.ts:162` for a segment, before `storage.get` and before a range. The signature is not a record of the old audience. On a revoked or expired link, that audience check runs before `authorizeSubject` (`playback.ts:92`). An internal video is then 404. Any other video on that dead link is 403 from `authorizeSubject`. That difference is Info. See N4.

Residual, accepted. A segment fetched before the flip may remain in the browser for at most 60 seconds (`private, max-age=60`). It cannot be recalled from the server, and the manifest is not stored, so playback cannot start again from that copy. The buyer poster no longer has a five-minute lifetime. A new request of the poster revalidates.

## Rollback

Worker-only redeploy to version `352143d3`, deployment `7c2f965b`, built from main `021fae89`. No migration was added. Share rows, rights rows, and watch rows are untouched, so the data is unaffected. That Worker goes back to showing the video on the old link. This pull request does not deploy.

## Failing test, before the fix

Red commit `1f404f1a` (full `1f404f1`, the failing-tests commit on this branch).

`packages/core/src/buyer-share-visible.test.ts` failed because `buyerShareVisible` was not a function.

`apps/api/test/share-internal-audience.test.ts` failed because the landing `itemCount` stayed 2 after the audience became internal. The link had been created first.

`e2e/share-internal-audience.spec.ts` is the rendered page: two titles, then one, then both again.

Mutants, each alone, against that API test. All died. The new-share refusal stayed green.

- Reel omission removed. Both titles remained.
- Landing count ignored the audience. `itemCount` stayed 2.
- Manifest check removed. The pre-flip grant returned 200.
- Segment check removed. The pre-flip segment returned 200.
- Poster check removed. The poster returned 200.
- Poster returned 403. It did not match the not-found of a video the link does not contain.
- Manifest returned 403. It did not match the missing-manifest 404.
- Audience checked only at creation. `itemCount` stayed 2.
- Buyer poster `Cache-Control` restored to `private, max-age=300`. The revalidation test failed: expected `private, no-cache`, received `private, max-age=300`.

`npm test` on the fix: 2157 passed. New end-to-end spec, 50 repeats, default workers (2): 101 passed (setup, 50 Chromium, 50 WebKit), 0 failed.

## Sentinel info notes

Docs only. No code change in #30.

- N1. The rights audit does not record the audience from and to. `apps/api/src/routes/admin-videos.ts:143` writes `video.rights_update` with `metadata.from` and `metadata.to` set to the status only (`:146`). Same on main. Follow-up, not this change.
- N2. Setting the audience back to external shows the video again on every link that still holds it. Nobody is notified. That is the restore Tony asked for. It is a known effect, not a new notice.
- N3. Cache rules for `/api/play/*` and `/api/public/*` that might be set in the Cloudflare dashboard are not in this repo. Confirm them in the deploy checklist before a deploy. This pull request does not deploy.
- N4. Info. An unexpired viewer grant for a revoked or expired link gets 404 when the video is internal and 403 when it is not. `authorizeManifest` calls `assertBuyerShareAudience` at `playback.ts:91` before `authorizeSubject` at `:92`. The 403 is the dead-link answer. The 404 is the internal-video answer. No change in this pull request.
- N5. The timing difference between an internal denial and a missing segment is the one already written under Existence leak. The audience read runs for every viewer segment. The internal path returns before storage. It does not return the title or a media byte.
- N6. A buyer question about a video that becomes internal loses `videoId` and `videoTitle` on the buyer list (`public-share.ts:606`). The question body stays. A staff answer is free text (`apps/api/src/routes/shares.ts:492`). It is not generated from the video.
- N7. Revoked, expired, stale, and channel blocks are still judged when a link is created, and are not applied again when the link is opened. `packages/core/src/rooms.ts:76` says so. Only internal is re-checked at view time.
- N8. OTP request and verify are in the route table above. They do not read a video id.

## Sign-off

Devin: AGREED, conditional: poster cache fixed red-first in #30 as above; segment max-age=60 accepted as a documented residual; route table and byte-equality confirmed by my exact-head verifier on the final head.

Sentinel:

CONSENSUS: AGREED (Sentinel, security) at 680c82e74d5834d4323bff6b6d8dec3af92d0bd2 tree a3dd47f6. Every buyer route applies buyerShareVisible at view time: landing count, reel, poster, grant, events, questions, manifests, segments including Range and HEAD, and the problem room. An internal video returns the same 404 with no-store as a video not on the link. LX-1 closed for internal. Conditional on the poster Cache-Control fix in the next head, which I'll check as a delta. Confidence 0.85. Not merge approval. Security Q&A NOT RUN.

CONSENSUS: AGREED (Sentinel, security) at b486868cbc95afba385647754b74074b8a0fc1bb tree a5f5b7e8, unconditional. The poster delta PASS (d306f8a1, 0.9) carries over unchanged because src is byte-identical to 2636ecba. The new test only adds coverage: a 404 rather than 304 for an internal poster, and a 410 before findSession. Confidence 0.9. Not merge approval. Security Q&A NOT RUN. 2026-11-20 02:05 BRT.

Devin: AGREED, unconditional, on b486868cbc95afba385647754b74074b8a0fc1bb (PREMERGE-vision-pr30-b486868c.md, ec5193c4).

CONSENSUS: AGREED
