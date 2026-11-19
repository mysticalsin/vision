# Plan: confirm a knowledge item before it is stored

A plain file is stored when it is prepared. The request sends the title already on the form, or the filename when that field is empty, and the confidentiality already chosen. The default is 'internal'. A request that omits either is refused before any row or stored file.

The failing test is `e2e/knowledge.spec.ts`, 'picker, paste, drop and a rejected file'. On `9babd7b0` the card stayed at Ready, so Uploaded never appeared.

TEST COMMAND: CI=1 npx playwright test e2e/knowledge.spec.ts -g "picker, paste, drop and a rejected file"
