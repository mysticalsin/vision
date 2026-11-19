# Decision record: confirm a knowledge item before it is stored

Severity: medium. Picking a file stores it immediately. The stored confidentiality is `internal`, which is the most restrictive level, so this does not widen who can see the text. The choice made afterwards is lost.

The default confidentiality 'internal' is the most restrictive level (visible to the owner and Admin only; see scopeSql in the db knowledge repo), which was the stated condition for MEDIUM rather than HIGH.

## What the source does

The form starts with no confidentiality chosen (`apps/web/src/routes/admin/knowledge.tsx`, `EMPTY`). Save stays disabled until one is chosen. `readUpload` throws `Confidentiality is required` when the field is missing (`packages/cf/src/knowledge/upload.ts`). It does not fill `internal`.

`packages/db/src/repos/knowledge.ts` `scopeSql`: an actual Admin sees every item. Anyone else sees a row only when `confidentiality` is not `internal`, or they are the owner. The same predicate is in `findVisibleKnowledgeBySha`, `findKnowledgeById`, and `listKnowledge`. Search uses `scopeSql`.

There is no knowledge download or export route. `knowledgeOriginalKey` is only written. List, detail preview, and search are how the text leaves the store, and they use that predicate. So visibility and export are the same rule.

Among `internal`, `named_client`, and `external`, **internal is the most restrictive**. `named_client` and `external` are not excluded, so both are visible to every knowledge holder. The source does not rank those two against each other.

## Debate

### Round 1

Optimist: Waiting for Save on the page is enough. Internal is already the strictest default, so nothing leaks.

Pessimist: The page is not the control. A POST of the file alone still inserts `source_items` and writes `knowledge/local/{id}/original`, with confidentiality defaulted to internal. The person's later choice never arrives. A missing field must not become a stored choice.

Realist: `run` calls `send` as soon as a text file is prepared. `readUpload` fills the missing confidentiality. The route then inserts and stores the object. Refuse that route unless title and confidentiality were sent, before the insert and before the object write.

### Round 2

Optimist: Agreed, if a POST that sends both still stores those values.

Pessimist: Agreed if the test shows zero rows and zero `knowledge/local/` objects when either field is missing.

Realist: That is the test. The labels name the audience and list internal first.

### Round 3

Optimist: Agreed.

Pessimist: Agreed.

Realist: Agreed. No new audience rule and no migration.

## Tony's decision

Tony, verbatim: "Wait for Save, with no pre-set confidentiality A".

That settles save-confirm. A picked file is not uploaded until Save. No confidentiality is pre-selected.

## CONSENSUS: AGREED

- No knowledge item and no `knowledge/local/` object until the request sends a title and a confidentiality.
- A plain file stays on the card until Save. Save is disabled until a confidentiality is chosen. Nothing is pre-selected. Cancel drops the file and stores nothing. The title fills from the filename when the field is empty.
- `e2e/knowledge.spec.ts` 'picker, paste, drop and a rejected file' chooses a confidentiality and clicks Save before it expects Uploaded. The other assertions in that test are unchanged. Sending the file as soon as it was prepared stored `internal` before a choice, and that is not the rule.
- Labels, strictest first, after Choose: Internal: only you and admins. Named client: anyone with Knowledge. External: anyone with Knowledge.
