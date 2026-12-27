"""Post-render verification: reopen the produced file and check it."""

from __future__ import annotations

import io
import re
import zipfile
from dataclasses import dataclass

from openpyxl import load_workbook

from .excel_generator import CHECKS_SHEET, SHEETS, TX_HEADERS
from .models import ReportPayload


@dataclass
class Check:
    name: str
    ok: bool
    detail: str = ""

    def as_dict(self) -> dict:
        return {"name": self.name, "ok": self.ok, **({"detail": self.detail} if self.detail else {})}


def validate_xlsx(data: bytes, p: ReportPayload, expected_charts: int) -> list[Check]:
    checks: list[Check] = []
    wb = load_workbook(io.BytesIO(data))  # also proves the file is a valid workbook

    names = wb.sheetnames
    checks.append(
        Check("sheets present and ordered", names[: len(SHEETS)] == SHEETS and CHECKS_SHEET in names, ",".join(names))
    )
    checks.append(Check("checks sheet hidden", wb[CHECKS_SHEET].sheet_state == "hidden"))

    tx = wb[SHEETS[1]]
    header = [c.value for c in tx[1]]
    checks.append(Check("transaction headers", header == TX_HEADERS, str(header)))
    data_rows = [
        r
        for r in tx.iter_rows(min_row=2, max_col=1, values_only=True)
        if r[0] and str(r[0]) != "No transactions in this period."
    ]
    # Totals block lives in column G/H, not column A, so column A counts only transactions.
    checks.append(
        Check(
            "transaction row count", len(data_rows) == len(p.transactions), f"{len(data_rows)} vs {len(p.transactions)}"
        )
    )
    ids = {str(r[0]) for r in data_rows}
    checks.append(Check("only payload transactions present", ids == {t.id for t in p.transactions}))
    if p.transactions:
        fmt = tx.cell(row=2, column=8).number_format
        checks.append(
            Check(
                "currency format on amounts",
                p.meta.currency in fmt or "₹" in fmt or "$" in fmt or "€" in fmt or "£" in fmt,
                fmt,
            )
        )
        checks.append(Check("date format DD-MM-YYYY", tx.cell(row=2, column=2).number_format.upper() == "DD-MM-YYYY"))
        checks.append(Check("frozen header", tx.freeze_panes == "A2"))
        checks.append(Check("excel table present", "Transactions" in tx.tables))

    daily = wb[SHEETS[3]]
    expected_days = (p.meta.endDate - p.meta.startDate).days + 1
    day_rows = sum(
        1 for r in daily.iter_rows(min_row=2, max_col=1, values_only=True) if r[0] is not None and r[0] != "Total"
    )
    checks.append(Check("daily rows cover period", day_rows == expected_days, f"{day_rows} vs {expected_days}"))

    formulas = sum(
        1
        for ws in wb.worksheets
        for row in ws.iter_rows()
        for c in row
        if isinstance(c.value, str) and c.value.startswith("=")
    )
    checks.append(Check("formulas present", formulas > 0, str(formulas)))

    with zipfile.ZipFile(io.BytesIO(data)) as z:
        charts = [n for n in z.namelist() if re.match(r"xl/charts/chart\d+\.xml$", n)]
        calc = z.read("xl/workbook.xml").decode()
    checks.append(Check("charts present", len(charts) == expected_charts, f"{len(charts)} vs {expected_charts}"))
    checks.append(Check("recalculate on open", 'fullCalcOnLoad="1"' in calc))

    summary = wb[SHEETS[0]]
    income_cell = next(
        (r[1] for r in summary.iter_rows(min_row=6, max_row=25, max_col=2, values_only=True) if r[0] == "Total income"),
        None,
    )
    checks.append(
        Check(
            "summary income matches payload",
            income_cell is not None and abs(float(income_cell) - float(p.summary.totalIncome)) < 0.005,
        )
    )
    return checks


def validate_pdf(data: bytes) -> list[Check]:
    return [
        Check("pdf header", data.startswith(b"%PDF-")),
        Check("pdf trailer", b"%%EOF" in data[-1024:]),
        Check("pdf non-trivial size", len(data) > 1500, str(len(data))),
    ]
