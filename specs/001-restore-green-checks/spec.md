# Feature Specification: Restore a fully green main check

**Feature Branch**: `cursor/vision-main-green`

**Created**: 2026-11-12

**Status**: Draft

**Input**: User description: "Fix main first in a small separate PR, then every Vision PR needs a fully green run. Two problems only: the security attack run stops before its summary because of a crash, and the Safari-class browser project of the full browser check has 12 failures, all 'This browser cannot play the video', in the viewer and player checks. Do not weaken or remove attack checks. Repair a real playback defect with a failing check first. If the playback failure is only the check environment, prove it and either use a video that environment can play while still testing the same behaviour, or hold those checks back only in that environment with a written reason. Never hold checks back by default, and never hold them back in the browser that can already play the video. Do not merge, deploy, touch production, edit workflows, or run remote migrations."

## User Scenarios & Testing _(mandatory)_

### User Story 1 - The security run finishes and still proves the same things (Priority: P1)

A reviewer runs the full local security attack check on a fresh copy of the product. The run reaches the end and prints how many checks passed. Every check that exists today still runs, still demands the same proof, and passes. A screening message that contains a picture tag typed as text is still handled as data, not as a live page. The public page shown before a viewer verifies still does not reveal that message.

**Why this priority**: A run that dies before the summary hides every later result, so the branch cannot be called green. Weakening a check to get a green result would hide a real hole.

**Independent Test**: Run the security attack check on its own. It prints a passed/total summary and ends successfully. A separate regression check, committed while it still fails, then passes after the repair.

**Acceptance Scenarios**:

1. **Given** a fresh local copy, **When** the security attack check runs to the end, **Then** it prints a summary of how many checks passed and how many ran, and it ends successfully.
2. **Given** the public screening page before the viewer verifies, **When** the attack check reads that page, **Then** the run does not stop with a crash, and the message is still withheld.
3. **Given** a viewer who has verified, **When** the attack check reads the screening message, **Then** the message is plain data, the response is not a web page, the browser is told not to guess the type, and the picture tag the sender typed is still present as text.
4. **Given** the list of attack checks from before this change, **When** the run finishes, **Then** every one of those checks is still present and still passes, and none is easier to pass than before.

---

### User Story 2 - Watching checks are green in every browser that can play the video (Priority: P2)

A reviewer runs the full browser check, including the Safari-class browser. Watching checks that need the picture to play either pass, or, only when that browser truly cannot play the library video, they are held back with a written reason. The browser that can play the video still runs those checks. Checks that do not need playback still run in every browser.

**Why this priority**: A fully green run is the gate for every later change. Holding a check back without proof, or holding it back in a browser that can play, would hide a real player defect.

**Independent Test**: Run the full browser check. It reports no failures. If any watching check is held back, the reason names the missing capability, a plain page fails the same video in that browser, and the other browser still runs the check.

**Acceptance Scenarios**:

1. **Given** the browser that can play the library video, **When** the full browser check runs, **Then** every watching check runs and passes, and none is held back.
2. **Given** a browser that cannot play the library video, **When** that is shown by a capability reading and by the same video failing on a plain page, **Then** only the checks that need playback are held back, and the written reason states the missing capability.
3. **Given** a browser that cannot play the current video but could play another form that still tests the same watching behaviour, **When** the check is repaired, **Then** that form is used and the check is not held back.
4. **Given** a real defect in the player or the video (how the picture is packaged, how playback starts, the order of consent and play, or picture-in-picture), **When** the check fails for that reason, **Then** the product is repaired, with a failing check committed before the repair.
5. **Given** checks that never play the video (sign-in, landing, privacy, layout), **When** the browser cannot play the video, **Then** those checks still run.
6. **Given** WebKit can play the library video, **When** the download check runs, **Then** picture-in-picture is blocked by the content attribute, the check does not require an IDL property that engine lacks, and where the engine can request picture-in-picture a real click is answered with InvalidStateError naming `disablePictureInPicture`. A NotAllowedError from a call with no user gesture does not pass.

---

### Edge Cases

- The public screening response has no message field. Reading it must not abort the run. The proof that the message is inert data must still be made against the response that actually includes the message, after the viewer verifies.
- The message is present but the picture tag was stripped or the response is a web page. That check must fail, not pass.
- The security run is asked for one area only. A crash in that area must still be impossible for the same reason; the full run is what must print the summary and pass.
- The Safari-class browser advertises that it can play the library video. Watching checks must run there, not be held back.
- The only video form that browser can play would no longer exercise grant refresh, segment retry, or the same player. That form must not be substituted, and the written hold-back is the remaining option.
- A check that does not need playback must not be held back because a different check needs playback.
- WebKit does not implement the `disablePictureInPicture` IDL property. The content attribute is still required, and a request API, where the engine has one, must refuse.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: The security attack check MUST run to completion and MUST print a summary of how many checks passed out of how many ran.
- **FR-002**: A public screening response that withholds the message MUST NOT abort the security run before that summary.
- **FR-003**: Every attack check that exists before this change MUST still run, MUST keep its identifier, and MUST still require the same proof. None may be removed, skipped, or made easier to pass.
- **FR-004**: After a viewer verifies, the screening message MUST be returned as plain data that still contains the text the sender wrote, including a picture tag typed as text, MUST NOT be returned as a web page, and MUST tell the browser not to guess the type.
- **FR-005**: The public screening page shown before verification MUST continue to withhold the sender's message.
- **FR-006**: The crash in the security run MUST be locked by a regression check that fails before the repair is applied and passes after it. That failing check MUST be its own commit, followed by the repair commit.
- **FR-007**: The full browser check, including the Safari-class project, MUST finish with zero failures.
- **FR-008**: A watching check that fails because the browser cannot play the video MUST be treated as a product defect, and repaired with a failing check committed first, unless the environment itself cannot play the library video.
- **FR-009**: An environment-only playback failure MUST be shown by the capability reading for that browser and by the same library video failing on a plain page in that browser. Chromium playing the same video is part of that evidence.
- **FR-010**: When the evidence in FR-009 holds, the repair MUST prefer a video form that browser can play if that form still tests the same watching behaviour. Holding checks back is allowed only when no such form exists.
- **FR-011**: A hold-back MUST name the missing capability in the reason a reviewer reads, MUST NOT apply when the capability is present, and MUST NOT apply to the browser that can play the library video.
- **FR-012**: Checks that do not need the video to play MUST still run in every browser.
- **FR-013**: This change MUST NOT merge, deploy, change production, edit workflows, or run remote migrations.
- **FR-014**: The player MUST set the `disablepictureinpicture` and `disableremoteplayback` content attributes. The download check MUST require those attributes. Where the engine implements the reflected IDL properties, they MUST be true. Where `requestPictureInPicture` exists, a click MUST be answered with `InvalidStateError` naming `disablePictureInPicture`. `NotAllowedError` MUST NOT pass. The check MUST NOT require an IDL property the engine does not implement, and MUST NOT be skipped. No playback check may be held back by a capability skip.

### Key Entities

- **Attack check**: One named proof in the security run. It has an identifier, a statement of what must be true, and a pass or fail result. The run's summary counts them.
- **Screening message**: Text the sender writes for a viewer. It stays hidden on the public page until the viewer verifies, then it is returned as data with the screening.
- **Playback capability**: Whether a browser can play the library video. Watching checks depend on it. Checks that never play the video do not.

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-001**: One full security attack run prints a passed-out-of-total summary and ends successfully, with zero checks failed.
- **SC-002**: The number of attack checks in that summary is not lower than the number that existed before this change, and each previously existing identifier is still present.
- **SC-003**: The regression check for the security crash fails on the commit that adds it and passes on the commit that repairs it.
- **SC-004**: The full browser check reports zero failures across every browser project.
- **SC-005**: If any watching check is held back, its reason names the missing capability, a plain page fails the same video in that browser, and the same check still runs and passes in the browser that can play the video. Zero watching checks are held back in that browser.

## Assumptions

- Withholding the screening message until the viewer verifies is the intended privacy behaviour and stays as it is. The security proof moves to the response that is allowed to include the message; it does not put the message back on the public page.
- The library video used by the automated checks stays the video the product already serves. Production playback is not switched to a different format for the sake of the check environment.
- "The same watching behaviour" means the check still covers starting playback, continuing through a short film, and the player controls the existing checks already assert. A file that cannot exercise those assertions is not a valid substitute.
- The capability hold-back was removed. Playwright WebKit 27.2 with the host media libraries plays the library fixture, so a skip that never fires on that build is not evidence of an environment limit.
- No changelog file exists in the repository, so none is added.
