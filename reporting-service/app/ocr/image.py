"""In-memory image decoding and receipt preprocessing (grayscale, deskew, contrast)."""

from __future__ import annotations

import math

import cv2
import numpy as np

from .errors import ImageError

MAX_OCR_SIDE = 2400  # downscale larger photos: faster, and OCR gains nothing
MIN_IMAGE_SIDE = 32
MAX_DESKEW_DEGREES = 10.0


def sniff_image(data: bytes) -> str | None:
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


def decode_image(data: bytes) -> np.ndarray:
    """Decode strictly in memory (np.frombuffer + cv2.imdecode); nothing touches the filesystem."""
    if sniff_image(data) is None:
        raise ImageError("unsupported image type")
    try:
        img = cv2.imdecode(np.frombuffer(data, dtype=np.uint8), cv2.IMREAD_COLOR)
    except cv2.error:
        img = None
    if img is None or img.ndim != 3:
        raise ImageError("unreadable image")
    h, w = img.shape[:2]
    if min(h, w) < MIN_IMAGE_SIDE:
        raise ImageError("image too small")
    scale = MAX_OCR_SIDE / max(h, w)
    if scale < 1:
        img = cv2.resize(img, (round(w * scale), round(h * scale)), interpolation=cv2.INTER_AREA)
    return img


def estimate_skew(gray: np.ndarray) -> float:
    """Dominant text-line angle in degrees (positive = lines run down to the right)."""
    h, w = gray.shape[:2]
    binary = cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 31, 15)
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (max(9, w // 50), 3))
    blobs = cv2.dilate(binary, kernel, iterations=1)
    contours, _ = cv2.findContours(blobs, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    angles: list[float] = []
    weights: list[float] = []
    for c in contours:
        x, y, cw, ch = cv2.boundingRect(c)
        if cw < 0.15 * w or cw < 3 * ch:
            continue  # only long, thin blobs are text lines
        vx, vy, _, _ = cv2.fitLine(c, cv2.DIST_L2, 0, 0.01, 0.01).reshape(-1).tolist()
        a = math.degrees(math.atan2(vy, vx))
        if a > 90:
            a -= 180
        elif a < -90:
            a += 180
        if abs(a) <= 45:
            angles.append(a)
            weights.append(cw)
    if not angles:
        return 0.0
    order = np.argsort(angles)
    cum = np.cumsum(np.asarray(weights)[order])
    return float(np.asarray(angles)[order][int(np.searchsorted(cum, cum[-1] / 2))])  # weighted median


def rotate(gray: np.ndarray, degrees: float) -> np.ndarray:
    h, w = gray.shape[:2]
    m = cv2.getRotationMatrix2D((w / 2, h / 2), degrees, 1.0)
    return cv2.warpAffine(gray, m, (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)


def preprocess_receipt(img: np.ndarray) -> np.ndarray:
    """Grayscale -> upscale small photos -> gentle deskew -> adaptive contrast (CLAHE)."""
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY) if img.ndim == 3 else img
    h, w = gray.shape[:2]
    if max(h, w) < 1200:
        f = 1200 / max(h, w)
        gray = cv2.resize(gray, (round(w * f), round(h * f)), interpolation=cv2.INTER_CUBIC)
    angle = estimate_skew(gray)
    if 0.5 <= abs(angle) <= MAX_DESKEW_DEGREES:
        gray = rotate(gray, angle)
    gray = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8)).apply(gray)
    return cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)
