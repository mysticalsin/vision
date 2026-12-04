import threading
import time

import pytest
from fastapi.testclient import TestClient

from conftest import FakeStorage
from helpers import MEDIA_SECRET, STORAGE_TOKEN, make_clip
from vision_media.app import create_app
from vision_media.job import JobManager, JobSpec, JobStatus, run_job

BODY = {
    "jobId": "job1",
    "versionId": "ver1",
    "sourceKey": "videos/v/versions/ver1/source",
    "outputPrefix": "videos/v/versions/ver1/",
    "storageBaseUrl": "http://127.0.0.1:9",
    "token": STORAGE_TOKEN,
}
AUTH = {"X-Media-Secret": MEDIA_SECRET}


class Gate:
    """A runner that blocks until released, to hold a job in the running state."""

    def __init__(self):
        self.release = threading.Event()
        self.started = threading.Event()
        self.specs: list[JobSpec] = []

    def __call__(self, spec: JobSpec, status: JobStatus) -> None:
        self.specs.append(spec)
        status.set_phase("transcode")
        self.started.set()
        self.release.wait(timeout=10)
        status.finish()


@pytest.fixture
def gate():
    g = Gate()
    yield g
    g.release.set()


@pytest.fixture
def client(gate):
    return TestClient(create_app(secret=MEDIA_SECRET, manager=JobManager(runner=gate)))


def test_healthz_needs_no_auth(client):
    assert client.get("/healthz").json() == {"ok": True}


def test_openapi_and_docs_are_not_exposed(client):
    for path in ("/docs", "/redoc", "/openapi.json"):
        assert client.get(path).status_code == 404


@pytest.mark.parametrize("headers", [{}, {"X-Media-Secret": "wrong"}, {"X-Media-Secret": MEDIA_SECRET + "x"},
                                      {"Authorization": f"Bearer {MEDIA_SECRET}"}])
def test_jobs_require_the_media_secret(client, headers, gate):
    assert client.post("/jobs", json=BODY, headers=headers).status_code == 401
    assert client.get("/jobs/job1", headers=headers).status_code == 401
    assert gate.specs == []


def test_create_app_refuses_to_start_without_a_secret(monkeypatch):
    monkeypatch.delenv("MEDIA_SECRET", raising=False)
    with pytest.raises(RuntimeError, match="MEDIA_SECRET"):
        create_app()
    with pytest.raises(RuntimeError, match="MEDIA_SECRET"):
        create_app(secret="short")


def test_post_returns_202_and_status_reports_the_phase(client, gate):
    r = client.post("/jobs", json=BODY, headers=AUTH)
    assert r.status_code == 202
    assert gate.started.wait(5)
    assert client.get("/jobs/job1", headers=AUTH).json() == {"state": "running", "phase": "transcode"}
    gate.release.set()
    for _ in range(100):
        body = client.get("/jobs/job1", headers=AUTH).json()
        if body["state"] != "running":
            break
        time.sleep(0.05)
    assert body == {"state": "done", "phase": "done"}


def test_same_job_id_is_idempotent_and_a_different_job_conflicts(client, gate):
    assert client.post("/jobs", json=BODY, headers=AUTH).status_code == 202
    assert gate.started.wait(5)
    assert client.post("/jobs", json=BODY, headers=AUTH).status_code == 202
    assert len(gate.specs) == 1
    other = client.post("/jobs", json={**BODY, "jobId": "job2"}, headers=AUTH)
    assert other.status_code == 409
    assert client.get("/jobs/job2", headers=AUTH).json() == {"state": "unknown"}


def test_unknown_job(client):
    assert client.get("/jobs/nope", headers=AUTH).json() == {"state": "unknown"}


def test_failed_job_can_be_retried_with_the_same_id():
    attempts: list[int] = []

    def flaky(spec: JobSpec, status: JobStatus) -> None:
        attempts.append(1)
        if len(attempts) == 1:
            status.fail("transcode", "transcode failed")
        else:
            status.finish()

    c = TestClient(create_app(secret=MEDIA_SECRET, manager=JobManager(runner=flaky)))

    def wait_state() -> dict:
        for _ in range(100):
            body = c.get("/jobs/job1", headers=AUTH).json()
            if body["state"] != "running":
                return body
            time.sleep(0.02)
        raise AssertionError("still running")

    assert c.post("/jobs", json=BODY, headers=AUTH).status_code == 202
    assert wait_state() == {"state": "failed", "phase": "transcode", "error": "transcode failed"}
    assert c.post("/jobs", json=BODY, headers=AUTH).status_code == 202
    assert wait_state() == {"state": "done", "phase": "done"}
    assert len(attempts) == 2


@pytest.mark.parametrize(
    "patch",
    [
        {"jobId": "../x"},
        {"jobId": ""},
        {"sourceKey": "../etc/passwd"},
        {"sourceKey": "/abs/key"},
        {"outputPrefix": "videos/v/versions/ver1"},  # must end with "/"
        {"outputPrefix": "videos/../x/"},
        {"storageBaseUrl": "file:///etc"},
        {"storageBaseUrl": "not a url"},
        {"token": ""},
    ],
)
def test_invalid_bodies_are_rejected(client, gate, patch):
    assert client.post("/jobs", json={**BODY, **patch}, headers=AUTH).status_code == 422
    assert gate.specs == []


def test_status_never_contains_the_storage_token(client, gate):
    client.post("/jobs", json=BODY, headers=AUTH)
    gate.started.wait(5)
    assert STORAGE_TOKEN not in client.get("/jobs/job1", headers=AUTH).text
    assert STORAGE_TOKEN not in repr(gate.specs[0])


def test_end_to_end_over_http_with_the_real_job_runner(fake_storage: FakeStorage, tmp_path, monkeypatch):
    monkeypatch.setenv("MEDIA_WORK_DIR", str(tmp_path / "work"))
    clip = make_clip(tmp_path / "c.mp4", width=640, height=360, seconds=4)
    fake_storage.objects[BODY["sourceKey"]] = clip.read_bytes()
    c = TestClient(create_app(secret=MEDIA_SECRET))
    body = {**BODY, "storageBaseUrl": fake_storage.url}

    assert c.post("/jobs", json=body, headers=AUTH).status_code == 202
    for _ in range(600):
        status = c.get("/jobs/job1", headers=AUTH).json()
        if status["state"] != "running":
            break
        time.sleep(0.1)

    assert status == {"state": "done", "phase": "done"}
    assert BODY["outputPrefix"] + "analysis/media.json" in fake_storage.objects
    assert list((tmp_path / "work").iterdir()) == []


def _seed_completed_phases(storage: FakeStorage) -> None:
    """Markers for every phase, so the real runner reaches cleanup without encoding."""
    import json

    prefix = BODY["outputPrefix"]
    results = {
        "probe": {
            "duration_ms": 1000,
            "width": 640,
            "height": 360,
            "has_audio": False,
            "video_index": 0,
            "audio_channels": 0,
            "audio_duration_ms": 0,
        },
        "transcode": {"renditions": [], "posterKey": "poster.jpg"},
        "audio": {"chunks": []},
        "keyframes": {"frames": []},
        "ocr": {"frames": []},
    }
    for phase, result in results.items():
        storage.objects[f"{prefix}analysis/.result-{phase}.json"] = json.dumps(result).encode()
        storage.objects[f"{prefix}analysis/.done-{phase}"] = b""


def _poll_job(client: TestClient) -> tuple[dict, list[dict]]:
    seen: list[dict] = []
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        body = client.get("/jobs/job1", headers=AUTH).json()
        seen.append(body)
        if body["state"] != "running":
            return body, seen
        time.sleep(0.01)
    raise AssertionError(f"job still running: {seen[-1] if seen else None}")


def test_work_dir_is_gone_when_the_job_reports_done(fake_storage: FakeStorage, tmp_path, monkeypatch):
    """Status flips to done only after the work directory is already gone.

    finish() used to run before rmtree, on a daemon thread the request never joins.
    A stall inside rmtree then lets a client observe done while job-* is still there.
    """
    import shutil
    from pathlib import Path

    work = tmp_path / "work"
    monkeypatch.setenv("MEDIA_WORK_DIR", str(work))
    real_rmtree = shutil.rmtree
    removed: list[Path] = []

    def slow_rmtree(path, *args, **kwargs):
        removed.append(Path(path))
        time.sleep(0.3)
        real_rmtree(path, *args, **kwargs)

    monkeypatch.setattr("vision_media.job.shutil.rmtree", slow_rmtree)
    _seed_completed_phases(fake_storage)
    client = TestClient(create_app(secret=MEDIA_SECRET))
    body = {**BODY, "storageBaseUrl": fake_storage.url}

    assert client.post("/jobs", json=body, headers=AUTH).status_code == 202
    final, _seen = _poll_job(client)

    assert final == {"state": "done", "phase": "done"}
    assert removed and removed[0].is_relative_to(work)
    assert list(work.iterdir()) == []


def test_cleanup_failure_fails_the_job_and_never_reports_done(fake_storage: FakeStorage, tmp_path, monkeypatch):
    """A cleanup error is a failed job. done is not reported, not even briefly."""
    work = tmp_path / "work"
    monkeypatch.setenv("MEDIA_WORK_DIR", str(work))

    def failing_rmtree(path, *args, **kwargs):
        raise OSError("disk full")

    monkeypatch.setattr("vision_media.job.shutil.rmtree", failing_rmtree)
    _seed_completed_phases(fake_storage)
    client = TestClient(create_app(secret=MEDIA_SECRET))
    body = {**BODY, "storageBaseUrl": fake_storage.url}

    assert client.post("/jobs", json=body, headers=AUTH).status_code == 202
    final, seen = _poll_job(client)

    assert final == {"state": "failed", "phase": "cleanup", "error": "cleanup failed"}
    assert all(item["state"] != "done" for item in seen)
    assert "disk full" not in client.get("/jobs/job1", headers=AUTH).text
    # rmtree raised before it deleted anything. The job directory must still be gone.
    assert list(work.iterdir()) == []


def test_phase_error_removes_the_work_dir_and_keeps_the_phase_error(fake_storage: FakeStorage, tmp_path, monkeypatch):
    """A phase that raises still leaves its own error, and the work directory is gone.

    Cleanup, finish and fail must not be wrapped in a 'state is still running' guard.
    That guard skips rmtree once the phase has already called fail().
    """
    import tempfile
    from pathlib import Path

    from vision_media.tools import SafeError

    work = tmp_path / "work"
    created: list[Path] = []
    real_mkdtemp = tempfile.mkdtemp

    def spy_mkdtemp(*args, **kwargs):
        path = real_mkdtemp(*args, **kwargs)
        created.append(Path(path))
        return path

    def boom(_path):
        raise SafeError("probe broke")

    monkeypatch.setattr("vision_media.job.tempfile.mkdtemp", spy_mkdtemp)
    monkeypatch.setattr("vision_media.job.probe", boom)
    fake_storage.objects[BODY["sourceKey"]] = b"not-read"
    spec = JobSpec(
        job_id=BODY["jobId"],
        version_id=BODY["versionId"],
        source_key=BODY["sourceKey"],
        output_prefix=BODY["outputPrefix"],
        storage_base_url=fake_storage.url,
        token=BODY["token"],
    )
    status = JobStatus()
    run_job(spec, status, work_root=work)

    assert status.snapshot() == {"state": "failed", "phase": "probe", "error": "probe broke"}
    assert created and created[0].is_relative_to(work)
    assert not created[0].exists()
    assert list(work.iterdir()) == []


def test_cleanup_ignore_errors_does_not_report_done(fake_storage: FakeStorage, tmp_path, monkeypatch):
    """ignore_errors=True must not turn a failed cleanup into done.

    The double raises only when ignore_errors is false. A call that passes
    ignore_errors=True returns without deleting, which is the swallow.
    """
    work = tmp_path / "work"
    monkeypatch.setenv("MEDIA_WORK_DIR", str(work))

    def honours_ignore_errors(path, ignore_errors=False, *_args, **kwargs):
        if ignore_errors or kwargs.get("ignore_errors"):
            return None
        raise OSError("disk full")

    monkeypatch.setattr("vision_media.job.shutil.rmtree", honours_ignore_errors)
    _seed_completed_phases(fake_storage)
    client = TestClient(create_app(secret=MEDIA_SECRET))
    body = {**BODY, "storageBaseUrl": fake_storage.url}

    assert client.post("/jobs", json=body, headers=AUTH).status_code == 202
    final, seen = _poll_job(client)

    assert final == {"state": "failed", "phase": "cleanup", "error": "cleanup failed"}
    assert all(item["state"] != "done" for item in seen)
    assert "disk full" not in client.get("/jobs/job1", headers=AUTH).text


def test_phase_error_survives_a_later_cleanup_failure(fake_storage: FakeStorage, tmp_path, monkeypatch):
    """Cleanup must not replace a phase that has already failed.

    Without the running-state guard, a cleanup error calls fail('cleanup', ...)
    after the phase error and the original phase and message are gone.
    """
    from vision_media.tools import SafeError

    work = tmp_path / "work"

    def boom(_path):
        raise SafeError("probe broke")

    def failing_rmtree(path, ignore_errors=False, *_args, **kwargs):
        raise OSError("disk full")

    monkeypatch.setattr("vision_media.job.probe", boom)
    monkeypatch.setattr("vision_media.job.shutil.rmtree", failing_rmtree)
    fake_storage.objects[BODY["sourceKey"]] = b"not-read"
    spec = JobSpec(
        job_id=BODY["jobId"],
        version_id=BODY["versionId"],
        source_key=BODY["sourceKey"],
        output_prefix=BODY["outputPrefix"],
        storage_base_url=fake_storage.url,
        token=BODY["token"],
    )
    status = JobStatus()
    run_job(spec, status, work_root=work)

    snap = status.snapshot()
    assert snap == {"state": "failed", "phase": "probe", "error": "probe broke"}
    assert snap["phase"] != "cleanup"
    assert "cleanup" not in snap["error"]


def _spec(storage: FakeStorage) -> JobSpec:
    return JobSpec(
        job_id=BODY["jobId"],
        version_id=BODY["versionId"],
        source_key=BODY["sourceKey"],
        output_prefix=BODY["outputPrefix"],
        storage_base_url=storage.url,
        token=BODY["token"],
    )


def test_storage_close_failure_fails_the_job_and_still_removes_the_work_dir(
    fake_storage: FakeStorage, tmp_path, monkeypatch
):
    """A storage close error is a failed job, and the work directory is still removed.

    close() used to run before rmtree. If it raised, the directory stayed and the
    job remained running, so a resubmit would not retry it.
    """
    work = tmp_path / "work"

    def boom(self):
        raise OSError(13, "Permission denied", "/tmp/secret-close-path")

    monkeypatch.setattr("vision_media.job.StorageClient.close", boom)
    _seed_completed_phases(fake_storage)
    status = JobStatus()
    try:
        run_job(_spec(fake_storage), status, work_root=work)
    except OSError:
        pass

    snap = status.snapshot()
    assert snap == {"state": "failed", "phase": "cleanup", "error": "cleanup failed"}
    assert "secret-close-path" not in str(snap)
    assert "Permission denied" not in str(snap)
    assert list(work.iterdir()) == []


def test_partial_cleanup_deletes_siblings_and_fails_the_job(fake_storage: FakeStorage, tmp_path, monkeypatch):
    """A cleanup that hits one bad entry still deletes the others, then fails the job.

    rmtree without onexc stops at the first error and leaves the rest of the tree.
    """
    import os
    import tempfile
    from pathlib import Path

    work = tmp_path / "work"
    planted: list[Path] = []
    real_scandir = os.scandir
    real_mkdtemp = tempfile.mkdtemp

    class _LockedFirst:
        def __init__(self, iterator):
            self._iterator = iterator

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            self._iterator.close()
            return False

        def __iter__(self):
            entries = list(self._iterator)
            entries.sort(key=lambda entry: (entry.name != "locked", entry.name))
            return iter(entries)

    def ordered_scandir(path, *args, **kwargs):
        return _LockedFirst(real_scandir(path, *args, **kwargs))

    def plant(*args, **kwargs):
        path = Path(real_mkdtemp(*args, **kwargs))
        (path / "gone.txt").write_text("x")
        locked = path / "locked"
        locked.mkdir()
        (locked / "child.txt").write_text("y")
        locked.chmod(0o500)
        planted.append(path)
        return str(path)

    monkeypatch.setattr(os, "scandir", ordered_scandir)
    monkeypatch.setattr("vision_media.job.tempfile.mkdtemp", plant)
    _seed_completed_phases(fake_storage)
    status = JobStatus()
    try:
        run_job(_spec(fake_storage), status, work_root=work)
    finally:
        for job_dir in planted:
            locked = job_dir / "locked"
            if locked.exists():
                locked.chmod(0o700)

    assert status.snapshot() == {"state": "failed", "phase": "cleanup", "error": "cleanup failed"}
    assert planted
    assert not (planted[0] / "gone.txt").exists()
    assert (planted[0] / "locked" / "child.txt").exists()


def test_system_exit_fails_the_job_and_a_later_post_is_accepted(fake_storage: FakeStorage, tmp_path, monkeypatch):
    """SystemExit fails the job. A later post is accepted, not left behind a stuck running job.

    A BaseException skips both except clauses. completed stays false, so neither fail()
    nor finish() runs, and every later POST /jobs answers 409.
    """
    def boom(_path):
        raise SystemExit(2)

    monkeypatch.setenv("MEDIA_WORK_DIR", str(tmp_path / "work"))
    monkeypatch.setattr("vision_media.job.probe", boom)
    fake_storage.objects[BODY["sourceKey"]] = b"not-read"
    client = TestClient(create_app(secret=MEDIA_SECRET))
    body = {**BODY, "storageBaseUrl": fake_storage.url}

    assert client.post("/jobs", json=body, headers=AUTH).status_code == 202
    deadline = time.monotonic() + 2
    snap = {"state": "running", "phase": "probe"}
    while time.monotonic() < deadline:
        snap = client.get("/jobs/job1", headers=AUTH).json()
        if snap["state"] != "running":
            break
        time.sleep(0.01)

    assert snap == {"state": "failed", "phase": "probe", "error": "probe failed"}
    assert snap["state"] not in ("running", "done")
    other = client.post("/jobs", json={**body, "jobId": "job2"}, headers=AUTH)
    assert other.status_code == 202


def test_storage_close_system_exit_fails_the_job_and_a_later_post_is_accepted(
    fake_storage: FakeStorage, tmp_path, monkeypatch
):
    """SystemExit from close() fails the job. It is not published as done.

    After the body completes, close() raising BaseException used to fall through
    to finish(), so the job was done and a later post could still be blocked.
    """
    def boom(self):
        raise SystemExit(2)

    monkeypatch.setenv("MEDIA_WORK_DIR", str(tmp_path / "work"))
    monkeypatch.setattr("vision_media.job.StorageClient.close", boom)
    _seed_completed_phases(fake_storage)
    client = TestClient(create_app(secret=MEDIA_SECRET))
    body = {**BODY, "storageBaseUrl": fake_storage.url}

    assert client.post("/jobs", json=body, headers=AUTH).status_code == 202
    deadline = time.monotonic() + 2
    snap = {"state": "running"}
    while time.monotonic() < deadline:
        snap = client.get("/jobs/job1", headers=AUTH).json()
        if snap["state"] != "running":
            break
        time.sleep(0.01)

    assert snap == {"state": "failed", "phase": "cleanup", "error": "cleanup failed"}
    assert snap["state"] != "done"
    other = client.post("/jobs", json={**body, "jobId": "job2"}, headers=AUTH)
    assert other.status_code == 202


def test_storage_constructor_failure_fails_the_job_and_removes_the_work_dir(
    fake_storage: FakeStorage, tmp_path, monkeypatch
):
    """A failure while opening storage is a failed job, and the work directory is removed.

    StorageClient() is built before the try. If it raises, the directory from
    mkdtemp is leaked and the job stays running.
    """
    def boom(self, _base_url, _token):
        raise RuntimeError("secret-ctor /tmp/token-file")

    monkeypatch.setattr("vision_media.job.StorageClient.__init__", boom)
    status = JobStatus()
    try:
        run_job(_spec(fake_storage), status, work_root=tmp_path / "work")
    except RuntimeError:
        pass

    snap = status.snapshot()
    assert snap == {"state": "failed", "phase": "probe", "error": "probe failed"}
    assert "secret-ctor" not in str(snap)
    assert "token-file" not in str(snap)
    assert list((tmp_path / "work").iterdir()) == []


def test_media_warm_ocr_triggers_background_engine_load(monkeypatch):
    called = threading.Event()

    def fake_get_engine():
        called.set()
        return object()

    monkeypatch.setenv("MEDIA_WARM_OCR", "1")
    monkeypatch.setattr("vision_media.ocr.get_engine", fake_get_engine)
    client = TestClient(create_app(secret=MEDIA_SECRET))
    assert client.get("/healthz").json() == {"ok": True}
    assert called.wait(timeout=2.0)
