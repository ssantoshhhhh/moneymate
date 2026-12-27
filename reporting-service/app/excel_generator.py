"""Eight-sheet Excel workbook (openpyxl).

Numbers come from the verified payload. Headline figures are written as values
(so WhatsApp's preview and mobile viewers show them); totals, percentages and
the hidden _checks sheet use formulas so the workbook stays auditable in
Excel. The workbook asks Excel to recalculate on open.
"""

from __future__ import annotations

import io
from datetime import date, datetime
from decimal import Decimal
from zoneinfo import ZoneInfo

from openpyxl import Workbook
from openpyxl.chart import BarChart, LineChart, PieChart, Reference
from openpyxl.chart.label import DataLabelList
from openpyxl.formatting.rule import CellIsRule, DataBarRule, FormulaRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.workbook.properties import CalcProperties
from openpyxl.worksheet.table import Table, TableStyleInfo
from openpyxl.worksheet.worksheet import Worksheet

from . import theme
from .models import ReportPayload, Summary

SHEETS = [
    "Executive Summary",
    "All Transactions",
    "Category Breakdown",
    "Daily Breakdown",
    "Income Analysis",
    "Expense Analysis",
    "Budget Analysis",
    "Recurring Transactions",
]
CHECKS_SHEET = "_checks"

TX_HEADERS = [
    "Transaction ID",
    "Date",
    "Time",
    "Description",
    "Merchant",
    "Type",
    "Category",
    "Amount",
    "Currency",
    "Payment Method",
    "Transaction Source",
    "Created At",
]

HEADER_FONT = Font(name=theme.FONT_NAME, bold=True, color="FFFFFF", size=11)
HEADER_FILL = PatternFill("solid", fgColor=theme.PRIMARY)
TITLE_FONT = Font(name=theme.FONT_NAME, bold=True, size=18, color=theme.PRIMARY)
SUBTITLE_FONT = Font(name=theme.FONT_NAME, size=11, color=theme.MUTED)
LABEL_FONT = Font(name=theme.FONT_NAME, bold=True, color=theme.TEXT)
BODY_FONT = Font(name=theme.FONT_NAME, color=theme.TEXT)
TOTAL_FONT = Font(name=theme.FONT_NAME, bold=True)
THIN = Side(style="thin", color=theme.GRID)
BOX = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
TOTAL_BORDER = Border(top=Side(style="medium", color=theme.PRIMARY))


FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def safe_text(value: object) -> object:
    """User-provided strings are data, never formulas (spreadsheet injection)."""
    if isinstance(value, str) and value.startswith(FORMULA_PREFIXES):
        return "\u2019" + value  # visible, harmless prefix; Excel won't evaluate it
    return value


def _f(d: Decimal | None) -> float | None:
    """openpyxl stores numbers as floats; 2-dp rounding keeps cells exact to the paisa."""
    return None if d is None else float(round(d, 2))


def _key_figures(s: Summary) -> list[tuple[str, object, str]]:
    """(label, value, kind) rows of the "Key figures" table; kind picks the number format."""
    hx = s.highestExpense
    return [
        ("Opening balance", _f(s.openingBalance) if s.openingBalance is not None else "Not available", "money"),
        ("Total income", _f(s.totalIncome), "money"),
        ("Total expenses", _f(s.totalExpenses), "money"),
        ("Total refunds", _f(s.totalRefunds), "money"),
        ("Net expenses (after refunds)", _f(s.netExpenses), "money"),
        ("Transfers between accounts (excluded)", _f(s.totalTransfersOut), "money"),
        ("Net cash flow", _f(s.netCashFlow), "money"),
        ("Closing balance", _f(s.closingBalance) if s.closingBalance is not None else "Not available", "money"),
        ("Savings (income minus spending)", _f(s.savingsAmount), "money"),
        ("Savings rate", float(s.savingsRate) if s.savingsRate is not None else "n/a", "pct"),
        ("Total transactions", s.transactionCount, "int"),
        ("Average daily expenses", _f(s.averageDailyExpense), "money"),
        ("Highest expense", _f(hx.amount) if hx else "-", "money"),
        (
            "Highest expense detail",
            safe_text(f"{hx.description or hx.category or 'Expense'} on {hx.date:%d-%m-%Y}") if hx else "-",
            "text",
        ),
        ("Highest expense category", s.highestExpenseCategory or "-", "text"),
    ]


def _summary_notes(p: ReportPayload) -> list[str]:
    """Plain-language caveats printed under the key figures."""
    s = p.summary
    notes = [f"Balances: {s.balanceNote}"]
    notes.append("Transfers between your own accounts are not counted as income or expenses.")
    notes.append("Refunds are shown separately and reduce net expenses.")
    notes.append("Scheduled recurring payments (last sheet) are NOT included in any totals.")
    if p.excludedForeignCurrency:
        notes.append(
            f"{len(p.excludedForeignCurrency)} transaction(s) in other currencies are not converted or totalled: "
            + "; ".join(f"{x.amount} {x.currency} ({x.date:%d-%m-%Y})" for x in p.excludedForeignCurrency[:5])
        )
    return notes


class ExcelReport:
    def __init__(self, payload: ReportPayload):
        self.p = payload
        self.money_fmt = theme.excel_money_format(payload.meta.currency)
        self.tz = ZoneInfo(payload.meta.timezone)
        self.wb = Workbook()
        self.expected_charts = 0

    # ------------------------------------------------------------------ helpers

    def _header(self, ws: Worksheet, row: int, headers: list[str]) -> None:
        for i, h in enumerate(headers, start=1):
            c = ws.cell(row=row, column=i, value=h)
            c.font, c.fill, c.border = HEADER_FONT, HEADER_FILL, BOX
            c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        ws.row_dimensions[row].height = 28

    def _widths(self, ws: Worksheet, widths: list[int]) -> None:
        for i, w in enumerate(widths, start=1):
            ws.column_dimensions[get_column_letter(i)].width = w

    def _title(self, ws: Worksheet, title: str, cols: int) -> int:
        ws.cell(row=1, column=1, value=title).font = Font(name=theme.FONT_NAME, bold=True, size=14, color=theme.PRIMARY)
        ws.cell(row=2, column=1, value=self._period_text()).font = SUBTITLE_FONT
        ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=max(cols, 2))
        return 4

    def _period_text(self) -> str:
        m = self.p.meta
        return f"Period: {m.startDate:%d-%m-%Y} to {m.endDate:%d-%m-%Y}  ·  Currency: {m.currency}"

    def _table(self, ws: Worksheet, name: str, first_row: int, last_row: int, cols: int) -> None:
        if last_row <= first_row:
            return  # Excel tables need at least one data row
        ref = f"A{first_row}:{get_column_letter(cols)}{last_row}"
        t = Table(displayName=name, ref=ref)
        t.tableStyleInfo = TableStyleInfo(name="TableStyleMedium2", showRowStripes=True)
        ws.add_table(t)

    def _money(self, cell) -> None:
        cell.number_format = self.money_fmt

    def _empty_note(self, ws: Worksheet, row: int, text: str) -> None:
        c = ws.cell(row=row, column=1, value=text)
        c.font = Font(name=theme.FONT_NAME, italic=True, color=theme.MUTED)

    # ------------------------------------------------------------------ sheets

    def build(self) -> bytes:
        ws0 = self.wb.active
        ws0.title = SHEETS[0]
        for name in SHEETS[1:]:
            self.wb.create_sheet(name)
        checks = self.wb.create_sheet(CHECKS_SHEET)

        self.tx_last = self._transactions(self.wb[SHEETS[1]])
        self.cat_last = self._categories(self.wb[SHEETS[2]])
        self.daily_last = self._daily(self.wb[SHEETS[3]])
        self._income(self.wb[SHEETS[4]])
        self._expenses(self.wb[SHEETS[5]])
        self._budgets(self.wb[SHEETS[6]])
        self._recurring(self.wb[SHEETS[7]])
        self._summary(ws0)
        self._checks(checks)

        self.wb.calculation = CalcProperties(fullCalcOnLoad=True)
        props = self.wb.properties
        props.title = self.p.meta.title
        props.creator = "MoneyMate"
        props.subject = self._period_text()
        self.wb.active = 0
        buf = io.BytesIO()
        self.wb.save(buf)
        return buf.getvalue()

    def _summary(self, ws: Worksheet) -> None:
        p, s, m = self.p, self.p.summary, self.p.meta
        self._widths(ws, [34, 22, 4, 4, 4, 4, 4, 4, 4, 18, 16])
        ws["A1"] = m.title
        ws["A1"].font = TITLE_FONT
        ws.merge_cells("A1:H1")
        ws["A2"] = self._period_text()
        ws["A2"].font = SUBTITLE_FONT
        generated = datetime.fromisoformat(m.generatedAt.replace("Z", "+00:00")).astimezone(self.tz)
        ws["A3"] = f"Generated: {generated:%d-%m-%Y %H:%M} ({m.timezone})" + (
            f"  ·  Prepared for {m.userDisplayName}" if m.userDisplayName else ""
        )
        ws["A3"].font = SUBTITLE_FONT

        ws["A5"] = "Key figures"
        ws["A5"].font = Font(name=theme.FONT_NAME, bold=True, size=12, color=theme.PRIMARY)
        rows = _key_figures(s)
        r = 6
        for label, value, kind in rows:
            a = ws.cell(row=r, column=1, value=label)
            b = ws.cell(row=r, column=2, value=value)
            a.font, b.font = LABEL_FONT, BODY_FONT
            a.border = b.border = BOX
            if isinstance(value, (int, float)) and kind == "money":
                self._money(b)
            elif kind == "pct" and isinstance(value, float):
                b.number_format = theme.PERCENT_FORMAT
            b.alignment = Alignment(horizontal="right")
            if label == "Net cash flow":
                b.font = Font(
                    name=theme.FONT_NAME, bold=True, color=theme.INCOME if s.netCashFlow >= 0 else theme.EXPENSE
                )
            r += 1
        self.summary_rows = {label: 6 + i for i, (label, _, _) in enumerate(rows)}

        notes = _summary_notes(p)
        r += 1
        ws.cell(row=r, column=1, value="Notes").font = Font(
            name=theme.FONT_NAME, bold=True, size=12, color=theme.PRIMARY
        )
        for n in notes:
            r += 1
            c = ws.cell(row=r, column=1, value=n)
            c.font = Font(name=theme.FONT_NAME, color=theme.MUTED, size=10)
        if p.observations:
            r += 2
            ws.cell(row=r, column=1, value="Observations").font = Font(
                name=theme.FONT_NAME, bold=True, size=12, color=theme.PRIMARY
            )
            for o in p.observations:
                r += 1
                ws.cell(row=r, column=1, value=safe_text(f"• {o}")).font = BODY_FONT

        # Small data block for the income-vs-expenses chart.
        ws["J5"], ws["K5"] = "Metric", "Amount"
        for c in (ws["J5"], ws["K5"]):
            c.font, c.fill = HEADER_FONT, HEADER_FILL
        for i, (label, value) in enumerate(
            [
                ("Income", s.totalIncome),
                ("Expenses", s.netExpenses),
                ("Refunds", s.totalRefunds),
                ("Net cash flow", s.netCashFlow),
            ],
            start=6,
        ):
            ws.cell(row=i, column=10, value=label)
            self._money(ws.cell(row=i, column=11, value=_f(value)))

        if s.transactionCount == 0:
            return
        bar = BarChart()
        bar.type = "col"
        bar.title = "Income vs Expenses"
        bar.y_axis.title = m.currency
        bar.add_data(Reference(ws, min_col=11, min_row=5, max_row=7), titles_from_data=True)
        bar.set_categories(Reference(ws, min_col=10, min_row=6, max_row=7))
        bar.legend = None
        bar.height, bar.width = 7.5, 13
        ws.add_chart(bar, "D5")
        self.expected_charts += 1

        if self.cat_last >= 2:
            pie = PieChart()
            pie.title = "Category-wise Spending Distribution"
            cats = self.wb[SHEETS[2]]
            pie.add_data(Reference(cats, min_col=2, min_row=1, max_row=self.cat_last), titles_from_data=True)
            pie.set_categories(Reference(cats, min_col=1, min_row=2, max_row=self.cat_last))
            pie.dataLabels = DataLabelList()
            pie.dataLabels.showPercent = True
            pie.height, pie.width = 9, 13
            ws.add_chart(pie, "D21")
            self.expected_charts += 1

        line = LineChart()
        line.title = "Spending Trend"
        daily = self.wb[SHEETS[3]]
        line.add_data(Reference(daily, min_col=4, min_row=1, max_row=self.daily_last), titles_from_data=True)
        line.add_data(Reference(daily, min_col=3, min_row=1, max_row=self.daily_last), titles_from_data=True)
        line.set_categories(Reference(daily, min_col=1, min_row=2, max_row=self.daily_last))
        line.y_axis.title = m.currency
        line.height, line.width = 8, 22
        ws.add_chart(line, "A40")
        self.expected_charts += 1

    def _transactions(self, ws: Worksheet) -> int:
        self._header(ws, 1, TX_HEADERS)
        self._widths(ws, [38, 12, 8, 32, 18, 11, 16, 15, 9, 15, 17, 18])
        ws.freeze_panes = "A2"
        rows = sorted(self.p.transactions, key=lambda t: (t.date, t.time or "", t.createdAt))
        r = 1
        for t in rows:
            r += 1
            created = (
                datetime.fromisoformat(t.createdAt.replace("Z", "+00:00")).astimezone(self.tz).replace(tzinfo=None)
            )
            values = [
                t.id,
                t.date,
                t.time,
                safe_text(t.description),
                safe_text(t.merchant),
                t.type if t.type != "TRANSFER" else f"TRANSFER {t.transferDirection or ''}".strip(),
                safe_text(t.category) or ("-" if t.type == "TRANSFER" else "Uncategorised"),
                _f(t.amount),
                t.currency,
                (t.paymentMethod or "").replace("_", " ").title() or None,
                t.source.title(),
                created,
            ]
            for col, v in enumerate(values, start=1):
                c = ws.cell(row=r, column=col, value=v)
                c.font = BODY_FONT
            ws.cell(row=r, column=2).number_format = theme.DATE_FORMAT
            self._money(ws.cell(row=r, column=8))
            ws.cell(row=r, column=12).number_format = "DD-MM-YYYY HH:MM"
        if r == 1:
            self._empty_note(ws, 2, "No transactions in this period.")
            return 1

        self._table(ws, "Transactions", 1, r, len(TX_HEADERS))
        rng = f"A2:{get_column_letter(len(TX_HEADERS))}{r}"
        for kind, color in [("INCOME", theme.INCOME), ("EXPENSE", theme.EXPENSE), ("REFUND", theme.REFUND)]:
            ws.conditional_formatting.add(rng, FormulaRule(formula=[f'$F2="{kind}"'], font=Font(color=color)))
        ws.conditional_formatting.add(
            rng, FormulaRule(formula=['LEFT($F2,8)="TRANSFER"'], font=Font(color=theme.TRANSFER, italic=True))
        )

        # Totals block (formulas over the table range).
        t0 = r + 2
        totals = [
            ("Total income", f'=SUMIFS($H$2:$H${r},$F$2:$F${r},"INCOME")'),
            ("Total expenses", f'=SUMIFS($H$2:$H${r},$F$2:$F${r},"EXPENSE")'),
            ("Total refunds", f'=SUMIFS($H$2:$H${r},$F$2:$F${r},"REFUND")'),
            ("Net cash flow", f"=H{t0}+H{t0 + 2}-H{t0 + 1}"),
        ]
        for i, (label, formula) in enumerate(totals):
            ws.cell(row=t0 + i, column=7, value=label).font = TOTAL_FONT
            c = ws.cell(row=t0 + i, column=8, value=formula)
            c.font = TOTAL_FONT
            self._money(c)
        ws.cell(row=t0, column=7).border = ws.cell(row=t0, column=8).border = TOTAL_BORDER
        self.tx_totals_row = t0
        return r

    def _categories(self, ws: Worksheet) -> int:
        headers = [
            "Category",
            "Total Expenses",
            "Percentage of Total Expenses",
            "Transaction Count",
            "Average Transaction",
            "Highest Transaction",
            "Lowest Transaction",
            "Refunds",
        ]
        self._header(ws, 1, headers)
        self._widths(ws, [22, 16, 16, 13, 16, 16, 16, 13])
        ws.freeze_panes = "A2"
        lines = self.p.categoryBreakdown
        r = 1
        for c in lines:
            r += 1
            ws.cell(row=r, column=1, value=safe_text(c.category))
            for col, v in [(2, c.net), (5, c.average), (6, c.highest), (7, c.lowest), (8, c.refunds)]:
                self._money(ws.cell(row=r, column=col, value=_f(v)))
            ws.cell(row=r, column=4, value=c.count)
        if r == 1:
            self._empty_note(ws, 2, "No expenses in this period.")
            return 1
        for i in range(2, r + 1):
            pct = ws.cell(row=i, column=3, value=f"=IF(SUM($B$2:$B${r})=0,0,B{i}/SUM($B$2:$B${r}))")
            pct.number_format = theme.PERCENT_FORMAT
        self._table(ws, "CategoryBreakdown", 1, r, len(headers))
        ws.conditional_formatting.add(f"B2:B{r}", DataBarRule(start_type="min", end_type="max", color=theme.PRIMARY))
        tr = r + 1
        ws.cell(row=tr, column=1, value="Total").font = TOTAL_FONT
        for col in (2, 4, 8):
            c = ws.cell(row=tr, column=col, value=f"=SUM({get_column_letter(col)}2:{get_column_letter(col)}{r})")
            c.font, c.border = TOTAL_FONT, TOTAL_BORDER
            if col != 4:
                self._money(c)
        self.cat_total_row = tr

        chart = BarChart()
        chart.type = "bar"
        chart.title = "Spending by Category"
        chart.add_data(Reference(ws, min_col=2, min_row=1, max_row=r), titles_from_data=True)
        chart.set_categories(Reference(ws, min_col=1, min_row=2, max_row=r))
        chart.legend = None
        chart.height, chart.width = max(7.5, 0.8 * (r - 1) + 3), 16
        ws.add_chart(chart, "J2")
        self.expected_charts += 1
        return r

    def _daily(self, ws: Worksheet) -> int:
        headers = ["Date", "Day", "Income", "Expenses", "Refunds", "Net Cash Flow", "Transaction Count"]
        self._header(ws, 1, headers)
        self._widths(ws, [13, 12, 15, 15, 13, 16, 12])
        ws.freeze_panes = "A2"
        r = 1
        for d in self.p.daily:
            r += 1
            ws.cell(row=r, column=1, value=d.date).number_format = theme.DATE_FORMAT
            ws.cell(row=r, column=2, value=d.day)
            for col, v in [(3, d.income), (4, d.expenses), (5, d.refunds), (6, d.net)]:
                self._money(ws.cell(row=r, column=col, value=_f(v)))
            ws.cell(row=r, column=7, value=d.count)
            if d.day in ("Saturday", "Sunday"):
                ws.cell(row=r, column=2).font = Font(name=theme.FONT_NAME, color=theme.MUTED)
        self._table(ws, "DailyBreakdown", 1, r, len(headers))
        ws.conditional_formatting.add(
            f"F2:F{r}", CellIsRule(operator="lessThan", formula=["0"], font=Font(color=theme.EXPENSE))
        )
        tr = r + 1
        ws.cell(row=tr, column=1, value="Total").font = TOTAL_FONT
        for col in range(3, 8):
            c = ws.cell(row=tr, column=col, value=f"=SUM({get_column_letter(col)}2:{get_column_letter(col)}{r})")
            c.font, c.border = TOTAL_FONT, TOTAL_BORDER
            if col != 7:
                self._money(c)
        self.daily_total_row = tr
        if self.p.summary.transactionCount > 0:
            chart = LineChart()
            chart.title = "Daily Spending Trend"
            chart.add_data(Reference(ws, min_col=4, min_row=1, max_row=r), titles_from_data=True)
            chart.set_categories(Reference(ws, min_col=1, min_row=2, max_row=r))
            chart.height, chart.width = 8, 20
            ws.add_chart(chart, "I2")
            self.expected_charts += 1
        return r

    def _income(self, ws: Worksheet) -> None:
        headers = [
            "Income Category",
            "Total Income",
            "Share of Income",
            "Transaction Count",
            "Average Income",
            "Highest Income Transaction",
            "Income Source",
        ]
        r = self._title(ws, "Income Analysis", len(headers))
        self._header(ws, r, headers)
        self._widths(ws, [22, 16, 12, 13, 16, 18, 40])
        first = r + 1
        for line in self.p.income:
            r += 1
            ws.cell(row=r, column=1, value=safe_text(line.category))
            for col, v in [(2, line.total), (5, line.average), (6, line.highest)]:
                self._money(ws.cell(row=r, column=col, value=_f(v)))
            ws.cell(
                row=r, column=3, value=float(line.share) if line.share is not None else None
            ).number_format = theme.PERCENT_FORMAT
            ws.cell(row=r, column=4, value=line.count)
            ws.cell(row=r, column=7, value=safe_text(line.sources) or "-")
        if r < first:
            self._empty_note(ws, first, "No income recorded in this period.")
            return
        self._table(ws, "IncomeAnalysis", first - 1, r, len(headers))
        ws.freeze_panes = f"A{first}"
        c = ws.cell(row=r + 1, column=2, value=f"=SUM(B{first}:B{r})")
        c.font, c.border = TOTAL_FONT, TOTAL_BORDER
        self._money(c)
        ws.cell(row=r + 1, column=1, value="Total").font = TOTAL_FONT

    def _expenses(self, ws: Worksheet) -> None:
        headers = [
            "Expense Category",
            "Total Expenses",
            "Transaction Count",
            "Average Expense",
            "Highest Expense",
            "Lowest Expense",
            "Percentage Contribution",
            "Refunds",
            "Net Expenses",
        ]
        r = self._title(ws, "Expense Analysis", len(headers))
        self._header(ws, r, headers)
        self._widths(ws, [22, 16, 13, 16, 16, 16, 14, 13, 16])
        first = r + 1
        for c in self.p.categoryBreakdown:
            r += 1
            ws.cell(row=r, column=1, value=safe_text(c.category))
            for col, v in [(2, c.total), (4, c.average), (5, c.highest), (6, c.lowest), (8, c.refunds), (9, c.net)]:
                self._money(ws.cell(row=r, column=col, value=_f(v)))
            ws.cell(row=r, column=3, value=c.count)
            ws.cell(
                row=r, column=7, value=float(c.share) if c.share is not None else None
            ).number_format = theme.PERCENT_FORMAT
        if r < first:
            self._empty_note(ws, first, "No expenses recorded in this period.")
            return
        self._table(ws, "ExpenseAnalysis", first - 1, r, len(headers))
        ws.freeze_panes = f"A{first}"
        ws.cell(row=r + 1, column=1, value="Total").font = TOTAL_FONT
        for col in (2, 3, 8, 9):
            c = ws.cell(
                row=r + 1, column=col, value=f"=SUM({get_column_letter(col)}{first}:{get_column_letter(col)}{r})"
            )
            c.font, c.border = TOTAL_FONT, TOTAL_BORDER
            if col != 3:
                self._money(c)

    def _budgets(self, ws: Worksheet) -> None:
        headers = [
            "Month",
            "Category",
            "Allocated Budget",
            "Actual Spending",
            "Remaining Budget",
            "Budget Utilization",
            "Budget Status",
        ]
        r = self._title(ws, "Budget Analysis", len(headers))
        self._widths(ws, [16, 22, 16, 16, 16, 14, 14])
        if not self.p.budgets.available:
            self._empty_note(
                ws, r, 'No budgets were set for this period. Set one on WhatsApp, e.g. "Set my food budget to 5000".'
            )
            return
        self._header(ws, r, headers)
        first = r + 1
        for b in self.p.budgets.rows:
            r += 1
            ws.cell(row=r, column=1, value=b.month)
            ws.cell(row=r, column=2, value=safe_text(b.category))
            self._money(ws.cell(row=r, column=3, value=_f(b.allocated)))
            self._money(ws.cell(row=r, column=4, value=_f(b.actual)))
            self._money(ws.cell(row=r, column=5, value=f"=C{r}-D{r}"))
            ws.cell(row=r, column=6, value=f"=IF(C{r}=0,0,D{r}/C{r})").number_format = theme.PERCENT_FORMAT
            ws.cell(row=r, column=7, value=b.status)
        self._table(ws, "BudgetAnalysis", first - 1, r, len(headers))
        rng = f"A{first}:G{r}"
        ws.conditional_formatting.add(
            rng,
            FormulaRule(
                formula=[f"$D{first}>$C{first}"],
                fill=PatternFill("solid", bgColor=theme.EXCEEDED_FILL),
                font=Font(color=theme.EXPENSE, bold=True),
            ),
        )
        ws.conditional_formatting.add(
            rng,
            FormulaRule(
                formula=[f"AND($D{first}>=0.8*$C{first},$D{first}<=$C{first})"],
                fill=PatternFill("solid", bgColor=theme.NEAR_FILL),
            ),
        )
        self.expected_charts += 1
        chart = BarChart()
        chart.title = "Budget vs Actual"
        chart.add_data(Reference(ws, min_col=3, min_row=first - 1, max_row=r, max_col=4), titles_from_data=True)
        chart.set_categories(Reference(ws, min_col=2, min_row=first, max_row=r))
        chart.height, chart.width = 8, 16
        ws.add_chart(chart, "I4")

    def _recurring(self, ws: Worksheet) -> None:
        headers = ["Description", "Category", "Type", "Amount", "Frequency", "Next Payment Date", "Status", "Mode"]
        r = self._title(ws, "Recurring Transactions", len(headers))
        banner = ws.cell(
            row=3,
            column=1,
            value="Scheduled payments - NOT actual transactions and NOT included in any totals in this report.",
        )
        banner.font = Font(name=theme.FONT_NAME, bold=True, color=theme.ACCENT)
        self._widths(ws, [28, 18, 10, 15, 20, 17, 11, 10])
        if not self.p.recurring.rows:
            self._empty_note(ws, r, "No recurring transactions are set up.")
            return
        self._header(ws, r, headers)
        first = r + 1
        for x in self.p.recurring.rows:
            r += 1
            vals = [
                safe_text(x.description),
                safe_text(x.category) or "-",
                x.type.title(),
                _f(x.amount),
                x.frequency,
                x.nextPaymentDate,
                x.status.title(),
                "Automatic" if x.mode == "AUTO" else "Confirm first",
            ]
            for col, v in enumerate(vals, start=1):
                ws.cell(row=r, column=col, value=v)
            self._money(ws.cell(row=r, column=4))
            ws.cell(row=r, column=6).number_format = theme.DATE_FORMAT
        self._table(ws, "RecurringTransactions", first - 1, r, len(headers))

    def _checks(self, ws: Worksheet) -> None:
        """Hidden reconciliation sheet: Excel recomputes these on open."""
        ws.sheet_state = "hidden"
        ws.append(["Check", "Summary value", "Recomputed (formula)", "Status"])
        s = self.p.summary
        rows: list[tuple[str, float | None, str]] = []
        if self.tx_last > 1:
            n = self.tx_last
            tx = f"'{SHEETS[1]}'"
            rows += [
                ("Income = transactions", _f(s.totalIncome), f'=SUMIFS({tx}!$H$2:$H${n},{tx}!$F$2:$F${n},"INCOME")'),
                (
                    "Expenses = transactions",
                    _f(s.totalExpenses),
                    f'=SUMIFS({tx}!$H$2:$H${n},{tx}!$F$2:$F${n},"EXPENSE")',
                ),
                ("Refunds = transactions", _f(s.totalRefunds), f'=SUMIFS({tx}!$H$2:$H${n},{tx}!$F$2:$F${n},"REFUND")'),
            ]
        if self.cat_last > 1:
            rows.append(
                ("Net expenses = categories", _f(s.netExpenses), f"=SUM('{SHEETS[2]}'!$B$2:$B${self.cat_last})")
            )
        rows += [
            ("Expenses = daily", _f(s.totalExpenses), f"=SUM('{SHEETS[3]}'!$D$2:$D${self.daily_last})"),
            ("Income = daily", _f(s.totalIncome), f"=SUM('{SHEETS[3]}'!$C$2:$C${self.daily_last})"),
        ]
        for i, (label, value, formula) in enumerate(rows, start=2):
            ws.cell(row=i, column=1, value=label)
            ws.cell(row=i, column=2, value=value)
            ws.cell(row=i, column=3, value=formula)
            ws.cell(row=i, column=4, value=f'=IF(ABS(B{i}-C{i})<0.005,"OK","MISMATCH")')
        self.check_rows = len(rows)


def generate_xlsx(payload: ReportPayload) -> tuple[bytes, int, int]:
    """Returns (file bytes, expected chart count, transaction rows written)."""
    report = ExcelReport(payload)
    data = report.build()
    return data, report.expected_charts, len(payload.transactions)


__all__ = ["generate_xlsx", "SHEETS", "TX_HEADERS", "CHECKS_SHEET", "date"]
