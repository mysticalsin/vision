# Plan: confirm a knowledge item before it is stored

A picked file stays on the card until Save. Save stays disabled until a confidentiality is chosen. Nothing is pre-selected. Cancel drops the file and stores nothing. An empty title is filled from the filename. A request that omits the title or the confidentiality is refused before any row or stored file. `readUpload` does not fill a missing confidentiality as `internal`.

`e2e/knowledge.spec.ts` 'picker, paste, drop and a rejected file' now chooses a confidentiality and clicks Save before it expects Uploaded. Every other assertion in that test is unchanged. That is the save-confirm rule. Jarvis is asking Tony; until he answers otherwise, save-confirm stands.

TEST COMMAND: CI=1 npx playwright test e2e/knowledge.spec.ts
