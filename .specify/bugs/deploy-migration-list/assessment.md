# Bug Assessment: deploy doc stops at migration 0004

- **Slug**: deploy-migration-list
- **Created**: 2026-11-19
- **Source**: pasted text (PR #6, https://github.com/mysticalsin/vision/pull/6). Host `github.com`, trust policy `allowlisted`. The page was not re-fetched; the symptom was checked against `6dec8c98`.
- **Verdict**: valid
- **Severity**: low

## Report (verbatim or summarized)

PR #6 changes two files. The viewer spec asserts `Watching as` only when the viewport is at least 640px, and hides that assertion below that width. It also skips the side-by-side room check below 1024px. The deploy doc adds `0005_screening_rooms.sql` to the migration list and repeats the apply command.

## Symptom

The deploy paragraph names `0001_init` through `0004_share_link`. The directory `packages/db/migrations` also contains `0005_screening_rooms`, `0006_mcp_connections`, `0007_problem_room`, and `0008_synthetic_origin`. A person following the paragraph does not see those four files. Expected: the sentence names every SQL migration in that directory, in the same style as the names already there, without a second copy of the apply command. The next paragraph already says to run migrations before deploying code that needs them.

The viewer hunk is not a bug on this main. `Watching as` is visible below the small breakpoint.

## Reproduction

1. Read the parenthetical list in `docs/deploy-cloudflare.md` after `` packages/db/migrations` ``.
2. List `packages/db/migrations/*.sql` stems.
3. On `6dec8c98` the list is the first four names. The directory has eight. They are not equal.

The viewer claim, checked and not reproduced:

- `apps/web/src/routes/viewer/ScreeningRoom.tsx` renders the line in a `p` with `flex`, not `hidden` and not `sm:flex`.
- Commit `3134d0d` removed `hidden … sm:flex` and says the line stays visible at the narrow width.
- `specs/001-buyer-experience/spec.md` FR-035 requires the line and the watermark below the small breakpoint.
- `e2e/viewer.spec.ts` on main already asserts `Watching as ${main.invited}` is visible, with no width condition.
- Playwright projects in `playwright.config.ts` are Desktop Chrome and Desktop Safari. The phone layout is a `test.use` of 390px inside its own describe, and that describe does not include the side-by-side test.

## Suspected Code Paths

- `docs/deploy-cloudflare.md` — the migrations paragraph, the only place in `docs/` that names `0004_share_link`.
- `packages/db/migrations/` — eight SQL files, `0001` through `0008`.
- `apps/web/src/routes/viewer/ScreeningRoom.tsx` — the `Watching as` line. Cited to show the viewer hunk must not land.
- `e2e/viewer.spec.ts` — the unconditional assertion. Cited so it is left as main has it.

## Root Cause Hypothesis

The paragraph was written when `0004_share_link` was the last migration, and later files were added without that sentence. Confidence: high. The two lists were compared on 2026-11-19 and they differ by the four newer stems. The viewer conditional was written when the line used `hidden … sm:flex`. That class is gone. Confidence: high.

## Proposed Remediation

**Preferred**: Name all eight migration stems in the existing sentence. Do not append `.sql` to one of them. Do not repeat the apply command. Restore `e2e/viewer.spec.ts` to main: `Watching as` stays an unconditional visible assertion, and the side-by-side test is not skipped. No product code, no new migration file.

**Alternatives**:

- Leave the paragraph at `0004`. Rejected: the sentence would still omit files the directory has.
- Land the viewport conditional. Rejected: below 640px the line is visible, so `toBeHidden()` would fail, and it contradicts FR-035.

**Files likely to change**:

- `docs/deploy-cloudflare.md`

**Tests to add or update**:

- No new test file. The check is the paragraph's names against `packages/db/migrations/*.sql`. It fails on main and passes after the sentence is updated.
- Do not change `e2e/viewer.spec.ts`.

## Risks & Considerations

- Docs only. No schema change, no deploy, no production call.
- Naming a migration does not apply it. The following paragraph still says to run migrations before the code that needs them.

## Open Questions

- None.
