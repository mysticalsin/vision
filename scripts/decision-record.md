# Decision record: deploy migration list and style-src pin

- **Done when**: `docs/deploy-cloudflare.md` names every `packages/db/migrations/*.sql` stem, including `0010_access` and `0011_knowledge`, and does not name a file that is not there (`0009` is not a file). Production responses keep `style-src 'self'`. A loosened copy of that directive fails the pin. `vite dev` is documented as injecting inline styles without changing the production directive.
- **TEST COMMAND**: `npm test`
- **Plan debate skipped: not high-risk (docs and tests only; no auth, schema, migration, or deletion)**
- **Features touched**: deploy documentation, the migration-list check, the production CSP header check, the contributor setup note.

## Commits

- `3082f66` test: the deploy doc must name every migration file. Red. The sentence stopped at `0008` while the directory also had `0010_access` and `0011_knowledge`.
- `d3f168a` fix: name migrations through 0011 and pin style-src. The list matches the directory. There is no `0009`.
- `d92599ab6e9fb34216e206309c82cca09b776bc0` test: a loosened style-src copy fails the pin. Red. The copy is `style-src 'self' 'unsafe-inline'`. The assertion expected `style-src 'self'`. Result: exit 1, `expected 'style-src \'self\' \'unsafe-inline\'' to be 'style-src \'self\''`. The live header was not changed.
- The commit that adds this file turns that failure into the passing check: the loosened copy is not `style-src 'self'`, and the live header still is.

## Regression of the pin

The red run was `npx vitest run test/security.test.ts -t "fails the pin on a deliberately loosened copy"` from `apps/api`. Exit code 1. The production middleware still sets `style-src 'self'`. The loosened string exists only in the test.
