"""HTTP API (port 8080): POST /jobs, GET /jobs/{id}, GET /healthz."""

from __future__ import annotations

import hmac
import ipaddress
import logging
import os
import re
from typing import Annotated
from urllib.parse import urlsplit

import idna
from fastapi import Depends, FastAPI, Header, HTTPException, Path
from pydantic import AnyHttpUrl, BaseModel, Field, field_validator

from .job import JobManager, JobSpec

MIN_SECRET_LENGTH = 16
_ID = r"^[A-Za-z0-9_-]{1,64}$"
_KEY = re.compile(r"^[A-Za-z0-9._~=@+-]+(/[A-Za-z0-9._~=@+-]+)*/?$")


def _safe_key(value: str) -> str:
    if len(value) > 1024 or not _KEY.match(value) or any(part in ("..", ".") for part in value.split("/")):
        raise ValueError("invalid storage key")
    return value


def _browser_host(host: str) -> str:
    """The host spelling a browser origin uses. A trailing dot stays a different name."""
    trailing_dot = host.endswith(".")
    body = host[:-1] if trailing_dot else host
    try:
        ipaddress.ip_address(body)
        encoded = body
    except ValueError:
        try:
            encoded = idna.encode(body, uts46=True).decode("ascii")
        except idna.IDNAError:
            encoded = body
    return f"{encoded}." if trailing_dot else encoded


def _origin(value: str) -> str | None:
    """scheme://host[:port], with the default port omitted. Not an origin when the value is not http(s)."""
    parts = urlsplit(value.strip())
    host = parts.hostname
    if parts.scheme not in ("http", "https") or not host:
        return None
    host = _browser_host(host.lower())
    if ":" in host:
        host = f"[{host}]"
    port = parts.port
    if port is None or port == (443 if parts.scheme == "https" else 80):
        return f"{parts.scheme}://{host}"
    return f"{parts.scheme}://{host}:{port}"


def _allowed_storage_origins() -> set[str] | None:
    """None means the allow-list is unset and any http(s) callback is still accepted."""
    raw = os.environ.get("MEDIA_STORAGE_ORIGINS", "").strip()
    if not raw:
        return None
    return {origin for item in raw.split(",") if (origin := _origin(item))}


class JobRequest(BaseModel):
    jobId: str = Field(pattern=_ID)
    versionId: str = Field(pattern=_ID)
    sourceKey: str
    outputPrefix: str
    storageBaseUrl: AnyHttpUrl
    token: str = Field(min_length=1, max_length=4096)
    runId: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{1,100}$")

    @field_validator("sourceKey")
    @classmethod
    def _source(cls, v: str) -> str:
        if v.endswith("/"):
            raise ValueError("sourceKey must be an object key")
        return _safe_key(v)

    @field_validator("outputPrefix")
    @classmethod
    def _prefix(cls, v: str) -> str:
        if not v.endswith("/"):
            raise ValueError("outputPrefix must end with '/'")
        return _safe_key(v)

    @field_validator("storageBaseUrl")
    @classmethod
    def _storage_origin(cls, v: AnyHttpUrl) -> AnyHttpUrl:
        # The Worker sets MEDIA_STORAGE_ORIGINS to its own APP_ORIGIN. A caller who holds the
        # media secret still cannot point the job at a different host. Unset keeps local jobs working.
        allowed = _allowed_storage_origins()
        if allowed is not None and _origin(str(v)) not in allowed:
            raise ValueError("storageBaseUrl origin is not allowed")
        return v

    def to_spec(self) -> JobSpec:
        return JobSpec(
            job_id=self.jobId,
            version_id=self.versionId,
            source_key=self.sourceKey,
            output_prefix=self.outputPrefix,
            storage_base_url=str(self.storageBaseUrl),
            token=self.token,
            run_id=self.runId,
        )


def create_app(secret: str | None = None, manager: JobManager | None = None) -> FastAPI:
    """Build the app. Fails closed: without a MEDIA_SECRET of at least 16 characters it refuses to start."""
    secret = os.environ.get("MEDIA_SECRET", "") if secret is None else secret
    if len(secret) < MIN_SECRET_LENGTH:
        raise RuntimeError(f"MEDIA_SECRET must be set to at least {MIN_SECRET_LENGTH} characters")
    expected = secret.encode()
    manager = manager or JobManager()

    if not logging.getLogger().handlers:
        logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"))
    logging.getLogger("httpx").setLevel(logging.WARNING)  # request lines would carry storage URLs

    if os.environ.get("MEDIA_WARM_OCR") == "1":
        import threading

        from .ocr import get_engine

        def _warm() -> None:
            try:
                get_engine()
            except Exception:
                logging.getLogger("vision_media").warning("OCR background pre-warm failed", exc_info=True)

        threading.Thread(target=_warm, name="warm-ocr", daemon=True).start()

    def require_secret(x_media_secret: Annotated[str | None, Header()] = None) -> None:
        if x_media_secret is None or not hmac.compare_digest(x_media_secret.encode(), expected):
            raise HTTPException(status_code=401, detail="unauthorized")

    app = FastAPI(title="vision-media", docs_url=None, redoc_url=None, openapi_url=None)

    @app.get("/healthz")
    def healthz() -> dict[str, bool]:
        return {"ok": True}

    @app.post("/jobs", status_code=202, dependencies=[Depends(require_secret)])
    def create_job(body: JobRequest) -> dict[str, str]:
        if manager.submit(body.to_spec()) == "conflict":
            raise HTTPException(status_code=409, detail="another job is running")
        return {"jobId": body.jobId, "state": manager.get(body.jobId)["state"]}

    @app.get("/jobs/{job_id}", dependencies=[Depends(require_secret)])
    def get_job(job_id: Annotated[str, Path(pattern=_ID)]) -> dict[str, str]:
        return manager.get(job_id)

    return app
