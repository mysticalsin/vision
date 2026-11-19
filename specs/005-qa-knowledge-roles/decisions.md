# Decision record: Knowledge reading and one place to set a person

**Head when debated**: `97a4487e14e4f3ed5db6477ba47c250c372d38ee`

**Risk**: high. Permissions, admin assignment, and a schema check. Debate required.

## Round 1

### Optimist

The owner-or-admin rule already hides `internal`. `confidential` should use that predicate, not a new one. Job title is a label on the user row. Roles stay `setUserRoles`. Bid Pipeline already checks the `bid` section in the nav, the route loader, and `bidAccess`. The reading work stays in the browser, behind the same `knowledge` section.

### Pessimist

Rebuilding `source_items` can drop the full-text index or a foreign key and hide every item. A job title that is saved in a second request can stick after the role save fails, or the reverse, and a title must not be consulted by `hasSection`. A persona list that is not the role table is a second access engine. Treating a failed script detection as English would store unsettled text as settled. OCR of an office image must not skip the knowledge section or the confidentiality check.

### Realist

The check constraint cannot be altered in place. Migration 0018 copies `source_items`, `item_versions`, and `knowledge_chunks`, then recreates the indexes, the FTS table, and the triggers. A test inserts `confidential` and shows the other holder gets 404, while an existing `external` item stays visible. The down file maps `confidential` back to `internal` before it restores the old check. Job title is a nullable column on `users` (migration 0019). It is not read by section checks. The Users dialog sends the title and the role ids in one request, and that request calls the existing `setUserRoles` batch, including the last-admin and grant rules. Access keeps defining what a role grants. Bid visibility is not reimplemented. A failed detection stays `low` with no language, and the card shows an error instead of an empty review. Office images use the same review path as a scan.

## Round 2

### Optimist

Agreed. One save, the existing batch, and the error card.

### Pessimist

Agreed if the migration test proves an external item is still listed after the rebuild, and if a request that only changes the title does not drop the person's roles.

### Realist

The scope test already lists an external item and will run on the migrated schema. The title save sends the role ids currently held, so a title-only edit replaces those roles with the same ids. An unknown role id still returns `unknown_role` and writes neither the title nor the roles.

## K3 debate

Severity: medium. `internal` is the most restrictive level, so the auto-save does not widen who can see the item. It does drop the confidentiality the person chose after picking the file.

The form starts at `confidentiality: 'internal'` (`apps/web/src/routes/admin/knowledge.tsx`, `EMPTY`). The upload adapter stores a missing confidentiality as `internal` (`packages/cf/src/knowledge/upload.ts`, `optional(meta.confidentiality) ?? 'internal'`).

### What the source does

`packages/db/src/repos/knowledge.ts` `scopeSql`: an actual Admin sees every item. Anyone else sees a row only when `confidentiality` is not `internal` or `confidential`, or they are `owner_user_id`. `isOwnerOnlyConfidentiality` in `packages/core/src/knowledge/source.ts` is that same pair.

There is no knowledge export or download route. `knowledgeOriginalKey` is only written. The ways the text leaves the store are list, detail preview, and search, and those three use `scopeSql`. So visibility and export are the same rule. Nothing in the source treats `named_client` differently from `external`.

Among `internal`, `named_client`, and `external`, `internal` is the most restrictive: another knowledge holder does not see it. `named_client` and `external` are both visible to every knowledge holder. `confidential` matches `internal`.

`packages/cf/src/knowledge/upload.ts` still fills a missing confidentiality with `internal` and a missing title from the filename, then the item route inserts the row and writes `knowledge/local/{id}/original`.

### Round 1

Optimist: The page can wait for Save. The person sees the title and the confidentiality and the Save sends them. The API default is only a fallback.

Pessimist: The page is not the control. A POST of the file alone must not insert `source_items` and must not write the item object in R2. Defaulting a missing confidentiality to `internal` is still a stored disclosure choice the person did not confirm. A draft object is not the item. Do not invent an export rule the routes do not have.

Realist: The omission is in `readUpload` (`?? 'internal'`) and the item route, which stores after that. The fix refuses the item route unless title and confidentiality were sent. Refusal happens before insert and before the item object is written. List and search stay on `scopeSql`.

### Round 2

Optimist: Agreed, if a POST that sends both still creates the item with those values.

Pessimist: Agreed if the test shows zero `source_items` rows and zero `knowledge/local/` objects when either field is missing, and the draft prefix is not counted as the item.

Realist: That is the test. A later POST with title `Client note` and confidentiality `named_client` stores that pair.

### Round 3

Optimist: Agreed.

Pessimist: Agreed.

Realist: Agreed. No new audience rule and no new migration.

## CONSENSUS: AGREED

- `confidential` joins the existing confidentiality values and the existing owner-or-admin rule.
- Migration 0018 copies the knowledge rows. Drafts are 0017 and the job title is 0019. 0012 through 0016 are not used.
- Job title grants nothing. One Users save writes it with the existing role ids.
- Bid Pipeline stays on section `bid`.
- A failed or empty reading is an error on that file. It is not stored as settled text.
- K3: no knowledge item and no `knowledge/local/` object until the request sends a title and a confidentiality. Among internal, named client, and external, internal is the most restrictive. Named client and external are both visible to every knowledge holder. There is no separate export rule.
