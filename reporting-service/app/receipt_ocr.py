"""Local, deterministic reading of payment screenshots and paper receipts.

Pipeline (no language model, no network):

    bytes --decode in memory--> image --PaddleOCR--> (bbox, text, score) lines
          --classify--> Branch A: UPI screenshot parser
                        Branch B: OpenCV preprocessing -> OCR again -> receipt parser

Privacy rules (enforced by construction, see tests):
  * images are decoded with numpy/cv2 straight from the request bytes and are
    never written to disk or /tmp;
  * nothing in this module logs; callers may log only counts and timings,
    never image bytes, OCR text, merchants or amounts.

The parsers are pure functions over OCR lines, so they are unit-tested with
hand-written (bbox, text, score) tuples and no real photos.
"""
from __future__ import annotations

import math
import os
import re
import threading
from dataclasses import dataclass, field
from datetime import date
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from statistics import median
from typing import Any, Iterable, Literal, Optional, Protocol, Sequence

# Refuse decompression bombs before OpenCV allocates the bitmap.
os.environ.setdefault("OPENCV_IO_MAX_IMAGE_PIXELS", str(50_000_000))

import cv2  # noqa: E402
import numpy as np  # noqa: E402

from .models import OcrReceiptResponse  # noqa: E402

Kind = Literal["upi_screenshot", "receipt", "unknown"]

MAX_OCR_SIDE = 2400  # downscale larger photos: faster, and OCR gains nothing
MIN_IMAGE_SIDE = 32
MAX_DESKEW_DEGREES = 10.0
MAX_AMOUNT = Decimal("999999999")
CENT = Decimal("0.01")


class ImageError(ValueError):
    """The upload is not a decodable JPEG/PNG/WEBP image."""


class OcrUnavailable(RuntimeError):
    """The OCR engine (PaddleOCR) is not installed or failed to load."""


# --------------------------------------------------------------------------- OCR lines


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
    tol = 0.5 * median(l.h for l in lines)
    rows: list[list[OcrLine]] = []
    for l in sorted(lines, key=lambda l: l.cy):
        if rows and abs(l.cy - sum(x.cy for x in rows[-1]) / len(rows[-1])) <= tol:
            rows[-1].append(l)
        else:
            rows.append([l])
    return [l for row in rows for l in sorted(row, key=lambda l: l.x0)]


def same_row(a: OcrLine, b: OcrLine) -> bool:
    overlap = min(a.y1, b.y1) - max(a.y0, b.y0)
    return overlap >= 0.5 * min(a.h, b.h) or abs(a.cy - b.cy) <= 0.35 * max(a.h, b.h)


# --------------------------------------------------------------------------- amounts

_CUR = r"(?:₹|rs\.?|inr|r5\.?)"
_NUM = r"\d[\d,]*(?:\s?\.\s?\d{1,2})?"
_AMOUNT_RE = re.compile(rf"(?:(?P<cur>{_CUR})\s*|(?<![\w.]))(?P<num>{_NUM})(?!\d)", re.IGNORECASE)


def _fix_digit_confusions(s: str) -> str:
    """O->0 and l/I/|->1 when they sit next to digits ("45O.OO" -> "450.00")."""
    prev = None
    while prev != s:
        prev = s
        s = re.sub(r"(?<=[\d.,])[Oo]|[Oo](?=[\d.,]\d)", "0", s)
        s = re.sub(r"(?<=\d)[lI|]|[lI|](?=\d)", "1", s)
    return s


def _valid_grouping(int_part: str) -> bool:
    if "," not in int_part:
        return True
    groups = int_part.split(",")
    if len(groups[-1]) != 3 or not 1 <= len(groups[0]) <= 3:
        return False
    return all(len(g) in (2, 3) for g in groups[1:-1])


def parse_number(num: str) -> Optional[Decimal]:
    """'1,25,000.50' / '450,00' / '450 . 00' -> Decimal; None when it is not a plausible amount."""
    n = re.sub(r"\s", "", num).rstrip(",")
    if "." not in n and re.fullmatch(r"\d{1,6},\d{2}", n):
        n = n.replace(",", ".")  # decimal comma: "450,00"
    int_part, _, dec = n.partition(".")
    if not int_part or not _valid_grouping(int_part):
        return None
    try:
        value = Decimal(int_part.replace(",", "") + ("." + dec if dec else ""))
    except InvalidOperation:
        return None
    if value <= 0 or value > MAX_AMOUNT:
        return None
    return value


@dataclass(frozen=True)
class AmountHit:
    value: Decimal
    has_currency: bool
    start: int


def find_amounts(text: str) -> list[AmountHit]:
    s = _fix_digit_confusions(text)
    hits: list[AmountHit] = []
    for m in _AMOUNT_RE.finditer(s):
        v = parse_number(m.group("num"))
        if v is not None:
            hits.append(AmountHit(v, bool(m.group("cur")), m.start()))
    return hits


def money_str(v: Optional[Decimal]) -> Optional[str]:
    return None if v is None else str(v.quantize(CENT, rounding=ROUND_HALF_UP))


# --------------------------------------------------------------------------- dates

_MONTHS = {
    "jan": 1, "january": 1, "feb": 2, "february": 2, "mar": 3, "march": 3, "apr": 4, "april": 4,
    "may": 5, "jun": 6, "june": 6, "jul": 7, "july": 7, "aug": 8, "august": 8, "sep": 9, "sept": 9,
    "september": 9, "oct": 10, "october": 10, "nov": 11, "november": 11, "dec": 12, "december": 12,
}
_MON = "|".join(sorted(_MONTHS, key=len, reverse=True))
_DATE_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("ymd", re.compile(r"\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b")),
    ("dmy", re.compile(r"\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b")),
    ("d_mon_y", re.compile(rf"\b(\d{{1,2}})(?:st|nd|rd|th)?[\s/.,-]*({_MON})\b\.?(?:[\s/.,'-]*(\d{{4}}|\d{{2}})\b)?", re.I)),
    ("mon_d_y", re.compile(rf"\b({_MON})\b\.?\s*(\d{{1,2}})(?:st|nd|rd|th)?,?\s+(\d{{4}})\b", re.I)),
]


def _year(y: Optional[str], d: int, m: int, today: date) -> Optional[int]:
    if y is None:
        try:
            guess = date(today.year, m, d)
        except ValueError:
            return None
        return today.year - 1 if guess > today else today.year
    yy = int(y)
    return 2000 + yy if yy < 100 else yy


def find_date(texts: Sequence[str], today: date) -> tuple[Optional[date], Optional[str]]:
    """First real calendar date in the text (Indian DD/MM order for numeric dates)."""
    for t in texts:
        for kind, rx in _DATE_PATTERNS:
            for m in rx.finditer(t):
                g = m.groups()
                try:
                    if kind == "ymd":
                        y, mo, d = int(g[0]), int(g[1]), int(g[2])
                    elif kind == "dmy":
                        a, b = int(g[0]), int(g[1])
                        d, mo = (a, b) if b <= 12 else (b, a)  # 12/26/2026 -> US order fallback
                        y = _year(g[2], d, mo, today)
                    elif kind == "d_mon_y":
                        d, mo = int(g[0]), _MONTHS[g[1].lower()]
                        y = _year(g[2], d, mo, today)
                    else:
                        mo, d = _MONTHS[g[0].lower()], int(g[1])
                        y = int(g[2])
                    if y is None or not 2000 <= y <= 2100:
                        continue
                    return date(y, mo, d), m.group(0).strip()[:80]
                except (ValueError, KeyError):
                    continue
    return None, None


# --------------------------------------------------------------------------- classification

_UPI_STRONG = [re.compile(p, re.I) for p in (
    r"\bpaid\s+(?:successfully\s+)?to\b", r"\breceived\s+from\b", r"\bdebited\s+from\b", r"\bcredited\s+to\b",
    r"\butr\b", r"\bupi\s*(?:transaction|txn|ref)", r"\bmoney\s+(?:sent|received)\b",
)]
_UPI_WEAK = [re.compile(p, re.I) for p in (
    r"phone\s?pe", r"google\s*pay|\bg\s?pay\b", r"\bpaytm\b", r"\bbhim\b", r"\btransaction\s+id\b",
    r"\b(?:transaction|payment)\s+successful\b", r"@[a-z]{2,12}\b",
)]
_RECEIPT_MARKERS = [re.compile(p, re.I) for p in (
    r"\bgstin\b", r"\b[csi]gst\b", r"\bsub\s*-?\s*total\b", r"\bgrand\s*total\b", r"\btotal\b", r"\bqty\b",
    r"\binvoice\b", r"\bbill\s*(?:no|#|number)\b", r"\bcashier\b", r"\bamount\s+payable\b", r"\bnet\s+amount\b",
    r"\bhsn\b", r"\bfssai\b", r"\bthank\s+you\b", r"\bcash\s+memo\b", r"\bmrp\b",
)]


def classify(lines: Sequence[OcrLine]) -> Kind:
    text = "\n".join(l.text for l in lines)
    upi = 2 * sum(bool(p.search(text)) for p in _UPI_STRONG) + sum(bool(p.search(text)) for p in _UPI_WEAK)
    rec = sum(bool(p.search(text)) for p in _RECEIPT_MARKERS)
    if upi >= 2 and upi > rec:
        return "upi_screenshot"
    if rec >= 1:
        return "receipt"
    return "unknown"


# --------------------------------------------------------------------------- results


@dataclass
class Parsed:
    kind: Kind
    amount: Optional[Decimal] = None
    currency: Optional[str] = None
    type: Optional[Literal["EXPENSE", "INCOME"]] = None
    merchant: Optional[str] = None
    date: Optional[date] = None
    date_text: Optional[str] = None
    reference: Optional[str] = None
    utr: Optional[str] = None
    tax_amount: Optional[Decimal] = None
    payment_method: Optional[Literal["UPI", "CASH", "DEBIT_CARD", "CREDIT_CARD"]] = None
    confidence: float = 0.0
    notes: list[str] = field(default_factory=list)


def _clean_name(s: str) -> Optional[str]:
    s = re.sub(r"\S+@\S+", " ", s)  # UPI handles / e-mail
    s = re.sub(r"^\W+|[\W_]+$", "", s)
    s = re.sub(r"\s+", " ", s).strip()
    letters = sum(c.isalpha() for c in s)
    if letters < 2 or letters < 0.5 * len(s.replace(" ", "")):
        return None
    return s[:80]


# --------------------------------------------------------------------------- Branch A: UPI screenshots

_PARTY_LABEL = re.compile(
    r"\b(?:paid\s+(?:successfully\s+)?to|payment\s+to|sent\s+to|money\s+sent\s+to|received\s+from|paying)\b[\s:.-]*",
    re.I,
)
_BARE_LABEL = {"EXPENSE": re.compile(r"^\s*to\b[\s:.-]*", re.I), "INCOME": re.compile(r"^\s*from\b[\s:.-]*", re.I)}
_INCOME_RE = re.compile(r"\breceived\s+from\b|\bcredited\s+to\b|\bmoney\s+received\b|\breceived\s+successfully\b", re.I)
_EXPENSE_RE = re.compile(r"\bpaid\s+(?:successfully\s+)?to\b|\bdebited\s+from\b|\bsent\s+to\b|\bmoney\s+sent\b", re.I)
_NOT_A_NAME = re.compile(
    r"\b(?:transaction|utr|upi|debited|credited|banking\s+name|bank|account|a/c|ref|successful|completed|"
    r"details|share|split|view|history|powered|contact|support|paid|received)\b|^\W*x{2,}",
    re.I,
)
_PHONE = re.compile(r"(?:\+?91[\s-]?)?\b[6-9]\d{4}[\s-]?\d{5}\b")
_STANDALONE_AMOUNT = re.compile(rf"^\s*(?P<pre>{_CUR}|[zZ%F₹]|2(?=\s))?\s*(?P<num>{_NUM})\s*(?:/-)?\s*$", re.I)
_UTR_LABEL = re.compile(
    r"\b(?:utr(?:\s*(?:no|number|id))?|upi\s*(?:ref(?:erence)?|transaction|txn)\s*(?:id|no|number)?|"
    r"ref(?:erence)?\s*(?:no|number|id)|rrn)\b\.?[\s:#-]*(?P<v>[0-9 ]{12,16})?",
    re.I,
)
_TXN_LABEL = re.compile(r"\btransaction\s*id\b\.?[\s:#-]*(?P<v>[A-Z0-9]{8,35})?", re.I)


def _standalone_amount(text: str) -> Optional[tuple[Decimal, Optional[Decimal], bool]]:
    """(value, alternative-if-ambiguous, had_currency_marker) for a line that is only an amount."""
    m = _STANDALONE_AMOUNT.match(_fix_digit_confusions(text))
    if not m:
        return None
    v = parse_number(m.group("num"))
    if v is None:
        return None
    if m.group("pre"):
        return v, None, True
    digits = re.sub(r"\D", "", m.group("num").split(".")[0])
    if digits.startswith("2") and len(digits) >= 2 and m.group("num")[1:2] != ",":
        # "₹500" OCR'd as "2500": the symbol is often read as a 2.
        alt = parse_number(m.group("num")[1:].lstrip(","))
        if alt is not None and alt != v:
            return v, alt, False
    return v, None, False


def _upi_amount(lines: Sequence[OcrLine]) -> tuple[Optional[Decimal], float, Optional[str]]:
    candidates: list[tuple[OcrLine, Decimal, Optional[Decimal], bool]] = []
    for l in lines:
        r = _standalone_amount(l.text)
        if r:
            candidates.append((l, *r))
    inline = [h.value for l in lines for h in find_amounts(l.text) if h.has_currency]
    if not candidates:
        if inline:
            return inline[0], 0.75, None
        return None, 0.0, None
    # The transferred amount is the biggest text on a payment screen.
    line, value, alt, had_marker = max(candidates, key=lambda c: (c[0].h, c[3]))
    conf = line.score
    if alt is None:
        return value, conf, None
    others = [c[1] for c in candidates if c[0] is not line] + inline
    if alt in others and value not in others:
        return alt, conf * 0.95, None
    if value in others:  # the same digits on every copy: a real leading 2
        return value, conf * 0.95, None
    return value, min(conf, 0.6), "The amount may have been misread; please check it."


def _value_after(lines: Sequence[OcrLine], i: int, rx: re.Pattern[str]) -> Optional[str]:
    m = rx.search(lines[i].text)
    if m and m.group("v"):
        return m.group("v")
    for l in lines[i + 1:i + 3]:
        cand = l.text.strip()
        if re.fullmatch(r"[A-Z0-9 ]{8,40}", cand, re.I) and re.search(r"\d", cand):
            return cand
    return None


def _references(lines: Sequence[OcrLine]) -> tuple[Optional[str], Optional[str]]:
    utr: Optional[str] = None
    txn: Optional[str] = None
    for i, l in enumerate(lines):
        if utr is None and _UTR_LABEL.search(l.text):
            v = _value_after(lines, i, _UTR_LABEL)
            if v and re.fullmatch(r"\d{12}", v.replace(" ", "")):
                utr = v.replace(" ", "")
        if txn is None and _TXN_LABEL.search(l.text):
            v = _value_after(lines, i, _TXN_LABEL)
            if v:
                txn = v.replace(" ", "")[:35]
                if utr is None and re.fullmatch(r"\d{12}", txn):  # Google Pay: "UPI transaction ID 1234…"
                    utr = txn
    if utr is None:
        for l in lines:
            m = re.search(r"(?<![\d+])\d{12}(?!\d)", l.text)
            if m:
                utr = m.group(0)
                break
    return utr, (utr or txn)


def _counterparty(lines: Sequence[OcrLine], tx_type: str) -> Optional[str]:
    """Name after "Paid to" / "Received from" (same box or the next lines), else after a bare "To"/"From"."""
    for rx in (_PARTY_LABEL, _BARE_LABEL[tx_type]):
        for i, l in enumerate(lines):
            m = rx.search(l.text)
            if not m:
                continue
            rest = _clean_name(l.text[m.end():])
            if rest and not _NOT_A_NAME.search(rest):
                return rest
            for nxt in lines[i + 1:i + 4]:
                if _standalone_amount(nxt.text) or _PHONE.search(nxt.text) or "@" in nxt.text:
                    continue
                name = _clean_name(nxt.text)
                if name and not _NOT_A_NAME.search(name):
                    return name
                break  # the name follows the label directly; anything else means it is missing
    return None


def parse_upi(lines: Sequence[OcrLine], today: date) -> Parsed:
    text = "\n".join(l.text for l in lines)
    p = Parsed(kind="upi_screenshot", currency="INR", payment_method="UPI")
    p.type = "INCOME" if _INCOME_RE.search(text) and not _EXPENSE_RE.search(text) else "EXPENSE"
    p.amount, conf, note = _upi_amount(lines)
    if note:
        p.notes.append(note)
    p.merchant = _counterparty(lines, p.type)
    p.utr, p.reference = _references(lines)
    p.date, p.date_text = find_date([l.text for l in lines], today)
    if p.amount is not None:
        p.confidence = conf * (1.0 if p.merchant else 0.85) * (1.0 if p.date else 0.95)
    return p


# --------------------------------------------------------------------------- Branch B: paper receipts

_TOTAL_LABELS: list[tuple[int, re.Pattern[str]]] = [
    (3, re.compile(
        r"\bgrand\s*total\b|\bnet\s*(?:amount|amt|total|payable|bill)\b|\b(?:amount|amt)\s*payable\b|"
        r"\btotal\s*payable\b|\bbill\s*amount\b|\bamount\s*due\b|\bto\s*pay\b", re.I)),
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


def _row_amount(lines: Sequence[OcrLine], label: OcrLine) -> tuple[Optional[Decimal], float, bool]:
    """Rightmost amount on the label's row; falls back to an amount inside the label box itself."""
    row = [l for l in lines if l is not label and same_row(l, label) and l.cx > label.x1 - 0.25 * (label.x1 - label.x0)]
    for l in sorted(row, key=lambda l: l.x1, reverse=True):
        hits = find_amounts(l.text)
        if hits:
            return hits[-1].value, l.score, True
    hits = find_amounts(label.text)
    if hits and hits[-1].start > 0:
        return hits[-1].value, label.score, False
    return None, 0.0, False


def receipt_total(lines: Sequence[OcrLine]) -> tuple[Optional[Decimal], float]:
    """Match TOTAL-style labels with the rightmost numeric box on the same horizontal row."""
    best: Optional[tuple[int, float, Decimal, float]] = None  # (priority, cy, value, confidence)
    for l in lines:
        key = _label_key(l.text)
        if _NOT_TOTAL.search(key):
            continue
        prio = next((p for p, rx in _TOTAL_LABELS if rx.search(key)), 0)
        if not prio:
            continue
        value, score, on_row = _row_amount(lines, l)
        if value is None:
            continue
        conf = min(l.score, score) * {3: 1.0, 2: 0.95, 1: 0.85}[prio] * (1.0 if on_row else 0.95)
        if best is None or (prio, l.cy) > (best[0], best[1]):
            best = (prio, l.cy, value, conf)
    return (best[2], best[3]) if best else (None, 0.0)


def receipt_merchant(lines: Sequence[OcrLine]) -> Optional[str]:
    """The most prominent name-like line near the top of the receipt."""
    if not lines:
        return None
    top, bottom = min(l.y0 for l in lines), max(l.y1 for l in lines)
    limit = top + 0.3 * (bottom - top)
    best: Optional[tuple[float, str]] = None
    for i, l in enumerate(lines[:12]):
        if l.y0 > limit and i >= 3:
            continue
        text = re.sub(r"^\s*welcome\s+to\s+", "", l.text, flags=re.I)
        if _MERCHANT_NOISE.search(text) or re.search(r"\d{5,}", text):
            continue
        name = _clean_name(text)
        if not name or len(name) < 3:
            continue
        score = l.h * l.score * (1.15 if i == 0 else 1.0)
        if best is None or score > best[0]:
            best = (score, name)
    return best[1] if best else None


def receipt_tax(lines: Sequence[OcrLine], total: Optional[Decimal]) -> Optional[Decimal]:
    tax: Optional[Decimal] = None
    for l in lines:
        if _TAX_TOTAL.search(_label_key(l.text)):
            tax = _row_amount(lines, l)[0]
            break
    if tax is None:
        parts = []
        for rx in _TAX_PARTS:
            rows = [l for l in lines if rx.search(_label_key(l.text))]
            if len(rows) == 1:
                v = _row_amount(lines, rows[0])[0]
                if v is not None:
                    parts.append(v)
        tax = sum(parts, Decimal(0)) if parts else None
    if tax is None or total is None or tax >= total:
        return None
    return tax


def receipt_payment_method(text: str) -> Optional[Literal["UPI", "CASH", "DEBIT_CARD", "CREDIT_CARD"]]:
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
    text = "\n".join(l.text for l in lines)
    p = Parsed(kind="receipt" if classify(lines) == "receipt" else "unknown")
    p.amount, conf = receipt_total(lines)
    if p.amount is not None:
        p.kind = "receipt"
    p.currency = "INR" if re.search(rf"{_CUR}|\bgstin\b|\b[cs]gst\b", text, re.I) else None
    p.type = "EXPENSE"
    p.merchant = receipt_merchant(lines)
    p.date, p.date_text = find_date([l.text for l in lines], today)
    p.tax_amount = receipt_tax(lines, p.amount)
    p.payment_method = receipt_payment_method(text)
    if p.amount is not None:
        p.confidence = conf * (1.0 if p.merchant else 0.9) * (1.0 if p.date else 0.95)
    return p


# --------------------------------------------------------------------------- images


def sniff_image(data: bytes) -> Optional[str]:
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


# --------------------------------------------------------------------------- engine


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
            for b, t, s in zip(boxes, texts, scores):
                out.append((b, str(t), float(s)))
        return out


def _seq(x: Any) -> list[Any]:
    return [] if x is None else list(x)


_engine: Optional[OcrEngine] = None
_engine_lock = threading.Lock()


def get_engine() -> OcrEngine:
    global _engine
    if _engine is None:
        with _engine_lock:
            if _engine is None:
                _engine = PaddleEngine()
    return _engine


def set_engine(engine: Optional[OcrEngine]) -> None:
    """Test hook: inject a fake engine (None restores lazy PaddleOCR loading)."""
    global _engine
    _engine = engine


# --------------------------------------------------------------------------- entry point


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
        raw_text="\n".join(l.text for l in lines)[:5000],
        line_count=len(lines),
    )


def read_lines(lines: Sequence[OcrLine], today: date) -> Parsed:
    """Classify OCR lines and run the matching parser (no image work)."""
    kind = classify(lines)
    if kind == "upi_screenshot":
        return parse_upi(lines, today)
    return parse_receipt(lines, today)


def read_receipt(data: bytes, today: Optional[date] = None, engine: Optional[OcrEngine] = None) -> OcrReceiptResponse:
    """Full pipeline for one image. Raises ImageError / OcrUnavailable."""
    today = today or date.today()
    img = decode_image(data)
    eng = engine or get_engine()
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
