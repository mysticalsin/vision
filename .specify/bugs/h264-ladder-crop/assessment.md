# Bug Assessment: ladder stores an H.264 crop

- **Slug**: h264-ladder-crop
- **Created**: 2026-11-19
- **Source**: pasted text (PR #13, https://github.com/mysticalsin/vision/pull/13). Host `github.com`, trust policy `allowlisted`. The page was not re-fetched for this assessment; the report below is the symptom already confirmed against commit `6dec8c98`.
- **Verdict**: valid
- **Severity**: high

## Report (verbatim or summarized)

On main, `services/media/vision_media/transcode.py` encodes each ladder step with `scale=-2:{height}` and no pad. A side that is not a multiple of 16 is stored by libx264 as the next multiple plus a crop. PR #13 reports that gst-libav 1.24 then aborts in `gst_ffmpegviddec_video_frame` when a seek reports the coded size and the caps still have the cropped one. A 16:9 source at 480p is 854 wide. 1080 and 360 are short of the grid on the height as well.

## Symptom

An upload transcoded by this ladder stores `frame_cropping_flag` 1 whenever the even picture is not on a 16-pixel grid. The expected behavior is a sequence header with no crop: the picture stays the even size `scale=-2` already chose, and the coded frame is that picture padded out to a multiple of 16 with a 1:1 sample aspect.

## Reproduction

1. At commit `65ef84a` (parent `6dec8c98`, main's `scale=-2:{height}` filter, plus `test_upload_ladder_stores_no_h264_crop`), from `services/media` run `.venv/bin/python -m pytest tests/test_transcode.py::test_upload_ladder_stores_no_h264_crop -q --tb=short`.
2. The test builds a synthetic 1920x1080 clip and a synthetic 640x360 clip tagged with a 90 degree display rotation, then transcodes each with `transcode_hls`.
3. Observed: `AssertionError: ('1080p', 1920, 1080)` and `frame_cropping_flag` 1. The run exited 1 in 2.0s.

The gst-libav seek abort named in the report was not re-executed in this environment. The stored crop is the condition that report describes, and it reproduces.

## Suspected Code Paths

- `services/media/vision_media/transcode.py` `_encode_rendition` — on `6dec8c98` the video filter is `scale=-2:{height}` and nothing pads to a multiple of 16.
- `services/media/vision_media/probe.py` `probe` — swaps width and height when display rotation is 90 or 270, so a 640x360 clip tagged 90 degrees is a 360x640 picture before the ladder runs.
- `packages/cf/scripts/generate-media-fixture.py` — on main the source cards are 864x480, and `main` copies the job output onto the committed fixture with no crop check. The comment says the committed segments were re-encoded offline and did not come from this ladder.

## Root Cause Hypothesis

libx264's coded size is a multiple of 16. `scale=-2:{height}` only forces an even picture, so 1080, 854, 360, and 270 are stored as the next multiple of 16 with `frame_cropping_flag` 1. Confidence: high. The failing assertion is the flag on the first 1080p segment of a synthetic upload.

## Proposed Remediation

**Preferred**: Keep the even picture. Pad it, centered, onto the next multiple of 16 and set the sample aspect to 1:1. Do not scale the picture onto the grid. Do not rewrite a file outside the output directory this call is given. The fixture generator re-encodes each segment to 864x480 with a 1:1 sample aspect, copied audio, and the original timestamps, and it exits before replacing the committed fixture if the crop flag is still set.

**Alternatives**:

- Round the picture to the nearest multiple of 16. That stretches 854 to 848. Rejected: the picture should not change by more than the even-pixel rounding the ladder already had.

**Files likely to change**:

- `services/media/vision_media/transcode.py`
- `services/media/tests/test_transcode.py`
- `packages/cf/scripts/generate-media-fixture.py`
- `services/media/tests/test_fixture_generator.py`
- `CHANGELOG.md`

**Tests to add or update**:

- `test_upload_ladder_stores_no_h264_crop` fails while the filter is `scale=-2:{height}` and passes after the pad.
- Coded-size expectations move with the pad: 1080p is 1920x1088, 16:9 480p is 864x480, a 360p source is 640x368, a rotated 480p is 272x480.
- A sibling file outside the output directory stays byte-identical.
- The generator publishes a segment with crop flag 0, width 864, sample aspect 1:1, and unchanged start times, and a re-encode that leaves the crop does not replace the destination.

## Risks & Considerations

- No migration and no rewrite of objects already stored. The function still receives one source file and one output directory.
- The master playlist `RESOLUTION` becomes the coded size. Players that trust that field see the padded frame, not a stretched picture.
- The committed fixture bytes are not regenerated. The generator's 864x480 step matches the offline re-encode already described on main. It is not the general ladder.

## Open Questions

- None for the crop flag. The gst-libav abort itself remains an impact statement from the report, not a result from this machine.
