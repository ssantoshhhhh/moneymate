"""Errors raised by the OCR pipeline (mapped to HTTP status codes in main.py)."""


class ImageError(ValueError):
    """The upload is not a decodable JPEG/PNG/WEBP image."""


class OcrUnavailable(RuntimeError):
    """The OCR engine (PaddleOCR) is not installed or failed to load."""
