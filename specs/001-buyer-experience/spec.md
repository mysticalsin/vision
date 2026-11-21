# Feature Specification: Problem room, calculator stub, and champion brief

**Feature Branch**: `cursor/vision-speckit-pilot`

**Spec directory**: `specs/001-buyer-experience`

**Created**: 2026-11-12

**Status**: Draft

**Backlog**: VISION-BUYER-EXPERIENCE-PLAN

**Input**: User description: "The next unbuilt buyer-experience slice after checking main. Private buyer questions are already shipped. Do not retro-spec them. No outreach and no real sends. Analytics need units, denominators, date ranges, freshness, and empty and error states. Unknown '6 6 6' stays unknown."

## Why this slice

On main `df6f62c4d2f4022021466712bd62c6822b45ab43` a verified buyer can already ask a private question on a screening link, staff can answer it, and the buyer confirms that it is resolved. The same tree already has story rights and freshness, an optional domain lock, versioned consent, watch analytics only after Allow, and copy-link sharing. This spec does not describe that asking, answering, or confirming again.

The roadmap's next unbuilt step that does not send mail is one problem template, one cleared proof, a buyer-editable calculator stub, and a champion-brief draft. Rooms in this slice are synthetic tests only. Outlook, CRM, MCP, and opportunity candidates stay later. This spec sends nothing.

Buyer questions, calculator entries, and champion-brief text are kept 90 days and then deleted fully by one scheduled purge. That purge is part of this slice.

## Clarifications

### Session 2026-11-12

The five questions from the first pass are resolved by Tony's own words, relayed by Jarvis at 10:51 BRT on Nov 12 2026, card t892s3372. Each answer below is verbatim. A standing answer, given earlier and not on that card, is recorded with it because it fixes the same purge.

- Q: How long are a buyer's saved calculator entries and the champion-brief text kept, and what does a purge remove? → A: RESOLVED. "Keep buyer calculator entries and champion-brief text 90 days, then delete them fully" Card t892s3372.
- Q: Which problem template and which single proof asset, if any, may be recorded for a room that is not a synthetic test? → A: RESOLVED. "Only synthetic test rooms for now; no real template or proof asset yet" Card t892s3372.
- Q: Does counsel have to approve the template wording and the proof before a non-synthetic room can be released, and which customer domain, if any, is in the pilot? → A: RESOLVED. "No legal sign-off needed, as I said before" Card t892s3372.
- Q: Is implementation of this buyer-experience slice authorized, or does the spec stay planning until a separate decision? → A: RESOLVED. "Yes, implement the buyer-experience slice on an isolated branch, not merged" Card t892s3372.
- Q: What does "6 6 6" mean? → A: RESOLVED. "\"6 6 6\" is a typo, ignore it" Card t892s3372.
- Q: How long are buyer questions kept? → A: RESOLVED. Standing answer, verbatim: "Keep buyer questions for 90 days". That means 90-day retention, then a scheduled purge, documented in the privacy notes. No card id was given for this standing answer.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - A room opens only for an approved problem and a cleared proof (Priority: P1)

A staff member records one synthetic problem template and binds one synthetic proof whose sharing rights are cleared. A buyer who opens the screening link then sees that problem and that proof, including the caveats already recorded on the proof. If either record is missing, or the proof is not cleared, the buyer is told the room is not available and sees no problem, no proof and no form. A template or proof that is not a synthetic test is refused. There is no counsel step.

**Why this priority**: Without this gate the later calculator and brief would show a story Vision is not allowed to present as evidence.

**Independent Test**: With no approved template, the buyer sees an unavailable room. After a synthetic template is approved and a synthetic cleared proof is bound, the buyer sees that problem, that proof and its caveats. A non-synthetic template is refused with no legal-review step.

**Acceptance Scenarios**:

1. **Given** no approved template and no bound proof, **When** a verified buyer opens the link, **Then** the room is unavailable and shows no problem, no proof and no form.
2. **Given** an approved synthetic template bound to a synthetic proof whose rights are cleared for a link, **When** a verified buyer opens the link, **Then** the buyer sees that problem statement, that proof and the caveats recorded on the proof.
3. **Given** a template bound to a proof that is illustrative, unreviewed, revoked, expired, stale, internal-only, or not permitted on a link, **When** staff try to bind it or a buyer opens the link, **Then** the bind or the room is refused and the proof is not shown as evidence.
4. **Given** a room that was available, **When** the proof's rights later no longer allow it, **Then** the buyer no longer sees it as evidence.
5. **Given** a template or a proof whose server-side synthetic flag is not set, **When** staff try to approve or bind it, or a buyer or staff member reads the room or the brief, **Then** it is refused. A flag sent by the client is ignored. No counsel approval is asked for or required.
6. **Given** a room that was showing a synthetic template and proof, **When** either stored synthetic flag is later cleared, **Then** the buyer and staff no longer see the room or the brief as evidence.

---

### User Story 2 - The buyer edits assumptions, and unknown stays unknown (Priority: P2)

The buyer saves a number for an assumption the template names, inside the range the template states. An assumption the buyer has not saved is shown as unknown. The room shows no computed result and no return figure. Another viewer of the same link does not see this buyer's numbers. Refusing optional watch analytics does not block the save, and the save does not record how the buyer watched.

**Why this priority**: The roadmap accepts a buyer edit of an assumption as the decision signal, and forbids an invented result.

**Independent Test**: Save one in-range value and see it on return. Submit a value outside the range and see the stored value unchanged. Leave an assumption blank and see unknown. Confirm the room shows no result number.

**Acceptance Scenarios**:

1. **Given** an available room and an assumption with a stated range, **When** the buyer saves a value inside that range, **Then** the same value is shown when the buyer returns.
2. **Given** a saved value, **When** the buyer submits a value outside the range, **Then** the save is refused and the stored value is unchanged.
3. **Given** an assumption the buyer has not saved, **When** the buyer or staff view it, **Then** it is shown as unknown.
4. **Given** any mix of saved and unknown assumptions, **When** the room is shown, **Then** it shows no computed result, no return figure, and no number the buyer did not enter.
5. **Given** two verified buyers on the same link, **When** one saves an assumption, **Then** the other buyer does not see that value.
6. **Given** the buyer has refused or not yet chosen optional watch analytics, **When** the buyer saves an assumption, **Then** the save succeeds and no watch record is created.
7. **Given** a forwarded screening link with no verified viewer session, a session for a different buyer, or a share that is revoked or expired, **When** that caller reads or writes a value or a brief, **Then** the action is refused. The server uses the viewer on the verified session. It does not use a buyer named in the path or the body, and the share token alone is not enough.
8. **Given** a save that is invalid or a handler that fails, **When** the error response and the exception log are written, **Then** neither contains the question body, the answer, the assumption value, the unit, or the brief text.
9. **Given** a successful read or an error from these actions, **When** the response is sent, **Then** it is marked private and not stored, and it is not served again from a worker cache or a CDN cache.

---

### User Story 3 - A champion brief is drafted and released without a send (Priority: P3)

The buyer edits a draft brief of their own. The draft may quote only that buyer's saved assumptions, the unknowns that remain, the problem statement, and the caveats recorded on the proof. Staff on that screening can release that buyer's brief so the buyer sees it as released. Release does not send a message and does not write to another system. Another viewer does not see the draft or the released brief. When the proof may no longer be shown as evidence, the brief is not shown as evidence either.

**Why this priority**: The brief is the piece the buyer can take inside. It is useless if it invents a result or if releasing it sends mail.

**Independent Test**: Edit a draft, confirm another viewer cannot see it, release it, confirm nothing was sent, and confirm a second buyer's numbers are absent.

**Acceptance Scenarios**:

1. **Given** a buyer with saved and unknown assumptions, **When** the buyer opens their draft, **Then** the draft quotes the problem, the proof's recorded caveats, the saved values and the unknowns, and it contains no other number.
2. **Given** an unreleased draft, **When** another viewer of the same link opens the room, **Then** that viewer does not see the draft.
3. **Given** staff on the screening, **When** they release that buyer's brief, **Then** the buyer sees it as released, no message is sent, and no external record is written.
4. **Given** a released brief, **When** the proof's rights no longer allow it to be shown as evidence, **Then** the brief is not shown as evidence.
5. **Given** staff release a brief, **When** the release commits, **Then** the brief row's status is released, and no outbox row, notification row, or email row was inserted for a sender to deliver.

---

### User Story 4 - One 90-day purge deletes questions, calculator records, and brief text (Priority: P1)

Buyer questions, saved calculator entries, calculator-open marks, and champion-brief text are kept for 90 days from the moment each row was first stored, then deleted fully. One scheduled purge does this. It has three concerns inside it: questions, calculator records, and brief text. It is not three separate deletes arranged ad hoc, and it is not a new clock. Replacing a value or editing a brief does not move the clock. An erasure request for a person deletes that person's rows immediately and does not wait for day 90. The audit trail records that the purge or the erasure happened, and it does not hold the content.

**Why this priority**: Tony required the 90-day full delete for calculator entries, brief text, and buyer questions. Storing those words without the purge would break that decision.

**Independent Test**: Age one question, one calculator entry, one open mark, and one brief past 90 days and run the existing daily job. All four are gone, including the brief text. A younger row of each kind remains. An erasure before day 90 removes that person's rows at once. Neither the job log nor the audit entry contains a question body, an answer, a saved value, or brief text.

**Acceptance Scenarios**:

1. **Given** a buyer question, a calculator entry, a calculator-open mark, and a champion brief, each first stored 90 days and one millisecond ago, **When** the daily purge runs, **Then** each row is gone, the brief text is gone, and no object-store object and no cache entry for them remains.
2. **Given** the same four records first stored 90 days minus one millisecond ago, **When** the daily purge runs, **Then** each row and the brief text remain.
3. **Given** a buyer replaces a saved value or edits brief text on day 89, **When** the original stored time is already 90 days ago, **Then** the row is still due and the new text is deleted with it.
4. **Given** an erasure request for that buyer before day 90, **When** erasure runs, **Then** that buyer's question rows, calculator entries, open marks, and brief text are deleted immediately, and the audit entry contains none of that content.
5. **Given** erasure already deleted those rows, **When** the daily purge runs, **Then** it deletes nothing further for them and does not recreate them.
6. **Given** the daily purge already deleted those rows, **When** erasure runs for that buyer, **Then** erasure still completes, does not recreate the rows, and its audit entry contains none of the deleted content.
7. **Given** the daily purge or an erasure writes a log or an audit entry, **When** a reviewer reads it, **Then** it has counts and the names of the concerns only, and it has no question body, no answer, no assumption value, and no brief text.
8. **Given** more due questions than that concern's reserved budget can delete, and due calculator entries, open marks, and briefs still waiting, **When** the daily purge runs, **Then** each concern deletes its own oldest due rows inside its own reserve. The question backlog does not take the statements reserved for the others.
9. **Given** that run left due rows, **When** the log is written, **Then** it records the leftover due count and the age of the oldest leftover for each concern, and it records no question body, answer, value, unit, or brief text. A leftover older than 90 days plus one day is an alert on the existing retention failure path. A leftover younger than that is not treated as meeting the 90-day clock.
10. **Given** a calculator entry, an open mark, a brief, or a question whose content row is deleted and then inserted again under the same key before the 90 days are up, **When** the insert commits, **Then** the first-stored time is the original time. The first-seen record that holds that time has no value, unit, body, or brief text.
11. **Given** a save that is in flight when the purge or an erasure deletes that row, **When** both finish, **Then** the save has not recreated the content and has not started a new clock. A save that starts only after a completed purge of an expired row may start a new period. A save after erasure is refused.
12. **Given** the question indexes and any index this slice adds, **When** the purge or an erasure deletes a row, **Then** the index no longer returns it. Question text, values, and brief text are not written to full-text search or to an embedding store. A database restore can bring a deleted row back from the backup window, and the room is not served until the purge and the erasures are applied again.

---

### Edge Cases

- A template with a missing name, a missing problem statement, or an assumption without a unit and a range cannot be approved.
- Binding a second proof to the same template is refused. This slice has one proof.
- Two saves of the same assumption by the same buyer: the later in-range save replaces the earlier one. The first-stored time does not move. Two buyers never share a row.
- A forwarded link does not identify the opener. The person is known only after they verify, which is the rule the screening already uses. Every value and brief read or write checks that verified session again, and checks that the share is still active and the viewer still belongs to it.
- A buyer who has not verified sees the same unavailable link treatment the screening already uses for someone who has not verified. This slice adds no landing copy.
- Optional watch analytics stay behind Allow. Essential access, watching and questions keep working after a refusal.
- Existing screenings gain no template until staff approve a synthetic one. Nothing is backfilled. No real template and no real proof asset is seeded.
- Asking, answering, and buyer confirmation of a private question stay as they are. What changes is how long the question row is kept.
- The question meeting brief is computed from question rows. It is not a stored copy. When the rows are deleted, a later brief is empty.
- A champion brief's text is the stored body of that brief. Deleting the row deletes that text. There is no second stored rendering.
- These records have no file in object storage. The purge still removes an object if a row ever pointed at one. In this slice that count is zero.
- Reads of questions, calculator values, and brief text are not stored in a shared cache. After a delete, the next read does not show the old text.
- Each concern has its own delete budget. A leftover is logged by count and age, with no content. A leftover older than 90 days plus one day raises the existing retention failure. It is not called a successful 90-day delete.
- Deleting a content row and inserting it again does not start a new 90-day clock while the content-free first-seen key still exists. That key is removed only in the purge or erasure batch that deletes the expired or erased content. After that purge batch commits, a new save may start a new period. After erasure, no new save is accepted.
- The live delete does not erase a Time Travel backup. `docs/runbook.md` states the backup window as 30 days. A restore is not served until the purge and the erasures have been applied again.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: The system MUST refuse to show a problem room until one synthetic template is approved and one synthetic proof is bound to it.
- **FR-002**: The system MUST bind only a proof whose sharing rights are cleared for a link. An illustrative, unreviewed, revoked, expired, stale, internal-only, or channel-excluded proof MUST be refused.
- **FR-003**: The system MUST show the caveats already recorded on the proof whenever that proof is shown.
- **FR-004**: A verified buyer MUST be able to save an assumption inside the range the approved template states.
- **FR-005**: The system MUST refuse an assumption outside that range and MUST leave the previous stored value unchanged.
- **FR-006**: The system MUST show an assumption the buyer has not saved as unknown, and MUST NOT show a computed result, a return figure, or any number the buyer did not enter.
- **FR-007**: The system MUST keep one buyer's saved assumptions and brief invisible to another viewer of the same link.
- **FR-008**: Watching and asking questions MUST keep working when the buyer has not allowed watch analytics, and a calculator save or a brief edit MUST NOT record a watch event.
- **FR-009**: The system MUST keep each buyer question, calculator entry, calculator-open mark, and champion brief for 90 days from the time that row was first stored, and MUST then delete it fully. Replacing a value or editing text MUST NOT move that time. The first-stored time is immutable, as FR-022 requires.
- **FR-010**: The buyer MUST be able to edit their own brief draft while it is unreleased. Staff on that screening MUST be able to release that buyer's brief. A release MUST NOT send a message and MUST NOT write an external system. It MUST NOT insert an outbox, notification, or email row, as FR-029 requires.
- **FR-011**: The system MUST hide an unreleased brief from every person except the buyer who owns it and the staff of that screening. A released brief is visible to that buyer and those staff, and not to another viewer.
- **FR-012**: The system MUST stop presenting the proof and the brief as evidence when the proof's rights no longer allow it.
- **FR-013**: Staff on the screening MUST be able to read the saved-assumption metric defined in SC-003, including its empty state and its error state.
- **FR-014**: The system MUST NOT change who may ask a private question, who may answer it, or who may confirm it. The system MUST change how long the question row is kept, as FR-009 requires.
- **FR-015**: The system MUST refuse a template or a proof that is not a synthetic test, on approve, on bind, and on every read, as FR-027 requires. It MUST NOT add a counsel or legal sign-off step.
- **FR-016**: The system MUST perform the 90-day full delete as one purge with three concerns: buyer questions, calculator records, and champion-brief text. Calculator records include saved entries and open marks. The purge MUST NOT be three ad-hoc deletes and MUST NOT be a new schedule. Inside each concern the oldest due rows go first. One concern's backlog MUST NOT spend another concern's reserved statements, as FR-021 requires. A leftover is deleted on a later daily run. Carrying a due row to the next day is NOT meeting the 90-day clock.
- **FR-017**: Delete fully MUST remove the row. For a question that is the identifier, the link, the viewer, the story, the body, the status, the answer, who answered, and the times. For a calculator entry that is the identifier, the link, the buyer, the assumption, the value, the unit, and the times. For an open mark that is the link, the buyer, and the time. For a brief that is the identifier, the link, the buyer, the status, the body text, who released it, and the times. Nothing of that content remains in the row, in a derived copy of the brief text, in an object-store object, or in a cache.
- **FR-018**: An erasure request for a person MUST delete that person's question rows, calculator entries, open marks, and brief text immediately, without waiting for day 90. Erasure and the daily purge MUST be idempotent: whichever runs second deletes nothing further and recreates nothing.
- **FR-019**: A purge log and an erasure audit entry MUST record counts and the names of the concerns only. They MUST NOT hold a question body, an answer, an assumption value, a unit, or brief text. Error responses and exception logs follow FR-024.
- **FR-020**: The privacy notes MUST state that buyer questions, calculator entries, and champion-brief text are kept 90 days and then deleted fully by the scheduled purge. The notes are `docs/gdpr/retention.md` and the privacy notice that points at it. This requirement cites those files. It does not copy them.
- **FR-021**: The purge MUST reserve a statement budget for each concern: questions, calculator entries, calculator-open marks, and brief text. One backlog MUST NOT spend another's reserve. After every run the log MUST include the leftover due count and the oldest leftover age for each concern, counts and ages only. When any leftover was first stored more than 90 days plus one day ago, the run MUST alert through the existing retention failure path: the same log the daily job already writes, and the failure that makes the cron history and the Worker error-rate alert show it. No new alerter, binding, or cron is added. If the statements already used by the earlier drains leave less than that reserve, the buyer purge MUST NOT start, and the deletes those earlier drains already committed MUST stay.
- **FR-022**: `first_stored_at` on a new row, and `created_at` on a buyer question, MUST be immutable. A save that replaces a value or edits brief text MUST be an in-place update and MUST NOT write that column. The system MUST keep a content-free first-seen key for the unique key (the question id; the link, buyer, and assumption; the link and buyer for an open mark; the link and buyer for a brief) holding only that first-stored time, with no value, unit, body, or brief text. A delete followed by an insert of the same key MUST reuse that time while the key exists. The first-seen key itself is kept until the purge or erasure batch deletes it together with the expired or erased content. It is not deleted by any other content delete. After that purge batch has committed, a new save MAY start a new period. After erasure, it may not.
- **FR-023**: Every read or write of an assumption value, an open mark, or a brief MUST be authorized on the server from the verified viewer session for that screening. The share token alone MUST NOT be enough. The client MUST NOT be able to name a different buyer. Each request MUST check again that the share is still active and that the session still belongs to that viewer, including when the share is revoked or expired or the viewer is disabled or erased. Staff reads use the staff session and membership of that screening, not a forwarded buyer link.
- **FR-024**: API error responses, Worker logs, and exception strings for these actions MUST use a generic code and MUST NOT echo a question body, an answer, an assumption value, a unit, or brief text. This includes failed requests, not only the purge log and the erasure audit entry.
- **FR-025**: The purge delete and the erasure delete MUST each be one transactional batch. That batch deletes the content and writes the guard that FR-022 and the erased-viewer marker provide. A save or edit MUST check that guard inside its own write batch. An in-flight save MUST NOT recreate a purged or erased row and MUST NOT start a new clock for it. After erasure, further writes from that viewer MUST be refused.
- **FR-026**: Every response that can carry a question body, an answer, an assumption value, or brief text, whether it succeeds or fails, MUST be `Cache-Control: private, no-store`. These responses MUST NOT be stored in the Workers cache or in a CDN cache. A later fetch after the row is gone MUST NOT be answered as a 304 of a previously fetched body.
- **FR-027**: The server-side flag is named `synthetic`. It is stored on the problem template and on the story. Approve and bind ignore a boolean in that request. The story flag is set only as FR-031 says. Approve, bind, and every buyer or staff read of the room and the brief MUST refuse the room unless both stored flags are set. Clearing either flag later MUST stop the room and the brief being shown as evidence. An audit entry does not replace that check.
- **FR-028**: The 90-day delete and the erasure delete MUST remove the live rows and the index entries that point at them, including the indexes already on `share_questions`. This slice MUST NOT write question bodies, assumption values, or brief text into full-text search, Vectorize, or embeddings. The existing full-text index is over story search text, not over these rows, and the purge MUST NOT put these rows into it. D1 Time Travel keeps a backup for 30 days, as `docs/runbook.md` states. That backup is a residual. "Delete fully" does not cover it. A restore MUST re-apply the purge and every erasure done since the restore point before the data is served. The runbook update that says so is written when the code lands, not in this phase.
- **FR-029**: Releasing a brief MUST change the status on the brief row only. It MUST NOT insert a development-outbox row, a notification row, or an email row that an existing sender or cron would deliver.
- **FR-030**: Staff who may change the screening MUST be able to approve a template and bind a proof from the screening page. Those controls call the existing approve and bind routes. They send nothing.
- **FR-031**: A story's `synthetic` flag is set only when the story is created, in the one insert that writes the video (`createWithFirstVersion`). The upload that creates the story carries the boolean. The server stores that boolean on the upload and copies it into `videos.synthetic` in that insert. A new version of an existing story does not change the flag. Publish still allows a synthetic story. `bindProof` trusts the stored flag and no later write. There is no staff action that sets the flag after creation.
- **FR-038**: Nothing after the insert sets `videos.synthetic`. The screening control that marked a story synthetic is gone. A story created as not synthetic stays that way, including after a buyer has seen it, and `bindProof` refuses it. Archive and a tombstone can leave a non-published story on a screening. That does not open a path that marks it synthetic.
- **FR-032**: Staff who may read the screening MUST see each champion brief on that screening: the buyer address, the status, and the text, as separate elements. Release is offered only for a draft, on that draft, and uses the existing release route. A buyer with no brief has no release control. Release still sends nothing, as FR-029 requires.
- **FR-033**: A verified buyer with an available room and no brief MUST be able to start a draft in the room. The status and the brief text MUST be separate elements. A released brief shows the status on its own and the text on its own. The draft row is what staff then see under FR-032.
- **FR-034**: The room metric MUST show each window as a from–to date in local time and as a number of days. The numerator is the number of buyers who saved at least one assumption in that window, not the number of assumption rows. The denominator is calculator opens: a buyer who opened the calculator on that link, not video opens. It MUST NOT label that figure Opens. Opens on the watch report counts video opens. Reading the room does not record a calculator open. An explicit open does, once for that buyer on that link, and so does saving an assumption. Neither stores an assumption value, unit, or brief text. That open stays inside the 90-day purge and the erasure. A room that was only read counts as never opened. If the metric query fails, or the brief list fails, the screening detail still succeeds and the metric is the error state with no number and no brief text.
- **FR-035**: Below the small breakpoint the centered play control MUST NOT cover the poster title. On that width the "Watching as" line and the watermark MUST both show the viewer address.
- **FR-036**: When the consent card is on screen, Allow and No, thanks come before the player controls in the focus order. Showing the card MUST NOT move focus if the viewer has already focused another control.
- **FR-037**: When the room is not available, the screening page MUST NOT render the problem room. The headline "These videos are no longer available" is only for a screening with no playable video. A room read that fails with 401 or 410 follows the existing session handling. Any other failed room read shows no problem room and does not use that headline.
- **FR-024** also requires that a handler failure on a room route returns a body of exactly `{ "error": { "code": "internal" } }`, sends `Cache-Control: private, no-store`, and writes a log line that contains no buyer content and no table or constraint name. A query failure is logged as the code `query`. Any other error is logged as its class name.
- **FR-025** also requires that the open mark written with a save is in that same batch. A purge that commits before the batch returns MUST NOT be followed by a later batch from that save that starts a new open clock.

### Key Entities _(include if feature involves data)_

- **Problem template**: The named problem, the statement the buyer sees, and the assumptions. Each assumption has a name, a unit and an inclusive range. A template is draft or approved. It carries the server-side `synthetic` flag. Only an approved template whose flag is set can be bound.
- **Proof binding**: The single proof attached to one approved template. The proof is an existing story whose own `synthetic` flag is set. The binding is allowed only while that story's sharing rights are cleared for a link and both flags are set.
- **Assumption entry**: One buyer's saved value for one assumption on one link. Absent means unknown. Not shared with another buyer. The value is replaced in place. The first-stored time lives on the content-free first-seen key and does not move.
- **First-seen key**: The unique key and the first-stored time only. No value, unit, body, or brief text. One for a question id, one for a link plus buyer plus assumption, one for a link plus buyer for the open mark, and one for a link plus buyer for the brief. Removed only by the purge or erasure batch that deletes the matching content.
- **Calculator open**: The fact that a verified buyer opened the calculator on one link, and when. It stores no watch position. It is deleted with the calculator concern of the same purge.
- **Champion brief**: One buyer's draft or released text on one link. The body is the derived brief text. First-stored time does not move when the body is edited.
- **Buyer question**: The existing question row. This slice does not redefine asking or answering. The purge deletes the whole row 90 days after it was first stored.
- **Saved-assumption metric**: The staff reading defined in SC-003. It counts rooms, not people, and it is not a watch-analytics figure. It is computed from rows that still exist. It is not a stored copy of the values.

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-001**: A verified buyer can save one in-range assumption and see that same value on a later visit, while that row is inside 90 days. A value outside the range is refused and the stored value is unchanged.
- **SC-002**: Every unsaved assumption is shown as unknown. Across the room and the brief, a reviewer can account for every number from a value the buyer saved or from a caveat already recorded on the proof. No other number appears.
- **SC-003**: Saved-assumption metric, for staff on the screening:
  - **Unit**: count of buyers who saved at least one assumption, and the rate of those buyers against rooms opened. One buyer who saves three assumptions counts once.
  - **Denominator**: rooms in which a verified buyer opened the calculator. The rate is the count divided by this denominator.
  - **Date range**: rolling 30 days and rolling 90 days, each reported on its own. Rows deleted by the purge are not in the count.
  - **Freshness**: a save is timed when it is first stored. An open is timed on the explicit open, once for that buyer on that link. The report shows the window as a from–to date in local time and as 30 days or 90 days. The rollup is daily.
  - **Grain**: the screening link. A forwarded link does not create a person.
  - **Empty**: a window with no opens shows "no calculator opens in this window" and shows no rate. A window with opens and no saves shows 0 saves and shows the denominator as "save of N calculator open". The figure is not labelled Opens.
  - **Error**: a count that cannot be computed shows an error and shows no number. It does not show 0.
  - **Separate bucket**: rooms that never opened the calculator are counted apart from the rate, not folded in as zero.
  - This figure is the saved edit. It is not watch analytics. Watch analytics still wait for Allow.
- **SC-004**: Until a synthetic template is approved and a cleared synthetic proof is bound, the buyer sees no problem room. A playable video keeps playing, and the videos-gone headline is absent.
- **SC-005**: Releasing a brief sends no message, writes no external record, and inserts no outbox, notification, or email row. An unreleased brief is invisible to another viewer of the link.
- **SC-006**: A buyer who has refused optional watch analytics can still watch, ask a question, and save an assumption. The save creates no watch record.
- **SC-007**: After the daily purge, a question, a calculator entry, an open mark, and a brief first stored more than 90 days ago are absent, including the brief text, and a row first stored more recently is still present. Each concern used only its own reserve. The log has the leftover count and the oldest leftover age per concern, and no content. A leftover older than 90 days plus one day fails the run through the existing retention alert. An erasure before day 90 has already removed that person's rows. A delete-and-reinsert has not moved the first-stored time. An in-flight save has not recreated the row.
- **SC-008**: A forwarded link with no verified session, a different buyer, and a revoked or expired share are each refused on the next read or write. The error body and the exception log contain no buyer content. The success response and the error response are private and not stored.

## Assumptions

- "Cleared for a link" uses the sharing-rights decision the product already records. This spec does not add a second rights decision.
- Calculator entries are buyer-owned. One brief belongs to one buyer. Two buyers are not merged into one brief.
- 90 days means 90 times 24 hours, measured from the row's first-stored time. That is the reading of "keep 90 days, then delete" that does not let a later edit keep the text forever. It is not a second owner sentence.
- The typo in the earlier draft is ignored. It is not a value, a score, a range, or a test string this spec has to preserve.
- Copy-link sharing already exists and is unchanged. Send, mailbox, CRM, and MCP are out of scope. Nothing in this slice contacts a person who is not already on the link.
- Domain lock, consent receipts, and the rights gate stay as they are on main.
- The saved-assumption metric lives with the screening, not on the watch-analytics report.
- Tony authorized implementation on an isolated branch, not merged, in card t892s3372. Sentinel accepted the plan at `206f5d63`. Gate 8 on `d63528d2` failed the screens. FR-030 through FR-036 are that gap. A room read does not record a calculator open. An explicit open does, and so does saving an assumption. A room that was only read counts as never opened. The story-synthetic action in FR-031 is an authorization surface for Sentinel to re-review. Sentinel's delta on `95dcc00` is ACCEPT WITH RESIDUALS. R-C9-1 is FR-038. The flag is not moved to story creation: that would replace the staff action and the upload path. The exposure rule is the compare-and-set on the existing write. The screening in the request may already include the story, because that is the test room being assembled. Any other screening is a non-synthetic share. Devin rejected `d63528d2`: a screening with no template showed the videos-gone headline over a playing video (FR-037), staff could not see a draft before releasing it (FR-032), and the metric counted assumption rows and could fail the whole screening detail (FR-034). Brief text on the screening detail uses the existing staff read of that screening. It is not a new permission.
- Tony decided R-C9-1 on 2026-11-12 at 17:26 BRT: set the synthetic flag when the story is created, and keep publish allowed. That is FR-031 and FR-038. The upload row remembers the boolean until the video insert, in local migration `0008`. It is not applied to a remote database. `0007` is the problem-room tables. Pull request 10 also used `0007` for a different migration. A rebase of that pull request renumbers its file. `0007` adds `videos.synthetic` with default 0. Nothing rewrites an existing story to 1.
- No new framework and no new dependency. The written reason is in plan.md.
- No new schedule and no new infrastructure. The purge joins the daily job that already runs. plan.md names that job.
- The Spec Kit files this repository keeps are `.specify/memory/constitution.md`, `.specify/templates/overrides/plan-template.md`, `.specify/templates/overrides/tasks-template.md`, `.specify/templates/spec-template.md`, `.specify/integration.json`, `.specify/feature.json`, the six scripts under `.specify/scripts/bash/`, and `specs/`. `spec-template.md` and `integration.json` are allowed because the scripts read them. `feature.json` is allowed because the scripts read it to find the current feature. It stays on `specs/003-mcp-connections`, which is the feature already on main. The constitution and the two override templates stay from the earlier decision.
