# Decision record: Knowledge reading and one place to set a person

**Head when debated**: `97a4487e14e4f3ed5db6477ba47c250c372d38ee`

**Risk**: high. Permissions, admin assignment, and a schema check. Debate required.

## Round 1

### Optimist

The owner-or-admin rule already hides `internal`. `confidential` should use that predicate, not a new one. Job title is a label on the user row. Roles stay `setUserRoles`. Bid Pipeline already checks the `bid` section in the nav, the route loader, and `bidAccess`. The reading work stays in the browser, behind the same `knowledge` section.

### Pessimist

Rebuilding `source_items` can drop the full-text index or a foreign key and hide every item. A job title that is saved in a second request can stick after the role save fails, or the reverse, and a title must not be consulted by `hasSection`. A persona list that is not the role table is a second access engine. Treating a failed script detection as English would store unsettled text as settled. OCR of an office image must not skip the knowledge section or the confidentiality check.

### Realist

The check constraint cannot be altered in place. Migration 0013 copies `source_items`, `item_versions`, and `knowledge_chunks`, then recreates the indexes, the FTS table, and the triggers. A test inserts `confidential` and shows the other holder gets 404, while an existing `external` item stays visible. The down file maps `confidential` back to `internal` before it restores the old check. Job title is a nullable column on `users` (migration 0014). It is not read by section checks. The Users dialog sends the title and the role ids in one request, and that request calls the existing `setUserRoles` batch, including the last-admin and grant rules. Access keeps defining what a role grants. Bid visibility is not reimplemented. A failed detection stays `low` with no language, and the card shows an error instead of an empty review. Office images use the same review path as a scan.

## Round 2

### Optimist

Agreed. One save, the existing batch, and the error card.

### Pessimist

Agreed if the migration test proves an external item is still listed after the rebuild, and if a request that only changes the title does not drop the person's roles.

### Realist

The scope test already lists an external item and will run on the migrated schema. The title save sends the role ids currently held, so a title-only edit replaces those roles with the same ids. An unknown role id still returns `unknown_role` and writes neither the title nor the roles.

## K3

Picking a file was writing the item with the form as it stood. The title and confidentiality chosen afterwards were ignored.

A picked file stays on the card, including an OCR review, until Save. The title fills from the filename when the field is empty, and a title already typed stays. Save sends the form as it is then. The draft from K1 is still the reading, not the item.

The audience rule is unchanged, so this is not a new permissions debate. The options are ordered from the narrowest audience to the widest, and each label says who can see it: confidential and internal are only you and Admin; named client and external are shared in Knowledge.

plan debate skipped: not high-risk (no new access rule, no migration).

## CONSENSUS: AGREED

- `confidential` joins the existing confidentiality values and the existing owner-or-admin rule.
- Migration 0013 copies the knowledge rows. It does not use 0015 or 0016.
- Job title grants nothing. One Users save writes it with the existing role ids.
- Bid Pipeline stays on section `bid`.
- A failed or empty reading is an error on that file. It is not stored as settled text.
