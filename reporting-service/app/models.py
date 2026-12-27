"""Pydantic mirror of the Node ReportPayload v1 contract.

Money is parsed into Decimal from strings; floats are rejected so that no
binary-floating-point value can enter the report.
"""
from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Annotated, Literal, Optional

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field


def _money(v: object) -> Decimal:
    if isinstance(v, float):
        raise ValueError("money must be a decimal string, not a float")
    if isinstance(v, (int, Decimal)):
        return Decimal(v)
    if isinstance(v, str):
        d = Decimal(v)
        if not d.is_finite():
            raise ValueError("money must be finite")
        return d
    raise ValueError("invalid money value")


Money = Annotated[Decimal, BeforeValidator(_money)]
Ratio = Optional[Annotated[Decimal, BeforeValidator(_money)]]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class Meta(Strict):
    title: str = Field(max_length=200)
    type: Literal["DAILY", "WEEKLY", "MONTHLY", "QUARTERLY", "YEARLY", "CUSTOM"]
    scope: Literal["FULL", "CATEGORY", "INCOME_ONLY", "EXPENSE_ONLY"]
    format: Literal["XLSX", "PDF"]
    startDate: date
    endDate: date
    timezone: str
    currency: str = Field(pattern=r"^[A-Z]{3}$")
    generatedAt: str
    userDisplayName: Optional[str]
    scopeCategory: Optional[str]


class HighestExpense(Strict):
    id: str
    date: date
    amount: Money
    description: Optional[str]
    category: Optional[str]


class Summary(Strict):
    totalIncome: Money
    totalExpenses: Money
    totalRefunds: Money
    netExpenses: Money
    totalTransfersOut: Money
    totalTransfersIn: Money
    netCashFlow: Money
    openingBalance: Optional[Money]
    closingBalance: Optional[Money]
    balanceNote: str
    savingsAmount: Money
    savingsRate: Ratio
    transactionCount: int = Field(ge=0)
    days: int = Field(ge=1)
    averageDailyExpense: Money
    highestExpense: Optional[HighestExpense]
    highestExpenseCategory: Optional[str]


class Txn(Strict):
    id: str
    date: date
    time: Optional[str]
    description: Optional[str]
    merchant: Optional[str]
    type: Literal["INCOME", "EXPENSE", "REFUND", "TRANSFER"]
    category: Optional[str]
    amount: Money
    currency: str
    paymentMethod: Optional[str]
    source: str
    account: Optional[str]
    transferDirection: Optional[Literal["OUT", "IN"]]
    createdAt: str


class CategoryLine(Strict):
    category: str
    total: Money
    refunds: Money
    net: Money
    share: Ratio
    count: int
    average: Money
    highest: Money
    lowest: Money


class DailyLine(Strict):
    date: date
    day: str
    income: Money
    expenses: Money
    refunds: Money
    net: Money
    count: int


class IncomeLine(Strict):
    category: str
    total: Money
    count: int
    average: Money
    highest: Money
    share: Ratio
    sources: str


class BudgetRow(Strict):
    month: str
    category: str
    allocated: Money
    actual: Money
    remaining: Money
    utilisation: Ratio
    status: str


class Budgets(Strict):
    available: bool
    rows: list[BudgetRow]


class RecurringRow(Strict):
    description: str
    category: Optional[str]
    type: str
    amount: Money
    frequency: str
    nextPaymentDate: Optional[date]
    status: str
    mode: str


class Recurring(Strict):
    rows: list[RecurringRow]


class ForeignRow(Strict):
    id: str
    date: date
    amount: Money
    currency: str
    description: Optional[str]


class ReportPayload(Strict):
    schemaVersion: Literal[1]
    reportId: str
    meta: Meta
    summary: Summary
    transactions: list[Txn] = Field(max_length=200_000)
    categoryBreakdown: list[CategoryLine]
    daily: list[DailyLine] = Field(max_length=1200)
    income: list[IncomeLine]
    budgets: Budgets
    recurring: Recurring
    observations: list[str]
    excludedForeignCurrency: list[ForeignRow]


# --------------------------------------------------------------------------- OCR

class OcrReceiptResponse(BaseModel):
    """Result of POST /ocr/receipt (mirrored by src/modules/ai/local-ocr.client.ts).

    Money is a plain decimal string ("1250.00"); dates are ISO YYYY-MM-DD.
    Every extracted field is nullable: the parser reports what it could read
    and never guesses a value it did not see.
    """

    model_config = ConfigDict(extra="forbid")

    detected_kind: Literal["upi_screenshot", "receipt", "unknown"]
    amount: Optional[str] = Field(default=None, pattern=r"^\d{1,13}(\.\d{1,4})?$")
    currency: Optional[str] = Field(default=None, pattern=r"^[A-Z]{3}$")
    type: Optional[Literal["EXPENSE", "INCOME"]] = None
    merchant: Optional[str] = Field(default=None, max_length=120)
    date: Optional[str] = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    date_text: Optional[str] = Field(default=None, max_length=80)
    reference: Optional[str] = Field(default=None, max_length=64)
    utr: Optional[str] = Field(default=None, pattern=r"^\d{12}$")
    tax_amount: Optional[str] = Field(default=None, pattern=r"^\d{1,13}(\.\d{1,4})?$")
    payment_method: Optional[Literal["UPI", "CASH", "DEBIT_CARD", "CREDIT_CARD"]] = None
    confidence: float = Field(ge=0, le=1)
    notes: list[str] = Field(default_factory=list, max_length=10)
    raw_text: str = Field(default="", max_length=5000)
    line_count: int = Field(ge=0)
