# Feature Specification: Consent and watch-history erasure

**Feature Branch**: `cursor/vision-consent-withdrawal`

**Created**: 2026-11-12

**Status**: Draft

**Input**: User description: "Vision Q4: B, erase that viewer's past watch history too." A denial, or a withdrawal of consent, stops all future tracking for that viewer and erases that viewer's past watch history on that screening. An allow records the choice as it does today. Keep the existing protections: identical choices are not stored twice, a denial is exempt from the allow limit, a watch already being saved is re-checked against the latest choice before it is stored, and a watch total cannot be written without that check.

## Clarifications

### Session 2026-11-12

- Q: When a viewer denies or withdraws watch analytics, what happens to watch history already stored for them? → A: Erase that viewer's past watch history too (rule B).
- Q: If the record of that erasure cannot be written, does the denial still erase the watch history on that attempt? → A: No. The erasure record is part of the same save as the denial and the deletes. If the record cannot be written, none of the three is kept. The denial has not happened, so a later denial is not treated as a repeat, and that later denial erases. A record written afterwards was rejected: the repeat rule would then skip it forever.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - A denial erases that viewer's watch history (Priority: P1)

A verified viewer allows watch analytics and a play is stored. They later deny, or they withdraw an earlier allow. The play and its totals disappear. A watch after that choice is not stored. The earlier allow and the new denial are both kept as choice records. If they had not watched anything yet, the denial is still recorded and there is still nothing to show.

**Why this priority**: The owner chose rule B. Leaving the earlier play in place is the behaviour this slice replaces.

**Independent Test**: Allow, store one play, then deny. The play and its totals are gone, both choice records remain, and a later play is not stored. Deny again with no history and the choice is stored with nothing to erase.

**Acceptance Scenarios**:

1. **Given** a play stored while analytics were allowed, **When** the viewer denies or withdraws, **Then** that viewer's watch events and per-video totals on that screening are gone, the denial is stored as a new choice, and the earlier allow is unchanged.
2. **Given** the latest choice is a denial, **When** the viewer watches again, **Then** nothing new is stored.
3. **Given** the viewer has no watch history, **When** they deny, **Then** the denial is stored and the watch history stays empty.
4. **Given** the latest choice is already the posted choice, **When** they post it again, **Then** no new choice record is stored and nothing further is erased.
5. **Given** an allow, **When** it is recorded, **Then** the choice is stored and existing watch history is not erased.

---

### User Story 2 - Another viewer's history stays (Priority: P1)

Two viewers watch the same screening. One withdraws. Only that viewer's watch history is erased. The other viewer's plays and totals stay. Questions and the viewer's own access record are not watch history and stay as well.

**Why this priority**: Erasure that reached the wrong person would destroy someone else's record of the screening.

**Independent Test**: Two viewers each allow and store a play. One denies. The other viewer's play and totals are unchanged, and a question the denying viewer asked is still there.

**Acceptance Scenarios**:

1. **Given** two viewers on one screening each have a stored play, **When** one denies, **Then** only that viewer's events and totals are removed.
2. **Given** the denying viewer asked a question before the denial, **When** the denial is recorded, **Then** the question remains.

---

### User Story 3 - A watch in flight cannot come back (Priority: P1)

A viewer has allowed analytics, and a play from that period is stored. A further play has already been accepted as allowed, but it has not been saved yet. The viewer withdraws before that save finishes. Afterwards the earlier play is gone, the in-flight play is not stored, and nothing that was erased is written again.

**Why this priority**: A save that finishes after the erasure would put the watch history back.

**Independent Test**: Store a play while allowed. Record the withdrawal as separate statements, and attempt another play and another total in the gap after the choice record and before the deletes. The choice record is the first statement. The viewer has no watch events and no totals afterwards. Reversing the statement order leaves that attempted play in place, so the test fails. The access timestamp is the deny time. The in-flight play does not move it.

**Acceptance Scenarios**:

1. **Given** a play stored while allowed, and another play attempted after the choice record is saved and before the deletes run, **When** the withdrawal finishes, **Then** neither play is present afterwards.
2. **Given** that in-flight play, **When** the withdrawal finishes, **Then** the viewer's access timestamp is the deny time, not the earlier visit and not the in-flight play.
3. **Given** the same withdrawal, **When** the deletes are placed before the choice record, **Then** the check fails.

---

### User Story 4 - Allow and the allow limit stay as they are (Priority: P2)

Allow still only records the choice. Posting allow thirty times in an hour still stops further allows. A denial in that same hour is still accepted and does not use that budget. The body still has to name the current policy wording.

**Why this priority**: Rule B must not take away the withdrawal right the limit was already forbidden to block, and it must not change what Allow means.

**Independent Test**: Post allow thirty times, then deny. The denial is accepted and stored. Another allow in that hour is still refused.

**Acceptance Scenarios**:

1. **Given** thirty allows in the hour, **When** the viewer denies, **Then** the denial is accepted and stored.
2. **Given** that same hour, **When** the viewer allows again, **Then** the allow is refused.
3. **Given** a watch total is written, **When** the latest choice is not allow, **Then** the total is not written.

---

### User Story 5 - The erasure is recorded without identifying the viewer (Priority: P1)

A new denial or withdrawal erases watch history and records that this happened. The record names the viewer only by a one-way hash of the viewer id. It includes how many watch events were removed, how many per-video totals were removed, and the time. It does not include the viewer id or the email address. An allow does not write this record. Posting the same denial again does not write it again. If the record cannot be written, the denial and the erasure are not kept, and a later denial still erases.

**Why this priority**: Erasing watch history without a record of the erasure leaves no way to show that the deletion happened, and a record that stored the email or the viewer id would keep the identifier the erasure is meant to stop exposing.

**Independent Test**: Allow, store one play, then deny. One erasure record exists, its hash is not the viewer id, the counts are one event and one total, and the email is absent. Deny again: still one record. Allow with history present: no erasure record. Force the record to fail: the play is still there, the denial is not stored, and a following denial erases the play and writes the record.

**Acceptance Scenarios**:

1. **Given** a play stored while allowed, **When** the viewer denies, **Then** one erasure record is stored with the hash, the removed counts, and the time of that denial.
2. **Given** that record, **When** it is read, **Then** it does not contain the viewer id or the email address.
3. **Given** the latest choice is already this denial, **When** they deny again, **Then** no second erasure record is stored.
4. **Given** an allow, **When** it is recorded, **Then** no erasure record is stored.
5. **Given** the erasure record cannot be written, **When** the viewer denies, **Then** the watch history and the previous choice stay, and a later denial erases the history and writes the record.

### Edge Cases

- A denial with no stored plays still records the choice and leaves the empty history empty.
- Posting the same denial again does not add a choice record and does not run a second erasure.
- Allow, then deny, then allow again: the history from the first allow stays gone, and watches after the new allow can be stored.
- The same email address on a different screening is a different viewer. Their history is not this viewer's history.
- A question, the fact that the person opened the link, and the choice records themselves are not erased.
- A watch that arrives after the denial is not stored, including one attempted after the choice record and before the deletes.
- A denial that cannot record the erasure leaves the watch history and the previous choice unchanged.
- The erasure record for a denial that removed nothing still exists, with both counts at zero.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: A denial, including a withdrawal of an earlier allow, MUST record that choice and MUST erase that viewer's past watch history on that screening. Watch history is the stored watches and the per-video totals for that viewer.
- **FR-002**: After the latest choice is a denial, the system MUST NOT store a later watch for that viewer.
- **FR-003**: An allow MUST record the choice as it does today and MUST NOT erase watch history.
- **FR-004**: Posting the choice that is already the latest choice MUST add no choice record and MUST NOT erase again.
- **FR-005**: A denial MUST NOT consume the budget of 30 allows per viewer per hour and MUST NOT be refused by it. An allow still counts toward that budget. The posted choice still has to name the current policy wording.
- **FR-006**: Choice records are append-only. A denial MUST NOT edit or delete an earlier choice record.
- **FR-007**: Erasure MUST be limited to the denying viewer's watch history. Every other viewer's watches and totals on that screening stay.
- **FR-008**: The denial and the erasure MUST take effect together, and the choice MUST be recorded before the watch history is deleted, so that a watch in flight cannot be present after the erasure. A watch or a total attempted in that gap MUST NOT be present afterwards. A check that reverses that order MUST fail.
- **FR-009**: A denial when the viewer has no watch history MUST still record the choice.
- **FR-010**: A denial MUST NOT erase the viewer's access record, questions, or choice records. It MUST set that viewer's last-seen time to the deny time, and MUST NOT move that time to an in-flight watch.
- **FR-011**: A watch total MUST be written only when the latest choice for the current policy wording is allow. There is no way to write that total while skipping the check.
- **FR-012**: A new denial MUST store one erasure record in the same save as the choice and the deletion. The record contains a one-way hash of the viewer id, the number of watch events removed, the number of per-video totals removed, and the time. It MUST NOT contain the viewer id, the email address, or any other direct identifier.
- **FR-013**: If that erasure record cannot be stored, the denial and the deletion MUST NOT be stored either. A later denial MUST still erase, because the failed attempt left no denial to treat as a repeat.

### Key Entities

- **Viewer**: One person on one screening. The access record (who opened the link, and when they were last here) is not watch history.
- **Choice record**: An allow or a denial for a policy wording, kept in order. The latest one for the current wording is the choice. Older records are not edited.
- **Watch event**: One stored watch (open, play, progress, or completion) for a viewer on a screening.
- **Watch total**: The per-video totals (opens, plays, time watched, furthest point, completion) for one viewer on one screening.
- **Question**: Something the viewer asked on the screening. Not watch history.
- **Erasure record**: The staff record that a denial deleted watch history. It names the viewer by a hash only.

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-001**: After a denial, that viewer has no stored watches and no per-video totals on that screening, and a later watch adds none.
- **SC-002**: After one viewer on a screening denies, every other viewer's stored watches and totals on that screening are unchanged.
- **SC-003**: A watch that was already being saved when the viewer denied is not present afterwards, and neither is any watch stored before the denial.
- **SC-004**: An allow still stores the choice, leaves existing watch history in place, and watches after a new allow can be stored.
- **SC-005**: A viewer who has allowed 30 times in an hour can still deny in that hour, and a further allow in that hour is still refused.
- **SC-006**: After a new denial, one erasure record matches the rows removed and the time of the denial, and reading it does not reveal the viewer id or the email. A repeated denial and an allow add no further erasure record. A denial whose record cannot be written leaves the history in place, and the next denial erases it.

## Assumptions

- Rule B is the owner's decision for this product. The previous rule, which kept watches stored during an earlier allow, is withdrawn.
- Watch history means watch events and per-video totals for that viewer on that screening. It does not include the access record, questions, choice records, or sign-in records.
- "When they were last here" lives on the access record. A denial replaces that time with the deny time, so the earlier visit time is gone. An in-flight watch must not move it to the in-flight time. A repeated denial leaves it.
- One viewer is one person on one screening. The same email on another screening is a different viewer and is out of this erasure.
- A repeated identical denial does not erase again, because no new choice is recorded and watches cannot be stored while the latest choice is a denial.
- The hourly allow budget, the identical-choice rule, the re-check of a watch before it is saved, and the rule that a total cannot skip that check are already shipped and stay.
- No new stored field and no new table are added. The erasure record uses the audit log that already exists. Admin erasure of a person's whole record is a different action and is unchanged.
- The hash is a one-way hash of the viewer id, the same kind already used so a privacy export does not store an email. It is not the viewer id and it is not the email.
- This slice does not change the words on the Allow and No thanks buttons. The privacy notice is updated where it describes what a withdrawal does to stored viewing activity.
