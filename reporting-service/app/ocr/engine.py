"""The OCR engine: PaddleOCR on CPU, loaded lazily once per process."""

from __future__ import annotations

import os
import threading
from typing import Any, Protocol

import numpy as np

from .errors import OcrUnavailable
from .lines import RawOcr


class OcrEngine(Protocol):
    def run(self, image: np.ndarray) -> list[RawOcr]: ...


class PaddleEngine:
    """PaddleOCR 3.x on CPU with the models baked into the image (no runtime downloads)."""

    def __init__(self) -> None:
        try:
            from paddleocr import PaddleOCR  # type: ignore[import-not-found]
        except Exception as e:  # noqa: BLE001
            raise OcrUnavailable("paddleocr is not installed") from e
        det = os.environ.get("OCR_DET_MODEL", "PP-OCRv5_mobile_det")
        rec = os.environ.get("OCR_REC_MODEL", "en_PP-OCRv5_mobile_rec")
        kwargs: dict[str, Any] = {
            "text_detection_model_name": det,
            "text_recognition_model_name": rec,
            "use_doc_orientation_classify": False,
            "use_doc_unwarping": False,
            "use_textline_orientation": False,
            "cpu_threads": int(os.environ.get("OCR_CPU_THREADS", "2")),
        }
        cache = os.environ.get("PADDLE_PDX_CACHE_HOME")
        if cache:
            for key, name in (("text_detection_model_dir", det), ("text_recognition_model_dir", rec)):
                path = os.path.join(cache, "official_models", name)
                if os.path.isdir(path):
                    kwargs[key] = path
        try:
            self._ocr = PaddleOCR(**kwargs)
        except Exception as e:  # noqa: BLE001
            raise OcrUnavailable("OCR models failed to load") from e
        self._lock = threading.Lock()  # a predictor instance is not thread-safe

    def run(self, image: np.ndarray) -> list[RawOcr]:
        with self._lock:
            results = self._ocr.predict(image)
        out: list[RawOcr] = []
        for res in results or []:
            data = res.get("res", res) if hasattr(res, "get") else res
            texts, scores = _seq(data.get("rec_texts")), _seq(data.get("rec_scores"))
            boxes = _seq(data.get("rec_polys")) or _seq(data.get("rec_boxes"))
            # strict=False: if the engine ever returns uneven lists, keep the complete triples only.
            for b, t, s in zip(boxes, texts, scores, strict=False):
                out.append((b, str(t), float(s)))
        return out


def _seq(x: Any) -> list[Any]:
    return [] if x is None else list(x)


_engine: OcrEngine | None = None
_engine_lock = threading.Lock()


def get_engine() -> OcrEngine:
    global _engine
    if _engine is None:
        with _engine_lock:
            if _engine is None:
                _engine = PaddleEngine()
    return _engine


def set_engine(engine: OcrEngine | None) -> None:
    """Test hook: inject a fake engine (None restores lazy PaddleOCR loading)."""
    global _engine
    _engine = engine
