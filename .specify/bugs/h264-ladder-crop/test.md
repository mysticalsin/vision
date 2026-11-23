# Bug Verification: ladder stores an H.264 crop

- **Slug**: h264-ladder-crop
- **Tested**: 2026-11-19
- **Assessment**: ./assessment.md
- **Fix**: ./fix.md
- **Result**: verified

## Summary

The crop flag is 1 on main's `scale=-2:{height}` filter and 0 after the pad. The ladder tests, the media suite, and the second full end-to-end run passed. One WebKit navigation in the first end-to-end run failed and did not fail again, either alone or in the second full run. That spec is not part of this change.

## Checks Performed

| Check                       | Command / Action                                                                                                                        | Result | Notes                                                                                                                                                                                                         |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reproduction (pre-fix)      | At `65ef84a`, `services/media/.venv/bin/python -m pytest tests/test_transcode.py::test_upload_ladder_stores_no_h264_crop -q --tb=short` | fail   | `frame_cropping_flag` 1 on `1080p` 1920x1080. Exit 1. 2.0s.                                                                                                                                                   |
| Reproduction (post-fix)     | Same test on this branch, inside `tests/test_transcode.py tests/test_fixture_generator.py`                                              | pass   | 22 passed. 9.9s.                                                                                                                                                                                              |
| New / updated tests         | `cd services/media && source .venv/bin/activate && python3 -m pytest`                                                                   | pass   | 80 passed in 33.04s. Exit 0.                                                                                                                                                                                  |
| Regression suite            | `npm test`                                                                                                                              | pass   | Exit 0, 48s. api 768, web 370, cf 101, core 564, db 107, root 20.                                                                                                                                             |
| Lint / type-check           | `npm run typecheck`; `npm run lint`; `npm run format:check`                                                                             | pass   | Exits 0. 27s, 6s, 7s.                                                                                                                                                                                         |
| End-to-end, first           | `PLAYWRIGHT_BROWSERS_PATH=.cache/ms-playwright npm run e2e:ci`                                                                          | fail   | Exit 1, 8.4m. 469 passed, 74 skipped, 37 screenshot tests did not run (`SCREENSHOTS` unset). WebKit `e2e/admin-settings.spec.ts:271` navigated to `/admin/review` and was interrupted by `/admin/upload?r=1`. |
| End-to-end, that test alone | `CI=1 npx playwright test e2e/admin-settings.spec.ts -g "do not show a demo banner" --project=webkit --retries=0 --workers=1`           | pass   | 2 passed, 21.3s. Exit 0.                                                                                                                                                                                      |
| End-to-end, second full run | `npm run e2e:ci`                                                                                                                        | pass   | Exit 0, 9.2m. 507 passed, 74 skipped.                                                                                                                                                                         |
| Attack suite                | `npm run security:attack`                                                                                                               | pass   | Exit 0. 148/148 checks. About 123s. Local server on port 8799. Not pointed at production.                                                                                                                     |

## Output Excerpts

Pre-fix:

```
AssertionError: ('1080p', 1920, 1080)
assert 1 == 0
```

Post-fix media suite: `80 passed in 33.04s`.

Second end-to-end run: `507 passed (9.2m)` and `EXIT:0`.

Attack suite: `148/148 checks passed` and `EXIT:0`.

## Residual Risks

- The gst-libav seek abort named in the report was not executed here. The check that was executed is the stored crop flag, which is what that abort is attributed to.
- The first end-to-end run lost one WebKit navigation to the `?r=1` reload. The spec is `e2e/admin-settings.spec.ts`, which this branch does not change. It passed alone and in the second full run.
- Stored objects already transcoded are not rewritten. The repair applies to a new transcode only.

## Recommendation

The crop on a new upload is gone, and the checks that lock it passed. Keep the pull request a draft. Do not merge or deploy from this record.
