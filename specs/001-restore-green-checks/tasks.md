# Tasks: Restore a fully green main check

**Input**: Design documents from `/specs/001-restore-green-checks/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/, quickstart.md

**Tests**: Required. The security crash has a failing commit before the repair (FR-006). The playback gate has a predicate test so a browser that can play is never skipped (FR-011).

**Organization**: Tasks are grouped by user story. Story 1 is the security run. Story 2 is the browser watching checks.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (US1, US2)

## Phase 1: Setup

**Purpose**: Run the new unit checks from `npm test`

- [x] T001 Add `vitest.checks.config.ts` including `scripts/security/**/*.test.ts` and `e2e/helpers/**/*.test.ts`, and chain it from the `test` script in `package.json`

---

## Phase 2: Foundational

**Purpose**: No shared schema or migration. Story work starts after T001 so both unit files are executed by `npm test`.

**Checkpoint**: `npm test` invokes the checks config. No production code has changed yet.

---

## Phase 3: User Story 1 - The security run finishes (Priority: P1)

**Goal**: The attack run prints its summary, exits 0, and H1.b still requires the payload as inert JSON with nosniff.

**Independent Test**: The inert-message test fails before the predicate is safe, then passes. `npm run security:attack` then exits 0 and prints `{passed}/{total} checks passed`.

### Tests for User Story 1

- [x] T002 [US1] Add the failing regression in `scripts/security/lib/inert-message.test.ts` that calls `screeningMessageIsInert` with a JSON landing that has no `message` and expects no throw and a false result, plus a passing case that requires `<img src=x`, `application/json`, and `nosniff` in `scripts/security/lib/inert-message.ts` (the predicate still throws on a missing message in this commit)

### Implementation for User Story 1

- [x] T003 [US1] Change `screeningMessageIsInert` in `scripts/security/lib/inert-message.ts` so a missing or non-string `message` returns false and does not throw, and still returns true only when the content type matches `^application/json`, `x-content-type-options` is `nosniff`, and the string includes `<img src=x`
- [x] T004 [US1] Point check H1.b in `scripts/security/attack-tests.ts` at the verified reel from `signInViewer` for `plain.recipient@client.test`, keep id `H1.b` and severity `high`, require `screeningMessageIsInert` on the reel, and require the unverified landing to be JSON with nosniff and no `message` field

**Checkpoint**: `npm run security:attack` exits 0 with the summary printed. H1.b passes. No other attack check is removed.

---

## Phase 4: User Story 2 - Watching checks are green (Priority: P2)

**Goal**: `npm run e2e:ci` exits 0. Chromium still plays. WebKit skips only checks that wait for Play, with the written capability reason.

**Independent Test**: `libraryPlaybackSupported` is true for a Chromium-like snapshot and false for the Linux WebKit snapshot. The full e2e run has zero failures.

### Tests for User Story 2

- [x] T005 [P] [US2] Add `e2e/helpers/playback-capability.test.ts` locking `libraryPlaybackSupported`: true when `nativeHls` is true or any baseline MSE codec is supported; false when native HLS is empty and every baseline codec is unsupported

### Implementation for User Story 2

- [x] T006 [US2] Add `libraryPlaybackSupported` and `skipIfLibraryVideoCannotPlay` in `e2e/helpers/playback-capability.ts`. The skip reason must state the Linux WebKit gap for `avc1.640016`/`mp4a.40.2`, the empty native HLS type, the minimal-page failure, that Theora cannot replace HLS, and that Chromium is not skipped. The probe prefers ManagedMediaSource, then MediaSource, then WebKitMediaSource
- [x] T007 [US2] Call `skipIfLibraryVideoCannotPlay` where a check needs the picture to move (`e2e/player.spec.ts` before any seed, `e2e/viewer.spec.ts` `play()`, the library playhead checks, `e2e/rooms.spec.ts`, `e2e/full-journey.spec.ts`). Checks that only wait for Play as a sign the player has settled (`e2e/library.spec.ts` `openVideo`, `e2e/admin.spec.ts` detection gate, `e2e/a11y.spec.ts`, the viewer accessibility scan) accept Play or the unsupported heading and continue

**Checkpoint**: `npm run e2e:ci` exits 0. Chromium project does not skip watching checks. WebKit skips only those checks, with the reason.

---

## Phase 5: Polish

**Purpose**: The acceptance commands in quickstart.md

- [x] T008 Run `npm run typecheck`, `npm run lint`, and `npm run format:check` and fix only issues introduced by T001–T007

## Phase 6: Picture-in-picture on WebKit

**Purpose**: The download check reads an IDL property WebKit does not implement. The player blocks picture-in-picture with the content attribute. The playback skip does not run on WebKit 27.2 once the host can play, so it is removed.

- [x] T009 [US2] Add a failing `presentationIsLocked` check: content attributes set and IDL properties missing must count as blocked, while the predicate still requires the properties
- [x] T010 [US2] Honour the content attributes in `presentationIsLocked` and set them on the player. No capability skip remains
- [x] T011 [US2] Remove `e2e/helpers/playback-capability.ts` and every call. WebKit 27.2 with host media libraries plays the fixture, so the skip never fires on the CI build
- [x] T012 [US2] Add a failing `pictureInPictureRefused` check: `NotAllowedError` must not count, and dropping only the attribute or only the reflected property must each fail
- [x] T013 [US2] Accept only `InvalidStateError` that names `disablePictureInPicture`, and assert that from a click in `e2e/player.spec.ts` when `requestPictureInPicture` exists

---

## Dependencies & Execution Order

### Phase Dependencies

- Setup (T001) before the unit tests are part of `npm test`
- User Story 1 (T002) is committed while it fails, then T003 and T004
- User Story 2 (T005, T006, T007) does not change the attack predicate and can be implemented after T001
- Polish (T008) after T003, T004, and T007

### User Story Dependencies

- **User Story 1 (P1)**: Depends on T001 for the test runner. No dependency on Story 2
- **User Story 2 (P2)**: Depends on T001 for its unit test. No dependency on Story 1

### Parallel Opportunities

- T005 can be written beside T002 (different files) before either implementation
- T003 and T006 touch different files and can proceed in parallel after their tests exist

### Parallel Example: User Story 2

```text
T005 e2e/helpers/playback-capability.test.ts
T006 e2e/helpers/playback-capability.ts
```

T007 waits on T006 because the specs call the helper.

---

## Implementation Strategy

### MVP First (User Story 1)

1. T001 runner
2. T002 failing commit
3. T003 and T004 repair
4. Stop and run `npm run security:attack`

### Incremental Delivery

1. Story 1 green → security summary is trustworthy
2. Story 2 green → full browser check is green without weakening Chromium
3. T008 confirms typecheck, lint, and format

### Independent Test Criteria

- **Story 1**: `npm run security:attack` exits 0 and prints the summary; H1.b still passes and still requires `<img src=x`
- **Story 2**: `npm run e2e:ci` exits 0; Chromium and WebKit both run playback; no capability skip remains
