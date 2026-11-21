# Contract: Problem room

Behaviour a later writer has to meet. This file names the existing route modules the actions extend. It is not an implementation and it adds no route in this phase.

Actors:

- **Staff**: a signed-in member who already has this screening. Anyone else is refused, as they are already refused the question queue.
- **Buyer**: a viewer with a verified session for this link. Anyone else sees the unavailable link the screening already returns.

No action in this contract sends a message, writes a mailbox, writes a CRM, or calls a model. There is no counsel step.

## Staff: template and binding

- Approving a template without a name, a problem statement, or an assumption that has a unit and an inclusive range is refused. Nothing is approved.
- Approving a complete synthetic template in a test succeeds.
- Recording a template or a proof whose stored `synthetic` flag is not set is refused on approve, bind, and every read (FR-015, FR-027). A client boolean is ignored. No legal sign-off is asked for.
- Binding a second proof, or binding a proof `rightsVerdict` does not allow as cleared for a link, is refused. The previous binding is unchanged.
- Binding a cleared synthetic proof to the approved template succeeds.

## Buyer: room

- No approved template, or no allowed binding: the room is unavailable. No problem, no proof, no form, no brief.
- Allowed binding: the buyer sees the problem statement, the proof and the caveats recorded on that proof.
- If the verdict later blocks the proof: the proof and the brief are not shown as evidence.
- Another buyer's values and brief are absent.

## Buyer: assumption

- The caller is the verified viewer on the session. A forwarded token with no session, a body that names another buyer, and a revoked or expired share are refused (FR-023).
- Value inside the range: the value is stored for this buyer and this assumption by an in-place update. A later in-range save replaces the value and does not move the first-stored time. Delete-and-reinsert reuses the content-free clock row (FR-022).
- Success and error responses are `Cache-Control: private, no-store` (FR-026). An error body does not echo the value (FR-024).
- Value outside the range: refused, previous value unchanged.
- No saved value: the room shows unknown.
- The room and the brief show no number other than saved values and recorded caveats.
- The save does not create a watch event, whether or not the buyer allowed watch analytics.
- The row is deleted fully 90 × 24 hours after it was first stored, by the one purge (FR-009, FR-016, FR-017).

## Buyer and staff: brief

- The buyer may edit their draft while it is `draft`. An edit does not move the first-stored time.
- Staff may release that draft once. A second release is refused.
- The buyer cannot set the status to `released`.
- Release changes the brief status only. It does not add a dev-outbox row, a notification row, or an email row, and it does not call an external system (FR-029).
- Another viewer does not see the draft or the released brief.
- The row, including the body text, is deleted fully on the same clock as an assumption entry.

## Purge and erasure

One function inside the daily retention job. Three concerns, in order: buyer questions, calculator records (assumption entries, then open marks), champion-brief text. Not three schedules.

- A row first stored more than 90 × 24 hours ago is deleted. A younger row remains.
- Delete fully removes the row. For a brief, that includes the body. For a question, that includes the body and the answer. No object key remains. No cache entry is written.
- An erasure request deletes that person's question rows, calculator entries, open marks, and brief text immediately.
- If erasure already deleted them, the purge deletes nothing further and does not recreate them.
- If the purge already deleted them, erasure completes and does not recreate them.
- The purge log and the erasure audit entry have counts and concern names only. They have no question body, no answer, no assumption value, and no brief text.
- Asking, answering, and confirming a question are unchanged. The question row is what the purge deletes.

## Staff: metric

Read on the screening, not on the watch-analytics report.

- Unit, denominator, rolling 30 days, rolling 90 days, as-of time, and daily rollup, as SC-003 defines.
- No opens in the window: "no calculator opens in this window", and no rate.
- Opens and no saves: 0, and the denominator, written as calculator opens.
- The count cannot be computed: an error, and no number. Not 0.
- Rooms whose calculator never opened are a separate count.
- Rows the purge or an erasure has deleted are not in the count.

## Non-regression

Asking, answering and confirming a private question behaves as it does on main. These room actions do not insert or delete `share_questions`. The daily purge and an erasure request are the only deleters of those rows added by this slice.
