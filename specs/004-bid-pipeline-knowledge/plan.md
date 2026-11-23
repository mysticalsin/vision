# Implementation Plan: Bid Pipeline knowledge

**Branch**: `004-bid-pipeline-knowledge` | **Date**: 2026-11-19 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/004-bid-pipeline-knowledge/spec.md`

## Summary

One store a person with the `knowledge` section can add to, search, and delete. The staff label is Knowledge, and the page is /knowledge. A text layer is kept. A scan or an image is read in the browser, shown, and saved only after a correction. No model is called. The screens are one resource: list, create, show, delete. Access is the section engine from migration 0010. Admin holds `knowledge` from migration 0011.

## Technical Context

**Language/Version**: TypeScript on Node 22, React 19, Cloudflare Workers

**Primary Dependencies**: Existing Hono API, Drizzle and D1, R2, react-dropzone (already in the app), tesseract.js and its core (Apache-2.0), unpdf and pdf.js (MIT and Apache-2.0). No `@refinedev` package. No specify CLI.

**Storage**: D1 tables from migration `0011_knowledge`. R2 holds the original and the text. Recognition facts sit on the upload locator. No new table.

**Testing**: Vitest in the Worker for uploads. Vitest in jsdom for the page. Playwright for drop, picker, paste, review, errors, and the three widths.

**Target Platform**: The staff web app and the Worker API.

**Performance Goals**: Recognition and pdf.js load only when a scan or a PDF needs them. The first script is not those libraries.

**Constraints**: No new binding, no paid API, no remote migration, no deploy. The low cutoff is 80. Items stay until deleted. Every Tesseract language file is a static asset. The section is `knowledge`, granted to Admin in migration 0011.

**Scale/Scope**: One administrator section. Files up to 25 MB. At most 200 PDF pages and 100 text pieces.

## Constitution Check

- Fits the existing ports. Domain rules in `packages/core`. Parsing in `packages/cf`. HTTP in `apps/api`. UI in `apps/web`.
- No second writer for privacy, consent, or retention.
- Tests were red before the store accepted images and scans.
- No secrets in the UI or the audit row.
- Copy is the control and the fact.
- No new infrastructure. Recognition runs in the browser on files this origin serves.
- A model is not called. The later draft and the later claim check are named in `docs/knowledge.md` and are not built.
- The low cutoff and the retention period are open questions, not invented product rules.

## Security & data

### Auth

`/api/admin/knowledge` requires the `knowledge` section, the same way `/api/admin/access` requires `access.admin`. A person without the section is refused. An anonymous caller is refused. The route does not also call `can(role, action)`.

### Data

The item stores the file bytes, the text, and, when the text was recognised, the confidence and the low mark. The page shows that text as text. It does not invent a title, a client, or a year the person did not enter.

### Privacy and consent

None. This is a staff store. It does not record a viewer.

### Retention

Keep until deleted. The daily retention job does not expire knowledge items. An administrator delete is the only removal.

### Migration

`0011_knowledge` creates the tables. It is unchanged by recognition. The down file removes them. No remote migration is run from this plan.

### Audit

Create and delete record the action, the item id, the kind, the label, the size, the type, and the hash. They do not record the file name or the text.

### Provider changes

None. No model, no paid recognition API, no third-party host for the recognition files.

### Sentinel review

NOT RUN.

## Rollback

An administrator can deploy a rollback. This plan does not. The down migration drops the knowledge tables. Items written by this feature go with them. The staff label returns with the previous build.

## Test plan

- Worker tests for an image and a textless PDF, with and without reviewed text, and for a PDF that keeps its text layer. Command: `npx vitest run test/knowledge-ocr.test.ts` in `apps/api`.
- Page tests for loading, empty, errors, upload, paste, and delete confirmation.
- `npm run e2e:ci` covers drop, picker, paste, review, refusals, and the widths 375, 768, and 1440 in light and dark.
- `npm run security:attack` checks the script policy still forbids JavaScript `eval`. `'wasm-unsafe-eval'` is there so the recognition core can compile.

## Project Structure

```text
specs/004-bid-pipeline-knowledge/
├── spec.md
├── plan.md
├── tasks.md
├── decisions.md
└── checklists/requirements.md

packages/core/src/knowledge/
packages/cf/src/knowledge/
packages/db/migrations/0011_knowledge.sql
apps/api/src/routes/admin-knowledge.ts
apps/web/src/lib/knowledge.ts
apps/web/src/lib/knowledge-ocr.ts
apps/web/src/routes/admin/knowledge.tsx
apps/web/src/routes/admin/knowledge-item.tsx
apps/web/src/components/admin/KnowledgeUpload.tsx
apps/web/public/assets/tesseract/
```

**Structure Decision**: The web app layout above. The resource client is `knowledgeResource` in `apps/web/src/lib/knowledge.ts`. It exposes `getList`, `getOne`, `create`, `deleteOne`, and `search`. That is the data-provider shape. `@refinedev/core` is not installed. Adding it would be a new UI framework on top of React Query, which this app already uses. The written decision is in `decisions.md`.

## Complexity Tracking

| Violation | Why Needed                                                 | Simpler Alternative Rejected Because         |
| --------- | ---------------------------------------------------------- | -------------------------------------------- |
| None      | The resource methods are functions on the existing client. | A Refine runtime would be a second UI stack. |
