# Bug Verification: deploy doc stops at migration 0004

- **Slug**: deploy-migration-list
- **Tested**: 2026-11-19
- **Assessment**: ./assessment.md
- **Fix**: ./fix.md
- **Result**: verified

## Summary

On `6dec8c98` the deploy paragraph names four migration stems and the directory has eight. On this branch the eight names match the eight SQL files, in the same order. `e2e/viewer.spec.ts` is identical to `6dec8c98`. The first end-to-end run lost one WebKit navigation that this diff does not touch. The second full run passed.

## Checks Performed

| Check                   | Command / Action                                                      | Result | Notes                                                                                                                                                  |
| ----------------------- | --------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Reproduction (pre-fix)  | Names in `6dec8c98:docs/deploy-cloudflare.md` vs `*.sql`              | fail   | Listed four stems. Missing `0005_screening_rooms`, `0006_mcp_connections`, `0007_problem_room`, `0008_synthetic_origin`.                               |
| Reproduction (post-fix) | Same comparison on this branch                                        | pass   | Eight names, equal to the directory, same order.                                                                                                       |
| Viewer hunk             | `git diff 6dec8c98 -- e2e/viewer.spec.ts`                             | pass   | Empty. The line stays visible. `ScreeningRoom.tsx` uses `flex`, not `hidden`.                                                                          |
| Typecheck               | `npm run typecheck`                                                   | pass   | Exit 0, 29s.                                                                                                                                           |
| Lint                    | `npm run lint`                                                        | pass   | Exit 0, 6s.                                                                                                                                            |
| Format                  | `npm run format:check`                                                | pass   | Exit 0, 7s. An earlier check of `fix.md` exited 1. The table was padded and this run is after that commit.                                             |
| Unit tests              | `npm test`                                                            | pass   | Exit 0, 43s. api 768, web 370, cf 101, core 564, db 107, root 20.                                                                                      |
| Media pytest            | `cd services/media && source .venv/bin/activate && python3 -m pytest` | pass   | Exit 0, 33s. 75 passed in 32.20s.                                                                                                                      |
| End-to-end, first       | `npm run e2e:ci`                                                      | fail   | Exit 1, 519s. 469 passed, 74 skipped, 37 screenshot tests did not run. WebKit `e2e/admin-settings.spec.ts:271` was interrupted by `/admin/upload?r=1`. |
| End-to-end, second      | `npm run e2e:ci`                                                      | pass   | Exit 0, 554s. 507 passed, 74 skipped.                                                                                                                  |
| Attack suite            | `npm run security:attack`                                             | pass   | Exit 0, 123s. 148/148 checks. Local port 8799.                                                                                                         |

## Output Excerpts

Main list: `0001_init`, `0002_fts`, `0003_seed_defaults`, `0004_share_link`.

This branch matches the directory. `MAIN_MATCH False`. `MATCH True`.

Second end-to-end run: `507 passed (9.2m)` and exit 0.

Attack suite: `148/148 checks passed`.

## Residual Risks

- The paragraph and the directory can drift again when a migration file is added. Nothing in CI compares them.
- The WebKit navigation race is on main's admin settings page. This diff does not change it. It did not reproduce on the second full run.

## Recommendation

The migration list is verified. The viewer assertion from the old pull request is not part of this branch. The pull request is ready for review. It is not a draft, and this change does not merge it.
