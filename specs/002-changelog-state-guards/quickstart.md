# Quickstart

From the repository root, on `cursor/vision-changelog-statemachines-2`.

## Changelog

```bash
npm test -w @vision/core -- src/changelog.test.ts
```

The test fails until `CHANGELOG.md` lists Unreleased pull requests 6 to 9, names `df6f62c4`, points at `docs/deployment-record.md`, and does not name a Worker version. `CONTRIBUTING.md` mentions Unreleased.

## Findings

```bash
npm test -w @vision/db -- test/otp-store.test.ts
npm test -w @vision/core -- src/otp.test.ts
npm test -w @vision/api -- test/segment-access.test.ts
npm test -w @vision/db -- test/uploads.test.ts
```

Each new test fails in its red commit and passes in the following commit.

## Full gate

```bash
npm run typecheck
npm run lint
npm test
npm run e2e:ci
```

`e2e:ci` uses local Chromium and WebKit. It does not call production.
