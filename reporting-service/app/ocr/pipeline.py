"""One image in, one OcrReceiptResponse out."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import date

from ..models import OcrReceiptResponse
from . import engine as engines
from .classify import classify
from .image import decode_image, preprocess_receipt
from .lines import OcrLine, to_lines
from .numbers import money_str
from .receipt import parse_receipt
from .result import Parsed
from .upi import parse_upi


def _response(p: Parsed, lines: Sequence[OcrLine]) -> OcrReceiptResponse:
    return OcrReceiptResponse(
        detected_kind=p.kind,
        amount=money_str(p.amount),
        currency=p.currency,
        type=p.type if p.kind != "unknown" else None,
        merchant=p.merchant,
        date=p.date.isoformat() if p.date else None,
        date_text=p.date_text,
        reference=p.reference,
        utr=p.utr,
        tax_amount=money_str(p.tax_amount),
        payment_method=p.payment_method,
        confidence=round(max(0.0, min(1.0, p.confidence)), 3),
        notes=p.notes[:10],
        raw_text="\n".join(ln.text for ln in lines)[:5000],
        line_count=len(lines),
    )


def read_lines(lines: Sequence[OcrLine], today: date) -> Parsed:
    """Classify OCR lines and run the matching parser (no image work)."""
    kind = classify(lines)
    if kind == "upi_screenshot":
        return parse_upi(lines, today)
    return parse_receipt(lines, today)


def read_receipt(data: bytes, today: date | None = None, engine: engines.OcrEngine | None = None) -> OcrReceiptResponse:
    """Full pipeline for one image. Raises ImageError / OcrUnavailable."""
    today = today or date.today()
    img = decode_image(data)
    eng = engine or engines.get_engine()
    lines = to_lines(eng.run(img))
    if not lines:
        return _response(Parsed(kind="unknown"), lines)
    if classify(lines) == "upi_screenshot":
        return _response(parse_upi(lines, today), lines)

    # Branch B: a photo of paper. Clean it up and read it again.
    pre_lines = to_lines(eng.run(preprocess_receipt(img)))
    parsed = read_lines(pre_lines, today) if pre_lines else Parsed(kind="unknown")
    used = pre_lines
    if parsed.amount is None:
        fallback = read_lines(lines, today)
        if fallback.amount is not None or parsed.kind == "unknown":
            parsed, used = fallback, lines
    return _response(parsed, used)
