# Research: Even rendition dimensions

## Decision: pad the even picture onto the macroblock grid

**Rationale**: H.264 codes in 16x16 macroblocks. libx264, given a size that is only even, stores the next multiple of 16 in the sequence header and sets a crop so the display size is the original. gst-libav 1.24 then aborts in `gst_ffmpegviddec_video_frame` when a seek makes the coded width and the caps width disagree (`(gint) vmeta->width == GST_VIDEO_INFO_WIDTH (info)`). The abort was seen on a seek to 2 seconds in the browser fixture, which had been encoded at 854x480 and stored as 864 with a 10 pixel right crop. A real upload runs the same `scale=-2:{height}` filter, so a 1920x1080 upload produces that 854 width at 480p, and a 640x360 upload displayed upright produces 270.

**Alternatives considered**:

- Truncate to a multiple of 16 (`raw // 16 * 16`). On the rotated frame the picture is 270 wide and the truncation is 256. `test_rotated_source_is_encoded_upright` failed: it expected `('480p', 270, 480)` and got `('480p', 256, 480)`. The picture was also squeezed.
- Round to the nearest multiple of 16. 853.3 becomes 848 and 270 becomes 272. The rotated test passed after its expected width was changed to 272, and the 480p test passed after 854 was changed to 848. That still scales the picture. 854 to 848 is about 0.7 percent of stretch, and it is the change that was taken back off the other branch so this one could choose pad instead.
- `scale=-2:480:force_divisible_by=16` on ffmpeg 6.1.1. A 1920x1080 source still came out 854x480. The flag does not change this build's `-2` rounding.
- Leave the crop and demote `avdec_h264`. That hides the abort by selecting a different decoder. The next decoder in rank is not a fix for the bitstream, and a seek can still hit libav.

## Decision: the coded frame may be up to 15 pixels larger, and the picture is not stretched further

**Rationale**: Padding keeps every source pixel's aspect. The frame aspect changes by the bars only. The bound checked in pytest is 6 percent, which is `15 / 270`. Measured pads on the ladder are smaller: 864−854, 272−270, 1088−1080, 368−360. `setsar=1` makes the display size equal the coded size, so a player does not apply a second ratio that would disagree with the sequence header again.

## Decision: do not re-encode anything already written

**Rationale**: The crop is produced at encode time. Objects already in storage were encoded by the old ladder and are not inputs to this function. `transcode_hls` has no store handle. Rewriting them would be a migration, which this change does not need. The browser fixture on the other branch was re-encoded offline and is not part of this branch.

## gst-libav version

The browser that aborted was Playwright WebKit 2370 on GStreamer 1.24.2 with gst-libav 1.24.1. The pytest proof is the sequence-header crop, which is deterministic. The process abort is intermittent (about one seek in ten) inside a GStreamer multiqueue thread, so it is not the regression check.
