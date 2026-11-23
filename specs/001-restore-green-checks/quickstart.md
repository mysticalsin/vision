# Quickstart: Restore a fully green main check

Git branch `cursor/vision-main-green` from `df6f62c4d2f4022021466712bd62c6822b45ab43`. No deploy, no workflow edit, no remote migration.

## Regression, before the repair

From the repository root, after the failing commit and before the repair:

```bash
npx vitest run --config vitest.checks.config.ts scripts/security/lib/inert-message.test.ts
```

Expected: the test that reads a landing JSON object with no `message` field fails with `TypeError` (`includes` on undefined). That is the red commit.

## After the repair

```bash
npm run typecheck
npm run lint
npm run format:check
npm test
```

`npm test` includes workspace tests plus `vitest.checks.config.ts`. Expected: exit 0. The inert-message tests pass, including the landing that withholds `message` (result false, no throw) and the verified reel that still contains `<img src=x` (result true).

```bash
npm run security:attack
```

Expected: exit 0, a final line `{passed}/{total} checks passed`, and no `FAILED` lines. H1.b is still present and passes. The process must not exit 2.

```bash
PLAYWRIGHT_BROWSERS_PATH=.cache/ms-playwright npx playwright install chromium webkit
npx playwright install-deps webkit
sudo apt-get install -y gstreamer1.0-libav gstreamer1.0-plugins-good gstreamer1.0-plugins-bad
npm run e2e:ci
```

Expected: exit 0. `e2e:ci` first checks that system GStreamer can decode H.264/AAC (`avc1.640016`, `mp4a.40.2`) through any plugin. If it cannot, the command exits 1 and prints the install commands above. Those commands are a known-good way to get a decoder. It does not skip playback tests.

## Evidence already recorded

The capability numbers and the minimal-page results are in [research.md](./research.md). Re-running the probe is not required to confirm the repair; `npm run e2e:ci` is the acceptance run.
