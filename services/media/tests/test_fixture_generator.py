"""The fixture generator must not publish a cropped segment over the committed files."""

from __future__ import annotations

import importlib.util
import json
import subprocess
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[3]
SCRIPT = REPO / "packages" / "cf" / "scripts" / "generate-media-fixture.py"
COMMITTED_FIXTURE = REPO / "packages" / "cf" / "fixtures" / "media"
COMMITTED_BUNDLE = REPO / "packages" / "cf" / "src" / "media" / "fixture-data.ts"


def _load():
    spec = importlib.util.spec_from_file_location("generate_media_fixture", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


gen = _load()


def _cropping_flag(segment: Path) -> int:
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


def _cropped_segment(path: Path) -> None:
    """An 854-wide segment, the size the generator's source uses. libx264 stores a crop."""
    subprocess.run(
        [
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
            "-f", "lavfi", "-i", "testsrc2=size=854x480:rate=15:duration=2",
            "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=48000:duration=2",
            "-c:v", "libx264", "-preset", "ultrafast", "-profile:v", "high", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "48k",
            "-muxdelay", "0", "-muxpreload", "0", "-output_ts_offset", "1.6",
            "-f", "mpegts", str(path),
        ],
        check=True,
    )


def _snapshot(paths: list[Path]) -> dict[str, bytes]:
    out: dict[str, bytes] = {}
    for path in paths:
        if path.is_file():
            out[str(path)] = path.read_bytes()
        elif path.is_dir():
            for child in sorted(p for p in path.rglob("*") if p.is_file()):
                out[str(child)] = child.read_bytes()
    return out


def _stream(path: Path, kind: str) -> dict:
    proc = subprocess.run(
        ["ffprobe", "-v", "error", "-print_format", "json", "-show_streams", str(path)],
        check=True, capture_output=True, text=True,
    )
    return next(s for s in json.loads(proc.stdout)["streams"] if s["codec_type"] == kind)


def test_generator_publishes_no_h264_crop(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """The generator copies the job's segments onto the fixture. An 854-wide segment has
    frame_cropping_flag 1, so that copy replaces an uncropped fixture with a cropped one.
    """
    before = _snapshot([COMMITTED_FIXTURE, COMMITTED_BUNDLE])
    cropped = tmp_path / "cropped.ts"
    _cropped_segment(cropped)
    assert _cropping_flag(cropped) == 1

    dest = tmp_path / "fixture"
    seeded = dest / "hls" / "480p" / "seg_00000.ts"
    seeded.parent.mkdir(parents=True)
    seeded.write_bytes(b"uncropped-fixture")

    def build_source(work: Path) -> Path:
        source = work / "source.mp4"
        source.write_bytes(b"synthetic-source")
        return source

    def run_job(spec, status, work_root, storage) -> None:
        prefix = spec.output_prefix
        storage.put_bytes(prefix + "hls/480p/seg_00000.ts", cropped.read_bytes())
        storage.put_bytes(prefix + "analysis/media.json", json.dumps({
            "renditions": [{"name": "480p", "height": 480}],
            "frames": [{"ocr": [{"text": "ACME Logistics"}]}, {"ocr": []}, {"ocr": []}],
            "audioChunks": [{"startMs": 0}],
        }).encode())
        status.finish()

    monkeypatch.setattr(gen, "OUT", dest)
    monkeypatch.setattr(gen, "BUNDLE", tmp_path / "fixture-data.ts")
    monkeypatch.setattr(gen, "build_source", build_source)
    monkeypatch.setattr(gen, "run_job", run_job)
    assert gen.OUT == dest

    gen.main()

    published = dest / "hls" / "480p" / "seg_00000.ts"
    assert published.read_bytes() != b"uncropped-fixture"
    assert _cropping_flag(published) == 0
    source_video, published_video = _stream(cropped, "video"), _stream(published, "video")
    source_audio, published_audio = _stream(cropped, "audio"), _stream(published, "audio")
    assert published_video["width"] == 864
    assert published_video["sample_aspect_ratio"] == "1:1"
    assert published_video["start_time"] == source_video["start_time"]
    assert published_audio["codec_name"] == source_audio["codec_name"]
    assert published_audio["start_time"] == source_audio["start_time"]
    assert _snapshot([COMMITTED_FIXTURE, COMMITTED_BUNDLE]) == before


def test_generator_refuses_to_overwrite_when_the_crop_remains(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """A re-encode that still has a crop must stop before the existing fixture is replaced."""
    before = _snapshot([COMMITTED_FIXTURE, COMMITTED_BUNDLE])
    cropped = tmp_path / "cropped.ts"
    _cropped_segment(cropped)
    produced = tmp_path / "produced"
    segment = produced / "hls" / "480p" / "seg_00000.ts"
    segment.parent.mkdir(parents=True)
    segment.write_bytes(cropped.read_bytes())
    dest = tmp_path / "fixture"
    seeded = dest / "hls" / "480p" / "seg_00000.ts"
    seeded.parent.mkdir(parents=True)
    seeded.write_bytes(b"keep-the-uncropped-fixture")

    def leave_the_crop(src: Path, target: Path) -> None:
        target.write_bytes(src.read_bytes())

    monkeypatch.setattr(gen, "reencode_segment", leave_the_crop)
    with pytest.raises(SystemExit, match="frame_cropping_flag"):
        gen.publish(produced, dest)
    assert seeded.read_bytes() == b"keep-the-uncropped-fixture"
    assert _snapshot([COMMITTED_FIXTURE, COMMITTED_BUNDLE]) == before
