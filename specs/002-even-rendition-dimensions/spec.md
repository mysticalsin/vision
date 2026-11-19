# Feature Specification: Even rendition dimensions

**Feature Branch**: `cursor/vision-media-even-dims-2c2c`

**Created**: 2026-11-17

**Status**: Draft

**Input**: User description: "A new branch off main. Show a real-upload crop mismatch from the ladder, for example an 854 or 270 width, that gst-libav chokes on, using synthetic media only. Then pad rather than scale, so the display aspect stays exact. Bound the aspect-ratio error. Cover rotated inputs. Prove already-transcoded assets are not touched or re-encoded. Record the pytest history: truncation to 256, then nearest-16."

## User Scenarios & Testing _(mandatory)_

### User Story 1 - An upload plays through a seek on gst-libav (Priority: P1)

A reviewer uploads a normal 16:9 video, or a phone video stored sideways. The media service builds the HLS ladder. Every rendition's H.264 sequence header has no frame crop. Seeking inside a segment does not trip the gst-libav width check that aborts the browser process.

**Why this priority**: The abort kills the page during an ordinary seek. The ladder is what a real upload runs.

**Independent Test**: Transcode two synthetic clips, a 1920x1080 clip and a 640x360 clip tagged as rotated 90 degrees. Read `frame_cropping_flag` from the first segment of each rendition. It is 0, the sample aspect is 1:1, and the coded size is the even picture padded up to a multiple of 16.

**Acceptance Scenarios**:

1. **Given** a synthetic 1920x1080 upload, **When** the ladder encodes 1080p, 720p and 480p, **Then** each segment has `frame_cropping_flag` 0. The 480p picture is 854x480 and the coded frame is 864x480.
2. **Given** a synthetic 640x360 clip with a 90 degree display rotation, **When** the ladder encodes it upright at 480p, **Then** the picture is 270x480, the coded frame is 272x480, and the crop flag is 0.
3. **Given** a coded frame, **When** its size is compared with the picture, **Then** each side has grown by less than 16 pixels and the frame aspect is within 6 percent of the picture aspect.

### User Story 2 - A video that was already transcoded stays as it is (Priority: P2)

An operator runs the new ladder against a new upload. Files that were written by an earlier transcode, including any object that is not in the output directory of this call, are not opened and not rewritten.

**Why this priority**: Re-encoding the library would change bytes that viewers already have and is out of scope for this fix.

**Independent Test**: Place a byte string beside the output directory, transcode a synthetic clip into a fresh directory, and read the byte string back unchanged.

**Acceptance Scenarios**:

1. **Given** a file that is not inside the output directory, **When** `transcode_hls` runs, **Then** that file's bytes are unchanged and it is not copied into the output directory.
2. **Given** the function's inputs, **When** the call finishes, **Then** the only directory it wrote is the one it was given. It has no store client and no path that lists older renditions.

## Edge Cases

- A source smaller than 480p is still one rendition, named by its even height, with that frame padded up to a multiple of 16. A 640x360 source becomes a 640x368 coded frame. The picture is not scaled up.
- A ladder height that is already a multiple of 16, such as 720, is not padded.
- A zero or negative source size falls back to a 16-pixel picture rather than dividing by zero.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: The ladder MUST encode each rendition so the H.264 sequence header has `frame_cropping_flag` 0.
- **FR-002**: The picture MUST be the even size the previous `scale=-2:{height}` filter produced. The coded frame MUST be that picture padded up to a multiple of 16 on each side. The picture MUST NOT be scaled to the grid.
- **FR-003**: The sample aspect ratio MUST be 1:1, so the display size and the coded size are the same number. A non-1:1 sample aspect would hand gst-libav two different widths again.
- **FR-004**: The coded frame's aspect MUST stay within 6 percent of the picture's aspect for every picture whose shorter side is at least 270 pixels. The picture's own aspect error versus the source MUST stay the existing even-pixel rounding, at most one pixel.
- **FR-005**: A rotated source MUST be encoded upright, using the displayed width and height, and MUST meet FR-001 through FR-004.
- **FR-006**: `transcode_hls` MUST write only the output directory it is given. It MUST NOT read, rewrite, or re-encode an already-transcoded asset.
- **FR-007**: The fixture generator MUST re-encode each HLS segment to 864x480 with a 1:1 sample aspect, copied audio, and the original timestamps. If the sequence header still has a frame crop, it MUST exit before replacing the existing fixture. Running it for this change MUST NOT rewrite the committed fixture bytes.

### Key Entities

- **Picture size**: The even width and height the ladder step would have produced with `scale=-2`. This is the image the viewer sees inside the bars.
- **Coded size**: The picture padded so both sides are multiples of 16. This is the size stored in the segment and reported on the rendition.
- **Rendition**: One ladder step. Its name stays the ladder height (`1080p`, `720p`, `480p`). Its stored width and height are the coded size.

## Success Criteria _(mandatory)_

- **SC-001**: The synthetic 1080p upload and the synthetic rotated upload both encode with crop flag 0 on every rendition.
- **SC-002**: 480p of a 16:9 source is 864x480 coded, from an 854x480 picture. 480p of the rotated source is 272x480 coded, from a 270x480 picture.
- **SC-003**: A file outside the output directory is byte-identical after the transcode.
- **SC-004**: The media pytest suite passes, including the rotated-source check and the existing ladder checks with the new coded sizes.

## Assumptions

- Synthetic lavfi clips are enough to show the crop. The committed browser fixture is not an upload and is not regenerated.
- Padding is preferred to scaling because it keeps the picture's aspect. The bars are the cost of a crop-free frame.
- gst-libav 1.24 aborts when the sequence-header coded width and the frame caps width disagree. Removing the crop removes that disagreement. The test asserts the crop is gone, which is the condition the abort depends on. The abort itself is intermittent inside a browser and is not a stable pytest signal.
