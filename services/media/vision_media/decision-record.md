# Decision record: pad ladder frames

- **Ticket**: VISION-LADDER-H264-CROP. New. No backlog row in `specs/` or `.specify/bugs/` names one.
- **Done when**: A new upload whose even picture is not a multiple of 16 stores `frame_cropping_flag` 0. The picture is padded, not scaled onto the grid. A file outside the output directory is not rewritten. A synthetic 854x480 upload is accepted in the UI and the ladder's H.264 rendition plays. A segment this ladder just encoded is H.264 High, read with ffprobe, not from a committed file.
- **TEST COMMAND**: `cd services/media && uv run pytest`
- **Plan debate skipped: not high-risk (media transcode only; no auth, migrations, or deletion)**
- **Features touched**: HLS ladder transcode, the fixture generator.
- **Rollback**: previous Worker version `352143d3`, and main `d5af913a`. Already-stored files are not rewritten, so a rollback only affects new uploads.

## Commits

- `87450ef` test: an upload ladder stores an H.264 crop. Red, on `scale=-2:{height}`.
- `d6cb565` fix: pad ladder frames onto the H.264 grid.
- `71a8cf4` test: the fixture generator publishes a cropped segment. Red.
- `e28f2e2` fix: re-encode fixture segments to 864 before publishing.
- Later docs commits record the gates, the assessment, and Prettier on the bug tables. The commit that adds this file records the QA run. It does not change the filter.

## QA

QA: PASS

- Command: `PLAYWRIGHT_BROWSERS_PATH=.cache/ms-playwright QA_OUT=/opt/cursor/artifacts node services/media/qa-odd-upload.mjs`
- Exit code: 0
- Path: `/opt/cursor/artifacts/pr13-upload.png` and `/opt/cursor/artifacts/pr13-playback.png`
- The clip is synthetic `testsrc2` at 854x480. The ladder printed `480p 864 480`. `frame_cropping_flag` was 0 on `seg_00000.ts`.
- The admin upload page accepted `odd-854x480.mp4` and showed Uploaded. The local e2e stack uses `MEDIA_PROVIDER=fake`, so the in-app player is not the ladder. The played H.264 is the ladder output of that same file, and the playhead moved.

## Padding

Each rung pads the even picture to the next multiple of 16, centered, with the offset snapped to an even pixel. That leaves thin black bars of under 16 px on an axis. QA measured 4+4 px for 1440x1080 stored as 1440x1088, 2+2 px for a 730x500 source stored as 704x480, and 4/6 px for 854x480 stored as 864x480. This is the accepted trade-off against an H.264 crop flag. The bars are never 16 px or more.

## No upscaling

Rungs above the source height are not produced. A 730x500 source and an 854x480 source yield only a 480p rung. This is intended.

## Live High profile

`test_live_ladder_encode_is_h264_high` encodes with `transcode_hls` and reads the profile from that segment. It is skipped only when `ffmpeg` or `ffprobe` is not on PATH. Both were present here.

Mutant: `-profile:v high` was changed to `baseline` in `services/media/vision_media/transcode.py`, the test was run, and the file was restored. The ladder was not committed as baseline.

- Command: `cd services/media && uv run pytest tests/test_transcode.py::test_live_ladder_encode_is_h264_high -q --tb=line`
- Exit code: 1
- Assertion: `assert 'Constrained Baseline' == 'High'`
