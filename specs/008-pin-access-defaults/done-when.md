# Done when

- [x] `.specify/memory/constitution.md` cites Tony's two quotes from 2026-11-19 and records both defaults: a new non-bootstrap staff user gets the Manager role (`auth.ts` sends `member`; `users.ts` maps it to `ROLE_IDS.manager`), and a video with `video_rights.audience = 'internal'` is visible in the Library to every signed-in member, with no audience filter.
- [x] `apps/api/test/auth.test.ts` fails when a newly created non-bootstrap user resolves to any role id other than `ROLE_IDS.manager`.
- [x] `apps/api/test/library.test.ts` fails when a published video with audience `internal` is absent from `GET /api/library` for a signed-in member who is not the owner and not Admin.
- [x] The Library pin uses `video_rights.audience`. That is the stored field. The test says so.
- [x] An internal video whose rights status is `unreviewed` appears in `GET /api/library` for a Manager.
- [x] A published video with no `video_rights` row appears in `GET /api/library` for a Manager.
- [x] A mutant that filters those two cases out fails the new tests. With the mutant reverted, the tests pass.
- [x] `CHANGELOG.md` has one line under Unreleased.
- [x] `plan.md` contains a `TEST COMMAND:` line. `decision.md` records severity LOW because this is docs and tests only, with no behaviour change.
- [x] `npm run format:check`, `npm run lint`, `npm run typecheck`, the TEST COMMAND, and `npm test` exit 0.
