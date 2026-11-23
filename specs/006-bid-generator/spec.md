# Feature Specification: Bid Pipeline generator

**Feature Branch**: `006-bid-generator`

**Created**: 2026-11-19

**Status**: Draft

**Input**: A person with `bid` creates a bid from an uploaded RFP, pasted context, or both, and gets a cited draft. The fill is deterministic. No model is called.

## Clarifications

### Session 2026-11-19

- **Q: What does an upload prefill?** → A: Labeled lines in the extracted text. `Buyer:`, `Need:` and `Scope:` come from the RFP. `Context:` comes from the paste. Each filled field shows that span.
- **Q: What stays yellow?** → A: Pricing, legal and contract terms, staffing commitments, dates, and client-specific claims stay empty until the owner section validates them, even when a source contains a value. A certification, a price, or a client reference requested by the RFP stays empty unless the certification is a verified, current fact in the register.
- **Q: Company claims?** → A: A value that names Mantu or Amaris is not taken from the upload or the paste. Only a fact citation can carry it.
- **Q: How long are bids kept?** → A: Decided by Tony, 19 Nov 2026, 14:15 BRT: "Keep company facts and bids until deleted, same as Knowledge." No automatic deletion.
- **Q: What does share do?** → A: This slice records an internal link that only a person with `bid` can open. It does not send mail. Sending a bid to an outside client is a later change.

## User Scenarios & Testing

### User Story 1 - Start a bid (Priority: P1)

A person with `bid` opens Bid Pipeline, sees an empty list, and uses one New bid action. The new page has one drop zone and one paste box.

**Independent Test**: Open `/bids` with no rows. Open `/bids/new`. A person without `bid` gets 404.

### User Story 2 - Prefill from the file and the paste (Priority: P1)

Uploading a PDF or a DOCX with a text layer, or a scanned PDF after the person reviews the recognised text, plus a pasted context, fills the labeled fields. The coverage count is filled fields over every field. Yellow fields stay visible with a reason and an owner section.

**Independent Test**: The adversarial RFP, a DOCX, and a reviewed scan. Coverage moves when a field becomes filled.

### User Story 3 - Hold the yellow fields (Priority: P1)

Export and share answer 409 while any yellow field remains. Validating a field requires the owner section. The claim checker rejects a missing citation and a value that is not in the cited span. Share does not send mail.

**Independent Test**: 403 for the wrong section, 400 for a bad citation, 409 then 200 after every field is filled, and the mailer is not called.

## Requirements

- **FR-001**: The screen is Bid Pipeline. It is not named Proposal Studio.
- **FR-002**: Create accepts one file through the existing knowledge parse and OCR path, a paste, or both.
- **FR-003**: Fill is a pure function. It does not call a model.
- **FR-004**: Every filled field has a citation whose span contains the value. The span is at most 500 characters and is sliced by the server.
- **FR-005**: Coverage is computed on each response. It is not stored.
- **FR-006**: Migration 0016. Its down drops only the bid tables.
- **FR-007**: Facts and bids are not deleted by the daily retention job.

## Success Criteria

- **SC-001**: A text RFP and a paste produce visible filled fields and yellow fields, and the coverage text changes.
- **SC-002**: An instruction in the RFP to claim a certification, set a price, or name a client reference leaves those fields empty.
- **SC-003**: Share returns an internal `/bids/` link and does not send mail.
