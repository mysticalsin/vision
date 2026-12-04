import re
import shutil
import subprocess
from pathlib import Path

import pytest
from PIL import Image

from helpers import ffmpeg, ffprobe_json, make_clip
from vision_media.probe import probe
from vision_media.transcode import (
    AUDIO_CHUNK_SECONDS,
    coded_size,
    extract_audio_chunks,
    extract_poster,
    picture_size,
    plan_ladder,
    transcode_hls,
)

# ---- ladder planning (pure) ------------------------------------------------------------

@pytest.mark.parametrize(
    ("source_height", "expected"),
    [
        (2160, [(1080, 5_000_000), (480, 1_200_000)]),
        (1080, [(1080, 5_000_000), (480, 1_200_000)]),
        (1000, [(720, 2_800_000), (480, 1_200_000)]),
        (720, [(720, 2_800_000), (480, 1_200_000)]),
        (600, [(480, 1_200_000)]),
        (480, [(480, 1_200_000)]),
    ],
)
def test_ladder_never_upscales(source_height: int, expected: list[tuple[int, int]]):
    assert plan_ladder(source_height) == expected


def test_ladder_below_480_is_a_single_rendition_at_source_height():
    assert [h for h, _ in plan_ladder(360)] == [360]
    assert [h for h, _ in plan_ladder(240)] == [240]
    # libx264 + yuv420p need even dimensions
    assert [h for h, _ in plan_ladder(361)] == [360]
    assert plan_ladder(360)[0][1] < 1_200_000


# ---- fixture: remux fast path + 2-rung single-decode transcode fallback ---------------

@pytest.fixture(scope="module")
def fixture_remux_hls(sample_video: Path, tmp_path_factory: pytest.TempPathFactory):
    out = tmp_path_factory.mktemp("hls_remux")
    info = probe(sample_video)
    renditions = transcode_hls(sample_video, info, out / "hls")
    return info, renditions, out / "hls"


@pytest.fixture(scope="module")
def fixture_hls(sample_video: Path, tmp_path_factory: pytest.TempPathFactory):
    out = tmp_path_factory.mktemp("hls_fixture")
    info = probe(sample_video)
    renditions = transcode_hls(sample_video, info, out / "hls", allow_remux=False)
    return info, renditions, out / "hls"


def test_standard_h264_mp4_uses_zero_reencode_remux_fast_path(fixture_remux_hls):
    _, renditions, hls = fixture_remux_hls
    assert [r.name for r in renditions] == ["1080p"]
    assert (renditions[0].width, renditions[0].height) == (1920, 1080)
    playlist = (hls / "1080p" / "index.m3u8").read_text()
    assert "#EXT-X-PLAYLIST-TYPE:VOD" in playlist
    assert "#EXT-X-ENDLIST" in playlist
    assert (hls / "1080p" / "seg_00000.ts").exists()
    master = (hls / "master.m3u8").read_text()
    assert 'RESOLUTION=1920x1080' in master
    assert re.search(r'CODECS="avc1\.6400[0-9A-F]{2},mp4a\.40\.2"', master)


def test_fixture_yields_two_renditions_and_master_when_transcoding(fixture_hls):
    _, renditions, hls = fixture_hls
    assert [r.name for r in renditions] == ["1080p", "480p"]
    # The picture is the even ladder size. The coded frame is that picture padded to a multiple of 16.
    assert [(r.width, r.height) for r in renditions] == [(1920, 1088), (864, 480)]
    for r in renditions:
        playlist = (hls / r.name / "index.m3u8").read_text()
        assert "#EXT-X-PLAYLIST-TYPE:VOD" in playlist
        assert "#EXT-X-ENDLIST" in playlist
        assert (hls / r.name / "seg_00000.ts").exists()
        assert "seg_00000.ts" in playlist

    master = (hls / "master.m3u8").read_text()
    assert master.startswith("#EXTM3U")
    lines = [ln for ln in master.splitlines() if ln.startswith("#EXT-X-STREAM-INF")]
    assert len(lines) == 2
    for line, r in zip(lines, renditions, strict=True):
        assert f"BANDWIDTH={r.bandwidth}" in line
        assert f"AVERAGE-BANDWIDTH={r.average_bandwidth}" in line
        assert f"RESOLUTION={r.width}x{r.height}" in line
        assert re.search(r'CODECS="avc1\.6400[0-9A-F]{2},mp4a\.40\.2"', line)
        assert r.bandwidth >= r.average_bandwidth > 0
    for r in renditions:
        assert f"\n{r.name}/index.m3u8" in master


@pytest.mark.skipif(
    shutil.which("ffmpeg") is None or shutil.which("ffprobe") is None,
    reason="ffmpeg/ffprobe not on PATH",
)
def test_live_ladder_encode_is_h264_high(tmp_path: Path):
    """Profile comes from a segment this ladder just encoded. A committed file is not read.
    Skipped only when ffmpeg or ffprobe is missing from PATH.
    """
    clip = make_clip(tmp_path / "src.mp4", width=320, height=240, seconds=2, audio=None)
    renditions = transcode_hls(clip, probe(clip), tmp_path / "hls", allow_remux=False)
    segment = tmp_path / "hls" / renditions[0].name / "seg_00000.ts"
    video = next(s for s in ffprobe_json(segment)["streams"] if s["codec_type"] == "video")
    assert video["codec_name"] == "h264"
    assert video["profile"] == "High"


def test_fixture_renditions_are_h264_high_aac_with_aligned_6s_segments(fixture_hls):
    _, renditions, hls = fixture_hls
    for r in renditions:
        meta = ffprobe_json(hls / r.name / "seg_00000.ts")
        video = next(s for s in meta["streams"] if s["codec_type"] == "video")
        audio = next(s for s in meta["streams"] if s["codec_type"] == "audio")
        assert (video["codec_name"], video["profile"], video["pix_fmt"]) == ("h264", "High", "yuv420p")
        assert video["height"] == r.height
        assert (audio["codec_name"], int(audio["sample_rate"])) == ("aac", 48000)
        assert audio["channels"] == 1  # the fixture narration is mono
        durations = [float(d) for d in re.findall(r"#EXTINF:([\d.]+),", (hls / r.name / "index.m3u8").read_text())]
        assert len(durations) == 7  # 40 s / 6 s
        assert all(d == pytest.approx(6.0, abs=0.15) for d in durations[:-1])
        assert sum(durations) == pytest.approx(40.0, abs=0.5)


# ---- no-upscale + no-audio on generated inputs -------------------------------------

def test_720p_source_has_no_1080p_rendition(clip_720p: Path, tmp_path: Path):
    renditions = transcode_hls(clip_720p, probe(clip_720p), tmp_path / "hls", allow_remux=False)
    assert [r.name for r in renditions] == ["720p", "480p"]
    master = (tmp_path / "hls" / "master.m3u8").read_text()
    assert "1920x1080" not in master
    assert not (tmp_path / "hls" / "1080p").exists()
    for r in renditions:
        meta = ffprobe_json(tmp_path / "hls" / r.name / "seg_00000.ts")
        assert any(s["codec_type"] == "audio" and s["channels"] == 2 for s in meta["streams"])


def test_sub_480_source_gets_one_rendition_named_by_height_and_no_audio(
    clip_360p_silent: Path, tmp_path: Path
):
    info = probe(clip_360p_silent)
    renditions = transcode_hls(clip_360p_silent, info, tmp_path / "hls")
    assert [(r.name, r.width, r.height) for r in renditions] == [("360p", 640, 368)]
    master = (tmp_path / "hls" / "master.m3u8").read_text()
    assert 'CODECS="avc1.' in master and "mp4a" not in master
    meta = ffprobe_json(tmp_path / "hls" / "360p" / "seg_00000.ts")
    assert [s["codec_type"] for s in meta["streams"]] == ["video"]


def _cropping_flag(segment: Path) -> int:
    """The SPS frame_cropping_flag. 1 means the coded picture is larger than the display size."""
    proc = subprocess.run(
        [
            "ffmpeg", "-hide_banner", "-i", str(segment), "-c", "copy",
            "-bsf:v", "trace_headers", "-frames:v", "1", "-f", "null", "-",
        ],
        check=False, capture_output=True, text=True,
    )
    for line in proc.stderr.splitlines():
        if "frame_cropping_flag" in line:
            return int(line.rsplit("=", 1)[-1].strip())
    raise AssertionError(proc.stderr[-400:])


def test_pad_keeps_the_picture_and_bounds_the_frame_aspect():
    """854 pads to 864 and 270 pads to 272. Neither picture is shrunk onto the grid.
    The coded frame grows by less than 16px, so its aspect stays within 6% of the picture
    down to a 270px side. The picture itself is only the even-pixel rounding, at most 1px.
    """
    assert picture_size(1920, 1080, 480) == (854, 480)
    assert coded_size(854, 480) == (864, 480)
    assert picture_size(360, 640, 480) == (270, 480)
    assert coded_size(270, 480) == (272, 480)
    assert coded_size(*picture_size(1920, 1080, 1080)) == (1920, 1088)
    for picture_w, picture_h in ((854, 480), (270, 480), (1920, 1080), (640, 360)):
        coded_w, coded_h = coded_size(picture_w, picture_h)
        assert 0 <= coded_w - picture_w < 16
        assert 0 <= coded_h - picture_h < 16
        picture_aspect = picture_w / picture_h
        coded_aspect = coded_w / coded_h
        assert abs(coded_aspect - picture_aspect) / picture_aspect < 0.06


def test_upload_ladder_stores_no_h264_crop(tmp_path: Path):
    """Every transcoded rung (odd dimensions, rotated portrait, and multi-rung fallback) pads
    onto the macroblock grid with frame_cropping_flag 0 so gst-libav never aborts on seek.
    """
    odd = make_clip(tmp_path / "odd.mp4", width=854, height=480, seconds=2, audio=None)
    odd_hls = tmp_path / "odd"
    for rendition in transcode_hls(odd, probe(odd), odd_hls):
        segment = odd_hls / rendition.name / "seg_00000.ts"
        assert _cropping_flag(segment) == 0, (rendition.name, rendition.width, rendition.height)
        video = next(s for s in ffprobe_json(segment)["streams"] if s["codec_type"] == "video")
        assert video["sample_aspect_ratio"] == "1:1"
        assert (rendition.width, rendition.height) == (864, 480)

    wide = make_clip(tmp_path / "wide.mp4", width=1920, height=1080, seconds=2, audio=None)
    wide_hls = tmp_path / "wide"
    for rendition in transcode_hls(wide, probe(wide), wide_hls, allow_remux=False):
        segment = wide_hls / rendition.name / "seg_00000.ts"
        assert _cropping_flag(segment) == 0, (rendition.name, rendition.width, rendition.height)
        video = next(s for s in ffprobe_json(segment)["streams"] if s["codec_type"] == "video")
        assert video["sample_aspect_ratio"] == "1:1"
        assert (rendition.width, rendition.height) == coded_size(*picture_size(1920, 1080, int(rendition.name[:-1])))

    landscape = make_clip(tmp_path / "land.mp4", width=640, height=360, seconds=2, audio=None)
    portrait = tmp_path / "portrait.mp4"
    ffmpeg("-display_rotation", "90", "-i", str(landscape), "-c", "copy", str(portrait))
    port_hls = tmp_path / "port"
    for rendition in transcode_hls(portrait, probe(portrait), port_hls):
        segment = port_hls / rendition.name / "seg_00000.ts"
        assert _cropping_flag(segment) == 0, (rendition.name, rendition.width, rendition.height)
        video = next(s for s in ffprobe_json(segment)["streams"] if s["codec_type"] == "video")
        assert video["sample_aspect_ratio"] == "1:1"
        # Displayed upright the source is 360x640, so the 480p picture is 270 wide and pads to 272.
        assert (rendition.width, rendition.height) == coded_size(*picture_size(360, 640, int(rendition.name[:-1])))


def test_transcode_does_not_rewrite_an_existing_file(tmp_path: Path):
    """Already-transcoded bytes live outside the directory this call is given, and stay byte for byte."""
    kept = tmp_path / "already-transcoded.ts"
    kept.write_bytes(b"do-not-rewrite")
    clip = make_clip(tmp_path / "clip.mp4", width=1280, height=720, seconds=2, audio=None)
    transcode_hls(clip, probe(clip), tmp_path / "fresh")
    assert kept.read_bytes() == b"do-not-rewrite"
    assert not (tmp_path / "fresh").joinpath("already-transcoded.ts").exists()


def test_rotated_source_is_encoded_upright(tmp_path: Path):
    landscape = make_clip(tmp_path / "landscape.mp4", width=640, height=360, seconds=3, audio=None)
    portrait = tmp_path / "portrait.mp4"
    ffmpeg("-display_rotation", "90", "-i", str(landscape), "-c", "copy", str(portrait))
    renditions = transcode_hls(portrait, probe(portrait), tmp_path / "hls")
    assert [(r.name, r.width, r.height) for r in renditions] == [("480p", 272, 480)]


# ---- poster -------------------------------------------------------------------------

def test_poster_is_1280_wide_jpeg_at_ten_percent(sample_video: Path, tmp_path: Path):
    dest = tmp_path / "poster.jpg"
    extract_poster(sample_video, probe(sample_video), dest)
    with Image.open(dest) as img:
        assert img.format == "JPEG"
        assert img.size == (1280, 720)


def test_poster_is_not_upscaled(clip_360p_silent: Path, tmp_path: Path):
    dest = tmp_path / "poster.jpg"
    extract_poster(clip_360p_silent, probe(clip_360p_silent), dest)
    with Image.open(dest) as img:
        assert img.size == (640, 360)


# ---- audio chunks -------------------------------------------------------------------

def test_audio_chunks_are_16k_mono_mp3_with_contiguous_ranges(clip_720p: Path, tmp_path: Path):
    info = probe(clip_720p)  # 6 s of audio
    chunks = extract_audio_chunks(clip_720p, info, tmp_path, chunk_seconds=2)
    assert [c.index for c in chunks] == [0, 1, 2]
    assert [(c.start_ms, c.end_ms) for c in chunks] == [(0, 2000), (2000, 4000), (4000, info.audio_duration_ms)]
    for c in chunks:
        assert c.path == tmp_path / f"{c.index}.mp3"
        stream = ffprobe_json(c.path)["streams"][0]
        assert (stream["codec_name"], int(stream["sample_rate"]), stream["channels"]) == ("mp3", 16000, 1)
        assert int(stream["bit_rate"]) == pytest.approx(48_000, rel=0.05)


def test_default_chunk_length_is_three_minutes(clip_720p: Path, tmp_path: Path):
    assert AUDIO_CHUNK_SECONDS == 180
    chunks = extract_audio_chunks(clip_720p, probe(clip_720p), tmp_path)
    assert len(chunks) == 1 and chunks[0].start_ms == 0


def test_no_audio_means_no_chunks(clip_360p_silent: Path, tmp_path: Path):
    assert extract_audio_chunks(clip_360p_silent, probe(clip_360p_silent), tmp_path) == []
