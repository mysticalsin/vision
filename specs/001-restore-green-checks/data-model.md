# Data model: Restore a fully green main check

No stored data changes. These are the values the checks read.

## Attack check result

| Field    | Rule                                                                                                                                                        |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| id       | Existing identifier, unchanged. H1.b stays `H1.b`.                                                                                                          |
| area     | Existing area. H1.b stays `xss`.                                                                                                                            |
| title    | What the check proves. H1.b still requires the payload as inert JSON with nosniff. It also states that the unverified landing does not include the message. |
| pass     | True only when every clause of the check holds. A throw is not a result.                                                                                    |
| severity | Unchanged. H1.b stays `high`.                                                                                                                               |

The run summary is the count of results whose `pass` is true, over the count of results. It is printed only after every selected area returns.

## Screening message

| State              | Who can read it         | Body                                                                                                                                                                            |
| ------------------ | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unverified landing | Anyone with the link    | No `message` field. Title and sender name only.                                                                                                                                 |
| Verified reel      | The viewer who verified | `message` is the sender's text, a JSON string. Picture tags stay characters in that string. Content type starts with `application/json`. `x-content-type-options` is `nosniff`. |

The payload the attack check looks for is the literal text `<img src=x`. It must be found in the verified message string. It must not be required on the unverified landing.

## Playback capability snapshot

Collected in the browser under test, from a video element and the media-source constructor (ManagedMediaSource, else MediaSource, else WebKitMediaSource).

| Field       | Rule                                                                                                                                                                                                                                                                |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| nativeHls   | `canPlayType('application/vnd.apple.mpegurl')` is not an empty string.                                                                                                                                                                                              |
| mseBaseline | `isTypeSupported` is true for at least one of `video/mp4; codecs="avc1.42E01E,mp4a.40.2"`, `video/mp4; codecs="av01.0.01M.08"`, `video/mp4; codecs="vp09.00.50.08"`, `audio/mp4; codecs="mp4a.40.2"`, `audio/mp4; codecs="fLaC"`. False when no constructor exists. |
| supported   | `nativeHls` or `mseBaseline`.                                                                                                                                                                                                                                       |

Watching checks run when `supported` is true. They are held back only when it is false. The library video itself is unchanged: HLS, codecs `avc1.640016,mp4a.40.2`.
