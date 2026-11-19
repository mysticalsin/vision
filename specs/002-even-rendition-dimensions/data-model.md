# Data Model: Even rendition dimensions

No stored schema changes. The rendition object already has `width` and `height`. Those fields are the coded frame read back from the first segment, not a new column.

## Picture size

Computed, not stored.

- Inputs: source display width, source display height, ladder height.
- Width: nearest even value of `source_width * height / source_height`, and at least 2.
- Height: the ladder height, made even. The planner already does that.
- A non-positive source size yields a 16-wide picture so the filter string stays valid.

## Coded size

Computed, not stored.

- Each side of the picture, rounded up to a multiple of 16.
- A side that is already a multiple of 16 is unchanged. 720 and 480 and 1920 and 1280 and 640 are. 1080, 360, 854 and 270 are not.

## Rendition

Unchanged fields: `name`, `width`, `height`, `bandwidth`, `average_bandwidth`, `codecs`.

- `name` stays the ladder step (`1080p`, `720p`, `480p`, or the even source height below 480).
- `width` and `height` become the coded size. Examples from a 1920x1080 source: 1920x1088, 1280x720, 864x480. A rotated 640x360 source at 480p: 272x480. A 640x360 source with no rotation: 640x368.

## What is not a model change

- The source `width` and `height` on `media.json` stay the probed display size.
- Already-transcoded segments are not a row this feature updates.
