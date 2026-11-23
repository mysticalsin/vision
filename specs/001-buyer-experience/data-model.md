# Data model: Problem room

Source: `specs/001-buyer-experience/spec.md`. This is the model a later writer implements. It is not a migration, and this phase does not apply one.

Existing records this model references and does not redefine:

- Screening link (`shares`) and verified viewer (`viewers`).
- Story rights (`video_rights`) and `rightsVerdict` in `packages/core/src/rooms.ts`.
- Question thread (`share_questions`). The columns stay as `0005_screening_rooms.sql` created them. `created_at` is the first-stored time. The purge deletes the row. It does not add a column.

## Problem template

| Field             | Rule                                                                                                                                                                   |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Id                | New identity. Not a story id.                                                                                                                                          |
| Name              | Required to approve. Staff-facing.                                                                                                                                     |
| Problem statement | Required to approve. The words the buyer sees. No tagline beside it.                                                                                                   |
| Assumptions       | One or more. Each has a name, a unit, and an inclusive minimum and maximum. The minimum is less than or equal to the maximum. A missing unit or range blocks approval. |
| Synthetic         | Column `synthetic`, set by the server, never by a client field. Approve, bind, and every read require it set.                                                          |
| Status            | `draft` or `approved`. Only `approved` can be bound.                                                                                                                   |
| Approved by / at  | Staff actor and time, set when status becomes `approved`.                                                                                                              |

One approved template is the pilot mechanism. The model does not forbid later templates, and this slice's UI approves and binds one. A template is staff content. The 90-day purge does not delete it.

## Proof binding

| Field         | Rule                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------ |
| Template      | The approved template. One binding per template.                                                             |
| Story         | An existing story id. `videos.synthetic` must be 1. Existing stories default to 0. The client cannot set it. |
| Bound by / at | Staff actor and time.                                                                                        |

A bind is allowed only when `rightsVerdict` for that story, at that time, has no block and the status is `cleared`, and the story is a synthetic test. Illustrative is not cleared. A later change that makes the verdict block means the room and the brief are no longer evidence (FR-012). The binding row can stay so staff can see why it stopped. It does not keep showing the proof as evidence. The 90-day purge does not delete the binding. There is no counsel state.

## Assumption entry

| Field           | Rule                                                                                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Link            | The screening.                                                                                                                                          |
| Buyer           | The verified viewer who saved it.                                                                                                                       |
| Assumption      | One assumption on the bound template.                                                                                                                   |
| Value           | A number inside the inclusive range.                                                                                                                    |
| Unit            | Copied from the template at save time so a later template edit does not relabel a stored value silently.                                                |
| First stored at | Immutable. Lives on `buyer_content_clock` for this key. An in-place save does not write it. A delete-and-reinsert copies it while the clock row exists. |

Uniqueness: one row per link, buyer and assumption. A later in-range save replaces the value and the unit. No row means unknown. Two buyers do not share a row.

No result field. No score field.

The row is deleted fully 90 × 24 hours after `First stored at`, by the calculator concern of the one purge. Erasure of that buyer deletes it immediately.

## Calculator open

| Field     | Rule                                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------------ |
| Link      | The screening.                                                                                         |
| Buyer     | The verified viewer who opened the form.                                                               |
| Opened at | The first-stored time on `buyer_content_clock` for this link and buyer. A later open does not move it. |

It stores the link, the buyer, and the time. It stores no watch position and no assumption value. It exists so the metric has a denominator. It is buyer content, so the calculator concern deletes it on the same clock. Erasure of that buyer deletes it immediately.

## Champion brief

| Field            | Rule                                                                                                                                                        |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Link             | The screening.                                                                                                                                              |
| Buyer            | The verified viewer who owns the draft.                                                                                                                     |
| Status           | `draft` or `released`.                                                                                                                                      |
| Body             | The derived brief text the buyer edited. It may quote only that buyer's saved values, the unknowns, the problem statement and the proof's recorded caveats. |
| First stored at  | Immutable. Lives on `buyer_content_clock` for this link and buyer. An edit updates the body in place and does not write this time.                          |
| Released by / at | Empty while `draft`. Staff actor and time when `released`.                                                                                                  |

### States and events

Typed states: `draft`, `released`.

Typed events: `edit` (buyer, and only while `draft`), `release` (staff on that screening, and only from `draft`).

One pure transition. An unknown stored status loads as `draft`. A second release is refused. The buyer does not write the status. Staff release is the only writer of `released`.

There is no `unrelease` event in this slice. Rolling back a release is a product decision this spec does not add. Hiding the brief because rights no longer allow the proof (FR-012) is a read-time consequence of the rights verdict, not a second writer of the status.

The row, including the body, is deleted fully 90 × 24 hours after `First stored at`, by the brief concern of the one purge. There is no second stored rendering. Erasure of that buyer deletes it immediately.

## Buyer question

The existing `share_questions` row. This model does not add a column. `created_at` is the first-stored time. An answer does not move it. The question concern deletes the whole row 90 × 24 hours after `created_at`: identifier, link, viewer, story, body, status, answer, who answered, and the times. The meeting brief is computed from these rows and is not a stored copy. Erasure already deletes the person's question rows immediately, and it keeps doing so.

## Saved-assumption metric

Not a stored score. It is a reading over assumption entries and calculator opens that have not yet been deleted.

- A room counts as saved when at least one assumption entry exists on that link in the window.
- The denominator is links where a verified buyer opened the calculator in the window.
- Windows: rolling 30 days, and rolling 90 days, reported separately.
- Opens with no save stay in the denominator and out of the numerator.
- Links that never opened are a separate count.
- A failed read is an error, not a zero.
- A row the purge or an erasure has deleted is not in the count.

## What the purge removes, and what it does not

One function, three concerns. For each due row: delete any object-store object the row points at, then delete the row. This slice stores no object key, so that object count is zero. No shared cache holds the body, the value, or the brief text.

Not purged at 90 days: problem templates, proof bindings, viewer rows, consent receipts, and watch events. Those keep the rules they already have. Viewer anonymisation stays on the screening-ended clock. Watch events stay on `retentionMonths`.

## What is not in the model

- A merged brief across buyers.
- A send, a recipient, or an external message id.
- A computed result or a return figure.
- A counsel or legal-review state.
- A schema change to `share_questions`.
