# Quickstart: proving the problem room

Validation record for the build on `cursor/vision-speckit-pilot`. No production data. Synthetic stories and `.example` addresses only. No mail was sent. Nothing was deployed. Migrations `0007` and `0008` were not applied remotely. `0006` is already the connection tables.

## Before

Tony authorized implementation on `cursor/vision-speckit-pilot`, not merged (card t892s3372). Sentinel accepted the plan at `206f5d63`.

## Setup

No new package was installed. `package.json`, the lockfile, and `apps/api/wrangler.jsonc` are unchanged. The production cron stays `0 3 * * *`. Dev and e2e stay with an empty cron list. Tests call `runRetention` directly.

## Red, then green

Each implementation task was preceded by a failing test, except the deviations recorded in [tasks.md](./tasks.md): T016 passed on first run because T013 already rendered unknown, and the T035 failing run was logged before the purge commit but committed after it.

`npm test` passed after the build. Counts are in the PR body. `npm run e2e` is not what CI runs. The local Chromium and WebKit runs of `e2e/rooms.spec.ts`, `e2e/viewer.spec.ts`, `e2e/player.spec.ts`, and `e2e/share.spec.ts` are recorded on step 9.

## What a pass looks like

1. Pass. With no template, a playing video does not show "These videos are no longer available" (`apps/web/src/routes/unavailable-room.test.tsx`, `e2e/problem-room.spec.ts`). The problem room renders nothing when it is unavailable.
2. Pass. Staff approve and bind a cleared synthetic proof (`apps/api/test/problem-room.test.ts`). The screening page offers those controls. The browser walk marks the story synthetic, approves, and binds (`e2e/problem-room.spec.ts`).
3. Pass. An illustrative proof is refused by the assembly rules (`packages/core/src/problem-room.test.ts`).
4. Pass. An in-range save is stored, an out-of-range save leaves the stored value, a blank assumption renders unknown, and a replace does not move the first-stored time (`apps/api/test/problem-room.test.ts`, `packages/db/src/repos/problem-room.test.ts`, `apps/web/src/components/viewer/problem-room.test.tsx`).
5. Pass. A second buyer does not receive the first buyer's value or brief (`apps/api/test/problem-room.test.ts`).
6. Pass. Release does not add a `dev_outbox` row or a notification row (`apps/api/test/problem-room.test.ts`).
7. Pass. The metric shows an error and no number, and a window with no opens shows "no calculator opens in this window" (`apps/web/src/routes/room-metric.test.tsx`).
8. Pass. A save writes no watch event (`apps/api/test/problem-room.test.ts`).
9. Pass on Chromium for `e2e/rooms.spec.ts`, `e2e/viewer.spec.ts`, `e2e/player.spec.ts`, `e2e/share.spec.ts`, and `e2e/problem-room.spec.ts`. WebKit passed the same files except `e2e/player.spec.ts`: `offers no way to download the video` fails because `disablePictureInPicture` is undefined, and the next player test did not see playback advance. That is the pre-existing WebKit player gap. The problem-room walk passed on both browsers.
10. Pass. One retention function deletes a question, a calculator entry, an open mark, and a brief first stored more than 90 × 24 hours ago, and a younger row of each kind remains (`apps/api/test/privacy.test.ts`, `packages/core/src/retention.test.ts`).
11. Pass. Erasure before day 90 deletes that person's rows, a later purge does not recreate them, and the audit entry has no question body, answer, assumption value, or brief text (`apps/api/test/privacy.test.ts`).
12. Pass. `docs/gdpr/retention.md` states the 90-day full delete (`packages/core/src/retention.test.ts`).

## After

Do not deploy. An admin deploys, per `CONTRIBUTING.md` and `docs/deploy-cloudflare.md`. `0007` and `0008` are not applied to a remote database.
