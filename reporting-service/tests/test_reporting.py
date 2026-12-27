import base64
import copy
import hashlib
import io
import random
import time
import zipfile
from datetime import date, timedelta
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from openpyxl import load_workbook
from pydantic import ValidationError

from app.excel_generator import SHEETS, TX_HEADERS, generate_xlsx
from app.main import app
from app.models import ReportPayload
from app.pdf_generator import generate_pdf, group_indian, money
from app.report_calculator import reconcile
from app.validators import validate_pdf, validate_xlsx

KEY = "test-key-test-key-test-key-1234"
client = TestClient(app)


def render(payload: dict, fmt: str = "xlsx"):
    return client.post(f"/render/{fmt}", json=payload, headers={"x-api-key": KEY})


def workbook(payload: dict):
    p = ReportPayload.model_validate(payload)
    data, charts, _ = generate_xlsx(p)
    return p, data, charts, load_workbook(io.BytesIO(data))


# --------------------------------------------------------------- contract & integrity


def test_fixture_parses_and_reconciles(sample):
    assert reconcile(ReportPayload.model_validate(sample)) == []


def test_rejects_floats_for_money(sample):
    sample["summary"]["totalIncome"] = 39500.0
    with pytest.raises(ValidationError):
        ReportPayload.model_validate(sample)


def test_tampered_total_is_rejected(sample):
    sample["summary"]["totalIncome"] = "39500.01"
    res = render(sample)
    assert res.status_code == 422
    assert any("total income" in p for p in res.json()["detail"]["problems"])


def test_out_of_period_transaction_is_rejected(sample):
    sample["transactions"][0]["date"] = "2026-11-30"
    problems = reconcile(ReportPayload.model_validate(sample))
    assert any("outside the reporting period" in p for p in problems)


def test_transfer_leaking_into_expenses_is_rejected(sample):
    t = next(x for x in sample["transactions"] if x["type"] == "TRANSFER")
    t["type"] = "EXPENSE"
    assert reconcile(ReportPayload.model_validate(sample))


def test_unknown_fields_rejected(sample):
    sample["meta"]["userId"] = "someone-else"
    assert render(sample).status_code == 422


# --------------------------------------------------------------- API


def test_requires_api_key(sample):
    assert client.post("/render/xlsx", json=sample).status_code == 401
    assert client.post("/render/xlsx", json=sample, headers={"x-api-key": "wrong"}).status_code == 401


def test_health():
    assert client.get("/health").json()["status"] == "ok"


def test_render_xlsx_endpoint_returns_verified_file(sample):
    res = render(sample)
    assert res.status_code == 200
    body = res.json()
    data = base64.b64decode(body["file_base64"])
    assert hashlib.sha256(data).hexdigest() == body["sha256"]
    assert body["size"] == len(data)
    assert data[:2] == b"PK"
    assert all(c["ok"] for c in body["checks"]), [c for c in body["checks"] if not c["ok"]]


def test_render_pdf_endpoint(sample):
    sample["meta"]["format"] = "PDF"
    res = render(sample, "pdf")
    assert res.status_code == 200
    data = base64.b64decode(res.json()["file_base64"])
    assert data.startswith(b"%PDF-")
    assert all(c["ok"] for c in res.json()["checks"])


# --------------------------------------------------------------- workbook structure


def test_eight_sheets_in_order_plus_hidden_checks(sample):
    _, _, _, wb = workbook(sample)
    assert wb.sheetnames[:8] == SHEETS
    assert wb["_checks"].sheet_state == "hidden"


def test_transactions_sheet(sample):
    p, _, _, wb = workbook(sample)
    ws = wb["All Transactions"]
    assert [c.value for c in ws[1]] == TX_HEADERS
    ids = [r[0] for r in ws.iter_rows(min_row=2, max_col=1, values_only=True) if r[0]]
    assert len(ids) == len(p.transactions)
    dates = [r[1] for r in ws.iter_rows(min_row=2, max_row=len(ids) + 1, values_only=True)]
    assert dates == sorted(dates), "chronological order"
    assert ws.freeze_panes == "A2"
    assert "Transactions" in ws.tables
    assert ws.auto_filter is not None or ws.tables["Transactions"].autoFilter is not None
    assert ws.cell(row=2, column=2).number_format == "DD-MM-YYYY"
    fmt = ws.cell(row=2, column=8).number_format
    assert "₹" in fmt and "##\\,##\\,##0.00" in fmt  # Indian grouping
    assert len(ws.conditional_formatting) >= 1
    # USD row excluded from INR totals and not present in the sheet
    assert all(ws.cell(row=i, column=9).value == "INR" for i in range(2, len(ids) + 2))


def test_transaction_totals_are_formulas(sample):
    _, _, _, wb = workbook(sample)
    ws = wb["All Transactions"]
    formulas = [
        c.value for row in ws.iter_rows() for c in row if isinstance(c.value, str) and c.value.startswith("=SUMIFS")
    ]
    assert len(formulas) == 3


def test_category_breakdown_totals_match_payload(sample):
    p, _, _, wb = workbook(sample)
    ws = wb["Category Breakdown"]
    rows = list(ws.iter_rows(min_row=2, max_row=len(p.categoryBreakdown) + 1, values_only=True))
    assert [r[0] for r in rows] == [c.category for c in p.categoryBreakdown]
    assert abs(sum(Decimal(str(r[1])) for r in rows) - p.summary.netExpenses) < Decimal("0.01")
    assert str(ws.cell(row=2, column=3).value).startswith("=IF(SUM(")
    total_row = len(p.categoryBreakdown) + 2
    assert ws.cell(row=total_row, column=2).value.startswith("=SUM(")


def test_daily_breakdown_covers_every_date(sample):
    p, _, _, wb = workbook(sample)
    ws = wb["Daily Breakdown"]
    days = [r[0] for r in ws.iter_rows(min_row=2, max_row=32, values_only=True)]
    assert len(days) == 31
    assert days[0].date() == date(2026, 12, 1) and days[-1].date() == date(2026, 12, 31)
    assert abs(
        sum(Decimal(str(r[3])) for r in ws.iter_rows(min_row=2, max_row=32, values_only=True)) - p.summary.totalExpenses
    ) < Decimal("0.01")


def test_budget_sheet_highlights_exceeded(sample):
    _, _, _, wb = workbook(sample)
    ws = wb["Budget Analysis"]
    values = [c.value for row in ws.iter_rows() for c in row if c.value is not None]
    assert "Exceeded" in values
    assert any(isinstance(v, str) and v.startswith("=C") for v in values)  # remaining = formula
    assert len(ws.conditional_formatting) >= 1


def test_recurring_sheet_is_labelled_not_counted(sample):
    _, _, _, wb = workbook(sample)
    ws = wb["Recurring Transactions"]
    assert "NOT included in any totals" in ws["A3"].value
    assert any(r[0] == "Rent" for r in ws.iter_rows(values_only=True))


def test_summary_values_and_notes(sample):
    p, _, _, wb = workbook(sample)
    ws = wb["Executive Summary"]
    pairs = {r[0]: r[1] for r in ws.iter_rows(min_row=6, max_row=20, max_col=2, values_only=True)}
    assert pairs["Total income"] == 39500.0
    assert pairs["Opening balance"] == "Not available"
    assert pairs["Total transactions"] == p.summary.transactionCount
    texts = " ".join(str(c.value) for row in ws.iter_rows() for c in row if isinstance(c.value, str))
    assert "Transfers between your own accounts are not counted" in texts
    assert "other currencies" in texts


def test_charts_and_recalc_flag(sample):
    p, data, charts, _ = workbook(sample)
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        names = [n for n in z.namelist() if n.startswith("xl/charts/chart")]
        assert 'fullCalcOnLoad="1"' in z.read("xl/workbook.xml").decode()
        titles = " ".join(z.read(n).decode() for n in names)
    assert len(names) == charts == 6  # 3 summary + category + daily + budget
    for title in [
        "Income vs Expenses",
        "Category-wise Spending Distribution",
        "Spending Trend",
        "Daily Spending Trend",
    ]:
        assert title in titles
    assert all(c.ok for c in validate_xlsx(data, p, charts))


def test_empty_period(empty):
    p, data, charts, wb = workbook(empty)
    assert charts == 0
    assert wb["All Transactions"]["A2"].value == "No transactions in this period."
    assert "No budgets were set" in wb["Budget Analysis"]["A4"].value
    assert all(c.ok for c in validate_xlsx(data, p, charts))
    assert render(empty).status_code == 200


def test_large_period_50k_rows_under_time_budget(sample):
    big = copy.deepcopy(sample)
    rng = random.Random(7)
    start = date(2026, 1, 1)
    txs, daily = [], {}
    for i in range(50_000):
        d = start + timedelta(days=rng.randrange(365))
        amt = Decimal(rng.randrange(100, 500_00)) / 100
        txs.append(
            {
                **sample["transactions"][3],
                "id": f"big-{i}",
                "date": d.isoformat(),
                "amount": f"{amt:.2f}",
                "type": "EXPENSE",
                "category": "Food",
                "transferDirection": None,
                "currency": "INR",
            }
        )
        daily[d] = daily.get(d, Decimal(0)) + amt
    total = sum(daily.values(), Decimal(0))
    big["meta"].update(startDate="2026-01-01", endDate="2026-12-31", type="YEARLY")
    big["transactions"] = txs
    big["daily"] = [
        {
            "date": (start + timedelta(days=k)).isoformat(),
            "day": "Day",
            "income": "0.00",
            "expenses": f"{daily.get(start + timedelta(days=k), Decimal(0)):.2f}",
            "refunds": "0.00",
            "net": f"{-daily.get(start + timedelta(days=k), Decimal(0)):.2f}",
            "count": 0,
        }
        for k in range(365)
    ]
    big["categoryBreakdown"] = [
        {
            "category": "Food",
            "total": f"{total:.2f}",
            "refunds": "0.00",
            "net": f"{total:.2f}",
            "share": "1",
            "count": 50_000,
            "average": "1.00",
            "highest": "1.00",
            "lowest": "1.00",
        }
    ]
    big["income"] = []
    big["summary"].update(
        totalIncome="0.00",
        totalExpenses=f"{total:.2f}",
        totalRefunds="0.00",
        netExpenses=f"{total:.2f}",
        netCashFlow=f"{-total:.2f}",
        totalTransfersOut="0.00",
        totalTransfersIn="0.00",
        transactionCount=50_000,
        savingsRate=None,
        savingsAmount="0.00",
    )
    p = ReportPayload.model_validate(big)
    assert reconcile(p) == []
    t0 = time.perf_counter()
    data, charts, _ = generate_xlsx(p)
    elapsed = time.perf_counter() - t0
    assert elapsed < 60, f"took {elapsed:.1f}s"
    assert all(c.ok for c in validate_xlsx(data, p, charts))


# --------------------------------------------------------------- PDF


def test_pdf_generation_and_money_format(sample):
    p = ReportPayload.model_validate(sample)
    data = generate_pdf(p)
    assert all(c.ok for c in validate_pdf(data))
    assert group_indian(Decimal("12345678.90")) == "1,23,45,678.90"
    assert group_indian(Decimal("100000")) == "1,00,000"
    assert money(Decimal("-500"), "USD") == "-$500"


def test_pdf_empty_period(empty):
    data = generate_pdf(ReportPayload.model_validate(empty))
    assert data.startswith(b"%PDF-")


def test_user_text_never_becomes_a_formula_or_pdf_markup(sample):
    t = next(x for x in sample["transactions"] if x["type"] == "EXPENSE")
    t["description"] = '=HYPERLINK("http://evil.example","click")'
    t["merchant"] = "@SUM(1+1)"
    sample["observations"] = ['<a href="http://evil.example">click</a> & <b>bold</b>']
    p = ReportPayload.model_validate(sample)
    data, _, _ = generate_xlsx(p)
    wb = load_workbook(io.BytesIO(data))
    cells = [
        c
        for row in wb["All Transactions"].iter_rows()
        for c in row
        if isinstance(c.value, str) and "HYPERLINK" in c.value
    ]
    assert cells and all(c.data_type == "s" and not c.value.startswith("=") for c in cells)
    pdf = generate_pdf(p)
    assert b"evil.example" not in pdf.split(b"/URI")[0] if b"/URI" in pdf else True
    assert b"/URI" not in pdf  # no live link injected
