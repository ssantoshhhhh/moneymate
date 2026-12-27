"""Is this a payment-app screenshot, a paper receipt, or neither?"""

from __future__ import annotations

import re
from collections.abc import Sequence
from typing import Literal

from .lines import OcrLine

Kind = Literal["upi_screenshot", "receipt", "unknown"]

_UPI_STRONG = [
    re.compile(p, re.I)
    for p in (
        r"\bpaid\s+(?:successfully\s+)?to\b",
        r"\breceived\s+from\b",
        r"\bdebited\s+from\b",
        r"\bcredited\s+to\b",
        r"\butr\b",
        r"\bupi\s*(?:transaction|txn|ref)",
        r"\bmoney\s+(?:sent|received)\b",
    )
]
_UPI_WEAK = [
    re.compile(p, re.I)
    for p in (
        r"phone\s?pe",
        r"google\s*pay|\bg\s?pay\b",
        r"\bpaytm\b",
        r"\bbhim\b",
        r"\btransaction\s+id\b",
        r"\b(?:transaction|payment)\s+successful\b",
        r"@[a-z]{2,12}\b",
    )
]
_RECEIPT_MARKERS = [
    re.compile(p, re.I)
    for p in (
        r"\bgstin\b",
        r"\b[csi]gst\b",
        r"\bsub\s*-?\s*total\b",
        r"\bgrand\s*total\b",
        r"\btotal\b",
        r"\bqty\b",
        r"\binvoice\b",
        r"\bbill\s*(?:no|#|number)\b",
        r"\bcashier\b",
        r"\bamount\s+payable\b",
        r"\bnet\s+amount\b",
        r"\bhsn\b",
        r"\bfssai\b",
        r"\bthank\s+you\b",
        r"\bcash\s+memo\b",
        r"\bmrp\b",
    )
]


def classify(lines: Sequence[OcrLine]) -> Kind:
    text = "\n".join(ln.text for ln in lines)
    upi = 2 * sum(bool(p.search(text)) for p in _UPI_STRONG) + sum(bool(p.search(text)) for p in _UPI_WEAK)
    rec = sum(bool(p.search(text)) for p in _RECEIPT_MARKERS)
    if upi >= 2 and upi > rec:
        return "upi_screenshot"
    if rec >= 1:
        return "receipt"
    return "unknown"
