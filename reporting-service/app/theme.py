"""Shared visual identity for Excel and PDF reports."""
from __future__ import annotations

PRIMARY = "0F766E"  # teal 700
PRIMARY_LIGHT = "CCFBF1"
ACCENT = "F59E0B"
INCOME = "15803D"
EXPENSE = "B91C1C"
REFUND = "1D4ED8"
TRANSFER = "6B7280"
TEXT = "111827"
MUTED = "6B7280"
GRID = "E5E7EB"
ROW_ALT = "F9FAFB"
EXCEEDED_FILL = "FEE2E2"
NEAR_FILL = "FEF3C7"
OK_FILL = "DCFCE7"

FONT_NAME = "Calibri"

CURRENCY_SYMBOLS = {"INR": "₹", "USD": "$", "EUR": "€", "GBP": "£", "AED": "AED ", "SGD": "S$", "JPY": "¥", "AUD": "A$", "CAD": "C$"}


def symbol(currency: str) -> str:
    return CURRENCY_SYMBOLS.get(currency, f"{currency} ")


def excel_money_format(currency: str) -> str:
    """Indian digit grouping for INR (1,00,000.00), western grouping otherwise."""
    s = symbol(currency).replace('"', "")
    if currency == "INR":
        return (
            f'[>=10000000]"{s}"##\\,##\\,##\\,##0.00;'
            f'[>=100000]"{s}"##\\,##\\,##0.00;'
            f'"{s}"#,##0.00'
        )
    return f'"{s}"#,##0.00;-"{s}"#,##0.00'


DATE_FORMAT = "DD-MM-YYYY"
PERCENT_FORMAT = "0.0%"
