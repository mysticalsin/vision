"""OCR of keyframes with RapidOCR on ONNX Runtime, fully offline and persistent across warm jobs.

`rapidocr` v3 bundles the PP-OCRv6 multilingual detector/recogniser ONNX models so the container
never downloads models at runtime. Video frames are already auto-rotated upright by ffmpeg, so the
angle classifier (`use_cls`) is disabled, and one cached ONNX Runtime engine parallelises matrix ops
internally across up to 4 CPU threads without reloading models or thrashing cache between jobs.
"""

from __future__ import annotations

import os
import threading
from functools import cache
from pathlib import Path
from typing import Any

MIN_CONFIDENCE = 0.5
MODEL_FILES = {
    "Det": "PP-OCRv6_det_small.onnx",
    "Rec": "PP-OCRv6_rec_small.onnx",
    "Cls": "ch_ppocr_mobile_v2.0_cls_mobile.onnx",
}

_engine_lock = threading.Lock()


def model_dir() -> Path:
    override = os.environ.get("MEDIA_OCR_MODEL_DIR")
    if override:
        return Path(override)
    import rapidocr

    return Path(rapidocr.__file__).parent / "models"


def model_paths() -> dict[str, Path]:
    root = model_dir()
    paths = {stage: root / name for stage, name in MODEL_FILES.items()}
    missing = [p.name for p in paths.values() if not p.is_file()]
    if missing:
        raise FileNotFoundError(f"OCR model files missing in {root}: {', '.join(missing)}")
    return paths


@cache
def get_engine() -> Any:
    from rapidocr import RapidOCR

    paths = model_paths()
    threads = max(1, min(4, os.cpu_count() or 2))
    params: dict[str, Any] = {
        "Det.model_path": str(paths["Det"]),
        "Rec.model_path": str(paths["Rec"]),
        "Cls.model_path": str(paths["Cls"]),
        "Global.use_cls": False,  # ffmpeg already auto-rotates frames upright
        "Global.log_level": "error",  # "no text found" is routine for video frames
        "Global.text_score": MIN_CONFIDENCE,
        # RapidOCR defaults to limit_type="min" (736), which upscales 960x540 frames to 1308x736.
        # Capping the longest side at 736 for box detection halves Det time while Rec still crops
        # from the full-resolution frame.
        "Det.limit_type": "max",
        "Det.limit_side_len": 736,
        "EngineConfig.onnxruntime.intra_op_num_threads": threads,
        "EngineConfig.onnxruntime.inter_op_num_threads": 1,
    }
    return RapidOCR(params=params)


def ocr_image(path: Path) -> list[dict[str, Any]]:
    """[{text, conf}] in reading order, keeping lines with confidence >= 0.5."""
    with _engine_lock:
        result = get_engine()(str(path))
    texts = result.txts or ()
    scores = result.scores or ()
    return [
        {"text": text.strip(), "conf": round(float(score), 4)}
        for text, score in zip(texts, scores, strict=True)
        if text.strip() and float(score) >= MIN_CONFIDENCE
    ]


def ocr_images_parallel(paths: list[Path]) -> list[list[dict[str, Any]]]:
    """Run OCR across frames using the cached multi-threaded ONNX engine."""
    return [ocr_image(p) for p in paths]


if __name__ == "__main__":  # image build smoke test: python -m vision_media.ocr
    import tempfile

    from PIL import Image, ImageDraw, ImageFont

    model_paths()
    with tempfile.TemporaryDirectory() as tmp:
        probe_image = Path(tmp) / "probe.png"
        img = Image.new("RGB", (480, 120), "white")
        ImageDraw.Draw(img).text((20, 30), "Vision 2026", fill="black", font=ImageFont.load_default(48))
        img.save(probe_image)
        found = " ".join(line["text"] for line in ocr_image(probe_image))  # runs det and rec
    if "Vision" not in found:
        raise SystemExit(f"OCR smoke test failed, read: {found!r}")
    print("OCR models OK, read:", found)
