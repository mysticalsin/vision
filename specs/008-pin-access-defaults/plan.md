# Plan: pin the access defaults

Record the two defaults Tony set on 2026-11-19 and pin the code that already implements them. Do not change product behaviour, and do not add a viewer role.

## Defaults

- A new staff user who is not the bootstrap admin gets the Manager role. `apps/api/src/routes/auth.ts` sends `member` from `findOrCreateUser`. `packages/db/src/repos/users.ts` maps any role other than `admin` to `ROLE_IDS.manager` on `user_roles`.
- A video with an internal audience stays in the Library for every signed-in member. On a video, internal is the field `video_rights.audience` with value `internal` (`RIGHTS_AUDIENCES` in `packages/core/src/rooms.ts`). `videos.listPublished` filters on published status and the library query parameters. It has no audience filter, so the rights row does not hide the video.

## Tests

- `apps/api/test/auth.test.ts`: first sign-in of `new.staff@mantu.com` (the test bootstrap address is `admin@mantu.com`) stores `users.role = member` and `user_roles.role_id = ROLE_IDS.manager`.
- `apps/api/test/library.test.ts`: a published video owned by the admin, with `video_rights.audience = 'internal'` and status `cleared`, is returned by `GET /api/library` for the signed-in member. That member's only role id is `ROLE_IDS.manager`. The next two tests pin the cases a cleared-row check misses: audience `internal` with status `unreviewed`, and a published video with no `video_rights` row. Both are listed for that Manager.

TEST COMMAND: npm run test -w @vision/api -- test/auth.test.ts test/library.test.ts -t "access default"
