"""HLS transcoding (zero-reencode H.264 remux fast path + single-decode 2-rung fallback), poster and audio chunks."""

from __future__ import annotations

import json
import math
import re
import shutil
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

from .probe import ProbeResult
from .tools import SafeError, ffmpeg_cmd, ffprobe_cmd, grab_frame, run_tool, save_jpeg

# Fallback transcode rungs (never more than 2 rungs):
# >= 1080p -> (1080p, 480p); 720p..1079p -> (720p, 480p); 480p..719p -> (480p); < 480p -> source height.
LADDER: tuple[tuple[int, int], ...] = ((1080, 5_000_000), (720, 2_800_000), (480, 1_200_000))
SEGMENT_SECONDS = 6
MAX_REMUX_SEGMENT_SECONDS = 15.0
MAX_REMUX_BITRATE = 10_000_000
AUDIO_BITRATE = "128k"
AUDIO_RATE = 48_000
POSTER_POSITION = 0.10
# 3-minute chunks enable parallel Workers AI Whisper transcription on multi-minute videos.
AUDIO_CHUNK_SECONDS = 180
AUDIO_CHUNK_BITRATE = "48k"
AUDIO_CHUNK_RATE = 16_000
_MIN_BITRATE = 150_000

_H264_PROFILES: dict[str, str] = {
    "high": "6400",
    "main": "4D40",
    "constrained baseline": "42E0",
    "baseline": "4200",
}


@dataclass(frozen=True)
class Rendition:
    name: str
    width: int
    height: int
    bandwidth: int  # peak segment bit/s (audio included), per the HLS spec
    average_bandwidth: int
    codecs: str


@dataclass(frozen=True)
class AudioChunk:
    index: int
    start_ms: int
    end_ms: int
    path: Path


def plan_ladder(source_height: int) -> list[tuple[int, int]]:
    """At most two ladder rungs, never above source height.

    >= 1080p -> 1080p + 480p (skips redundant 720p middle rung).
    720p..1079p -> 720p + 480p.
    480p..719p -> 480p.
    < 480p -> single even step at source height.
    """
    if source_height >= 1080:
        return [LADDER[0], LADDER[2]]
    if source_height >= 720:
        return [LADDER[1], LADDER[2]]
    if source_height >= 480:
        return [LADDER[2]]
    height = source_height - source_height % 2  # libx264 + yuv420p need even dimensions
    lowest_height, lowest_bitrate = LADDER[-1]
    bitrate = round(lowest_bitrate * (height / lowest_height) ** 2, -3)
    return [(height, int(max(bitrate, _MIN_BITRATE)))]


def _even(raw: float) -> int:
    """Nearest even number, the same rounding `scale=-2` uses, and never below 2."""
    return max(2, int(round(raw / 2.0)) * 2)


def _macroblock(n: int) -> int:
    """Next multiple of 16. Padding up keeps the picture; shrinking it would stretch it."""
    return n if n % 16 == 0 else n + (16 - n % 16)


def picture_size(source_width: int, source_height: int, height: int) -> tuple[int, int]:
    """Even picture size for a ladder step. Same aspect the old `scale=-2:{height}` kept."""
    if source_width <= 0 or source_height <= 0:
        return 16, _macroblock(height)
    return _even(source_width * height / source_height), _even(height)


def coded_size(picture_width: int, picture_height: int) -> tuple[int, int]:
    """H.264 coded size. The picture is padded out to the macroblock grid, never scaled to it."""
    return _macroblock(picture_width), _macroblock(picture_height)


def can_remux_h264(info: ProbeResult) -> bool:
    """True when the source is already web-ready H.264 yuv420p at a standard <=1080p resolution.

    Odd dimensions (e.g. 854x480), rotated videos, HEVC/WebM/ProRes, 4K, and >10 Mbps raw footage
    stay on the fast single-decode padded transcoder.
    """
    if info.video_codec != "h264" or info.pix_fmt != "yuv420p":
        return False
    if info.rotation != 0:
        return False
    if info.width <= 0 or info.height <= 0 or info.width > 1920 or info.height > 1080:
        return False
    if info.video_bitrate > MAX_REMUX_BITRATE:
        return False
    # Standard broadcast/web resolutions (e.g. 1920x1080, 1280x720, 640x480); odd sizes keep padded encode.
    return info.width % 16 == 0 and (info.height % 16 == 0 or info.height == 1080)


def _remux_rendition_name(height: int) -> str:
    if height >= 1080:
        return "1080p"
    if height >= 720:
        return "720p"
    if height >= 480:
        return "480p"
    return f"{height - height % 2}p"


def _can_copy_audio(info: ProbeResult) -> bool:
    return (
        info.has_audio
        and info.audio_codec == "aac"
        and info.audio_channels in (1, 2)
        and info.audio_sample_rate in (0, 44_100, AUDIO_RATE)
    )


def _try_remux_hls(src: Path, info: ProbeResult, hls_dir: Path) -> list[Rendition] | None:
    """Zero-reencode HLS packaging for already-compatible H.264 sources (~0.2s for a 30s 1080p clip).

    Returns None (cleaning up output) if the source has sparse keyframes (>15s segments) or remux fails,
    so the caller seamlessly falls back to single-decode transcoding.
    """
    name = _remux_rendition_name(info.height)
    out_dir = hls_dir / name
    out_dir.mkdir(parents=True, exist_ok=True)
    cmd = ffmpeg_cmd("-i", str(src), "-map", f"0:{info.video_index}", "-c:v", "copy")
    if info.has_audio:
        if _can_copy_audio(info):
            cmd += ["-map", "0:a:0", "-c:a", "copy"]
        else:
            cmd += [
                "-map", "0:a:0", "-c:a", "aac", "-b:a", AUDIO_BITRATE,
                "-ar", str(AUDIO_RATE), "-ac", "1" if info.audio_channels == 1 else "2",
            ]
    else:
        cmd += ["-an"]
    cmd += [
        "-f", "hls", "-hls_time", str(SEGMENT_SECONDS), "-hls_playlist_type", "vod",
        "-hls_segment_type", "mpegts", "-hls_segment_filename", str(out_dir / "seg_%05d.ts"),
        str(out_dir / "index.m3u8"),
    ]
    try:
        run_tool(cmd, fail="remux failed")
        playlist = out_dir / "index.m3u8"
        durations = [float(d) for d in re.findall(r"#EXTINF:([\d.]+),", playlist.read_text())]
        if not durations or max(durations) > MAX_REMUX_SEGMENT_SECONDS:
            shutil.rmtree(out_dir, ignore_errors=True)
            return None
        peak, average = _measure(playlist, out_dir)
        width, actual_height, codecs = _describe(out_dir, info.has_audio)
        return [Rendition(name, width, actual_height, peak, average, codecs)]
    except SafeError:
        shutil.rmtree(out_dir, ignore_errors=True)
        return None


def _encode_ladder(src: Path, info: ProbeResult, steps: list[tuple[int, int]], hls_dir: Path) -> None:
    """Single-decode multi-rung HLS transcode using filter_complex split and libx264 superfast."""
    for height, _ in steps:
        (hls_dir / f"{height}p").mkdir(parents=True, exist_ok=True)

    cmd = ffmpeg_cmd("-i", str(src))
    if len(steps) == 1:
        height, bitrate = steps[0]
        picture_w, picture_h = picture_size(info.width, info.height, height)
        coded_w, coded_h = coded_size(picture_w, picture_h)
        vf = f"scale={picture_w}:{picture_h},pad={coded_w}:{coded_h}:(ow-iw)/2:(oh-ih)/2,setsar=1"
        out_dir = hls_dir / f"{height}p"
        cmd += ["-map", f"0:{info.video_index}", "-vf", vf]
        cmd += _video_encode_args(bitrate)
        cmd += _audio_args(info)
        cmd += _hls_args(out_dir)
        run_tool(cmd, fail="transcode failed")
        return

    # Decode the source stream ONCE, split into N scaled+padded branches, and encode all rungs in parallel.
    split_labels = "".join(f"[v{i}]" for i in range(len(steps)))
    filters = [f"[0:{info.video_index}]split={len(steps)}{split_labels}"]
    for i, (height, _) in enumerate(steps):
        picture_w, picture_h = picture_size(info.width, info.height, height)
        coded_w, coded_h = coded_size(picture_w, picture_h)
        filters.append(
            f"[v{i}]scale={picture_w}:{picture_h},pad={coded_w}:{coded_h}:(ow-iw)/2:(oh-ih)/2,setsar=1[o{i}]"
        )
    cmd += ["-filter_complex", ";".join(filters)]

    for i, (height, bitrate) in enumerate(steps):
        out_dir = hls_dir / f"{height}p"
        cmd += ["-map", f"[o{i}]"]
        cmd += _video_encode_args(bitrate)
        cmd += _audio_args(info)
        cmd += _hls_args(out_dir)

    run_tool(cmd, fail="transcode failed")


def _video_encode_args(bitrate: int) -> list[str]:
    return [
        "-c:v", "libx264", "-preset", "superfast", "-profile:v", "high", "-pix_fmt", "yuv420p",
        "-b:v", str(bitrate), "-maxrate", str(int(bitrate * 1.1)), "-bufsize", str(bitrate * 2),
        # keyframes on the 6 s grid (identical across renditions) so segments cut cleanly
        "-force_key_frames", f"expr:gte(t,n_forced*{SEGMENT_SECONDS})", "-sc_threshold", "0",
    ]


def _audio_args(info: ProbeResult) -> list[str]:
    if not info.has_audio:
        return ["-an"]
    if _can_copy_audio(info):
        return ["-map", "0:a:0", "-c:a", "copy"]
    return [
        "-map", "0:a:0", "-c:a", "aac", "-b:a", AUDIO_BITRATE, "-ar", str(AUDIO_RATE),
        "-ac", "1" if info.audio_channels == 1 else "2",
    ]


def _hls_args(out_dir: Path) -> list[str]:
    return [
        "-f", "hls", "-hls_time", str(SEGMENT_SECONDS), "-hls_playlist_type", "vod",
        "-hls_segment_type", "mpegts", "-hls_segment_filename", str(out_dir / "seg_%05d.ts"),
        str(out_dir / "index.m3u8"),
    ]


def _measure(playlist: Path, out_dir: Path) -> tuple[int, int]:
    """(peak, average) bit/s over the playlist's segments."""
    text = playlist.read_text()
    pairs = re.findall(r"#EXTINF:([\d.]+),\s*\n(\S+)", text)
    if not pairs:
        raise SafeError("transcode failed")
    rates, total_bits, total_seconds = [], 0.0, 0.0
    for duration, name in pairs:
        seconds = float(duration)
        bits = (out_dir / name).stat().st_size * 8
        rates.append(bits / seconds)
        total_bits += bits
        total_seconds += seconds
    return math.ceil(max(rates)), math.ceil(total_bits / total_seconds)


def _describe(out_dir: Path, has_audio: bool) -> tuple[int, int, str]:
    """(width, height, CODECS) of an encoded or remuxed rendition, read back from its first segment."""
    meta = json.loads(
        run_tool(
            ffprobe_cmd("-print_format", "json", "-show_streams", str(out_dir / "seg_00000.ts")),
            fail="transcode failed",
            timeout=60,
        )
    )
    video = next(s for s in meta["streams"] if s["codec_type"] == "video")
    profile_hex = _H264_PROFILES.get(str(video.get("profile", "High")).lower(), "6400")
    raw_level = int(video.get("level") or 40)
    level = raw_level if 10 <= raw_level <= 62 else 40
    codecs = f"avc1.{profile_hex}{level:02X}"
    if has_audio:
        codecs += ",mp4a.40.2"
    return int(video["width"]), int(video["height"]), codecs


def transcode_hls(
    src: Path,
    info: ProbeResult,
    hls_dir: Path,
    *,
    allow_remux: bool = True,
) -> list[Rendition]:
    """Write hls_dir/{name}/index.m3u8 + seg_%05d.ts per rendition and hls_dir/master.m3u8.

    Uses zero-reencode remuxing when the source is already web-ready H.264/yuv420p (<=1080p,
    standard dimensions, <=10 Mbps, snappy keyframes); otherwise runs a single-decode 2-rung transcode.
    """
    renditions: list[Rendition] | None = None
    if allow_remux and can_remux_h264(info):
        renditions = _try_remux_hls(src, info, hls_dir)

    if renditions is None:
        steps = plan_ladder(info.height)
        _encode_ladder(src, info, steps, hls_dir)
        renditions = []
        for height, _ in steps:
            out_dir = hls_dir / f"{height}p"
            peak, average = _measure(out_dir / "index.m3u8", out_dir)
            width, actual_height, codecs = _describe(out_dir, info.has_audio)
            renditions.append(Rendition(f"{height}p", width, actual_height, peak, average, codecs))

    lines = ["#EXTM3U", "#EXT-X-VERSION:3"]
    for r in renditions:
        lines.append(
            f"#EXT-X-STREAM-INF:BANDWIDTH={r.bandwidth},AVERAGE-BANDWIDTH={r.average_bandwidth},"
            f'RESOLUTION={r.width}x{r.height},CODECS="{r.codecs}"'
        )
        lines.append(f"{r.name}/index.m3u8")
    (hls_dir / "master.m3u8").write_text("\n".join(lines) + "\n")
    return renditions


def extract_poster(src: Path, info: ProbeResult, dest: Path) -> None:
    """JPEG q85 of the frame at 10 % of the duration, 1280 px wide (source width if smaller)."""
    img = grab_frame(src, info.duration_ms / 1000 * POSTER_POSITION)
    if img is None:
        raise SafeError("poster extraction failed")
    save_jpeg(img, dest)


def extract_audio_chunks(
    src: Path, info: ProbeResult, out_dir: Path, chunk_seconds: int = AUDIO_CHUNK_SECONDS
) -> list[AudioChunk]:
    """16 kHz mono 48 kbps MP3 chunks, named {n}.mp3 from 0. Extracted in parallel when multiple chunks."""
    if not info.has_audio:
        return []
    out_dir.mkdir(parents=True, exist_ok=True)
    chunk_ms = chunk_seconds * 1000
    count = math.ceil(info.audio_duration_ms / chunk_ms)

    def encode_one(index: int) -> AudioChunk:
        start_ms = index * chunk_ms
        path = out_dir / f"{index}.mp3"
        run_tool(
            ffmpeg_cmd(
                "-ss", f"{start_ms / 1000:.3f}", "-t", str(chunk_seconds), "-i", str(src),
                "-map", "0:a:0", "-vn", "-ac", "1", "-ar", str(AUDIO_CHUNK_RATE),
                "-c:a", "libmp3lame", "-b:a", AUDIO_CHUNK_BITRATE, str(path),
            ),
            fail="audio extraction failed",
        )
        return AudioChunk(index, start_ms, min(start_ms + chunk_ms, info.audio_duration_ms), path)

    if count == 1:
        return [encode_one(0)]
    with ThreadPoolExecutor(max_workers=min(4, count)) as pool:
        return list(pool.map(encode_one, range(count)))
