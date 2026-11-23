# Implementation Plan: Bid Pipeline generator

**Branch**: `006-bid-generator` | **Date**: 2026-11-19 | **Spec**: [spec.md](./spec.md)

## Done when

- `/bids` lists bids. With none, it says "No bids" and offers one New bid action. `/bids/new` has one drop zone and one paste box.
- A PDF text layer, a DOCX, or a reviewed scan, plus pasted context, prefills Buyer, Need, Scope and Context when those labels are present, and each filled field shows the span.
- Price, legal and contract terms, staffing, dates, client-specific claims, and an instructed certification stay empty and yellow with a reason and an owner section.
- A Mantu or Amaris claim in the file or the paste is not filled.
- A verified, current certification fact is filled and cited to the register. An unverified or overdue fact is not.
- Coverage is `filled of total fields filled`, recomputed, not stored.
- Validate requires the owner section (403 otherwise). A value with no citation, or outside the server-sliced span, is rejected.
- Export and share return 409 while any field is empty. Share returns `/bids/:id` and does not send mail.
- Migration 0016 applies and its down drops only `bids`, `bid_fields` and `bid_shares`.

## TEST COMMAND

`npm run typecheck && npm run lint && npm run format:check && npm test`

UI proof: `CI=1 npm run e2e:ci`

Media proof: `uv run pytest` in `services/media`

## Failing test

`packages/core/src/bids/fill.test.ts` includes the adversarial RFP. It is committed before `fill.ts` exists.

## Data shape

`bids`: id, tenant, title, company (`mantu` or `amaris`), template id `proposal-v1`, template version 1, optional rfp item id, rfp text (at most 100000 characters), context (at most 8000), created by, timestamps.

`bid_fields`: bid id, field id, status `filled` or `empty`, value, reason, owner section, rule, citation JSON, validated by, validated at.

`bid_shares`: id, bid id, created by, created at. No recipient and no address outside this app.

Citation span is at most 500 characters. The server slices it. The client does not supply the span text.

## Files

- `packages/core/src/bids/fill.ts` and `template` constants in that module
- `packages/db/migrations/0016_bids.sql` and `packages/db/down/0016_bids.sql`
- `packages/db/src/repos/bids.ts`
- `apps/api/src/routes/bid-draft.ts` mounted from `bids.ts`
- `apps/web/src/routes/bids.tsx`, `bid-new.tsx`, `bid.tsx`
- `apps/web/src/lib/bids.ts`

## Steps

1. Commit the failing fill test, the route test, and the migration test.
2. Add the pure fill and the claim checker.
3. Add migration 0016 and the repository.
4. Create a bid by calling the existing upload reader and knowledge insert. Search knowledge only when the caller holds `knowledge`.
5. Add the three screens. `/bids` is included in the recognition script policy so a scan can be read in the browser. `POST /api/bids` uses the existing 25 MiB body limit.
6. Run the gates and the browser QA on Chromium and WebKit, including a PDF, a DOCX and a scanned PDF.

## Risks

- A labeled line could be mistaken for a price or a certification. The allowlist is only Buyer, Need, Scope and Context. Always-validate fields are never written by fill.
- A whole-document citation would make a short value look supported. Spans longer than 500 characters are rejected.
- OCR on a scan is reviewed by the person before it is stored. Missing reviewed text does not create a filled draft.
- Share must not call the mailer.

## Retention

Decided. Facts and bids are kept until deleted, the same rule as Knowledge. This plan does not add a delete or a purge.

## Share

This slice does not send mail. Share records `/bids/:id` for a person with `bid`. Sending to an outside client is a later change.

## Constitution Check

Fits the ports. No new infrastructure. No model. No second retention writer: the daily job does not mention these tables. Facts and bids stay until deleted, the same rule as Knowledge.
