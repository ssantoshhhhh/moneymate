"""Independent re-aggregation of a payload's rows.

The Node backend is the source of truth for every number. This module does
not produce numbers for the report; it re-derives them from the transaction
rows and reports any difference, so a bug on either side blocks delivery.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import timedelta
from decimal import Decimal

from .models import ReportPayload

ZERO = Decimal("0")
TOLERANCE = Decimal("0.005")


def _eq(a: Decimal, b: Decimal) -> bool:
    return abs(a - b) < TOLERANCE


def reconcile(p: ReportPayload) -> list[str]:
    problems: list[str] = []
    m, s = p.meta, p.summary
    rows = p.transactions

    outside = [t.id for t in rows if t.date < m.startDate or t.date > m.endDate]
    if outside:
        problems.append(f"{len(outside)} transaction(s) outside the reporting period")
    wrong_currency = [t.id for t in rows if t.currency != m.currency]
    if wrong_currency:
        problems.append(f"{len(wrong_currency)} transaction(s) in another currency inside totals")
    if len({t.id for t in rows}) != len(rows):
        problems.append("duplicate transaction ids")

    def total(kind: str) -> Decimal:
        return sum((t.amount for t in rows if t.type == kind), ZERO)

    income, expenses, refunds = total("INCOME"), total("EXPENSE"), total("REFUND")
    t_out = sum((t.amount for t in rows if t.type == "TRANSFER" and t.transferDirection == "OUT"), ZERO)
    t_in = sum((t.amount for t in rows if t.type == "TRANSFER" and t.transferDirection == "IN"), ZERO)
    checks = [
        ("total income", s.totalIncome, income),
        ("total expenses", s.totalExpenses, expenses),
        ("total refunds", s.totalRefunds, refunds),
        ("net expenses", s.netExpenses, expenses - refunds),
        ("net cash flow", s.netCashFlow, income + refunds - expenses),
        ("transfers out", s.totalTransfersOut, t_out),
        ("transfers in", s.totalTransfersIn, t_in),
        ("category net total", sum((c.net for c in p.categoryBreakdown), ZERO), expenses - refunds),
        ("category gross total", sum((c.total for c in p.categoryBreakdown), ZERO), expenses),
        ("income categories total", sum((c.total for c in p.income), ZERO), income),
        ("daily income", sum((d.income for d in p.daily), ZERO), income),
        ("daily expenses", sum((d.expenses for d in p.daily), ZERO), expenses),
        ("daily refunds", sum((d.refunds for d in p.daily), ZERO), refunds),
        ("daily net", sum((d.net for d in p.daily), ZERO), income + refunds - expenses),
    ]
    for label, claimed, derived in checks:
        if not _eq(claimed, derived):
            problems.append(f"{label}: payload {claimed} != rows {derived}")

    count = sum(1 for t in rows if not (t.type == "TRANSFER" and t.transferDirection == "IN"))
    if count != s.transactionCount:
        problems.append(f"transaction count {s.transactionCount} != rows {count}")

    # Per-category nets from rows.
    by_cat: dict[str, Decimal] = defaultdict(lambda: ZERO)
    for t in rows:
        if t.type == "EXPENSE":
            by_cat[t.category or "Uncategorised"] += t.amount
        elif t.type == "REFUND":
            by_cat[t.category or "Uncategorised"] -= t.amount
    for c in p.categoryBreakdown:
        if not _eq(c.net, by_cat.get(c.category, ZERO)):
            problems.append(f"category {c.category}: payload {c.net} != rows {by_cat.get(c.category, ZERO)}")

    # Every date present exactly once, contiguous.
    expected_days = (m.endDate - m.startDate).days + 1
    dates = [d.date for d in p.daily]
    if len(dates) != expected_days or (dates and (dates[0] != m.startDate or dates[-1] != m.endDate)):
        problems.append("daily breakdown does not cover every date in the period")
    elif any(dates[i] + timedelta(days=1) != dates[i + 1] for i in range(len(dates) - 1)):
        problems.append("daily breakdown dates are not contiguous")
    by_day: dict = defaultdict(lambda: ZERO)
    for t in rows:
        if t.type == "EXPENSE":
            by_day[t.date] += t.amount
    for d in p.daily:
        if not _eq(d.expenses, by_day.get(d.date, ZERO)):
            problems.append(f"daily expenses {d.date}: payload {d.expenses} != rows {by_day.get(d.date, ZERO)}")
            break

    if m.startDate > m.endDate:
        problems.append("start date after end date")
    return problems
