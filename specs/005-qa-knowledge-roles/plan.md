# Plan: Knowledge reading and one place to set a person

**Planned at**: `97a4487e14e4f3ed5db6477ba47c250c372d38ee`

**Spec**: [spec.md](./spec.md)

**Risk**: high. The change touches permissions, an admin screen, and a schema check. Plan debate is required. See [decisions.md](./decisions.md).

## In scope

- `apps/web/src/lib/knowledge-ocr.ts`, `apps/web/src/components/admin/KnowledgeUpload.tsx`
- `apps/web/src/routes/admin/knowledge.tsx`, `apps/web/src/routes/admin/knowledge-item.tsx`
- `apps/web/src/routes/admin/users.tsx`
- `apps/api/src/routes/admin-knowledge.ts`, `apps/api/src/routes/admin-access.ts`, `apps/api/src/routes/admin-users.ts`
- `packages/core/src/knowledge/source.ts`, `packages/core/src/knowledge/provenance.ts`, `packages/core/src/knowledge/ocr.ts`
- `packages/db/src/repos/knowledge.ts`, `packages/db/src/repos/access.ts`, `packages/db/src/schema.ts`
- `packages/db/migrations/0018_knowledge_confidential.sql`, `packages/db/migrations/0019_user_job_title.sql` and their down files. Drafts are 0017. 0012 through 0016 are left for other work.
- Tests named below

## Out of scope

- The Bid Pipeline facts register and migrations 0015 and 0016
- A second role or permission store
- Deploy, production, and remote migrations
- Reading a failed script detection as settled English

## STOP

Stop if a fix needs a new access table, a persona that is not a role, or a migration numbered 0015 or 0016.

## What is already wrong

- `prepareKnowledgeFile` treats a PDF whose text read throws as a direct upload (`knowledge-ocr.ts`). The server then has no pages to read.
- A DOCX or PPTX is always direct. Embedded images are never read. An empty text layer is still stored.
- A failed script detection returns a review with no text and status Review. The card looks saved and empty.
- Progress stays on Reading while the script is detected, and a file over 25 MB is only refused after that work.
- Confidentiality has no `confidential` value. The item page cannot change it. The check constraint and the owner-or-admin filter have to move together.
- Users can change roles in a dialog. There is no job title, and the title must not grant sections.

## Failing tests

| Item | Test | Why it fails before the fix |
|---|---|---|
| K2 value | `packages/core/src/knowledge/provenance.test.ts` accepts `confidential` | The port rejects that value |
| K2 hide | `apps/api/test/knowledge-scope.test.ts` confidential knowledge | The column check rejects the value, and there is no edit route |
| K2 control | `apps/web` knowledge page and item tests | The select has no `confidential` option, and the item has no control |
| OCR | `apps/web/src/lib/knowledge-ocr.test.ts` | A thrown PDF read is direct. An image-only office file is direct. A failed detection is an empty review. An over-cap file is not refused first. A Cyrillic script is not asked for in the test yet |
| OCR progress | `apps/web/src/components/admin/KnowledgeUpload.test.tsx` | A failed reading does not show an error state |
| Persona | `apps/api/test/user-job-title.test.ts` and `apps/web/src/routes/admin/users-job.test.tsx` | No job title, and title plus roles are not one save |
| Bid | `apps/web/src/components/shell/nav.test.ts` and `apps/api/test/access.test.ts` | Already gated. The new test locks a person without `bid` out of the API and the nav |

K1 is already red-then-fixed at `aa4ce19` and `030ca5c`. This plan does not reopen the draft table.

## TEST COMMAND

```bash
npm test -w @vision/core -- src/knowledge/provenance.test.ts src/knowledge/ocr.test.ts && npm test -w @vision/web -- src/lib/knowledge-ocr.test.ts src/components/admin/KnowledgeUpload.test.tsx src/routes/admin/knowledge.test.tsx src/routes/admin/knowledge-item.test.tsx src/routes/admin/users-job.test.tsx src/components/shell/nav.test.ts && npm test -w @vision/api -- test/knowledge-scope.test.ts test/knowledge-draft.test.ts test/user-job-title.test.ts test/access.test.ts
```

## Steps

1. Commit this plan and the debate.
2. Finish K2: add `confidential` beside the existing values, rebuild the check in migration 0018 by copying rows, hide it with the same owner-or-admin rule as `internal`, and add the control on upload and on the item.
3. Red tests for the OCR cases, then the reading changes. Office images are unzipped in the browser and read with the same review path. A failed detection or an empty reading is an error on that file. A file over 25 MB errors before recognition. Cyrillic still bootstraps `rus` and is marked low when detection did not settle it.
4. Red tests for job title, then one Users save that writes the title and the existing role ids. The title is display only.
5. Hands-on QA on the local app. Screenshots use synthetic names only.

## Habit notes

- prior art: EXTEND the section engine, the role batch, and the browser reader. No new access library.
- worker: the session model. No smaller routed worker was available in this run.
- escalations: 0
- speedups: none. The diff is larger than a trivial fix and it crosses a trust boundary.
- simplify: one dialog, no second persona store, no helper text on that dialog.
