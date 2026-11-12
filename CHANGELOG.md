# Changelog

The format is Keep a Changelog. A released section is a first-parent merge on `main`. Unreleased items are not in production.

## [Unreleased]

Pending. Not released.

- [PR #6](https://github.com/mysticalsin/vision/pull/6) — mobile viewer assertion and the 0005 deploy note
- [PR #7](https://github.com/mysticalsin/vision/pull/7) — withdraw watch-analytics consent
- [PR #8](https://github.com/mysticalsin/vision/pull/8) — defects from the review of `df6f62c4`
- [PR #9](https://github.com/mysticalsin/vision/pull/9) — Spec Kit pilot and the buyer-experience work
- [PR #10](https://github.com/mysticalsin/vision/pull/10) — changelog, and guards for segment playback, upload completion, and sign-in expiry. Apply `0008_upload_claim` and `0009_pending_upload_abort` before that code deploys. A portal erase also removes a pending abort whose filename is the safe form of that person's address.

## [df6f62c4] - 2026-11-12

The live site and its resources are in [docs/deployment-record.md](docs/deployment-record.md). Merge of [PR #5](https://github.com/mysticalsin/vision/pull/5).

### Added

- Screening rooms: story rights, domain lock, buyer questions, and consent receipts (`1be8f8a`, `192bf53`)
- State-machine guards for version processing, media polling, uploads, questions, the player, watch time, data views, and the watermark (`3ae37c9` through `72bd6fa`)

### Fixed

- The screening message stays hidden until the viewer is verified (`b0bbfe3`)
- Color scheme comes from the stylesheet (`f8e7cc1`)
- A declined viewer stays listed and stays out of the counts (`a43e0c5`)

## [1e73b84] - 2026-11-09

[PR #4](https://github.com/mysticalsin/vision/pull/4).

### Fixed

- Analytics windows end at the returned `now` (`c205874`)
- A failed screening refresh keeps the screening that was already loaded (`1edfde9`)
- The expiry notice no longer covers the screening figures (`8824e80`)
- The toast list keeps its focus ring (`af69855`)

## [ef33745] - 2026-11-08

[PR #3](https://github.com/mysticalsin/vision/pull/3).

### Fixed

- Screening completion counts every viewer, not only the 500 listed (`4d2b9cd`)
- Global analytics labels say first verification (`dae21cc`)

## [c4e141d] - 2026-11-04

[PR #2](https://github.com/mysticalsin/vision/pull/2).

### Fixed

- The French OCR test finds a Latin font on macOS or Linux (`d9f9a12`)

## [ee8b733] - 2026-11-04

[PR #1](https://github.com/mysticalsin/vision/pull/1).

### Added

- README, showcase pictures, contributing guide, security policy, and CI (`ab6d329`, `ca86e8a`, `5e947b6`)

## [d26cba3] - 2026-11-04

Merge of `feat/vision-mvp` (`d26cba3`).

### Added

- The Vision MVP: library, upload and review, screenings, and playback

### Fixed

- Native playback grants are capped at 4 hours (`e4aa60d`)
- Disabling a user revokes their live screenings (`d3e1882`)
- Abandoned uploads are purged after 7 days (`833199b`)

### Security

- Pentest fixes, TLS-only production, and the first Cloudflare deployment (`68f43dd`, `e556051`, `26b5e07`)
