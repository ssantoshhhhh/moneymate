"""OCR output as positioned text lines, in reading order."""

from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass
from statistics import median
from typing import Any

import numpy as np


@dataclass(frozen=True)
class OcrLine:
    text: str
    score: float
    x0: float
    y0: float
    x1: float
    y1: float

    @property
    def cy(self) -> float:
        return (self.y0 + self.y1) / 2

    @property
    def cx(self) -> float:
        return (self.x0 + self.x1) / 2

    @property
    def h(self) -> float:
        return max(1.0, self.y1 - self.y0)


RawOcr = tuple[Any, str, float]  # (bbox, text, score) - bbox: 4 points or [x0, y0, x1, y1]


def _bbox(b: Any) -> tuple[float, float, float, float]:
    arr = np.asarray(b, dtype=float).reshape(-1)
    if arr.size == 4:
        x0, y0, x1, y1 = arr.tolist()
    elif arr.size >= 8 and arr.size % 2 == 0:
        pts = arr.reshape(-1, 2)
        x0, y0 = pts.min(axis=0).tolist()
        x1, y1 = pts.max(axis=0).tolist()
    else:
        raise ValueError("unsupported bounding box")
    return min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1)


def to_lines(raw: Iterable[RawOcr], min_score: float = 0.3) -> list[OcrLine]:
    """Normalise OCR output and sort it into reading order (rows top to bottom, left to right)."""
    lines: list[OcrLine] = []
    for bbox, text, score in raw:
        t = re.sub(r"\s+", " ", str(text or "")).strip()
        if not t or float(score) < min_score:
            continue
        x0, y0, x1, y1 = _bbox(bbox)
        lines.append(OcrLine(t, float(score), x0, y0, x1, y1))
    if not lines:
        return []
    tol = 0.5 * median(ln.h for ln in lines)
    rows: list[list[OcrLine]] = []
    for ln in sorted(lines, key=lambda ln: ln.cy):
        if rows and abs(ln.cy - sum(x.cy for x in rows[-1]) / len(rows[-1])) <= tol:
            rows[-1].append(ln)
        else:
            rows.append([ln])
    return [ln for row in rows for ln in sorted(row, key=lambda ln: ln.x0)]


def same_row(a: OcrLine, b: OcrLine) -> bool:
    overlap = min(a.y1, b.y1) - max(a.y0, b.y0)
    return overlap >= 0.5 * min(a.h, b.h) or abs(a.cy - b.cy) <= 0.35 * max(a.h, b.h)
