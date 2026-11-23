# Implementation Plan: Restore a fully green main check

**Branch**: `cursor/vision-main-green` | **Date**: 2026-11-12 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/001-restore-green-checks/spec.md`

**Note**: Git branch `cursor/vision-main-green` is cut from `df6f62c4d2f4022021466712bd62c6822b45ab43`. Spec Kit feature directory is `specs/001-restore-green-checks` (feature.json name `001-restore-green-checks`).

## Summary

The security attack run throws at `scripts/security/attack-tests.ts` while evaluating check H1.b, because the unverified public landing no longer includes `message` and the check calls `.includes` on that missing field. The run exits 2 before the summary. The check stays at full strength by reading the message from the verified reel, where the product already returns it as JSON, and by still requiring the picture-tag text, a JSON content type, and nosniff. The unverified landing must still withhold the message.

The WebKit project fails watching checks because Playwright's Linux WebKit build cannot play the library HLS fixture (H.264 High + AAC-LC). That is environmental, proven in [research.md](./research.md). No substitute format still exercises HLS playback. Watching checks are held back only when a capability probe, matching the player's own unsupported path, fails. Chromium is never held back.

## Technical Context

**Language/Version**: TypeScript on Node.js 22 (repository engines `>=22`)

**Primary Dependencies**: Existing attack harness (`scripts/security`), Vitest 5, Playwright 1.64, hls.js 1.7 (player, unchanged), the fake-media HLS fixture in `packages/cf/src/media/fixture-data.ts`

**Storage**: N/A (no schema change). The attack run still uses its local D1 file only to read the dev outbox.

**Testing**: Vitest for the crash regression and the capability predicate. `npm run security:attack` for the full attack run. `npm run e2e:ci` for Chromium and WebKit.

**Target Platform**: Local Linux CI-style check run. No production, no remote database.

**Project Type**: Existing npm workspaces web app (API worker + SPA) plus a Node attack script and Playwright suite.

**Performance Goals**: The attack run must finish and print its summary. No new latency target. Watching checks that can play must still play the existing 10 second fixture.

**Constraints**: Do not weaken or remove attack checks. Do not skip Chromium. Do not skip by default. Do not edit workflows, deploy, or run remote migrations. Do not change the player or the fixture unless a playable substitute still tests HLS playback (research shows it does not). Two commits for the crash: failing regression, then the repair.

**Scale/Scope**: Two call sites in the attack script's injection section, one pure predicate, and a capability gate at each e2e wait for the Play control. No new services.

## Constitution Check

_GATE: Must pass before Phase 0 research. Re-check after Phase 1 design._

`.specify/memory/constitution.md` is the unfilled template copied by `specify init` (Spec Kit 1.4.0). The constitution command was not run. There are no ratified principles and no MUST or SHOULD gates. Nothing in this plan conflicts with a ratified constitution.

**Post-design re-check**: Design artifacts add no new principle conflict. The gate still passes because no ratified constitution exists.

## Project Structure

### Documentation (this feature)

```text
specs/001-restore-green-checks/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── inert-screening-message.md
│   └── playback-capability.md
├── checklists/requirements.md
└── tasks.md
```

### Source Code (repository root)

```text
scripts/security/
├── attack-tests.ts                          # H1.b reads the verified reel; does not throw
└── lib/
    ├── inert-message.ts                     # pure predicate used by H1.b
    └── inert-message.test.ts                # red-first regression

e2e/
├── helpers/presentation-lock.ts             # content attributes; IDL only when the engine has it
├── helpers/presentation-lock.test.ts
├── player.spec.ts                           # download check uses the lock and refuses PiP
├── viewer.spec.ts
├── library.spec.ts
├── admin.spec.ts
├── rooms.spec.ts
├── full-journey.spec.ts
└── a11y.spec.ts

apps/web/src/components/player/VisionPlayer.tsx  # sets the content attributes

vitest.checks.config.ts                      # runs the unit files from `npm test`
package.json                                 # `test` also runs vitest.checks.config.ts
```

**Structure Decision**: The crash predicate lives next to the attack harness that threw. Picture-in-picture is blocked by content attributes on the player, and the download check reads those attributes. The playback skip was removed after WebKit 27.2 with host media libraries played the fixture. The HLS fixture is not modified.
