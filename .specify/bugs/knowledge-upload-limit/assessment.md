# Bug Assessment: knowledge upload limit and object order

- **Slug**: knowledge-upload-limit
- **Created**: 2026-11-21
- **Source**: local stress findings, report `bc-b545e71b` (the run was not readable from this agent). Checked against `d9e049a92d9b3a1930cc4ff5744706fca5d1b2c3`.
- **Verdict**: valid
- **Severity**: ST-1 medium, ST-2 low

## Report

ST-1. `apps/api/src/routes/admin-knowledge.ts` accepts a knowledge upload with no limiter. Fifty concurrent uploads from one user all succeed. The limit has to be per user and per tenant, and a denied request has to answer 429 with `Retry-After` before the body is parsed or buffered.

ST-2. The same route inserts the item row and then writes the two R2 objects. A crash between those steps leaves a row with no objects. The order has to be safe: objects first and then the row, or a pending row that readers ignore and the retention purge removes. A failure at each step has to leave no orphan row and no orphan object. The same bytes still answer 200 `created: false` with the same id.

## Symptom

The upload handler calls `c.req.formData()` as its first read, then `knowledge.insertKnowledgeItem`, then `storage.put` for `original` and `text.md`. `packages/core/src/rate-limit.ts` is the limiter module (sha256 `71980382d6cde149ed31ba208a8ddbcd2308d4357c5dbf9932148a1e31b7edf8`). Nothing in the upload path calls it. The global body-limit middleware buffers a chunked body before the route runs.

The insert is committed before either put. The `catch` deletes the row only when a put throws and the isolate is still alive.

## Decisions

- Call `RateLimiter.hit` (the limiter's public API). Do not edit `packages/core/src/rate-limit.ts`. Do not change the OTP, share, search, or auth budgets.
- Budget: `KNOWLEDGE_UPLOADS_PER_MINUTE = 20` over `KNOWLEDGE_UPLOAD_WINDOW_MS = 60_000`. The stress run stored 50 concurrent uploads from one user. Each one can parse a 25 MiB file and write two objects. Twenty per minute covers a person adding a small batch, including the knowledge end-to-end file (seven posts from one admin), and the next request waits out the minute. The key is `knowledge:upload:${UPLOAD_TENANT_ID}:${userId}`.
- Run that hit before the knowledge body-limit middleware and before `formData()`. The body-limit middleware is what buffers a chunked body, so it has to move to after the hit.
- Store the original and the text, then insert the row. On a thrown failure at either put or at the insert, delete the prefix. Readers only see a row, so they never see an item whose objects were not stored. No new column and no migration.

## VIS-04 and VIS-06

VIS-04. Delete of an id the caller may not touch answered 403, and an unknown id answered 404. Both now answer 404 with the same body. The row and its objects stay. An id that is not a ULID is still the shorter "Not found" from `idParam`.

VIS-06. OCR text and confidence are supplied by the browser. The server does not run recognition. Stored facts carry `source: 'user'`. Confidence is a fraction in [0, 1]: a number above 1 is the existing 0-100 score divided by 100, then clamped. That number does not set `low`. `low` stays the undetected-language mark. OCR text longer than `OCR_TEXT_MAX_CHARS` (100000 characters) is refused. The review screen still uses 80 out of 100 on its own.

## Known limits

- A process kill after both puts and before the insert can leave objects with no row. Readers do not list them. The daily retention job does not delete knowledge objects. A pending row that retention purges would close that window and needs a status column plus a migration. This change does not add one.
- Replacing the text of an existing item still updates the row and then writes the text object.
- The limiter is a fixed window. Denied hits still count. It is not a separate concurrency semaphore; the atomic counter is what stops a burst.
- Draft PR #46 (`refactor/upload-state-machine`) changes the upload client and does not change this route. Paths in that PR: `apps/web/src/components/admin/KnowledgeUpload.tsx`, `apps/web/src/components/admin/KnowledgeUpload.test.tsx`, `apps/web/src/lib/knowledge-upload-machine.ts`, `apps/web/src/lib/knowledge-upload-machine.test.ts`, `specs/009-knowledge-upload-machine/design.md`.
