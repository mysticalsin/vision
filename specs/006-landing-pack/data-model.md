# LandingPack data model (Phase 1)

## Document

`LandingPackDocument` is JSON, version `1`, with `blocks` a fixed triple:

| Order | type    | fields                                                                 |
| ----- | ------- | ---------------------------------------------------------------------- |
| 1     | `hero`  | `headline` (plain text, 1–120), optional `subhead` (plain text, 1–280) |
| 2     | `video` | `videoId` (library video id). Must equal the pack's `video_id`.        |
| 3     | `cta`   | `label` (plain text, 1–40), `href` (`https` only)                      |

Unknown keys, markup (`<`, `>`), a different order, extra blocks, and an `html` block are invalid. No field holds raw HTML.

## `landing_packs`

| column                                   | notes                                                        |
| ---------------------------------------- | ------------------------------------------------------------ |
| `id`                                     | ULID                                                         |
| `slug`                                   | unique public address, lowercase                             |
| `status`                                 | `draft` or `published`                                       |
| `video_id`                               | the one library video. Not deleted at create time.           |
| `document`                               | the JSON above                                               |
| `anonymize`                              | `0` or `1`, stored only. Pipeline state is always `not_run`. |
| `created_at`, `updated_at`, `created_by` | staff member                                                 |
| `published_at`                           | set when status becomes `published`, otherwise null          |

A draft is not served publicly. Publish requires the video to be published and to have its HLS prefix. If that stops being true later, the address answers `unavailable` and no new grant is issued.

## Visitors, choice, visits

`landing_visitors`: one row per pack and email.

`landing_consents`: append-only. `analytics` is the allow (`1`) or refusal (`0`), `policy_version` is `landing-view-v1`, `decided_at` is the time. The latest row for that policy (newest `decided_at`, then newest `rowid`) is the choice. An older policy counts as no choice.

`landing_sessions`: hashed cookie token, visitor, pack, expiry. The cookie is `__Host-vision_landing`.

`landing_view_events`: `id`, `pack_id`, `visitor_id`, `occurred_at`. No watch time, play count, or score. A row is inserted only when the latest choice is allow and the pack is published. The insert is one statement with that condition in the `WHERE`, so a check-then-write gap cannot store a refusal.

The staff list joins the visitor email onto those four fields. It has no aggregate.

## Media

A published, playable pack gets a playback grant with subject `landing:{packId}`, the pack's video id, and the published version id. The same grant format as screenings is reused. Manifest fetch checks the signature, expiry, that the pack is still published, that the video id matches, and that the version is still the published one. Segments keep the existing rule: signature and expiry only, until the grant ends.

A landing grant cannot carry a screening id. A draft never receives a grant.

## Not stored

Third-party tracker ids, model HTML, anonymise output, watch progress.
