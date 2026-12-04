# Vision media service. Build for the container platform's architecture:
#   docker build --platform linux/amd64 -t vision-media services/media
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    UV_PYTHON=/usr/local/bin/python \
    UV_PYTHON_DOWNLOADS=never \
    UV_LINK_MODE=copy \
    PATH=/app/.venv/bin:$PATH \
    HOME=/tmp \
    MEDIA_WORK_DIR=/tmp/vision-media \
    MEDIA_OCR_MODEL_DIR=/opt/ocr-models \
    MEDIA_WARM_OCR=1

# ffmpeg/ffprobe (libx264, aac, libmp3lame) + the shared libraries OpenCV needs on a slim image.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg libgl1 libglib2.0-0 \
 && rm -rf /var/lib/apt/lists/*

RUN pip install uv==0.12.17

WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev

# OCR models are baked into the image: the rapidocr wheel ships the PP-OCRv6 det/rec and angle-classifier ONNX
# files; copy them to a fixed directory that the service is pointed at (MEDIA_OCR_MODEL_DIR). Nothing is
# downloaded at runtime.
RUN mkdir -p /opt/ocr-models \
 && cp /app/.venv/lib/python3.12/site-packages/rapidocr/models/*.onnx /opt/ocr-models/

COPY vision_media ./vision_media

# Build-time smoke test: fails the build if a model file is missing or does not load.
RUN python -m vision_media.ocr

RUN useradd --system --uid 10001 --no-create-home vision \
 && mkdir -p "$MEDIA_WORK_DIR" \
 && chown vision "$MEDIA_WORK_DIR"
USER vision

# MEDIA_SECRET (>= 16 chars) must be provided at runtime; the service refuses to start without it.
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8080/healthz', timeout=2).status == 200 else 1)"
CMD ["uvicorn", "vision_media.app:create_app", "--factory", "--host", "0.0.0.0", "--port", "8080"]
