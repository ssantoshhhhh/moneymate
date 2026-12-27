"""Dates as printed on receipts and payment screens (Indian DD/MM order first)."""

from __future__ import annotations

import re
from collections.abc import Sequence
from datetime import date

_MONTHS = {
    "jan": 1,
    "january": 1,
    "feb": 2,
    "february": 2,
    "mar": 3,
    "march": 3,
    "apr": 4,
    "april": 4,
    "may": 5,
    "jun": 6,
    "june": 6,
    "jul": 7,
    "july": 7,
    "aug": 8,
    "august": 8,
    "sep": 9,
    "sept": 9,
    "september": 9,
    "oct": 10,
    "october": 10,
    "nov": 11,
    "november": 11,
    "dec": 12,
    "december": 12,
}
_MON = "|".join(sorted(_MONTHS, key=len, reverse=True))
_DATE_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("ymd", re.compile(r"\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b")),
    ("dmy", re.compile(r"\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b")),
    (
        "d_mon_y",
        re.compile(rf"\b(\d{{1,2}})(?:st|nd|rd|th)?[\s/.,-]*({_MON})\b\.?(?:[\s/.,'-]*(\d{{4}}|\d{{2}})\b)?", re.I),
    ),
    ("mon_d_y", re.compile(rf"\b({_MON})\b\.?\s*(\d{{1,2}})(?:st|nd|rd|th)?,?\s+(\d{{4}})\b", re.I)),
]


def _year(y: str | None, d: int, m: int, today: date) -> int | None:
    if y is None:
        try:
            guess = date(today.year, m, d)
        except ValueError:
            return None
        return today.year - 1 if guess > today else today.year
    yy = int(y)
    return 2000 + yy if yy < 100 else yy


def find_date(texts: Sequence[str], today: date) -> tuple[date | None, str | None]:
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
