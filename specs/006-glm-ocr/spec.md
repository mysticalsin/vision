# Feature Specification: In-app GLM-OCR

**Feature Branch**: `cursor/vision-glm-ocr`

**Created**: 2026-11-20

**Status**: Draft

**Input**: Owner, verbatim: "make sure to have the GLM OCR to have scan the documents and all", "it has to be amazing", "it has to be into the app and all", and "Download the GLM-OCR files from Hugging Face, free".

## Clarifications

### Session 2026-11-20

- **Q: What stays of today's reader?** → A: Tesseract.js in the browser, assets from `/assets/tesseract`, the 80-confidence low mark, and language auto-detection with no fixed list. That path is the fallback and is not rewritten.
- **Q: Where do the weights come from?** → A: Hugging Face, free, at pinned revisions. Every file is checked against a committed sha256 manifest before use. A mismatch is refused. The weights are not committed.
- **Q: When does a download start?** → A: Only after an administrator clicks Allow on a one-time prompt that states the download size. Nothing is downloaded or written to browser storage before that. Remove clears the cache.
- **Q: What leaves the browser?** → A: The document does not. Weight requests go only to the pinned Hugging Face hosts, and only from the Knowledge page.
- **Q: When is GLM used?** → A: WebGPU, `shader-f16`, and `deviceMemory` of at least 8 where that value is reported. Otherwise Tesseract, with no extra sentence. Each page records the engine that read it.
- **Q: What replaces the 80 cutoff for GLM?** → A: GLM returns no confidence. The replacement is specified below and does not invent a 0–100 number. A log-prob cutoff is OPEN (owner).

## User Scenarios & Testing

### User Story 1 - Measure the reader (Priority: P1)

A fixed set of 60 invented pages is scored the same way for every engine. The Tesseract numbers are the baseline. GLM is accepted only when it beats that baseline by the thresholds in this spec.

**Why this priority**: The reader is not wired in until the measurement exists.

**Independent Test**: Generate the pages from the committed ground truth, score a known transcript, and compare a GLM report with the Tesseract baseline.

**Acceptance Scenarios**:

1. **Given** the committed corpus, **When** the scorer runs, **Then** it reports character error rate per category and per language, table TEDS, exact cell match, stamp-text recall, hallucinated-character rate, repeat-loop count, and seconds per page.
2. **Given** only the Tesseract baseline, **When** the GLM acceptance check runs, **Then** it fails.
3. **Given** a GLM report, **When** any threshold is missed, **Then** the check fails and the thresholds stay as written.

### User Story 2 - Read a scan with GLM (Priority: P1)

An administrator with the Knowledge section drops a scan. On a capable device, after Allow, the page is read in the browser by the layout model and then by GLM-OCR. The person sees the text, the engine, and can correct the text before it is saved. The page stays responsive, shows progress, and can be cancelled.

**Why this priority**: The owner asked for the reader inside the app.

**Independent Test**: With the model stubbed, Allow a download, see the engine name, cancel a read, and remove the cache.

**Acceptance Scenarios**:

1. **Given** a capable browser and no stored weights, **When** a scan is added, **Then** the prompt states the download size and no weight request and no cache write happen before Allow.
2. **Given** Allow, **When** the read finishes, **Then** each page shows the engine that read it.
3. **Given** a read in progress, **When** the administrator cancels, **Then** the read stops and nothing is saved from it.
4. **Given** stored weights, **When** the administrator chooses Remove, **Then** the cache is cleared.
5. **Given** WebGPU, `shader-f16`, or device memory is missing, **When** a scan is added, **Then** Tesseract reads it and no prompt appears.

### User Story 3 - Fall back without losing the page (Priority: P2)

A bad weight file, a page error, or a page timeout uses Tesseract for that page. The rest of the document can still be read by GLM.

**Why this priority**: A failed page must not drop the document or send it anywhere.

**Independent Test**: A mismatched sha256 refuses the file. A thrown page reader returns Tesseract for that page only.

**Acceptance Scenarios**:

1. **Given** a file whose sha256 is not the manifest, **When** it is fetched, **Then** it is not stored and the page is read by Tesseract.
2. **Given** GLM throws or times out on one page, **When** the document has another page, **Then** that other page is still offered to GLM and the failed page is marked Tesseract.
3. **Given** any recognition request, **When** the network log is inspected, **Then** no document bytes are on any request.

### Edge Cases

- A denial is not written to browser storage. The next file in the same visit is not prompted again. A later visit with an empty cache prompts again.
- `deviceMemory` is ignored when the browser does not report it. A reported value under 8 selects Tesseract.
- Handwriting pages use a handwriting typeface. That is a font, not a pen scan, and the report says so.
- The corpus is invented. No customer, candidate, or employee record is in it.
- Cancelling does not delete weights that were already allowed.
- A text-layer PDF is still stored from the text layer. GLM is not called for it.

## Requirements

### Functional Requirements

- **FR-001**: The corpus is 60 pages rendered from HTML at about 200 dpi, then noise, a skew of 2 to 5 degrees, and JPEG compression. Categories are clean print, poor scans, two-column layouts, simple tables, merged-cell tables, borderless tables, stamps overlapping text, and handwriting-font notes. Languages are weighted pt-BR, then en, fr, es, de, and one CJK page.
- **FR-002**: Character error rate is the Levenshtein distance divided by the reference length, after NFC and collapsing every whitespace run to one space, trimmed. Overall, per category, and per language use the micro-average: the sum of distances over the sum of reference lengths.
- **FR-003**: Table pages also report TEDS and exact cell match. TEDS is one minus the unit-cost ordered tree-edit distance, divided by the larger tree's node count. Exact cell match is the share of ground-truth cells whose row, column, spans, and collapsed text equal the hypothesis.
- **FR-004**: Stamp-text recall is the share of stamp strings found in the collapsed hypothesis. Hallucinated-character rate is the share of hypothesis characters that the alignment inserts. A repeat loop is one maximal run of a substring of at least 4 characters repeated at least 3 times back to back, spanning at least 12 characters.
- **FR-005**: The thresholds below are named constants labelled proposed, owner to confirm. They are not loosened to make a run pass.
  - GLM overall character error rate is at most 0.5 times Tesseract's.
  - No language's GLM character error rate exceeds Tesseract's by more than 0.5 percentage points (0.005 on the 0–1 rate).
  - Table TEDS is at least 0.85 and at least 0.2 above Tesseract.
  - Hallucinated-character rate is at most 1%.
  - Repeat loops are 0.
  - The same page image yields identical text across 50 runs.
- **FR-006**: Layout regions come from PP-DocLayout-V3, official `PaddlePaddle/PP-DocLayoutV3_onnx` revision `46bbdf188bb0a772c08aed74882ce7e51a8f1ea6`. Text regions use the prompt `Text Recognition:`. Table regions use `Table Recognition:`. The reader is GLM-OCR q4f16 from `onnx-community/GLM-OCR-ONNX` revision `aea46198f09e3aa2b63422dd234f1cc66afffe52`, through transformers.js on WebGPU.
- **FR-007**: The browser download size shown on the prompt is the sum of the pinned manifest, in decimal megabytes. The owner's "about 720 MB" is the estimate; the prompt shows the measured sum.
- **FR-008**: `connect-src` gains only `https://huggingface.co` and `https://us.aws.cdn.hf.co`, and only on the Knowledge page. A redirect to any other host is a failed download.
- **FR-009**: Weights are stored in the Cache API after Allow, under the cache name `vision-glm-ocr`. They are hashed again before a read. Remove deletes that cache.
- **FR-010**: Recognition runs in a Web Worker. The page shows `current/total` and can cancel. The per-page limit is 180000 milliseconds, proposed, owner to confirm. Past that, or on an error, that page uses Tesseract.
- **FR-011**: A GLM page stores no confidence integer. `low` is true when the repeat-loop count is greater than 0 or the invented-text detector fires. The invented-text detector fires when the collapsed text is exactly `Text Recognition:` or `Table Recognition:`, or when the text contains `<|`. The mean selected-token log-prob is stored when transformers.js exposes it, and is null when it does not. No log-prob cutoff is applied. That cutoff is OPEN (owner).
- **FR-012**: The acceptance run uses the same pinned weights through onnxruntime-node on CPU. That is a substitute for the browser's transformers.js WebGPU session, not a different model. The substitute is stated in the report.
- **FR-013**: MIT and Apache-2.0 notices for the new libraries are in the third-party licence file.
- **FR-014**: Parsing, deduplication, chunking, search, and field extraction do not call GLM.

### Key Entities

- **Page truth**: The invented text, category, language, table cells, and stamp string for one corpus page.
- **Engine report**: The scored transcript for one engine, including seconds per page.
- **Weight file**: A pinned name, byte length, and sha256.
- **Page read**: The text, the engine id (`glm` or `tesseract`), and the GLM signals when the engine is GLM.

## Success Criteria

### Measurable Outcomes

- **SC-001**: The Tesseract baseline report is committed before any GLM reader code.
- **SC-002**: The GLM acceptance check fails until a measured GLM report meets every threshold in FR-005.
- **SC-003**: A test shows that document bytes are absent from every network request made while reading.
- **SC-004**: An administrator can Allow, see the engine, cancel, and Remove, with the model stubbed in the end-to-end run.

## Assumptions

- The person reading a scan is an administrator who already has the Knowledge section.
- `0.5 points` in the owner's threshold is 0.5 percentage points of character error rate. The constant is 0.005. Proposed, owner to confirm.
- The acceptance determinism check is 50 runs of the same page through the same CPU session. The quality numbers are one pass over the 60 pages.
- transformers.js may not expose token log-probs. The field stays null in that case. No stand-in number is written.
- Risk class for this change is Medium: a pinned model runs in the browser, and one page's `connect-src` grows by two hosts. Documents are not sent out, the download waits for Allow, and a bad file falls back to Tesseract. No new service, deploy, or remote migration.
