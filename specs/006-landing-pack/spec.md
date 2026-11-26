# Feature Specification: LandingPack (Phase 1)

**Feature Branch**: `cursor/landing-pack-phase1-78e5`

**Created**: 2026-11-26

**Status**: Draft

**Input**: Personalized Landing Engine, Phase 1 only. A Vision-owned JSON page (typed blocks) rendered for one published video, with signed media and a first-party view event that is stored only after an explicit allow.

## Out of scope

MCP spotlight, meetings, news, and a Bid multi-video picker are later phases. This slice does not add them.

Freeform HTML, from a person or from a model, is not a block and is not a production path. bolt.diy and Dyad are not part of this repository. The block list borrows the idea of a typed page from block builders. It does not copy their code.

## User Scenarios & Testing

### User Story 1 - Draft a page for one video (Priority: P1)

A signed-in staff member creates a draft LandingPack bound to one video in the library. The page document is JSON: a hero, one video block, and one call to action, in that order. An anonymise flag is stored. The anonymise pipeline does not run.

**Independent Test**: Create a draft for a library video with the flag on and off. Refuse HTML, a second video, a video block that names a different id, and a missing video.

**Acceptance Scenarios**:

1. **Given** a video that is not deleted, **When** a staff member creates a pack, **Then** a draft is stored, bound to that video id, and the response reports the anonymise flag with pipeline `not_run`.
2. **Given** a document that is HTML, has the blocks in another order, or points the video block at a different id, **When** it is submitted, **Then** nothing is stored.
3. **Given** the anonymise flag is true, **When** the draft is stored, **Then** no anonymise job is started.

### User Story 2 - Open the published page (Priority: P1)

A published pack has a public address `/l/{slug}`. The page shows the hero, the video, and the call to action. The video is played through a short-lived signed playback grant for that pack and that video only. A draft has no public page. A published pack whose video is no longer published says the page is not available and does not hand out a grant.

**Independent Test**: Publish a pack whose video is published and fetch the page and the master playlist. Repeat with a bad grant, a draft, another video, and an expired grant.

**Acceptance Scenarios**:

1. **Given** a published pack and a published video, **When** someone opens the address, **Then** the blocks are returned with a signed media URL for that video.
2. **Given** a draft, or an unknown address, **When** someone opens it, **Then** the answer is not found and includes no grant.
3. **Given** a grant that is expired, tampered, for another video, for a draft, or for a video that is no longer published, **When** the manifest is requested, **Then** playback is refused.

### User Story 3 - Record a visit only after an allow (Priority: P1)

The page asks, in the page itself, whether to record that this person opened it. The record is the visitor, the time, and the pack. Nothing is written before a choice. A refusal stores the choice and writes no visit. An allow stores the choice and then one visit per accepted request. There is no third-party tracker and no score, play count, or watch time.

**Independent Test**: Post a view with no cookie, after a refusal, and after an allow. List the visits.

**Acceptance Scenarios**:

1. **Given** no choice, **When** a view is posted, **Then** no row is stored.
2. **Given** a refusal, **When** a view is posted, **Then** no row is stored.
3. **Given** an allow, **When** a view is posted, **Then** one row stores the visitor, the time, and the pack.
4. **Given** no visits, **When** a staff member lists them, **Then** the list is empty. It does not invent a total or a rate.
5. **Given** the page cannot record, **When** the request fails, **Then** the page says it was not recorded.

## Data

See [data-model.md](./data-model.md). The view-event record is `id`, `packId`, `visitorId`, `occurredAt`. The visitor row holds the email they typed. That email is the "who" on the staff list. Phase 1 does not verify the email with a code.

## Not run

- The anonymise pipeline (`runAnonymizePipeline` throws if called).
- A retention purge for landing visits. Screening retention is unchanged and does not delete these rows.
- Email verification for the landing visitor.
- Merging this branch, and any deploy.

## Done when

1. This spec and the data model exist.
2. A staff member can create a draft bound to one video id, with the anonymise flag stored and the pipeline not run.
3. The public page serves a published pack with a signed media URL.
4. A visit is stored only after an explicit allow, and the page has an empty state and an error state.
5. Tests cover the pack schema, the consent gate, and media refusal.
6. The pull request is a draft. **MERGE HOLD.** Do not merge. Do not deploy.
