"""Local, deterministic reading of payment screenshots and paper receipts.

Pipeline (no language model, no network):

    bytes --decode in memory--> image --PaddleOCR--> (bbox, text, score) lines
          --classify--> Branch A: UPI screenshot parser          (upi.py)
                        Branch B: OpenCV preprocessing -> OCR again -> receipt parser (receipt.py)

Modules: image (decode/preprocess) · engine (PaddleOCR) · lines (positioned text)
· numbers / dates (value parsing) · classify · upi · receipt · result · pipeline.

Privacy rules (enforced by construction, see tests):
  * images are decoded with numpy/cv2 straight from the request bytes and are
    never written to disk or /tmp;
  * nothing in this package logs; callers may log only counts and timings,
    never image bytes, OCR text, merchants or amounts.

The parsers are pure functions over OCR lines, so they are unit-tested with
hand-written (bbox, text, score) tuples and no real photos.
"""

import os

# Refuse decompression bombs before OpenCV (imported by submodules) allocates the bitmap.
os.environ.setdefault("OPENCV_IO_MAX_IMAGE_PIXELS", str(50_000_000))

from .errors import ImageError, OcrUnavailable  # noqa: E402
from .pipeline import read_lines, read_receipt  # noqa: E402

__all__ = ["ImageError", "OcrUnavailable", "read_lines", "read_receipt"]
