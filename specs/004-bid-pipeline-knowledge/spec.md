# Feature Specification: Bid Pipeline knowledge

**Feature Branch**: `004-bid-pipeline-knowledge`

**Created**: 2026-11-19

**Status**: Draft

**Input**: User description: "Keep one store for RFPs and proposal material. Label it Bid Pipeline. Drop a file, pick a file, or paste text. Read a text layer first. Read a scan or an image in the browser, show the text and its confidence, and let the person correct it before it is saved. Do not call a model for parsing, search, or extraction."

## Clarifications

### Session 2026-11-19

- **Q: Below what confidence is a page low?** → A: 80. A page under 80 out of 100 is flagged for review.
- **Q: How long is an item kept?** → A: Keep until deleted. No auto-expiry.
- **Q: Which languages does recognition read?** → A: Every language file the pinned Tesseract data ships, 123 files, plus the script detector. The script is detected, then the language is guessed from the text. A guess outside those 123 codes uses the script's bootstrap file. Only that language's data is loaded.
- **Q: Where does the section sit?** → A: Its own top-level section, labelled Knowledge, id `knowledge`. It does not live under Bid Pipeline, and it is not /bids/knowledge. Migration 0011 grants it to Admin only, after 0010, and removes the unused section ids 0010 stored. Other roles see it when an admin gives them the section.

## User Scenarios & Testing

### User Story 1 - Add a file (Priority: P1)

A person with the Knowledge section adds a proposal, an RFP, or a note by dropping it, choosing it, or pasting text. The same bytes are not stored twice. The page says when the file is in, when it was already there, and when it failed.

**Why this priority**: Without a stored file there is nothing to search or quote.

**Independent Test**: Upload a text file, paste a second note, drop a third, and reject an empty file and an unsupported type.

**Acceptance Scenarios**:

1. **Given** an administrator, **When** they add a text file, **Then** the file is stored and the page says Uploaded.
2. **Given** that file is already stored, **When** the same bytes are added again, **Then** no second copy is kept and the page says the file is already there.
3. **Given** an empty file or a type the store does not read, **When** it is added, **Then** nothing is stored and the page shows the refusal.

### User Story 2 - Read a scan before saving (Priority: P1)

A PDF that already has a text layer keeps that text. A PDF page without a usable text layer, or a PNG or JPEG, is read in the browser. The person sees the text and the confidence, can correct the text, and only then is it saved. A low-confidence page is marked. It is not treated as settled.

**Why this priority**: A scan with no review would store text nobody checked.

**Independent Test**: Send an image and a textless PDF with reviewed text and a confidence, and refuse either when the text is missing. A PDF that already has a text layer keeps that text.

**Acceptance Scenarios**:

1. **Given** a PNG or JPEG without reviewed text, **When** it is uploaded, **Then** it is refused.
2. **Given** reviewed text and a confidence, **When** the image is saved, **Then** the stored text is that review and the confidence is kept.
3. **Given** a page under the low line, **When** the item is saved, **Then** the item is marked low.
4. **Given** a PDF whose text layer is usable, **When** it is uploaded, **Then** the stored text is the text layer and it is not marked as recognised.

### User Story 3 - Find a passage (Priority: P2)

An administrator searches the store and can filter. A hit is the passage itself, with the item and where the passage sits, so a later step can quote it.

**Why this priority**: The store is for quoting a span, not only for keeping files.

**Independent Test**: Search a stored note and check the returned passage is a slice of the stored text.

**Acceptance Scenarios**:

1. **Given** a stored note, **When** an administrator searches for a word in it, **Then** the hit's text is that passage and names the item.

### User Story 4 - Remove an item (Priority: P2)

An administrator can open one item, see where it came from, and delete it after a confirmation. The rows, the search entry, and the stored files go with it.

**Why this priority**: A wrong file must be removable.

**Independent Test**: Delete asks before it sends, and a successful delete removes the item.

**Acceptance Scenarios**:

1. **Given** an item, **When** the administrator chooses Delete, **Then** nothing is removed until they confirm.
2. **Given** they confirm, **When** the delete finishes, **Then** the item is gone.

### Edge Cases

- A file larger than the store allows is refused.
- A file whose bytes do not match its type is refused.
- A query or a region that is too long is refused.
- Text that would become too many pieces is refused.
- A compressed office file that expands too far is refused before it is expanded.
- If saving the file fails, the item is not left behind.
- If removing the stored file fails, the delete is not reported as done.
- Markup inside a document is shown as characters.

## Requirements

### Functional Requirements

- **FR-001**: The section is named Knowledge. It is a top-level destination, not an item under Bid Pipeline.
- **FR-002**: An administrator can add a file from one drop area that is also a file picker, or by pasting text. Each file shows its progress and its status.
- **FR-003**: The same bytes do not add a second copy.
- **FR-004**: A PDF with a usable text layer keeps that text.
- **FR-005**: A PNG, a JPEG, or a PDF without a usable text layer is stored only with text the person has seen and can correct, plus the confidence.
- **FR-006**: A page with confidence below 80 out of 100 is flagged for review. The cutoff is one named setting.
- **FR-007**: Search returns the passage and where it sits.
- **FR-008**: Delete asks first, then removes the item, its search entry, and its stored files.
- **FR-009**: Parsing, deduplication, chunking, search, and field extraction do not call a model.
- **FR-010**: An item is kept until an administrator deletes it. Nothing expires it.
- **FR-011**: The section id is `knowledge`. Admin holds it from migration 0011. A person without it gets 403 and does not see the nav item. The Roles screen lists Knowledge once.
- **FR-012**: Recognition supports every language its engine has trained data for. The script and the language are detected. Only the data for that language is loaded.

### Key Entities

- **Item**: One stored document. It has a title, a kind, a label, and where it came from.
- **Passage**: A slice of an item's text that a search hit can quote.
- **Recognition**: Text read from a scan or an image, with a confidence and a low mark.

## Success Criteria

### Measurable Outcomes

- **SC-001**: An administrator can add a text file, a paste, and a dropped file, and see a status for each.
- **SC-002**: An image or a textless PDF is not stored until reviewed text and a confidence are present.
- **SC-003**: A search hit's text is the stored passage, not a paraphrase.
- **SC-004**: A member cannot write the store. An anonymous caller cannot read it.

## Assumptions

- The person using the store is an administrator. Members and anonymous callers are refused.
- The access engine from migration 0010 is the only permission check. This feature adds the section `knowledge` to that list. It does not add a second one.
- No model is called in this feature. A later proposal draft, and a later check of a claim against a quoted span, are the judgments that would need one. They are not this feature.
