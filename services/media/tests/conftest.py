"""Shared fixtures: generated media, and a local fake of the Worker's internal storage endpoints."""

from __future__ import annotations

import threading
from contextlib import contextmanager
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote

import pytest

from helpers import FIXTURE, STORAGE_TOKEN, make_clip


@pytest.fixture(scope="session")
def sample_video() -> Path:
    assert FIXTURE.exists(), "run tests/fixtures/make_fixture.sh"
    return FIXTURE


@pytest.fixture(scope="session")
def clip_720p(tmp_path_factory: pytest.TempPathFactory) -> Path:
    return make_clip(tmp_path_factory.mktemp("clips") / "clip720.mp4", width=1280, height=720)


@pytest.fixture(scope="session")
def clip_360p_silent(tmp_path_factory: pytest.TempPathFactory) -> Path:
    return make_clip(
        tmp_path_factory.mktemp("clips") / "clip360.mp4", width=640, height=360, audio=None
    )


@dataclass
class FakeStorage:
    url: str
    token: str
    objects: dict[str, bytes] = field(default_factory=dict)
    requests: list[tuple[str, str]] = field(default_factory=list)
    callbacks: list[bytes] = field(default_factory=list)
    lock: threading.Lock = field(default_factory=threading.Lock)

    def calls(self, method: str) -> list[str]:
        return [key for m, key in self.requests if m == method]


def _handler_for(state: FakeStorage) -> type[BaseHTTPRequestHandler]:
    prefix = "/internal/storage/"
    callback_path = "/internal/media/callback"

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *_args: object) -> None:  # keep test output pristine
            pass

        def _key(self) -> str | None:
            if self.headers.get("Authorization") != f"Bearer {state.token}":
                self._reply(401, b"")
                return None
            if not self.path.startswith(prefix):
                self._reply(404, b"")
                return None
            return unquote(self.path[len(prefix) :])

        def _reply(self, status: int, body: bytes) -> None:
            self.send_response(status)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self) -> None:  # noqa: N802
            key = self._key()
            if key is None:
                return
            with state.lock:
                state.requests.append(("GET", key))
                body = state.objects.get(key)
            if body is None:
                self._reply(404, b"")
            else:
                self._reply(200, body)

        def do_PUT(self) -> None:  # noqa: N802
            key = self._key()
            if key is None:
                return
            length = int(self.headers.get("Content-Length", "0"))
            body = self.rfile.read(length)
            with state.lock:
                state.requests.append(("PUT", key))
                state.objects[key] = body
            self._reply(200, b"")

        def do_POST(self) -> None:  # noqa: N802
            if self.headers.get("Authorization") != f"Bearer {state.token}":
                self._reply(401, b"")
                return
            if self.path != callback_path:
                self._reply(404, b"")
                return
            length = int(self.headers.get("Content-Length", "0"))
            body = self.rfile.read(length)
            with state.lock:
                state.callbacks.append(body)
            self._reply(204, b"")

    return Handler


@contextmanager
def serve_fake_storage():
    state = FakeStorage(url="", token=STORAGE_TOKEN)
    server = ThreadingHTTPServer(("127.0.0.1", 0), _handler_for(state))
    state.url = f"http://127.0.0.1:{server.server_address[1]}"
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield state
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


@pytest.fixture
def fake_storage():
    with serve_fake_storage() as state:
        yield state
