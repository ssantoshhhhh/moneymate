"""Independent re-aggregation of a payload's rows.

The Node backend is the source of truth for every number. This module does
not produce numbers for the report; it re-derives them from the transaction
rows and reports any difference, so a bug on either side blocks delivery.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable
from datetime import date, timedelta
from decimal import Decimal

from .models import ReportPayload, Txn

ZERO = Decimal("0")
TOLERANCE = Decimal("0.005")


def _eq(a: Decimal, b: Decimal) -> bool:
    return abs(a - b) < TOLERANCE


def reconcile(p: ReportPayload) -> list[str]:
    """Every difference between the payload's claimed numbers and its rows (empty list = consistent)."""
    return [
        *_row_problems(p),
        *_total_problems(p),
        *_category_problems(p),
        *_daily_problems(p),
        *(["start date after end date"] if p.meta.startDate > p.meta.endDate else []),
    ]


def _sum(values: Iterable[Decimal]) -> Decimal:
    return sum(values, ZERO)


def _is_transfer_in(t: Txn) -> bool:
    return t.type == "TRANSFER" and t.transferDirection == "IN"


def _row_problems(p: ReportPayload) -> list[str]:
    m, rows = p.meta, p.transactions
    problems = []
    outside = [t.id for t in rows if t.date < m.startDate or t.date > m.endDate]
    if outside:
        problems.append(f"{len(outside)} transaction(s) outside the reporting period")
    wrong_currency = [t.id for t in rows if t.currency != m.currency]
    if wrong_currency:
        problems.append(f"{len(wrong_currency)} transaction(s) in another currency inside totals")
    if len({t.id for t in rows}) != len(rows):
        problems.append("duplicate transaction ids")
    return problems


def _total_problems(p: ReportPayload) -> list[str]:
    s, rows = p.summary, p.transactions

    def total(kind: str) -> Decimal:
        return _sum(t.amount for t in rows if t.type == kind)

    def transfers(direction: str) -> Decimal:
        return _sum(t.amount for t in rows if t.type == "TRANSFER" and t.transferDirection == direction)

    income, expenses, refunds = total("INCOME"), total("EXPENSE"), total("REFUND")
    net_cash_flow = income + refunds - expenses
    checks = [
        ("total income", s.totalIncome, income),
        ("total expenses", s.totalExpenses, expenses),
        ("total refunds", s.totalRefunds, refunds),
        ("net expenses", s.netExpenses, expenses - refunds),
        ("net cash flow", s.netCashFlow, net_cash_flow),
        ("transfers out", s.totalTransfersOut, transfers("OUT")),
        ("transfers in", s.totalTransfersIn, transfers("IN")),
        ("category net total", _sum(c.net for c in p.categoryBreakdown), expenses - refunds),
        ("category gross total", _sum(c.total for c in p.categoryBreakdown), expenses),
        ("income categories total", _sum(c.total for c in p.income), income),
        ("daily income", _sum(d.income for d in p.daily), income),
        ("daily expenses", _sum(d.expenses for d in p.daily), expenses),
        ("daily refunds", _sum(d.refunds for d in p.daily), refunds),
        ("daily net", _sum(d.net for d in p.daily), net_cash_flow),
    ]
    problems = [
        f"{label}: payload {claimed} != rows {derived}"
        for label, claimed, derived in checks
        if not _eq(claimed, derived)
    ]
    count = sum(1 for t in rows if not _is_transfer_in(t))
    if count != s.transactionCount:
        problems.append(f"transaction count {s.transactionCount} != rows {count}")
    return problems


def _category_problems(p: ReportPayload) -> list[str]:
    """Per-category net (expenses minus refunds) re-derived from the rows."""
    by_cat: dict[str, Decimal] = defaultdict(lambda: ZERO)
    for t in p.transactions:
        if t.type == "EXPENSE":
            by_cat[t.category or "Uncategorised"] += t.amount
        elif t.type == "REFUND":
            by_cat[t.category or "Uncategorised"] -= t.amount
    return [
        f"category {c.category}: payload {c.net} != rows {by_cat.get(c.category, ZERO)}"
        for c in p.categoryBreakdown
        if not _eq(c.net, by_cat.get(c.category, ZERO))
    ]


def _daily_problems(p: ReportPayload) -> list[str]:
    """Every date in the period exactly once, in order, with expenses matching the rows."""
    m = p.meta
    problems = []
    expected_days = (m.endDate - m.startDate).days + 1
    dates = [d.date for d in p.daily]
    if len(dates) != expected_days or (dates and (dates[0] != m.startDate or dates[-1] != m.endDate)):
        problems.append("daily breakdown does not cover every date in the period")
    elif any(dates[i] + timedelta(days=1) != dates[i + 1] for i in range(len(dates) - 1)):
        problems.append("daily breakdown dates are not contiguous")
    by_day: dict[date, Decimal] = defaultdict(lambda: ZERO)
    for t in p.transactions:
        if t.type == "EXPENSE":
            by_day[t.date] += t.amount
    for d in p.daily:
        if not _eq(d.expenses, by_day.get(d.date, ZERO)):
            problems.append(f"daily expenses {d.date}: payload {d.expenses} != rows {by_day.get(d.date, ZERO)}")
            break  # one example is enough; the totals check reports the size of the gap
    return problems
