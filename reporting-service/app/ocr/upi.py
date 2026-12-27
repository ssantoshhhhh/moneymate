"""Branch A: PhonePe / Google Pay / Paytm payment screenshots."""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Sequence
from datetime import date
from decimal import Decimal

from .dates import find_date
from .lines import OcrLine
from .numbers import CURRENCY, NUMBER, find_amounts, fix_digit_confusions, parse_number
from .result import Parsed, clean_name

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
_STANDALONE_AMOUNT = re.compile(rf"^\s*(?P<pre>{CURRENCY}|[zZ%F₹]|2(?=\s))?\s*(?P<num>{NUMBER})\s*(?:/-)?\s*$", re.I)
_UTR_LABEL = re.compile(
    r"\b(?:utr(?:\s*(?:no|number|id))?|upi\s*(?:ref(?:erence)?|transaction|txn)\s*(?:id|no|number)?|"
    r"ref(?:erence)?\s*(?:no|number|id)|rrn)\b\.?[\s:#-]*(?P<v>[0-9 ]{12,16})?",
    re.I,
)
_TXN_LABEL = re.compile(r"\btransaction\s*id\b\.?[\s:#-]*(?P<v>[A-Z0-9]{8,35})?", re.I)


def _standalone_amount(text: str) -> tuple[Decimal, Decimal | None, bool] | None:
    """(value, alternative-if-ambiguous, had_currency_marker) for a line that is only an amount."""
    m = _STANDALONE_AMOUNT.match(fix_digit_confusions(text))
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


Candidate = tuple[OcrLine, Decimal, Decimal | None, bool]  # (line, value, alternative, had_currency_marker)


def _amount_rank(candidates: Sequence[Candidate]):
    """Which standalone number is the paid amount, strongest evidence first.

    1. a currency marker (₹ - often OCR'd as F/Z): app icons and status-bar text never have one;
    2. shown more than once (PhonePe prints it next to the payee and next to the debited account);
    3. at least two digits: icons (copy, resend, arrows) are OCR'd as stray single digits;
    4. text size, as the last tie-breaker (older layouts print the amount big on its own).
    """
    counts = Counter(c[1] for c in candidates)

    def rank(c: Candidate) -> tuple[bool, bool, bool, float]:
        line, value, _alt, had_marker = c
        multi_digit = len(re.sub(r"\D", "", str(value).split(".")[0])) >= 2
        return had_marker, counts[value] > 1, multi_digit, line.h

    return rank


def _upi_amount(lines: Sequence[OcrLine]) -> tuple[Decimal | None, float, str | None]:
    candidates: list[Candidate] = []
    for ln in lines:
        r = _standalone_amount(ln.text)
        if r:
            candidates.append((ln, *r))
    inline = [h.value for ln in lines for h in find_amounts(ln.text) if h.has_currency]
    if not candidates:
        if inline:
            return inline[0], 0.75, None
        return None, 0.0, None
    line, value, alt, had_marker = max(candidates, key=_amount_rank(candidates))
    conf = line.score
    if alt is None:
        return value, conf, None
    others = [c[1] for c in candidates if c[0] is not line] + inline
    if alt in others and value not in others:
        return alt, conf * 0.95, None
    if value in others:  # the same digits on every copy: a real leading 2
        return value, conf * 0.95, None
    return value, min(conf, 0.6), "The amount may have been misread; please check it."


def _value_after(lines: Sequence[OcrLine], i: int, rx: re.Pattern[str]) -> str | None:
    m = rx.search(lines[i].text)
    if m and m.group("v"):
        return m.group("v")
    for ln in lines[i + 1 : i + 3]:
        cand = ln.text.strip()
        if re.fullmatch(r"[A-Z0-9 ]{8,40}", cand, re.I) and re.search(r"\d", cand):
            return cand
    return None


def _references(lines: Sequence[OcrLine]) -> tuple[str | None, str | None]:
    utr: str | None = None
    txn: str | None = None
    for i, ln in enumerate(lines):
        if utr is None and _UTR_LABEL.search(ln.text):
            v = _value_after(lines, i, _UTR_LABEL)
            if v and re.fullmatch(r"\d{12}", v.replace(" ", "")):
                utr = v.replace(" ", "")
        if txn is None and _TXN_LABEL.search(ln.text):
            v = _value_after(lines, i, _TXN_LABEL)
            if v:
                txn = v.replace(" ", "")[:35]
                if utr is None and re.fullmatch(r"\d{12}", txn):  # Google Pay: "UPI transaction ID 1234…"
                    utr = txn
    if utr is None:
        for ln in lines:
            m = re.search(r"(?<![\d+])\d{12}(?!\d)", ln.text)
            if m:
                utr = m.group(0)
                break
    return utr, (utr or txn)


def _counterparty(lines: Sequence[OcrLine], tx_type: str) -> str | None:
    """Name after "Paid to" / "Received from" (same box or the next lines), else after a bare "To"/"From"."""
    for rx in (_PARTY_LABEL, _BARE_LABEL[tx_type]):
        for i, ln in enumerate(lines):
            m = rx.search(ln.text)
            if not m:
                continue
            rest = clean_name(ln.text[m.end() :])
            if rest and not _NOT_A_NAME.search(rest):
                return rest
            for nxt in lines[i + 1 : i + 4]:
                if _standalone_amount(nxt.text) or _PHONE.search(nxt.text) or "@" in nxt.text:
                    continue
                name = clean_name(nxt.text)
                if name and not _NOT_A_NAME.search(name):
                    return name
                break  # the name follows the label directly; anything else means it is missing
    return None


def parse_upi(lines: Sequence[OcrLine], today: date) -> Parsed:
    text = "\n".join(ln.text for ln in lines)
    p = Parsed(kind="upi_screenshot", currency="INR", payment_method="UPI")
    p.type = "INCOME" if _INCOME_RE.search(text) and not _EXPENSE_RE.search(text) else "EXPENSE"
    p.amount, conf, note = _upi_amount(lines)
    if note:
        p.notes.append(note)
    p.merchant = _counterparty(lines, p.type)
    p.utr, p.reference = _references(lines)
    p.date, p.date_text = find_date([ln.text for ln in lines], today)
    if p.amount is not None:
        p.confidence = conf * (1.0 if p.merchant else 0.85) * (1.0 if p.date else 0.95)
    return p
