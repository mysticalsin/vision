# Bug Fix: deploy doc stops at migration 0004

- **Slug**: deploy-migration-list
- **Fixed**: 2026-11-19
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

The migrations paragraph now names `0001_init` through `0008_synthetic_origin`. The viewer spec is back to main's unconditional `Watching as` assertion. No migration file was added.

## Changes

| File                                                  | Change   | Notes                                                                                                                                      |
| ----------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `docs/deploy-cloudflare.md`                           | modified | The parenthetical list matches the eight SQL stems. The extra apply sentence from the old PR was not kept.                                 |
| `e2e/viewer.spec.ts`                                  | restored | The rebased hunk hid `Watching as` below 640px and skipped the side-by-side test below 1024px. Both are gone. The file matches `6dec8c98`. |
| `.specify/bugs/deploy-migration-list/decision-log.md` | added    | Untangle log for these two files.                                                                                                          |

## Diff Highlights (optional)

The list added to the existing sentence:

`0005_screening_rooms`, `0006_mcp_connections`, `0007_problem_room`, `0008_synthetic_origin`

## Tests Added or Updated

- None. The check compares the paragraph to the directory. See Local Verification.

## Local Verification

- On the tree at `6dec8c98` the paragraph names four stems and the directory has eight. Equal: false.
- On this branch the same comparison is equal: true. Order matches the filenames sorted by stem.

Full `typecheck`, `lint`, `format:check`, `npm test`, pytest, `e2e:ci`, and `security:attack` are recorded in `test.md` after they run. This change does not touch product code.

## Deviations from Assessment

- None.

## Follow-ups

- None in product code. A later migration has to be added to this sentence when the file lands. That is the link the decision log keeps.
