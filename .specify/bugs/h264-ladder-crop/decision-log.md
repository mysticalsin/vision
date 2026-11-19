# Untangle decision log: h264-ladder-crop

Scope is the code this repair touches. The two optional untangle additions were not taken: comments that restate the code stay, and no test was removed. A passing test that only repeats the filter string would not be a reason to keep it; these tests read the sequence header.

- Keep `picture_size` and `coded_size` as the one rule for the even picture and the padded frame, and keep the playlist test's literal sizes.
  - `test_fixture_yields_three_renditions_and_master` asserts 1920x1088, 1280x720, and 864x480 as numbers. Those numbers are the published master playlist. They must fail if `coded_size` and the encoder drift apart, so they are not a second copy of the helper to be deleted.
  - `test_upload_ladder_stores_no_h264_crop` calls the helpers. It locks the crop flag and the sample aspect, which the literals do not.
- Keep the fixture generator on a fixed 864x480 re-encode. Do not route it through the ladder.
  - Main already records that the committed segments were made offline and did not come from `transcode.py`. Replacing them would change committed bytes this repair does not own.
  - The generator and the ladder both refuse a crop, for different outputs. The generator checks the flag and leaves the destination in place. The ladder pads. One shared helper would tie the committed fixture to every future ladder change.
- Keep the non-positive-source branch in `picture_size` (`return 16, _macroblock(height)`).
  - `probe` already rejects a stream with no width or height. The branch is the guard for a caller that does not go through `probe`, so a zero size cannot divide. It is one situation, and removing it is not part of the crop repair.
- No screen is in this diff. Unslop was read and not applied. Refine's checklist (tests, docs, conventional commits) is already how this repo records a repair. This tree is not a Refine app: no resource, data provider, or changeset belongs in the change.
