"""What a parser extracted from one image (before it becomes the HTTP response)."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal
from typing import Literal

from .classify import Kind


@dataclass
class Parsed:
    kind: Kind
    amount: Decimal | None = None
    currency: str | None = None
    type: Literal["EXPENSE", "INCOME"] | None = None
    merchant: str | None = None
    date: date | None = None
    date_text: str | None = None
    reference: str | None = None
    utr: str | None = None
    tax_amount: Decimal | None = None
    payment_method: Literal["UPI", "CASH", "DEBIT_CARD", "CREDIT_CARD"] | None = None
    confidence: float = 0.0
    notes: list[str] = field(default_factory=list)


def clean_name(s: str) -> str | None:
    s = re.sub(r"\S+@\S+", " ", s)  # UPI handles / e-mail
    s = re.sub(r"^\W+|[\W_]+$", "", s)
    s = re.sub(r"\s+", " ", s).strip()
    letters = sum(c.isalpha() for c in s)
    if letters < 2 or letters < 0.5 * len(s.replace(" ", "")):
        return None
    return s[:80]
