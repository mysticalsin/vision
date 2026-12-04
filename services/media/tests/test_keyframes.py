from pathlib import Path

import imagehash
import pytest
from PIL import Image, ImageDraw

from helpers import ffmpeg
from vision_media.keyframes import (
    MAX_FRAMES,
    candidate_times,
    dedupe_hashes,
    extract_keyframes,
    subsample_uniform,
)
from vision_media.probe import probe


def test_candidate_times_combine_scenes_with_ten_second_fallback():
    times = candidate_times([0.0, 12.0], duration_s=35.0)
    assert times == sorted(times)
    assert times[0] == pytest.approx(0.5)
    assert 12.5 in [round(t, 1) for t in times]
    # one frame per 10 s even inside long scenes
    for expected in (10.5, 20.5, 30.5):
        assert expected in [round(t, 1) for t in times]
    assert all(0 <= t < 35.0 for t in times)


def test_candidate_times_without_scene_detection_still_sample_every_ten_seconds():
    assert [round(t, 1) for t in candidate_times([], duration_s=25.0)] == [0.5, 10.5, 20.5]


def test_candidate_times_are_bounded():
    assert len(candidate_times([float(i) for i in range(5000)], duration_s=5000.0)) <= 600


def test_candidate_times_for_tiny_videos_stay_inside_the_video():
    assert candidate_times([0.0], duration_s=0.3) == [pytest.approx(0.15)]


def _image(draw_fn) -> Image.Image:
    img = Image.new("L", (256, 256), 128)
    draw_fn(ImageDraw.Draw(img))
    return img


def test_dedupe_drops_frames_within_hamming_distance_six_of_any_kept_frame():
    a = _image(lambda d: d.rectangle((10, 10, 120, 120), fill=255))
    a_noisy = _image(lambda d: (d.rectangle((10, 10, 120, 120), fill=255), d.point((200, 200), fill=0)))
    b = _image(lambda d: d.ellipse((100, 100, 250, 250), fill=0))
    hashes = [imagehash.phash(i) for i in (a, a_noisy, b, a)]
    assert dedupe_hashes(hashes) == [0, 2]
    assert dedupe_hashes(hashes, max_distance=-1) == [0, 1, 2, 3]  # nothing is a duplicate


def test_subsample_uniform_caps_and_keeps_first_and_last():
    items = list(range(200))
    picked = subsample_uniform(items, 60)
    assert len(picked) == 60 and len(set(picked)) == 60
    assert picked[0] == 0 and picked[-1] == 199
    assert picked == sorted(picked)
    gaps = [b - a for a, b in zip(picked, picked[1:], strict=False)]
    assert max(gaps) - min(gaps) <= 1  # uniform
    assert subsample_uniform([1, 2, 3], 60) == [1, 2, 3]
    assert subsample_uniform(items, 1) == [0]


def test_fixture_keyframes_between_three_and_sixty(sample_video: Path, tmp_path: Path):
    frames = extract_keyframes(sample_video, probe(sample_video), tmp_path)
    assert 3 <= len(frames) <= MAX_FRAMES
    assert [f.index for f in frames] == list(range(len(frames)))
    assert [f.ms for f in frames] == sorted(f.ms for f in frames)
    assert frames[0].ms < 10_000
    for f in frames:
        assert f.path == tmp_path / f"{f.index:03d}.jpg"
        with Image.open(f.path) as img:
            assert img.format == "JPEG" and img.size == (960, 540)
    # only the kept frames remain on disk
    assert sorted(p.name for p in tmp_path.iterdir()) == [f.path.name for f in frames]


def test_scene_cut_in_a_short_clip_yields_a_frame_per_scene(tmp_path: Path):
    clip = tmp_path / "two_scenes.mp4"
    ffmpeg(
        "-f", "lavfi", "-i", "mandelbrot=size=640x360:rate=15",
        "-f", "lavfi", "-i", "smptebars=size=640x360:rate=15",
        "-filter_complex",
        "[0:v]trim=duration=4,setpts=PTS-STARTPTS[a];[1:v]trim=duration=4,setpts=PTS-STARTPTS[b];"
        "[a][b]concat=n=2:v=1:a=0,format=yuv420p",
        "-c:v", "libx264", "-preset", "ultrafast", str(clip),
    )
    out = tmp_path / "frames"
    out.mkdir()
    frames = extract_keyframes(clip, probe(clip), out)
    assert len(frames) == 2
    assert frames[0].ms < 4000 <= frames[1].ms
