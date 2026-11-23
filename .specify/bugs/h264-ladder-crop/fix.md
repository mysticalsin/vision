# Bug Fix: ladder stores an H.264 crop

- **Slug**: h264-ladder-crop
- **Fixed**: 2026-11-19
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

The ladder scales to the even picture, pads that picture onto a multiple of 16, and sets a 1:1 sample aspect. The fixture generator re-encodes each segment to 864x480 and refuses to replace the committed fixture when a crop remains. A file outside the output directory is not rewritten.

## Changes

| File                                             | Change   | Notes                                                                                                                                               |
| ------------------------------------------------ | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `services/media/vision_media/transcode.py`       | modified | `picture_size`, `coded_size`, and the pad filter replace `scale=-2:{height}`.                                                                       |
| `services/media/tests/test_transcode.py`         | modified | Crop flag, sample aspect, coded sizes, and the untouched-sibling check.                                                                             |
| `packages/cf/scripts/generate-media-fixture.py`  | modified | Rebase conflict with main's 864 comment. Kept main's note that the committed bytes were made offline, and kept the re-encode-before-overwrite path. |
| `services/media/tests/test_fixture_generator.py` | added    | Publish has no crop; a leftover crop does not replace the destination.                                                                              |
| `CHANGELOG.md`                                   | modified | Unreleased note for the pad and the generator refusal.                                                                                              |
| `specs/002-even-rendition-dimensions/`           | added    | Design record that already traveled with the repair.                                                                                                |
| `.specify/bugs/h264-ladder-crop/decision-log.md` | added    | Untangle log for the code this repair touches.                                                                                                      |

## Diff Highlights (optional)

```python
vf = f"scale={picture_w}:{picture_h},pad={coded_w}:{coded_h}:(ow-iw)/2:(oh-ih)/2,setsar=1"
```

`picture_size` is the even size `scale=-2` already chose. `coded_size` rounds each side up to a multiple of 16. The picture is not scaled onto the grid.

## Tests Added or Updated

- `services/media/tests/test_transcode.py::test_upload_ladder_stores_no_h264_crop` — crop flag 0 and sample aspect 1:1 on a synthetic 1080p upload and a rotated 640x360 upload.
- `services/media/tests/test_transcode.py::test_pad_keeps_the_picture_and_bounds_the_frame_aspect` — 854 stays a picture of 854 and codes as 864; the frame aspect stays within 6 percent down to a 270px side.
- `services/media/tests/test_transcode.py::test_transcode_does_not_rewrite_an_existing_file` — a sibling file is byte-identical after a run.
- `services/media/tests/test_fixture_generator.py::test_generator_publishes_no_h264_crop` — published segment is 864 wide, sample aspect 1:1, start times unchanged.
- `services/media/tests/test_fixture_generator.py::test_generator_refuses_to_overwrite_when_the_crop_remains` — destination bytes stay put.

## Local Verification

- Red, at `65ef84a` (main's filter): `services/media/.venv/bin/python -m pytest tests/test_transcode.py::test_upload_ladder_stores_no_h264_crop -q --tb=short` → exit 1. `AssertionError: ('1080p', 1920, 1080)` and `frame_cropping_flag` 1. Elapsed 2.0s.
- Green, on this branch: the same interpreter, `pytest tests/test_transcode.py tests/test_fixture_generator.py -q` → 22 passed. Elapsed 9.9s.
- `cd services/media && source .venv/bin/activate && python3 -m pytest` → 80 passed in 33.04s, exit 0.
- `npm run typecheck` → exit 0, 27s.
- `npm run lint` → exit 0, 6s.
- `npm run format:check` → exit 0, 7s.
- `PLAYWRIGHT_BROWSERS_PATH=.cache/ms-playwright npm test` → exit 0, 48s. api 768, web 370, cf 101, core 564, db 107, root 20.

`npm run e2e:ci` and `npm run security:attack` are the remaining checks and are recorded in `test.md`, not here. The first e2e attempt exited 1 in preflight before any spec, because WebKit had no H.264 GStreamer plugin. That is an environment gap, not a product failure. The plugins were installed and the suite was started again.

## Deviations from Assessment

- The repair was already on the branch from the rebase of PR #13 before this assessment file was written. The assessment was checked against `6dec8c98` and was not edited to match the patch. The patch matches the preferred remediation.
- Rebase conflict in `generate-media-fixture.py`: main had changed the source size comment to 864 and said the committed segments did not come from the ladder. The incoming commit added the re-encode. Both stayed.
- `specs/002-even-rendition-dimensions/` is the design record that came with the branch. The assessment did not list it as a file to change. It was kept, not rewritten, except where the rebase already had it.

## Follow-ups

- `specs/002-even-rendition-dimensions/tasks.md` still quotes an older gate run. Replace that paragraph with this run's measured numbers after `e2e:ci` and `security:attack` finish. That edit does not change the encoder.
