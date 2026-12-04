"""Client for the Worker's internal storage endpoints: GET/PUT {base}/internal/storage/{key}, bearer auth."""

from __future__ import annotations

import logging
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import TypeVar
from urllib.parse import quote

import httpx

from .tools import SafeError

log = logging.getLogger("vision_media")

MAX_PUT_BYTES = 100 * 1024 * 1024
MAX_GET_BYTES = 10 * 1024 * 1024  # for get_bytes (small JSON documents only)
CHUNK = 1024 * 1024
ATTEMPTS = 3
BACKOFF_S = 0.5

T = TypeVar("T")


class StorageError(SafeError):
    pass


class ObjectNotFound(StorageError):
    def __init__(self) -> None:
        super().__init__("storage error: object not found")


class _Transient(Exception):
    """Retry-able failure (network error or 5xx)."""


def _check(response: httpx.Response) -> None:
    if response.status_code >= 500:
        raise _Transient(response.status_code)
    if response.status_code == 404:
        raise ObjectNotFound
    if not response.is_success:
        raise StorageError(f"storage error: rejected ({response.status_code})")


def send_callback(base_url: str, token: str, state: str) -> None:
    """Best-effort completion notification so Cloudflare Workflows wakes in milliseconds."""
    url = base_url.rstrip("/") + "/internal/media/callback"
    try:
        with httpx.Client(
            timeout=5.0,
            follow_redirects=False,  # never forward the bearer token to another host
            headers={"Authorization": f"Bearer {token}"},
        ) as client:
            client.post(url, json={"state": state})
    except Exception:
        # Polling fallback handles missed callbacks cleanly.
        pass


class StorageClient:
    def __init__(self, base_url: str, token: str) -> None:
        self._base = base_url.rstrip("/") + "/internal/storage/"
        self._client = httpx.Client(
            timeout=httpx.Timeout(30.0, read=300.0, write=300.0),
            limits=httpx.Limits(max_connections=16, max_keepalive_connections=16),
            follow_redirects=False,  # never forward the bearer token to another host
            headers={"Authorization": f"Bearer {token}"},
        )

    def close(self) -> None:
        self._client.close()

    def _url(self, key: str) -> str:
        return self._base + quote(key, safe="/")

    @staticmethod
    def _retrying(attempt: Callable[[], T]) -> T:
        for n in range(ATTEMPTS):
            try:
                return attempt()
            except (_Transient, httpx.TransportError) as exc:
                log.warning("storage attempt %d/%d failed: %s", n + 1, ATTEMPTS, type(exc).__name__)
                if n + 1 < ATTEMPTS:
                    time.sleep(BACKOFF_S * 2**n)
        raise StorageError("storage error: unavailable")

    def exists(self, key: str) -> bool:
        def attempt() -> bool:
            with self._client.stream("GET", self._url(key)) as r:  # body is not read
                if r.status_code == 404:
                    return False
                _check(r)
                return True

        return self._retrying(attempt)

    def get_bytes(self, key: str) -> bytes:
        def attempt() -> bytes:
            with self._client.stream("GET", self._url(key)) as r:
                _check(r)
                body = b""
                for chunk in r.iter_bytes(CHUNK):
                    body += chunk
                    if len(body) > MAX_GET_BYTES:
                        raise StorageError("storage error: object too large")
                return body

        return self._retrying(attempt)

    def download(self, key: str, dest: Path) -> None:
        """Stream an object to disk (never held in memory)."""

        def attempt() -> None:
            with self._client.stream("GET", self._url(key)) as r:
                _check(r)
                with dest.open("wb") as f:
                    for chunk in r.iter_bytes(CHUNK):
                        f.write(chunk)

        self._retrying(attempt)

    def put_bytes(self, key: str, data: bytes, content_type: str = "application/octet-stream") -> None:
        def attempt() -> None:
            _check(self._client.put(self._url(key), content=data, headers={"Content-Type": content_type}))

        self._retrying(attempt)

    def put_file(self, key: str, path: Path, content_type: str = "application/octet-stream") -> None:
        size = path.stat().st_size
        if size > MAX_PUT_BYTES:
            raise StorageError("storage error: output too large")

        def chunks() -> Iterator[bytes]:
            with path.open("rb") as f:
                while block := f.read(CHUNK):
                    yield block

        def attempt() -> None:
            headers = {"Content-Type": content_type, "Content-Length": str(size)}
            _check(self._client.put(self._url(key), content=chunks(), headers=headers))

        self._retrying(attempt)
