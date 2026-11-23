# Implementation Plan: Even rendition dimensions

**Branch**: `cursor/vision-media-even-dims-2c2c` | **Date**: 2026-11-17 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/002-even-rendition-dimensions/spec.md`

**Note**: Git branch `cursor/vision-media-even-dims-2c2c` is cut from `df6f62c4d2f4022021466712bd62c6822b45ab43`. Spec Kit feature directory is `specs/002-even-rendition-dimensions`.

## Summary

`_encode_rendition` scales with `scale=-2:{height}`. For a 16:9 source that width is 854 at 480p, and for a 640x360 source displayed upright it is 270. Neither is a multiple of 16, so libx264 stores the next multiple and a crop. A 1080-tall frame is not a multiple of 16 either, so 1080p carries a crop on the height. gst-libav 1.24 compares the sequence-header width with the frame caps on a seek and aborts when they differ.

The encode keeps the even picture `scale=-2` already chose, then pads that picture onto the 16-pixel grid and sets the sample aspect to 1:1. The picture is not scaled to the grid. `transcode_hls` still writes only the directory it is given, so an already-transcoded object is never opened.

## Technical Context

**Language/Version**: Python 3.12 (`services/media`, uv)

**Primary Dependencies**: ffmpeg and ffprobe, already required by the media service. libx264 via ffmpeg. No new package.

**Storage**: N/A. The function writes a local output directory. It does not talk to R2 or any stored object.

**Testing**: pytest in `services/media`. The failing check is committed before the filter change. Synthetic lavfi clips only.

**Target Platform**: The media service that runs on a new upload. No production deploy, no migration, no workflow edit.

**Project Type**: The existing `vision_media.transcode` module.

**Performance Goals**: One extra pad filter on a transcode that already scales and encodes. No extra pass over the source.

**Constraints**: Do not stretch the picture to a multiple of 16. Do not rewrite stored renditions. Do not regenerate the browser fixture. Do not force-push. If the clean fix needed a pipeline migration or a second encode pass, stop.

**Scale/Scope**: Two pure helpers and the video filter string in `_encode_rendition`. Tests in `services/media/tests/test_transcode.py`. No web, API, or fixture change.

## Constitution Check

_GATE: Must pass before Phase 0 research. Re-check after Phase 1 design._

This branch is cut from main, which has no `.specify/memory/constitution.md`. The constitution used for Spec Kit 1.4.0 on the earlier feature was the unfilled `specify init` template. The constitution command was not run. There are no ratified principles and no MUST or SHOULD gates. Nothing in this plan conflicts with a ratified constitution.

## Project Structure

### Documentation (this feature)

```text
specs/002-even-rendition-dimensions/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── tasks.md
└── quickstart.md
```

### Source Code

```text
services/media/vision_media/transcode.py
services/media/tests/test_transcode.py
```

**Structure Decision**: The change stays inside the existing transcode module. No new service, no new package, no change to the job runner. The job already calls `transcode_hls` and stores whatever width and height that function reports back from ffprobe, so the padded size flows through without a new field.

## Design

`picture_size(source_width, source_height, height)` returns the even picture. The width is `max(2, round(source_width * height / source_height / 2) * 2)`, which is the rounding `scale=-2` uses. `coded_size` rounds each side up to a multiple of 16 and never down.

The filter is `scale={picture_w}:{picture_h},pad={coded_w}:{coded_h}:(ow-iw)/2:(oh-ih)/2,setsar=1`.

Aspect bound. The picture differs from the source by at most one pixel of even rounding. The coded frame adds at most 15 pixels per side. For a shorter side of at least 270 pixels that is under 6 percent (`15 / 270`). The ladder sizes in the suite are tighter: 10/854 on the 480p width, 2/270 on the rotated width, 8/1080 on 1080p, 8/360 on a 360p source. 720 is already a multiple of 16, so that step is unchanged.

Rotated input. `probe` applies the display rotation before the ladder runs, so a 640x360 clip tagged 90 degrees is a 360x640 picture. The 480p step is then 270 wide and pads to 272. The existing upright check stays, with the coded width updated from 270 to 272.

Already transcoded. `transcode_hls(src, info, hls_dir)` creates `hls_dir/{height}p` and writes the master playlist there. It does not take a store, a prefix, or a list of old keys. A sibling file is asserted byte-identical after a run.

Fixture generator. `packages/cf/scripts/generate-media-fixture.py` used to copy the job output onto `packages/cf/fixtures/media`, and an 854-wide segment still carries a crop. After the job, `reencode_segment` runs the same ffmpeg step as the offline fixture: `scale=864:480:flags=neighbor,setsar=1`, audio copy, `-copyts`. `publish` checks `frame_cropping_flag` and exits before deleting the existing fixture when the flag is still set. This change does not run the generator against the committed files.

## Post-design constitution check

No new principle is implied. The scope stayed inside one function and its tests. No migration was required, so the stop condition in the request does not apply.
