"""Keyframe selection via single-pass ffmpeg scene/interval sampling + perceptual-hash dedupe.

Replaces OpenCV/PySceneDetect and per-frame ffmpeg spawns: one ffmpeg command decodes at 0.5 fps,
detects scene cuts + 10 s periodic fallbacks, scales to <=960 px wide, and writes JPEG frames with
millisecond timestamps straight to disk.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path

import imagehash
from PIL import Image

from .probe import ProbeResult
from .tools import SafeError, ffmpeg_cmd, grab_frame, run_tool, save_jpeg

log = logging.getLogger("vision_media")

MAX_FRAMES = 30
FALLBACK_INTERVAL_S = 10.0
PHASH_MAX_DISTANCE = 6
MAX_CANDIDATES = 600
KEYFRAME_MAX_WIDTH = 960
SCENE_THRESHOLD = 0.25
SAMPLE_FPS = "0.5"
_OFFSET_S = 0.5
_END_MARGIN_S = 0.2


@dataclass(frozen=True)
class Keyframe:
    index: int
    ms: int
    path: Path


def subsample_uniform[T](items: list[T], cap: int) -> list[T]:
    """At most `cap` items, evenly spread, always keeping the first and the last."""
    n = len(items)
    if n <= cap:
        return list(items)
    if cap == 1:
        return [items[0]]
    return [items[round(i * (n - 1) / (cap - 1))] for i in range(cap)]


def candidate_times(scene_starts: list[float], duration_s: float) -> list[float]:
    """Sample points in seconds: just after each scene start, plus every 10 s as the fallback."""
    bounds = sorted({0.0, *scene_starts})
    ends = [*bounds[1:], duration_s]
    times = {round(a + min(_OFFSET_S, (b - a) / 2), 3) for a, b in zip(bounds, ends, strict=True) if b > a}
    t = _OFFSET_S
    while t < duration_s - _END_MARGIN_S:
        times.add(round(t, 3))
        t += FALLBACK_INTERVAL_S
    return subsample_uniform(sorted(t for t in times if 0 <= t < duration_s), MAX_CANDIDATES)


def dedupe_hashes(hashes: list[imagehash.ImageHash], max_distance: int = PHASH_MAX_DISTANCE) -> list[int]:
    """Indices to keep: a frame is dropped when within `max_distance` bits of any kept frame."""
    kept: list[int] = []
    for i, h in enumerate(hashes):
        if all(h - hashes[k] > max_distance for k in kept):
            kept.append(i)
    return kept


def _run_keyframe_pass(
    src: Path,
    info: ProbeResult,
    cand_dir: Path,
    *,
    keyframes_only: bool,
) -> list[tuple[int, Path]]:
    """Run one ffmpeg pass that emits scene-cut + 10 s interval JPEGs named by millisecond PTS."""
    cand_dir.mkdir(parents=True, exist_ok=True)
    for leftover in cand_dir.iterdir():
        leftover.unlink(missing_ok=True)

    duration_s = info.duration_ms / 1000.0
    if keyframes_only:
        vf = (
            f"scale='min({KEYFRAME_MAX_WIDTH},iw)':-2,"
            f"select='eq(n,0)+gt(scene,{SCENE_THRESHOLD})+gte(t-prev_selected_t,{FALLBACK_INTERVAL_S:g})'"
        )
        input_args = ["-skip_frame", "nokey", "-i", str(src)]
    else:
        start_time = min(_OFFSET_S, duration_s / 2) if duration_s >= 1.0 else 0.0
        vf = (
            f"fps={SAMPLE_FPS}:start_time={start_time:.3f},"
            f"scale='min({KEYFRAME_MAX_WIDTH},iw)':-2,"
            f"select='eq(n,0)+gt(scene,{SCENE_THRESHOLD})+gte(t-prev_selected_t,{FALLBACK_INTERVAL_S:g})'"
        )
        input_args = ["-i", str(src)]

    try:
        run_tool(
            ffmpeg_cmd(
                *input_args,
                "-map", f"0:{info.video_index}",
                "-vf", vf,
                "-fps_mode", "passthrough",
                "-frame_pts", "1",
                "-enc_time_base", "1/1000",
                "-frames:v", str(MAX_CANDIDATES),
                "-q:v", "4",
                str(cand_dir / "%d.jpg"),
            ),
            fail="keyframe extraction failed",
            timeout=300,
        )
    except SafeError:
        log.warning("single-pass keyframe filter failed; falling back", exc_info=True)
        return []

    found: list[tuple[int, Path]] = []
    for p in cand_dir.glob("*.jpg"):
        try:
            ms = max(0, int(p.stem))
        except ValueError:
            continue
        found.append((min(ms, info.duration_ms), p))
    found.sort(key=lambda item: item[0])
    return found


def _extract_candidates_single_pass(src: Path, info: ProbeResult, cand_dir: Path) -> list[tuple[int, Path]]:
    """Decode only IDR keyframes first (10-15x faster); fall back to 0.5 fps decode on sparse-GOP clips."""
    duration_s = info.duration_ms / 1000.0
    candidates = _run_keyframe_pass(src, info, cand_dir, keyframes_only=True)
    # Clips with a single IDR keyframe (e.g. long-GOP synthetic encodes) need full 0.5 fps decode
    # so mid-clip scene cuts and 10 s periodic frames are not missed.
    if len(candidates) < 2 and duration_s >= 4.0:
        return _run_keyframe_pass(src, info, cand_dir, keyframes_only=False)
    return candidates


def extract_keyframes(src: Path, info: ProbeResult, out_dir: Path) -> list[Keyframe]:
    """Write out_dir/{n:03d}.jpg (JPEG, <= 960 px wide, n from 0); returns frames in time order."""
    out_dir.mkdir(parents=True, exist_ok=True)
    cand_dir = out_dir / "_cand"
    candidates = _extract_candidates_single_pass(src, info, cand_dir)

    if not candidates:
        # Ultra-short or unusual clips where fps=0.5 yielded nothing: grab one frame near the start.
        t = min(_OFFSET_S, (info.duration_ms / 1000.0) / 2.0)
        img = grab_frame(src, t)
        if img is not None:
            cand_dir.mkdir(parents=True, exist_ok=True)
            fallback_path = cand_dir / f"{round(t * 1000)}.jpg"
            save_jpeg(img, fallback_path)
            candidates = [(round(t * 1000), fallback_path)]

    kept: list[tuple[int, imagehash.ImageHash, Path]] = []
    for ms, path in candidates:
        try:
            with Image.open(path) as img:
                h = imagehash.phash(img)
        except Exception:
            path.unlink(missing_ok=True)
            continue
        if any(h - kh <= PHASH_MAX_DISTANCE for _, kh, _ in kept):
            path.unlink(missing_ok=True)
            continue
        kept.append((ms, h, path))

    chosen = subsample_uniform(kept, MAX_FRAMES)
    chosen_paths = {p for _, _, p in chosen}
    for _, _, path in kept:
        if path not in chosen_paths:
            path.unlink(missing_ok=True)

    frames: list[Keyframe] = []
    for n, (ms, _, path) in enumerate(chosen):
        final = path.rename(out_dir / f"{n:03d}.jpg")
        frames.append(Keyframe(n, ms, final))

    if cand_dir.exists():
        for leftover in cand_dir.iterdir():
            leftover.unlink(missing_ok=True)
        cand_dir.rmdir()
    return frames
