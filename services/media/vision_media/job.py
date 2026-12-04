"""Job orchestration: run media phases with parallelism, concurrent R2 uploads, checkpoints, and callback wakeups."""

from __future__ import annotations

import json
import logging
import os
import shutil
import tempfile
import threading
from collections import OrderedDict
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

from .checkpoints import Checkpoints
from .keyframes import Keyframe, extract_keyframes
from .ocr import ocr_images_parallel
from .probe import ProbeResult, probe
from .storage import StorageClient, send_callback
from .tools import SafeError
from .transcode import extract_audio_chunks, extract_poster, transcode_hls

log = logging.getLogger("vision_media")

PHASES = ("probe", "transcode", "audio", "keyframes", "ocr")
_PHASE_ORDER = {name: i for i, name in enumerate(PHASES)}
MAX_HISTORY = 50
UPLOAD_WORKERS = 12

_CONTENT_TYPES = {
    ".m3u8": "application/vnd.apple.mpegurl",
    ".ts": "video/mp2t",
    ".jpg": "image/jpeg",
    ".mp3": "audio/mpeg",
    ".json": "application/json",
}


@dataclass(frozen=True)
class JobSpec:
    job_id: str
    version_id: str
    source_key: str
    output_prefix: str
    storage_base_url: str
    token: str = field(repr=False)  # storage bearer token: never logged, never reported
    run_id: str | None = None


class JobStatus:
    """Thread-safe job state: written by worker threads, read by the API."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.state: Literal["running", "done", "failed"] = "running"
        self.phase = PHASES[0]
        self.error: str | None = None
        self.phases_run: list[str] = []  # phases that actually executed (not skipped via checkpoint)

    def set_phase(self, phase: str) -> None:
        with self._lock:
            self.phase = phase

    def ran(self, phase: str) -> None:
        with self._lock:
            if phase not in self.phases_run:
                self.phases_run.append(phase)
                self.phases_run.sort(key=lambda p: _PHASE_ORDER.get(p, 99))

    def finish(self) -> None:
        with self._lock:
            self.state, self.phase = "done", "done"

    def fail(self, phase: str, error: str) -> None:
        with self._lock:
            self.state, self.phase, self.error = "failed", phase, error

    def snapshot(self) -> dict[str, str]:
        with self._lock:
            out = {"state": self.state, "phase": self.phase}
            if self.error is not None:
                out["error"] = self.error
            return out


class _PhaseError(Exception):
    """Wraps a phase failure with the phase name so parallel tracks report the exact failing phase."""

    def __init__(self, phase: str, exc: BaseException) -> None:
        super().__init__(phase)
        self.phase = phase
        self.exc = exc


def _content_type(path: str) -> str:
    return _CONTENT_TYPES.get(Path(path).suffix, "application/octet-stream")


class _JobRun:
    def __init__(self, spec: JobSpec, status: JobStatus, storage: StorageClient, workdir: Path) -> None:
        self.spec = spec
        self.status = status
        self.storage = storage
        self.checkpoints = Checkpoints(storage, spec.output_prefix)
        self.out = workdir / "out"
        self.out.mkdir()
        self._source = workdir / "source"
        self._source_ready = False
        self._source_lock = threading.Lock()
        self.info: ProbeResult | None = None

    def key(self, relative: str) -> str:
        return self.spec.output_prefix + relative

    def source(self) -> Path:
        """Download the source once on first need (thread-safe across parallel phases)."""
        with self._source_lock:
            if not self._source_ready:
                self.storage.download(self.spec.source_key, self._source)
                self._source_ready = True
            return self._source

    def upload(self, relative: str, path: Path) -> None:
        self.storage.put_file(self.key(relative), path, _content_type(relative))

    def upload_many(self, items: list[tuple[str, Path]]) -> None:
        if not items:
            return
        if len(items) == 1:
            self.upload(*items[0])
            return
        with ThreadPoolExecutor(max_workers=min(UPLOAD_WORKERS, len(items))) as pool:
            futures = [pool.submit(self.upload, rel, path) for rel, path in items]
            for fut in futures:
                fut.result()

    def phase(self, name: str, work: Callable[[], dict[str, Any]]) -> dict[str, Any]:
        self.status.set_phase(name)
        try:
            done = self.checkpoints.load(name)
            if done is not None:
                return done
            result = work()
            self.checkpoints.save(name, result)
            self.status.ran(name)
            return result
        except BaseException as exc:
            raise _PhaseError(name, exc) from exc

    # -- phases ------------------------------------------------------------------------

    def probe(self) -> dict[str, Any]:
        return probe(self.source()).to_dict()

    def transcode(self) -> dict[str, Any]:
        assert self.info is not None
        src = self.source()
        hls = self.out / "hls"
        renditions = transcode_hls(src, self.info, hls)
        poster = self.out / "poster.jpg"
        extract_poster(src, self.info, poster)

        # Preserve strict HLS publish order while saturating network concurrency:
        # 1) all media segments + poster in parallel, 2) rendition playlists in parallel, 3) master playlist last.
        segments: list[tuple[str, Path]] = []
        playlists: list[tuple[str, Path]] = []
        master: tuple[str, Path] | None = None
        for path in sorted(p for p in hls.rglob("*") if p.is_file()):
            rel = f"hls/{path.relative_to(hls).as_posix()}"
            if path.name == "master.m3u8":
                master = (rel, path)
            elif path.suffix == ".m3u8":
                playlists.append((rel, path))
            else:
                segments.append((rel, path))
        segments.append(("poster.jpg", poster))
        self.upload_many(segments)
        self.upload_many(playlists)
        if master is not None:
            self.upload(*master)

        return {
            "renditions": [
                {
                    "name": r.name,
                    "width": r.width,
                    "height": r.height,
                    "bandwidth": r.bandwidth,
                    "playlistKey": f"hls/{r.name}/index.m3u8",
                }
                for r in renditions
            ],
            "posterKey": "poster.jpg",
        }

    def audio(self) -> dict[str, Any]:
        assert self.info is not None
        chunks = extract_audio_chunks(self.source(), self.info, self.out / "audio") if self.info.has_audio else []
        self.upload_many([(f"analysis/audio/{c.index}.mp3", c.path) for c in chunks])
        return {
            "chunks": [
                {"key": f"analysis/audio/{c.index}.mp3", "startMs": c.start_ms, "endMs": c.end_ms} for c in chunks
            ]
        }

    def keyframes(self) -> dict[str, Any]:
        assert self.info is not None
        frames: list[Keyframe] = extract_keyframes(self.source(), self.info, self.out / "frames")
        self.upload_many([(f"frames/{f.path.name}", f.path) for f in frames])
        return {"frames": [{"key": f"frames/{f.path.name}", "ms": f.ms} for f in frames]}

    def ocr(self, keyframes: dict[str, Any]) -> dict[str, Any]:
        frames_dir = self.out / "frames"
        frames_dir.mkdir(exist_ok=True)
        frame_entries = keyframes["frames"]
        locals_list: list[Path] = [frames_dir / Path(f["key"]).name for f in frame_entries]
        missing = [
            (self.key(frame["key"]), local)
            for frame, local in zip(frame_entries, locals_list, strict=True)
            if not local.exists()
        ]
        if missing:
            with ThreadPoolExecutor(max_workers=min(UPLOAD_WORKERS, len(missing))) as pool:
                futs = [pool.submit(self.storage.download, k, dest) for k, dest in missing]
                for fut in futs:
                    fut.result()

        results = ocr_images_parallel(locals_list)
        return {
            "frames": [
                {**frame, "ocr": lines}
                for frame, lines in zip(frame_entries, results, strict=True)
            ]
        }

    # -- result ------------------------------------------------------------------------

    def media_json(self, transcode: dict[str, Any], audio: dict[str, Any], ocr: dict[str, Any]) -> bytes:
        assert self.info is not None
        full = self.key
        media = {
            "durationMs": self.info.duration_ms,
            "width": self.info.width,
            "height": self.info.height,
            "hasAudio": self.info.has_audio,
            "renditions": [{**r, "playlistKey": full(r["playlistKey"])} for r in transcode["renditions"]],
            "posterKey": full(transcode["posterKey"]),
            "audioChunks": [{**c, "key": full(c["key"])} for c in audio["chunks"]],
            "frames": [{**f, "key": full(f["key"])} for f in ocr["frames"]],
        }
        return json.dumps(media, separators=(",", ":")).encode()


def _remove_remaining(path: Path) -> list[BaseException]:
    """Delete whatever rmtree left after it raised. Does not call rmtree."""
    errors: list[BaseException] = []
    if not path.exists():
        return errors
    for current, dirnames, filenames in os.walk(path, topdown=False):
        directory = Path(current)
        for name in filenames:
            try:
                (directory / name).unlink()
            except OSError as exc:
                errors.append(exc)
        for name in dirnames:
            try:
                (directory / name).rmdir()
            except OSError as exc:
                errors.append(exc)
    try:
        path.rmdir()
    except OSError as exc:
        errors.append(exc)
    return errors


def run_job(
    spec: JobSpec,
    status: JobStatus,
    *,
    work_root: Path | None = None,
    storage: StorageClient | None = None,
) -> None:
    """Run every phase (skipping checkpointed ones) and record the outcome in `status`.

    Exception is recorded and swallowed. BaseException is recorded and re-raised.
    """
    phase = PHASES[0]
    root = work_root or (Path(os.environ["MEDIA_WORK_DIR"]) if os.environ.get("MEDIA_WORK_DIR") else None)
    if root is not None:
        root.mkdir(parents=True, exist_ok=True)
    workdir = Path(tempfile.mkdtemp(prefix="job-", dir=root))
    owned_storage = storage is None
    client = storage
    completed = False
    try:
        if client is None:
            client = StorageClient(spec.storage_base_url, spec.token)
        run = _JobRun(spec, status, client, workdir)
        phase = "probe"
        run.info = ProbeResult.from_dict(run.phase("probe", run.probe))

        # Run transcode, audio extraction, and keyframes->OCR concurrently once probe succeeds.
        def _keyframes_then_ocr() -> dict[str, Any]:
            kf = run.phase("keyframes", run.keyframes)
            return run.phase("ocr", lambda: run.ocr(kf))

        with ThreadPoolExecutor(max_workers=3) as pool:
            transcode_fut = pool.submit(run.phase, "transcode", run.transcode)
            audio_fut = pool.submit(run.phase, "audio", run.audio)
            ocr_fut = pool.submit(_keyframes_then_ocr)
            transcode = transcode_fut.result()
            audio = audio_fut.result()
            ocr = ocr_fut.result()

        # media.json goes last: its presence means every phase finished.
        client.put_bytes(run.key("analysis/media.json"), run.media_json(transcode, audio, ocr), "application/json")
        completed = True
    except _PhaseError as wrapped:
        phase = wrapped.phase
        exc = wrapped.exc
        if isinstance(exc, SafeError):
            log.warning("job %s failed in %s: %s", spec.job_id, phase, exc)
            status.fail(phase, str(exc))
        elif isinstance(exc, Exception):
            log.exception("job %s crashed in %s", spec.job_id, phase, exc_info=exc)
            status.fail(phase, f"{phase} failed")
        else:
            log.exception("job %s aborted in %s", spec.job_id, phase, exc_info=exc)
            status.fail(phase, f"{phase} failed")
            raise exc from None
    except SafeError as exc:
        log.warning("job %s failed in %s: %s", spec.job_id, phase, exc)
        status.fail(phase, str(exc))
    except Exception:
        log.exception("job %s crashed in %s", spec.job_id, phase)
        status.fail(phase, f"{phase} failed")
    except BaseException:
        log.exception("job %s aborted in %s", spec.job_id, phase)
        status.fail(phase, f"{phase} failed")
        raise
    finally:
        # close() is its own try so a failure there still reaches rmtree. The nested
        # finally runs rmtree even when close() raises BaseException.
        try:
            if owned_storage and client is not None:
                try:
                    client.close()
                except Exception:
                    log.exception("job %s storage close failed", spec.job_id)
                    if status.snapshot()["state"] == "running":
                        status.fail("cleanup", "cleanup failed")
                except BaseException:
                    log.exception("job %s storage close aborted", spec.job_id)
                    if status.snapshot()["state"] == "running":
                        status.fail("cleanup", "cleanup failed")
                    raise
        finally:
            # The worker is a daemon thread and is never joined, so a client can observe
            # status the moment it changes. onexc keeps walking after one entry fails.
            cleanup_errors: list[BaseException] = []

            def _record_cleanup_error(_func, _path, exc: BaseException) -> None:
                cleanup_errors.append(exc)

            try:
                shutil.rmtree(workdir, onexc=_record_cleanup_error)
            except Exception:
                cleanup_errors.append(Exception("cleanup failed"))
                # rmtree stopped before the directory was gone. A second walk uses
                # unlink and rmdir, so a raised rmtree does not leave job-* behind.
                cleanup_errors.extend(_remove_remaining(workdir))
            if cleanup_errors and status.snapshot()["state"] == "running":
                log.error("job %s cleanup failed", spec.job_id)
                status.fail("cleanup", "cleanup failed")
            elif completed and status.snapshot()["state"] == "running":
                status.finish()
            # Notify workflow AFTER status is finalized and workdir is cleaned so the
            # woken workflow immediately observes state=="done"|"failed" on GET /jobs/:id.
            final_state = status.snapshot()["state"]
            if spec.run_id and final_state in ("done", "failed"):
                send_callback(spec.storage_base_url, spec.token, final_state)


class JobManager:
    """In-memory job registry that runs one job at a time on a background thread."""

    def __init__(self, runner: Callable[[JobSpec, JobStatus], None] = run_job) -> None:
        self._runner = runner
        self._lock = threading.Lock()
        self._jobs: OrderedDict[str, JobStatus] = OrderedDict()

    def submit(self, spec: JobSpec) -> Literal["accepted", "conflict"]:
        """Start the job. Re-submitting a running/finished job id is a no-op; a failed id is retried."""
        with self._lock:
            existing = self._jobs.get(spec.job_id)
            if existing is not None and existing.state != "failed":
                return "accepted"
            if any(s.state == "running" for s in self._jobs.values()):
                return "conflict"
            status = JobStatus()
            self._jobs[spec.job_id] = status
            self._jobs.move_to_end(spec.job_id)
            while len(self._jobs) > MAX_HISTORY:
                self._jobs.popitem(last=False)
            threading.Thread(target=self._runner, args=(spec, status), name=f"job-{spec.job_id}", daemon=True).start()
            return "accepted"

    def get(self, job_id: str) -> dict[str, str]:
        with self._lock:
            status = self._jobs.get(job_id)
        return status.snapshot() if status else {"state": "unknown"}
