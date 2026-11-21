# Feature Specification: Send a bid

**Feature Branch**: `007-bid-send`

**Created**: 2026-11-19

**Status**: Draft

**Input**: A person with `bid` can send one generated bid to addresses they type. Each send is confirmed, limited, and audited. Nothing is attached except the bid document.

## Clarifications

### Session 2026-11-19

- **Q: What may be sent?** → A: The bid document only: the title, the company name, and each field's label and value. No Knowledge item, no fact source, no citation id, no owner section, and no file attachment.
- **Q: Who chooses the recipients?** → A: The person types them. There is no address book and no autocomplete from Knowledge, facts, or users.
- **Q: When is send refused?** → A: While any field is empty, the same 409 as export. Without `bid`, the route does not exist (404).
- **Q: What is kept of a send?** → A: One append-only audit row per message that was sent: who, when, the recipient domain, and the document hash. Not the local part and not the body.
- **Q: What is not allowed?** → A: No automatic, scheduled, or retried send. A failed send is not tried again unless the person confirms again.

## User Scenarios & Testing

### User Story 1 - Confirm, then send (Priority: P1)

A person with `bid` opens a finished bid, types an address, and reviews the recipients and the exact text. Send happens only after that review.

**Independent Test**: A send without the confirmation hash does not call the mailer. A send with the hash does, and the mailed text is the reviewed text.

### User Story 2 - Hold what is not the bid (Priority: P1)

Yellow fields block send. The message does not carry a Knowledge item or a fact source that was not the field value.

**Independent Test**: 409 while a field is empty, and the mailed text does not contain a token that exists only in a fact source.

### User Story 3 - Limit and record (Priority: P1)

Each message writes one audit row. The next message past the limit is refused and is not sent. A mailer error is not retried.

**Independent Test**: The 11th send in the hour is 429. A throwing mailer is called once.

## Edge Cases

- More than five recipients is refused and nothing is sent.
- A repeated address is refused.
- An address that is not an email is refused.
- The document changes after review: the old hash does not send.

## Requirements

- **FR-001**: Send requires `bid`. Anyone else receives 404.
- **FR-002**: Send and the review both return 409 while any field is empty.
- **FR-003**: The person types recipients. The page offers no address book and no suggestions.
- **FR-004**: Review shows the recipients and the exact text that will be sent. Preview stores one confirmation for 15 minutes, bound to the bid, the document hash, a keyed SHA-256 of the sorted normalized recipient list, and the person. The row does not store an address. Send deletes that confirmation. Reuse, expiry, a different person, a different recipient list, a different bid, or a changed document is refused and nothing is sent. An expired row is removed on the next write.
- **FR-005**: The message is that text, plus an HTML rendering of the same words. No attachment, no Knowledge item, and no internal id.
- **FR-006**: One audit row per message is written before the send, with outcome `pending`. The outcome is then recorded as `sent` or `failed`. The row holds the actor, the time, the recipient domain, and the document hash. If that insert fails, nothing is sent.
- **FR-007**: At most 10 messages per person per hour. Over the limit, nothing in that request is sent.
- **FR-008**: No schedule, no queue, and no retry. A failed send stops.
- **FR-009**: Tests and QA use `.invalid` recipients only. They do not deliver mail.

## Success Criteria

- **SC-001**: A confirmed send to `buyer@test.invalid` stores that message in the dev outbox and does not leave the machine.
- **SC-002**: Export's 409 still applies, and send uses it too.
- **SC-003**: The audit row can be read back with the domain and the hash, and without the local part.

## Known limits

- The audit row keeps the recipient domain and the document hash. It does not keep the local part.
- The confirmation row keeps a keyed hash of the sorted recipient list. It does not keep an address. The row is deleted when the send uses it, and an expired row is deleted on the next write.
- The retention job deletes old audit rows, including `bid.send` and `bid.deleted`, on the same clock as the rest of the audit log.
- Any person who holds `bid` can send a finished bid. This slice does not narrow that.
- A send is one attempt. If the mailer fails, or the provider reports a timeout, the response is 503 and that attempt is not retried.
