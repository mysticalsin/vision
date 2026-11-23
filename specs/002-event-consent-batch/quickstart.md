# Quickstart: Consent and watch-history erasure

Validation for rule B. No deploy, no remote database, no migration.

## Prerequisites

- Repository root, branch `cursor/vision-consent-withdrawal`
- Dependencies already installed (`npm ci` has been run in this environment)

## What to run

From the repository root.

1. The database tests, which include the withdrawal, the empty denial, the other viewer, the allow regression, the receipt-first race, and the erasure audit (including a failed audit that rolls the denial back):

```bash
npm test -w @vision/db -- test/repos.test.ts
```

2. The HTTP tests, which include Allow-then-Decline, the receipt left unchanged, the other viewer, and the allow budget:

```bash
npm test -w @vision/api -- test/rooms.test.ts
```

3. The checks the pull request already requires:

```bash
npm run typecheck
npm run lint
npm run format:check
npm test
```

4. The viewer end-to-end spec, which withdraws consent and opens the privacy notice:

```bash
npx playwright test e2e/viewer.spec.ts --project=chromium
```

## Expected outcomes

- Before the audit change, the new audit assertions fail because a denial writes no `viewer.watch_erasure` row, and the receipt-first test fails because the batch has no audit statement between the receipt and the deletes.
- Reversing the batch array (deletes before the receipt) fails the receipt-first test.
- After the change, those tests pass: the denying viewer's events and totals are gone, the other viewer's are not, a play injected after the receipt and before the deletes is not stored, the audit row is the hash and the counts, a failed audit leaves the history in place, and an allow does not erase.
- `npm run typecheck`, `npm run lint`, and `npm run format:check` exit 0.
- The full unit suite passes. Counts belong in the pull request notes, not here, so a stale number is not copied forward.

## Not part of this check

Do not run a remote migration, `npm run deploy`, or a workflow edit.
