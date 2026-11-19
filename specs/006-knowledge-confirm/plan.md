# Plan: confirm a knowledge item before it is stored

A picked file stays on the card until Save. The create route writes no knowledge row and no stored file unless that request sends a title and a confidentiality. The form default is 'internal'.

TEST COMMAND: npm test -w @vision/api -- test/knowledge-confirm.test.ts && npm test -w @vision/web -- src/routes/admin/knowledge.test.tsx src/routes/admin/knowledge-item.test.tsx
