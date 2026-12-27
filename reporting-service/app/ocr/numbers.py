"""Amounts as printed on receipts and payment screens ("₹1,25,000.50", "450,00", "Rs.45O")."""

from __future__ import annotations

import re
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

MAX_AMOUNT = Decimal("999999999")
CENT = Decimal("0.01")

CURRENCY = r"(?:₹|rs\.?|inr|r5\.?)"
NUMBER = r"\d[\d,]*(?:\s?\.\s?\d{1,2})?"
_AMOUNT_RE = re.compile(rf"(?:(?P<cur>{CURRENCY})\s*|(?<![\w.]))(?P<num>{NUMBER})(?!\d)", re.IGNORECASE)


def fix_digit_confusions(s: str) -> str:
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


def parse_number(num: str) -> Decimal | None:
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
    s = fix_digit_confusions(text)
    hits: list[AmountHit] = []
    for m in _AMOUNT_RE.finditer(s):
        v = parse_number(m.group("num"))
        if v is not None:
            hits.append(AmountHit(v, bool(m.group("cur")), m.start()))
    return hits


def money_str(v: Decimal | None) -> str | None:
    return None if v is None else str(v.quantize(CENT, rounding=ROUND_HALF_UP))
