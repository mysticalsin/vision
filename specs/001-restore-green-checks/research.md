# Research: Restore a fully green main check

## 1. Security attack run exits 2 before the summary

**Decision**: Keep check H1.b, and evaluate its payload proof on the verified reel. Treat a missing `message` as a failed predicate, never as a throw. Keep requiring the unverified landing to withhold the message.

**Rationale**: `GET /api/public/s/:token` returns `state`, `sender`, `title`, `itemCount`, `expiresAt`, and `access`. It does not include `message`. `apps/api/test/public-share.test.ts` requires that: the message is returned only from `GET /api/public/s/:token/reel` after verification. H1.b does this:

```ts
const l = landing.json as { title: string; message: string };
l.message.includes('<img src=x');
```

When `message` is absent, `l.message` is `undefined` and `.includes` throws `TypeError`. `main().catch` then calls `process.exit(2)`. The summary after the area calls never runs.

The historical row in `docs/security/attack-results.md` records H1.b as a pass from when the landing still returned the message. The landing was later changed to withhold it. The attack check was not updated, so it crashes instead of recording a result.

Putting `message` back on the unverified landing would make the old line pass and would weaken the privacy control the API tests lock. The reel already returns `message: share.message` as JSON (`apps/api/src/routes/public-share.ts`). Checking that body preserves the proof: JSON content type, `x-content-type-options: nosniff`, and the picture tag still present as text. Requiring the landing to omit `message` makes the check stricter, not easier.

**Alternatives considered**:

- Guard with optional chaining and let a missing message pass. Rejected: that removes the payload proof (weakens H1.b).
- Restore `message` on the public landing. Rejected: contradicts the privacy tests and discloses the sender's text before verification.
- Catch the TypeError inside `check()` only. Rejected: the check would then fail (exit 1) because the payload is not on the landing, and the run would still not be green.

## 2. WebKit "This browser cannot play the video"

**Decision**: Do not change the player or the fixture. Hold back only those browser checks that need the Play control, and only when a capability probe says this browser cannot play the library video. Chromium never matches that probe.

**Rationale**: The title is `ERRORS.unsupported` in `VisionPlayer.tsx`. The player sets `unsupported` only when `Hls.isSupported()` is false and `video.canPlayType('application/vnd.apple.mpegurl')` is empty (`use-player-engine.ts`). It does this before loading any media. The Play control is rendered only when `engine.phase === 'ready'`, so those checks time out on the Play button while the page shows that title.

The library video served in e2e is the fake-media HLS fixture, not the source mp4 (the fake pipeline does not read the upload). The fixture playlist is:

```text
#EXT-X-STREAM-INF:BANDWIDTH=225600,AVERAGE-BANDWIDTH=223474,RESOLUTION=864x480,CODECS="avc1.640016,mp4a.40.2"
```

`ffprobe` on `hls/480p/seg_00000.ts`: H.264 High, yuv420p, 864x480, plus AAC-LC, 48000 Hz, mono. The width is a multiple of 16, so the SPS has no crop.

### Capability probe (Playwright 1.64, browsers in `.cache/ms-playwright`, Linux)

Chromium (Chrome for Testing 156.0.8078.4, playwright chromium v1248):

| Probe                                                                      | Result                                |
| -------------------------------------------------------------------------- | ------------------------------------- |
| `MediaSource`                                                              | function                              |
| `ManagedMediaSource`                                                       | undefined                             |
| `Hls.isSupported()`                                                        | true                                  |
| `Hls.isMSESupported()`                                                     | true                                  |
| `canPlayType('application/vnd.apple.mpegurl')`                             | `maybe`                               |
| `canPlayType('video/mp4; codecs="avc1.640016,mp4a.40.2"')`                 | `probably`                            |
| `MediaSource.isTypeSupported('video/mp4; codecs="avc1.42E01E,mp4a.40.2"')` | true                                  |
| `MediaSource.isTypeSupported('video/mp4; codecs="avc1.640016,mp4a.40.2"')` | true                                  |
| `MediaSource.isTypeSupported('video/mp4; codecs="vp09.00.50.08"')`         | true                                  |
| `MediaSource.isTypeSupported('video/mp4; codecs="av01.0.01M.08"')`         | true                                  |
| `MediaSource.isTypeSupported('audio/mp4; codecs="mp4a.40.2"')`             | true                                  |
| Minimal page, `video.src` = fixture `master.m3u8`                          | `playing`, `videoWidth` 864, no error |
| Minimal page, hls.js on the same fixture                                   | `playing`, `videoWidth` 864, no error |
| Minimal page, `sample.mp4` (H.264 High + AAC)                              | `playing`, `videoWidth` 1920          |
| Minimal page, generated VP9/Opus WebM                                      | `playing`                             |

WebKit (Playwright WebKit 27.2, playwright webkit v2370, Ubuntu 24.04 build):

| Probe                                                                                                                                                                           | Result                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MediaSource`                                                                                                                                                                   | function                                                                                                                                                          |
| `ManagedMediaSource`                                                                                                                                                            | function                                                                                                                                                          |
| `Hls.isSupported()`                                                                                                                                                             | false                                                                                                                                                             |
| `Hls.isMSESupported()`                                                                                                                                                          | true                                                                                                                                                              |
| `canPlayType('application/vnd.apple.mpegurl')`                                                                                                                                  | empty string                                                                                                                                                      |
| `canPlayType('application/x-mpegURL')`                                                                                                                                          | empty string                                                                                                                                                      |
| `canPlayType('video/mp4')` and avc1 / mp4a variants                                                                                                                             | empty string                                                                                                                                                      |
| `canPlayType('video/webm; codecs="vp9,opus"')`                                                                                                                                  | empty string                                                                                                                                                      |
| `canPlayType('video/webm; codecs="vp8,vorbis"')`                                                                                                                                | empty string                                                                                                                                                      |
| `canPlayType('audio/mpeg')`, `audio/wav`                                                                                                                                        | empty string                                                                                                                                                      |
| `canPlayType('video/ogg; codecs="theora"')`                                                                                                                                     | `probably`                                                                                                                                                        |
| `canPlayType('audio/ogg')`                                                                                                                                                      | `maybe`                                                                                                                                                           |
| `MediaSource.isTypeSupported` for avc1.42E01E, avc1.640016, avc1.42E01E+mp4a.40.2, avc1.640016+mp4a.40.2, mp4a.40.2, vp09.00.50.08, av01.0.01M.08, fLaC, vp8, vp9, opus, vorbis | false                                                                                                                                                             |
| `ManagedMediaSource.isTypeSupported` for the same list                                                                                                                          | false                                                                                                                                                             |
| Minimal page, `video.src` = fixture `master.m3u8`                                                                                                                               | renderer crash (`Target page, context or browser has been closed`, console `CRASH`)                                                                               |
| Minimal page, `video.src` = `sample.mp4`                                                                                                                                        | same crash                                                                                                                                                        |
| Minimal page, `video.src` = generated VP9/Opus WebM                                                                                                                             | same crash                                                                                                                                                        |
| hls.js with `preferManagedMediaSource: false` on the fixture                                                                                                                    | fatal `mediaError` / `manifestIncompatibleCodecsError`: `one or more CODECS in variant not supported: ["avc1.640016,mp4a.40.2"]`. `Hls.isSupported()` still false |

`Hls.isSupported()` is false because MSE exists but none of hls.js's baseline codecs (`avc1.42E01E,mp4a.40.2`, `av01.0.01M.08`, `vp09.00.50.08`, `mp4a.40.2`, `fLaC`) pass `isTypeSupported`. Native HLS is not advertised. The player therefore shows "This browser cannot play the video" before any request for the fixture. Forcing hls.js does not play the fixture either: the variant codecs are rejected. Pointing a plain `<video>` at the fixture crashes this WebKit build.

**Alternatives considered**:

- Change the player to fall back to a progressive file. Rejected: the checks exist to exercise HLS grants, segment retry, and renditions. A progressive file does not. Real Safari has native HLS; this Linux WebKit build does not, and the unsupported message is the product's correct response.
- Re-encode the fixture as Theora/Ogg, the only type this WebKit advertises (`probably`). Rejected: the player never loads a progressive Ogg file, hls.js is not supported here, and Theora does not exercise MPEG-TS HLS. Same behaviour would not be tested.
- Re-encode as VP9 or AV1 fMP4. Rejected: both `MediaSource` and `ManagedMediaSource` report those codecs unsupported, and a VP9 WebM crashes the renderer.
- Skip the whole WebKit project. Rejected: sign-in, landing, privacy, and other checks that never play still pass and must keep running.
- Skip whenever the project name is `webkit`. Rejected: that skips by default, including a future WebKit build that can play.

## 3. Where the hold-back is applied

**Decision**: Withdrawn. Playwright WebKit 27.2 (`webkit-2370`) on a host whose media libraries are installed reports `ManagedMediaSource.isTypeSupported` true for `avc1.42E01E,mp4a.40.2`, `avc1.640016,mp4a.40.2`, VP9, AV1, and AAC, and plays the fixture. The same build is what CI uses. On that build the capability skip never fires, so the skip was removed. An earlier probe that reported every codec unsupported was this machine before those host libraries were installed, not the CI WebKit build.

**Rationale**: A skip that does not run on the WebKit build under test is dead code. Watching checks run in both browsers.

## 4. WebKit "Target crashed" on the watch test

**Decision**: Not in this change. It does not occur on `df6f62c4`.

**Evidence**: A full WebKit project run of `e2e:ci` on that commit, on a host whose WebKit reported no Media Source codecs, finished with 12 failed, 164 passed, 36 skipped, 66 did not run, exit 1. The log contains no "Target crashed" and no renderer crash. `e2e/viewer.spec.ts` watch fails on a Play-button timeout; the saved page shows the heading "This browser cannot play the video". `e2e/share.spec.ts:51` passes. The 66 that did not run are later tests in serial files stopped by those 12 failures, not crashes. After the host media libraries are installed, the same `webkit-2370` build plays the fixture (section 3), and the failure that remains is the picture-in-picture property in section 5.

## 5. Picture-in-picture on WebKit 27.2

**Decision**: Block picture-in-picture and remote playback with the content attributes `disablepictureinpicture` and `disableremoteplayback`. The download check asserts those attributes. Where the IDL properties exist, they must be true. Where `requestPictureInPicture` exists, the download check clicks the video and accepts only `InvalidStateError` whose message names `disablePictureInPicture`. `NotAllowedError`, the rejection from a call with no user gesture, does not pass. Where that entry API is absent, the attribute check stands on its own.

**Evidence** (Playwright 1.64.1, `webkit-2370`, WebKit 27.2, and Chromium 156):

|                                                           | Chromium                                                               | WebKit                                  |
| --------------------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------- |
| `disablePictureInPicture` on `HTMLVideoElement.prototype` | getter/setter                                                          | absent                                  |
| `disableRemotePlayback` on the prototype                  | getter/setter                                                          | absent                                  |
| `setAttribute('disablepictureinpicture','')`              | attribute present, property `true`                                     | attribute present, property `undefined` |
| `requestPictureInPicture()` after metadata, attribute set | `InvalidStateError`: `"disablePictureInPicture" attribute is present.` | function absent                         |
| `webkitSetPresentationMode`                               | absent                                                                 | absent                                  |

Assigning the missing property on WebKit does not create the IDL attribute by itself; `setAttribute` does, and HTML lowercases the name. There is no WebKit-specific picture-in-picture control in this build. Picture-in-picture cannot be requested. The check is not skipped.
