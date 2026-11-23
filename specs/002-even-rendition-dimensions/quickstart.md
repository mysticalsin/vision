# Quickstart: Even rendition dimensions

From `services/media`, with ffmpeg and ffprobe on `PATH`:

```bash
uv run pytest -q tests/test_transcode.py::test_upload_ladder_stores_no_h264_crop
uv run pytest -q
```

The first check transcodes two synthetic clips and reads the H.264 crop flag. It fails on `scale=-2:{height}` and passes once the filter pads. The suite covers the rotated 270-wide picture, the 6 percent aspect bound, and a file outside the output directory that must stay byte for byte.

Nothing in this feature reads or writes an object that was transcoded earlier. There is no migration to run.
