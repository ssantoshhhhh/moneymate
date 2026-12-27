"""PDF financial statement (ReportLab), sharing the Excel visual identity."""

from __future__ import annotations

import io
import os
from collections import OrderedDict
from datetime import datetime
from decimal import ROUND_HALF_EVEN, Decimal
from xml.sax.saxutils import escape
from zoneinfo import ZoneInfo

from reportlab.graphics.charts.barcharts import VerticalBarChart
from reportlab.graphics.charts.linecharts import HorizontalLineChart
from reportlab.graphics.charts.piecharts import Pie
from reportlab.graphics.shapes import Drawing, String
from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import KeepTogether, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from . import theme
from .models import ReportPayload

FONT_CANDIDATES = [
    ("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"),
    ("/System/Library/Fonts/Supplemental/Arial Unicode.ttf", "/System/Library/Fonts/Supplemental/Arial Unicode.ttf"),
    ("/Library/Fonts/Arial Unicode.ttf", "/Library/Fonts/Arial Unicode.ttf"),
]


RUPEE = 0x20B9


def _register_fonts() -> tuple[str, str, bool]:
    """Returns (regular, bold, supports_rupee_sign).

    A font is only used if it really contains the ₹ glyph (U+20B9); older
    fonts such as Arial Unicode MS predate the symbol and render a box.
    Without one, amounts fall back to the "Rs." prefix.
    """
    fallback: tuple[str, str] | None = None
    for regular, bold in FONT_CANDIDATES:
        if not os.path.exists(regular):
            continue
        try:
            face = TTFont("MMProbe", regular).face
        except Exception:  # noqa: BLE001 - unreadable font, try the next one
            continue
        if RUPEE in face.charToGlyph:
            pdfmetrics.registerFont(TTFont("MMSans", regular))
            pdfmetrics.registerFont(TTFont("MMSans-Bold", bold if os.path.exists(bold) else regular))
            return "MMSans", "MMSans-Bold", True
        fallback = fallback or (regular, bold)
    if fallback:
        pdfmetrics.registerFont(TTFont("MMSans", fallback[0]))
        pdfmetrics.registerFont(TTFont("MMSans-Bold", fallback[1] if os.path.exists(fallback[1]) else fallback[0]))
        return "MMSans", "MMSans-Bold", False
    return "Helvetica", "Helvetica-Bold", False


FONT, FONT_BOLD, HAS_RUPEE = _register_fonts()


def _c(hex_: str) -> colors.Color:
    return colors.HexColor(f"#{hex_}")


def group_indian(n: Decimal) -> str:
    q = n.quantize(Decimal("0.01"), rounding=ROUND_HALF_EVEN)
    sign = "-" if q < 0 else ""
    whole, frac = f"{abs(q):.2f}".split(".")
    if len(whole) > 3:
        head, tail = whole[:-3], whole[-3:]
        parts = []
        while len(head) > 2:
            parts.insert(0, head[-2:])
            head = head[:-2]
        if head:
            parts.insert(0, head)
        whole = ",".join(parts + [tail])
    return f"{sign}{whole}" + ("" if frac == "00" else f".{frac}")


def money(n: Decimal | None, currency: str) -> str:
    if n is None:
        return "Not available"
    if currency == "INR":
        prefix = "₹" if HAS_RUPEE else "Rs. "
        body = group_indian(n)
    else:
        prefix = theme.symbol(currency)
        q = n.quantize(Decimal("0.01"))
        body = f"{q:,.2f}".removesuffix(".00")
    return f"-{prefix}{body[1:]}" if body.startswith("-") else f"{prefix}{body}"


def pct(r: Decimal | None) -> str:
    return "n/a" if r is None else f"{(r * 100).quantize(Decimal('1'))}%"


def generate_pdf(p: ReportPayload) -> bytes:
    m, s, cur = p.meta, p.summary, p.meta.currency
    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf,
        pagesize=A4,
        leftMargin=16 * mm,
        rightMargin=16 * mm,
        topMargin=18 * mm,
        bottomMargin=16 * mm,
        title=m.title,
        author="MoneyMate",
        subject=f"{m.startDate:%d-%m-%Y} to {m.endDate:%d-%m-%Y}",
    )
    h1 = ParagraphStyle("h1", fontName=FONT_BOLD, fontSize=18, leading=23, textColor=_c(theme.PRIMARY), spaceAfter=6)
    h2 = ParagraphStyle(
        "h2", fontName=FONT_BOLD, fontSize=12.5, textColor=_c(theme.PRIMARY), spaceBefore=10, spaceAfter=6
    )
    body = ParagraphStyle("body", fontName=FONT, fontSize=9.5, leading=13, textColor=_c(theme.TEXT), alignment=TA_LEFT)
    muted = ParagraphStyle("muted", parent=body, textColor=_c(theme.MUTED), fontSize=8.5)

    generated = datetime.fromisoformat(m.generatedAt.replace("Z", "+00:00")).astimezone(ZoneInfo(m.timezone))
    story: list = [
        Paragraph(escape(m.title), h1),
        Paragraph(
            f"Period: {m.startDate:%d-%m-%Y} to {m.endDate:%d-%m-%Y}"
            f" &nbsp;·&nbsp; Generated {generated:%d-%m-%Y %H:%M} ({m.timezone})"
            + (f" &nbsp;·&nbsp; {escape(m.userDisplayName)}" if m.userDisplayName else ""),
            muted,
        ),
        Spacer(1, 8),
        Paragraph("Executive summary", h2),
    ]

    rows = [
        ["Total income", money(s.totalIncome, cur), "Total expenses", money(s.netExpenses, cur)],
        ["Net cash flow", money(s.netCashFlow, cur), "Savings rate", pct(s.savingsRate)],
        ["Refunds", money(s.totalRefunds, cur), "Transfers (excluded)", money(s.totalTransfersOut, cur)],
        ["Transactions", str(s.transactionCount), "Avg. daily expense", money(s.averageDailyExpense, cur)],
        ["Opening balance", money(s.openingBalance, cur), "Closing balance", money(s.closingBalance, cur)],
        [
            "Highest expense",
            money(s.highestExpense.amount, cur) if s.highestExpense else "-",
            "Top category",
            s.highestExpenseCategory or "-",
        ],
    ]
    t = Table(rows, colWidths=[36 * mm, 46 * mm, 40 * mm, 46 * mm])
    t.setStyle(
        TableStyle(
            [
                ("FONT", (0, 0), (-1, -1), FONT, 9.5),
                ("FONT", (0, 0), (0, -1), FONT_BOLD, 9.5),
                ("FONT", (2, 0), (2, -1), FONT_BOLD, 9.5),
                ("ALIGN", (1, 0), (1, -1), "RIGHT"),
                ("ALIGN", (3, 0), (3, -1), "RIGHT"),
                ("ROWBACKGROUNDS", (0, 0), (-1, -1), [colors.white, _c(theme.ROW_ALT)]),
                ("BOX", (0, 0), (-1, -1), 0.5, _c(theme.GRID)),
                ("INNERGRID", (0, 0), (-1, -1), 0.25, _c(theme.GRID)),
                ("TEXTCOLOR", (1, 1), (1, 1), _c(theme.INCOME if s.netCashFlow >= 0 else theme.EXPENSE)),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ]
        )
    )
    story += [
        t,
        Paragraph(
            f"Balances: {escape(s.balanceNote)} Transfers between own accounts are excluded from income and"
            " expenses; refunds reduce net expenses.",
            muted,
        ),
    ]

    if s.transactionCount:
        story.append(KeepTogether([Paragraph("Income and expenses", h2), _bar(s.totalIncome, s.netExpenses, cur)]))
        if p.categoryBreakdown:
            story.append(KeepTogether([Paragraph("Spending by category", h2), _pie(p)]))
            cat_rows = [["Category", "Spent", "Share", "Count", "Highest"]] + [
                [c.category, money(c.net, cur), pct(c.share), str(c.count), money(c.highest, cur)]
                for c in p.categoryBreakdown
            ]
            ct = Table(cat_rows, colWidths=[52 * mm, 34 * mm, 22 * mm, 18 * mm, 34 * mm], repeatRows=1)
            ct.setStyle(_grid_style(len(cat_rows)))
            story.append(ct)
        story.append(KeepTogether([Paragraph("Spending trend", h2), _trend(p)]))
        if p.budgets.available:
            story.append(Paragraph("Budgets", h2))
            brows = [["Month", "Category", "Budget", "Spent", "Used", "Status"]] + [
                [b.month, b.category, money(b.allocated, cur), money(b.actual, cur), pct(b.utilisation), b.status]
                for b in p.budgets.rows
            ]
            bt = Table(brows, colWidths=[28 * mm, 34 * mm, 28 * mm, 28 * mm, 18 * mm, 24 * mm], repeatRows=1)
            style = _grid_style(len(brows), first_numeric_col=2)
            for i, b in enumerate(p.budgets.rows, start=1):
                if b.status == "Exceeded":
                    style.add("TEXTCOLOR", (0, i), (-1, i), _c(theme.EXPENSE))
            bt.setStyle(style)
            story.append(bt)

    story.append(Paragraph("Observations", h2))
    for o in p.observations or ["No observations for this period."]:
        story.append(Paragraph(f"• {escape(o)}", body))

    def footer(canvas, doc_):  # noqa: ANN001
        canvas.saveState()
        canvas.setFont(FONT, 7.5)
        canvas.setFillColor(_c(theme.MUTED))
        canvas.drawString(16 * mm, 9 * mm, "MoneyMate · Your Personal Finance Manager on WhatsApp")
        canvas.drawRightString(A4[0] - 16 * mm, 9 * mm, f"Page {doc_.page}")
        canvas.setStrokeColor(_c(theme.PRIMARY))
        canvas.setLineWidth(2)
        canvas.line(16 * mm, A4[1] - 11 * mm, A4[0] - 16 * mm, A4[1] - 11 * mm)
        canvas.restoreState()

    doc.build(story, onFirstPage=footer, onLaterPages=footer)
    return buf.getvalue()


def _grid_style(n: int, first_numeric_col: int = 1) -> TableStyle:
    return TableStyle(
        [
            ("FONT", (0, 0), (-1, -1), FONT, 8.5),
            ("FONT", (0, 0), (-1, 0), FONT_BOLD, 8.5),
            ("BACKGROUND", (0, 0), (-1, 0), _c(theme.PRIMARY)),
            ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
            ("ROWBACKGROUNDS", (0, 1), (-1, n - 1), [colors.white, _c(theme.ROW_ALT)]),
            ("ALIGN", (first_numeric_col, 1), (-1, -1), "RIGHT"),
            ("BOX", (0, 0), (-1, -1), 0.5, _c(theme.GRID)),
            ("INNERGRID", (0, 0), (-1, -1), 0.25, _c(theme.GRID)),
        ]
    )


def _bar(income: Decimal, expenses: Decimal, cur: str) -> Drawing:
    d = Drawing(170 * mm, 55 * mm)
    c = VerticalBarChart()
    c.x, c.y, c.width, c.height = 20 * mm, 8 * mm, 120 * mm, 42 * mm
    c.data = [[float(income), float(expenses)]]
    c.categoryAxis.categoryNames = ["Income", "Expenses"]
    c.categoryAxis.labels.fontName = FONT
    c.valueAxis.labels.fontName = FONT
    c.valueAxis.valueMin = 0
    c.bars[0].fillColor = _c(theme.PRIMARY)
    c.bars[(0, 1)].fillColor = _c(theme.EXPENSE)
    c.barWidth = 18
    d.add(c)
    d.add(String(145 * mm, 40 * mm, money(income, cur), fontName=FONT, fontSize=8, fillColor=_c(theme.INCOME)))
    d.add(String(145 * mm, 32 * mm, money(expenses, cur), fontName=FONT, fontSize=8, fillColor=_c(theme.EXPENSE)))
    return d


PIE_COLORS = ["0F766E", "F59E0B", "B91C1C", "1D4ED8", "7C3AED", "DB2777", "059669", "EA580C", "6B7280"]


def _pie(p: ReportPayload) -> Drawing:
    lines = [c for c in p.categoryBreakdown if c.net > 0]
    top = lines[:7]
    other = sum((c.net for c in lines[7:]), Decimal(0))
    values = [float(c.net) for c in top] + ([float(other)] if other else [])
    labels = [c.category for c in top] + (["Others"] if other else [])
    d = Drawing(170 * mm, 62 * mm)
    if not values:
        return d
    pie = Pie()
    pie.x, pie.y, pie.width, pie.height = 10 * mm, 4 * mm, 52 * mm, 52 * mm
    pie.data = values
    pie.labels = None
    for i in range(len(values)):
        pie.slices[i].fillColor = _c(PIE_COLORS[i % len(PIE_COLORS)])
        pie.slices[i].strokeColor = colors.white
    d.add(pie)
    total = sum(values)
    for i, (lab, v) in enumerate(zip(labels, values, strict=True)):
        y = 52 * mm - i * 6.5 * mm
        d.add(String(72 * mm, y, "■", fontName=FONT, fontSize=10, fillColor=_c(PIE_COLORS[i % len(PIE_COLORS)])))
        d.add(
            String(77 * mm, y, f"{lab}  {v / total * 100:.0f}%", fontName=FONT, fontSize=8.5, fillColor=_c(theme.TEXT))
        )
    return d


def _trend(p: ReportPayload) -> Drawing:
    # Daily for <= 62 days, monthly otherwise.
    series: OrderedDict[str, Decimal] = OrderedDict()
    if len(p.daily) <= 62:
        for d in p.daily:
            series[f"{d.date:%d-%m}"] = d.expenses
    else:
        for d in p.daily:
            k = f"{d.date:%b %y}"
            series[k] = series.get(k, Decimal(0)) + d.expenses
    drawing = Drawing(170 * mm, 55 * mm)
    lc = HorizontalLineChart()
    lc.x, lc.y, lc.width, lc.height = 18 * mm, 10 * mm, 145 * mm, 40 * mm
    lc.data = [[float(v) for v in series.values()]]
    names = list(series.keys())
    step = max(1, len(names) // 10)
    lc.categoryAxis.categoryNames = [n if i % step == 0 else "" for i, n in enumerate(names)]
    lc.categoryAxis.labels.fontName = FONT
    lc.categoryAxis.labels.fontSize = 6.5
    lc.valueAxis.labels.fontName = FONT
    lc.valueAxis.valueMin = 0
    lc.lines[0].strokeColor = _c(theme.EXPENSE)
    lc.lines[0].strokeWidth = 1.5
    drawing.add(lc)
    return drawing
