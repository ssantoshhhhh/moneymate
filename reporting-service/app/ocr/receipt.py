"""Branch B: photos of paper receipts - TOTAL labels matched to the amount on the same row."""

from __future__ import annotations

import re
from collections.abc import Sequence
from datetime import date
from decimal import Decimal
from typing import Literal

from .classify import classify
from .dates import find_date
from .lines import OcrLine, same_row
from .numbers import CURRENCY, find_amounts
from .result import Parsed, clean_name

_TOTAL_LABELS: list[tuple[int, re.Pattern[str]]] = [
    (
        3,
        re.compile(
            r"\bgrand\s*total\b|\bnet\s*(?:amount|amt|total|payable|bill)\b|\b(?:amount|amt)\s*payable\b|"
            r"\btotal\s*payable\b|\bbill\s*amount\b|\bamount\s*due\b|\bto\s*pay\b",
            re.I,
        ),
    ),
    (2, re.compile(r"\btotal\s*(?:amount|amt|rs\.?|inr|₹|value|bill)\b|\bfinal\s*(?:amount|total)\b", re.I)),
    (1, re.compile(r"\btotal\b", re.I)),
]
_NOT_TOTAL = re.compile(
    r"\bsub\s*-?\s*total\b|\btotal\s*(?:qty|quantity|items?|item\s*count|tax|gst|cgst|sgst|discount|savings?|saved|"
    r"no\.?|weight|mrp)\b|\b(?:items?|qty)\s*total\b|\byou\s+saved\b",
    re.I,
)
_TAX_TOTAL = re.compile(r"\btotal\s*(?:tax|gst)\b|\b(?:tax|gst)\s*(?:amount|amt|total)\b", re.I)
_TAX_PARTS = [re.compile(p, re.I) for p in (r"\bcgst\b", r"\b[su]t?gst\b", r"\bigst\b")]
_MERCHANT_NOISE = re.compile(
    r"\b(?:gstin|gst|invoice|bill|tax|date|time|ph|phone|tel|mob(?:ile)?|www|http|cin|fssai|road|rd|street|"
    r"nagar|near|opp|floor|shop\s*no|plot|sector|pin|receipt|cash\s*memo|thank|table|order|kot|token|"
    r"cashier|counter|customer|duplicate|original|copy|estimate)\b",
    re.I,
)


def _label_key(text: str) -> str:
    """Lower-case text with digit look-alikes turned back into letters, for label matching only."""
    return text.lower().replace("0", "o").replace("1", "l").replace("|", "l").replace("5", "s")


def _row_amount(lines: Sequence[OcrLine], label: OcrLine) -> tuple[Decimal | None, float, bool]:
    """Rightmost amount on the label's row; falls back to an amount inside the label box itself."""
    row = [
        ln
        for ln in lines
        if ln is not label and same_row(ln, label) and ln.cx > label.x1 - 0.25 * (label.x1 - label.x0)
    ]
    for ln in sorted(row, key=lambda ln: ln.x1, reverse=True):
        hits = find_amounts(ln.text)
        if hits:
            return hits[-1].value, ln.score, True
    hits = find_amounts(label.text)
    if hits and hits[-1].start > 0:
        return hits[-1].value, label.score, False
    return None, 0.0, False


def receipt_total(lines: Sequence[OcrLine]) -> tuple[Decimal | None, float]:
    """Match TOTAL-style labels with the rightmost numeric box on the same horizontal row."""
    best: tuple[int, float, Decimal, float] | None = None  # (priority, cy, value, confidence)
    for ln in lines:
        key = _label_key(ln.text)
        if _NOT_TOTAL.search(key):
            continue
        prio = next((p for p, rx in _TOTAL_LABELS if rx.search(key)), 0)
        if not prio:
            continue
        value, score, on_row = _row_amount(lines, ln)
        if value is None:
            continue
        conf = min(ln.score, score) * {3: 1.0, 2: 0.95, 1: 0.85}[prio] * (1.0 if on_row else 0.95)
        if best is None or (prio, ln.cy) > (best[0], best[1]):
            best = (prio, ln.cy, value, conf)
    return (best[2], best[3]) if best else (None, 0.0)


def receipt_merchant(lines: Sequence[OcrLine]) -> str | None:
    """The most prominent name-like line near the top of the receipt."""
    if not lines:
        return None
    top, bottom = min(ln.y0 for ln in lines), max(ln.y1 for ln in lines)
    limit = top + 0.3 * (bottom - top)
    best: tuple[float, str] | None = None
    for i, ln in enumerate(lines[:12]):
        if ln.y0 > limit and i >= 3:
            continue
        text = re.sub(r"^\s*welcome\s+to\s+", "", ln.text, flags=re.I)
        if _MERCHANT_NOISE.search(text) or re.search(r"\d{5,}", text):
            continue
        name = clean_name(text)
        if not name or len(name) < 3:
            continue
        score = ln.h * ln.score * (1.15 if i == 0 else 1.0)
        if best is None or score > best[0]:
            best = (score, name)
    return best[1] if best else None


def receipt_tax(lines: Sequence[OcrLine], total: Decimal | None) -> Decimal | None:
    tax: Decimal | None = None
    for ln in lines:
        if _TAX_TOTAL.search(_label_key(ln.text)):
            tax = _row_amount(lines, ln)[0]
            break
    if tax is None:
        parts = []
        for rx in _TAX_PARTS:
            rows = [ln for ln in lines if rx.search(_label_key(ln.text))]
            if len(rows) == 1:
                v = _row_amount(lines, rows[0])[0]
                if v is not None:
                    parts.append(v)
        tax = sum(parts, Decimal(0)) if parts else None
    if tax is None or total is None or tax >= total:
        return None
    return tax


def receipt_payment_method(text: str) -> Literal["UPI", "CASH", "DEBIT_CARD", "CREDIT_CARD"] | None:
    if re.search(r"\bupi\b|phone\s?pe|google\s*pay|\bg\s?pay\b|\bpaytm\b|\bbhim\b", text, re.I):
        return "UPI"
    if re.search(r"\bcredit\s*card\b", text, re.I):
        return "CREDIT_CARD"
    if re.search(r"\bdebit\s*card\b", text, re.I):
        return "DEBIT_CARD"
    if re.search(r"\bcash\b(?!\s*memo)", text, re.I):
        return "CASH"
    return None


def parse_receipt(lines: Sequence[OcrLine], today: date) -> Parsed:
    text = "\n".join(ln.text for ln in lines)
    p = Parsed(kind="receipt" if classify(lines) == "receipt" else "unknown")
    p.amount, conf = receipt_total(lines)
    if p.amount is not None:
        p.kind = "receipt"
    p.currency = "INR" if re.search(rf"{CURRENCY}|\bgstin\b|\b[cs]gst\b", text, re.I) else None
    p.type = "EXPENSE"
    p.merchant = receipt_merchant(lines)
    p.date, p.date_text = find_date([ln.text for ln in lines], today)
    p.tax_amount = receipt_tax(lines, p.amount)
    p.payment_method = receipt_payment_method(text)
    if p.amount is not None:
        p.confidence = conf * (1.0 if p.merchant else 0.9) * (1.0 if p.date else 0.95)
    return p
