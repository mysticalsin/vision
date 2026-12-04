import json
from pathlib import Path

import pytest

from conftest import FakeStorage, serve_fake_storage
from helpers import STORAGE_TOKEN, make_clip
from vision_media.job import PHASES, JobSpec, JobStatus, run_job

PREFIX = "videos/vid1/versions/ver1/"
SOURCE_KEY = "videos/vid1/versions/ver1/source"


def spec_for(storage: FakeStorage, **overrides) -> JobSpec:
    fields = dict(
        job_id="job1",
        version_id="ver1",
        source_key=SOURCE_KEY,
        output_prefix=PREFIX,
        storage_base_url=storage.url,
        token=STORAGE_TOKEN,
    )
    return JobSpec(**(fields | overrides))


def run(storage: FakeStorage, work_root: Path, **overrides) -> JobStatus:
    status = JobStatus()
    run_job(spec_for(storage, **overrides), status, work_root=work_root)
    return status


def media_json(storage: FakeStorage) -> dict:
    return json.loads(storage.objects[PREFIX + "analysis/media.json"])


def test_phase_order():
    assert PHASES == ("probe", "transcode", "audio", "keyframes", "ocr")


# ---- the full fixture, run once -------------------------------------------------------

@pytest.fixture(scope="module")
def fixture_job(sample_video: Path, tmp_path_factory: pytest.TempPathFactory):
    with serve_fake_storage() as state:
        state.objects[SOURCE_KEY] = sample_video.read_bytes()
        work_root = tmp_path_factory.mktemp("work")
        status = run(state, work_root, run_id="wf-run-1")
        yield state, status, work_root


def test_fixture_job_ends_done(fixture_job):
    storage, status, _ = fixture_job
    assert status.snapshot() == {"state": "done", "phase": "done"}
    assert [json.loads(b) for b in storage.callbacks] == [{"state": "done"}]


def test_fixture_job_writes_media_json_in_the_documented_shape(fixture_job):
    storage, _, _ = fixture_job
    media = media_json(storage)
    assert set(media) == {
        "durationMs", "width", "height", "hasAudio", "renditions", "posterKey", "audioChunks", "frames",
    }
    assert media["durationMs"] == pytest.approx(40_000, abs=100)
    assert (media["width"], media["height"], media["hasAudio"]) == (1920, 1080, True)
    # Standard 1080p H.264/AAC MP4 takes the zero-reencode remux fast path.
    assert [r["name"] for r in media["renditions"]] == ["1080p"]
    for r in media["renditions"]:
        assert set(r) == {"name", "width", "height", "bandwidth", "playlistKey"}
        assert r["playlistKey"] == f"{PREFIX}hls/{r['name']}/index.m3u8"
        assert r["playlistKey"] in storage.objects
    assert media["posterKey"] == PREFIX + "poster.jpg"
    assert media["audioChunks"] == [
        {"key": PREFIX + "analysis/audio/0.mp3", "startMs": 0, "endMs": media["audioChunks"][0]["endMs"]}
    ]
    assert media["audioChunks"][0]["endMs"] == pytest.approx(40_000, abs=300)
    assert 3 <= len(media["frames"]) <= 30
    for i, frame in enumerate(media["frames"]):
        assert set(frame) == {"key", "ms", "ocr"}
        assert frame["key"] == f"{PREFIX}frames/{i:03d}.jpg"
        assert all(set(o) == {"text", "conf"} and o["conf"] >= 0.5 for o in frame["ocr"])


def test_fixture_job_ocr_finds_acme_in_first_ten_seconds(fixture_job):
    storage, _, _ = fixture_job
    early = [f for f in media_json(storage)["frames"] if f["ms"] < 10_000]
    assert any("ACME" in o["text"] for f in early for o in f["ocr"])


def test_fixture_job_uploads_every_output_and_all_markers(fixture_job):
    storage, _, _ = fixture_job
    for phase in PHASES:
        assert storage.objects[f"{PREFIX}analysis/.done-{phase}"] == b""
    assert PREFIX + "hls/master.m3u8" in storage.objects
    assert any(k.startswith(PREFIX + "hls/1080p/seg_") and k.endswith(".ts") for k in storage.objects)
    assert storage.objects[PREFIX + "poster.jpg"][:2] == b"\xff\xd8"
    assert storage.objects[PREFIX + "analysis/audio/0.mp3"]
    # media.json is written last, after the ocr marker
    puts = storage.calls("PUT")
    assert puts[-1] == PREFIX + "analysis/media.json"
    assert puts.index(PREFIX + "analysis/.done-ocr") < len(puts) - 1


def test_work_dir_is_cleaned_up(fixture_job):
    _, _, work_root = fixture_job
    assert list(work_root.iterdir()) == []


# ---- variants -------------------------------------------------------------------------

def test_music_only_input_still_completes(fake_storage: FakeStorage, tmp_path: Path):
    clip = make_clip(tmp_path / "music.mp4", width=640, height=360, seconds=8, audio="sine")
    fake_storage.objects[SOURCE_KEY] = clip.read_bytes()
    status = run(fake_storage, tmp_path / "work")
    assert status.snapshot() == {"state": "done", "phase": "done"}
    media = media_json(fake_storage)
    assert media["hasAudio"] is True and len(media["audioChunks"]) == 1
    assert [r["name"] for r in media["renditions"]] == ["360p"]
    assert media["frames"]


def test_video_without_audio_completes_with_no_chunks(fake_storage: FakeStorage, tmp_path: Path):
    clip = make_clip(tmp_path / "silent.mp4", width=640, height=360, seconds=4, audio=None)
    fake_storage.objects[SOURCE_KEY] = clip.read_bytes()
    assert run(fake_storage, tmp_path / "work").state == "done"
    media = media_json(fake_storage)
    assert media["hasAudio"] is False and media["audioChunks"] == []
    assert not any("analysis/audio/" in k and k.endswith(".mp3") for k in fake_storage.objects)
    assert fake_storage.objects[PREFIX + "analysis/.done-audio"] == b""


# ---- checkpoints ----------------------------------------------------------------------

@pytest.fixture
def finished_short_job(fake_storage: FakeStorage, tmp_path: Path):
    clip = make_clip(tmp_path / "short.mp4", width=640, height=360, seconds=6)
    fake_storage.objects[SOURCE_KEY] = clip.read_bytes()
    status = run(fake_storage, tmp_path / "work")
    assert status.state == "done"
    assert status.phases_run == list(PHASES)
    return fake_storage, tmp_path / "work", media_json(fake_storage)


def test_rerun_after_deleting_transcode_outputs_reruns_only_transcode(finished_short_job):
    storage, work_root, before = finished_short_job
    for key in [k for k in storage.objects if k.startswith(PREFIX + "hls/") or k == PREFIX + "poster.jpg"]:
        del storage.objects[key]
    del storage.objects[PREFIX + "analysis/.done-transcode"]
    storage.requests.clear()

    status = run(storage, work_root)

    assert status.state == "done"
    assert status.phases_run == ["transcode"]  # probe, audio, keyframes, ocr skipped by their markers
    assert PREFIX + "hls/master.m3u8" in storage.objects and PREFIX + "poster.jpg" in storage.objects
    puts = storage.calls("PUT")
    assert PREFIX + "analysis/.done-probe" not in puts
    assert not any(k.startswith((PREFIX + "frames/", PREFIX + "analysis/audio/")) for k in puts)
    after = media_json(storage)
    # a fresh encode differs by a few bytes, so bandwidth may move; everything else is identical
    for media in (before, after):
        for rendition in media["renditions"]:
            rendition.pop("bandwidth")
    assert after == before


def test_rerun_with_all_markers_present_does_no_work_and_never_downloads_the_source(finished_short_job):
    storage, work_root, before = finished_short_job
    storage.requests.clear()
    status = run(storage, work_root)
    assert status.state == "done" and status.phases_run == []
    assert SOURCE_KEY not in storage.calls("GET")
    assert storage.calls("PUT") == [PREFIX + "analysis/media.json"]
    assert media_json(storage) == before


def test_rerunning_ocr_alone_fetches_frames_from_storage(finished_short_job):
    storage, work_root, before = finished_short_job
    del storage.objects[PREFIX + "analysis/.done-ocr"]
    storage.requests.clear()
    status = run(storage, work_root)
    assert status.phases_run == ["ocr"]
    assert SOURCE_KEY not in storage.calls("GET")
    assert PREFIX + "frames/000.jpg" in storage.calls("GET")
    assert media_json(storage) == before


# ---- failures -------------------------------------------------------------------------

def test_text_file_source_fails_with_not_a_video(fake_storage: FakeStorage, tmp_path: Path):
    fake_storage.objects[SOURCE_KEY] = b"definitely not a video\n" * 100
    status = run(fake_storage, tmp_path / "work")
    assert status.snapshot() == {"state": "failed", "phase": "probe", "error": "not a video"}
    assert PREFIX + "analysis/.done-probe" not in fake_storage.objects
    assert PREFIX + "analysis/media.json" not in fake_storage.objects
    assert list((tmp_path / "work").iterdir()) == []


def test_missing_source_fails_without_leaking_the_token(fake_storage: FakeStorage, tmp_path: Path):
    status = run(fake_storage, tmp_path / "work")
    snap = status.snapshot()
    assert snap["state"] == "failed" and snap["phase"] == "probe"
    assert STORAGE_TOKEN not in json.dumps(snap) and fake_storage.url not in json.dumps(snap)
    assert snap["error"] == "storage error: object not found"


def test_wrong_storage_token_fails_safely(fake_storage: FakeStorage, tmp_path: Path):
    fake_storage.objects[SOURCE_KEY] = b"x"
    status = run(fake_storage, tmp_path / "work", token="wrong-token")
    assert status.snapshot() == {"state": "failed", "phase": "probe", "error": "storage error: rejected (401)"}


def test_unexpected_exception_reports_a_generic_message(fake_storage: FakeStorage, tmp_path: Path, monkeypatch):
    clip = make_clip(tmp_path / "c.mp4", width=640, height=360, seconds=3)
    fake_storage.objects[SOURCE_KEY] = clip.read_bytes()

    def boom(*_a, **_k):
        raise RuntimeError(f"secret detail {STORAGE_TOKEN}")

    monkeypatch.setattr("vision_media.job.transcode_hls", boom)
    snap = run(fake_storage, tmp_path / "work").snapshot()
    assert snap == {"state": "failed", "phase": "transcode", "error": "transcode failed"}
