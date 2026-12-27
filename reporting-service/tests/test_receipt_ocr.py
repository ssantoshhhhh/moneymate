"""Receipt / UPI-screenshot OCR: parsers on hand-written OCR output + the HTTP endpoint.

No real photos and no PaddleOCR needed: the parsers take (bbox, text, score)
tuples, and the endpoint tests inject a fake engine.
"""

from __future__ import annotations

import builtins
import logging
import tempfile
from datetime import date
from decimal import Decimal

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient

from app.main import MAX_IMAGE_BYTES, app
from app.ocr import ImageError, OcrUnavailable, read_receipt
from app.ocr import engine as engines
from app.ocr.classify import classify
from app.ocr.dates import find_date
from app.ocr.image import MAX_OCR_SIDE, decode_image, estimate_skew, preprocess_receipt, rotate
from app.ocr.lines import to_lines
from app.ocr.numbers import find_amounts, parse_number
from app.ocr.receipt import parse_receipt, receipt_total
from app.ocr.upi import parse_upi

KEY = "test-key-test-key-test-key-1234"
TODAY = date(2026, 12, 27)
client = TestClient(app)


def t(text: str, x0: float, y0: float, x1: float | None = None, h: float = 30, score: float = 0.97):
    """One OCR result with a 4-point polygon, as PaddleOCR returns it."""
    x1 = x0 + 12 * len(text) if x1 is None else x1
    return ([[x0, y0], [x1, y0], [x1, y0 + h], [x0, y0 + h]], text, score)


def lines(*raw):
    return to_lines(raw)


def png(w: int = 400, h: int = 600) -> bytes:
    ok, buf = cv2.imencode(".png", np.full((h, w, 3), 255, np.uint8))
    assert ok
    return buf.tobytes()


class FakeEngine:
    def __init__(self, raw):
        self.raw = list(raw)
        self.calls = 0

    def run(self, image):
        assert isinstance(image, np.ndarray)
        self.calls += 1
        return self.raw


@pytest.fixture(autouse=True)
def _reset_engine():
    yield
    engines.set_engine(None)


PHONEPE_PAID = [
    t("Transaction Successful", 60, 80),
    t("12:30 pm on 26 Dec 2026", 60, 120, h=22),
    t("Paid to", 60, 220, h=22),
    t("RAMESH KIRANA STORE", 60, 255),
    t("ramesh.kirana@ybl", 60, 292, h=20),
    t("₹1,250", 60, 360, 260, h=64),
    t("Transfer Details", 60, 470),
    t("Transaction ID", 60, 520, h=22),
    t("T2612261230123456789012", 60, 548, h=22),
    t("Debited from", 60, 610, h=22),
    t("XXXXXXXX4321", 60, 640, h=22),
    t("₹1,250", 560, 640, h=22),
    t("UTR: 412345678901", 60, 672, h=22),
    t("Powered by UPI", 60, 760, h=18),
]

DMART_RECEIPT = [
    t("DMART", 150, 30, 330, h=52),
    t("Avenue Supermarts Ltd", 110, 95, h=22),
    t("GSTIN: 27AAACA1234A1Z5", 100, 122, h=22),
    t("Bill No: 4521   Date: 26/12/2026", 40, 160, h=22),
    t("Item", 40, 210, h=22),
    t("Qty", 260, 210, h=22),
    t("Amount", 420, 210, h=22),
    t("Milk 1L", 40, 245, h=22),
    t("1", 270, 245, h=22),
    t("62.00", 430, 245, h=22),
    t("Bread", 40, 275, h=22),
    t("1", 270, 275, h=22),
    t("45.00", 430, 275, h=22),
    t("Sub Total", 40, 330, h=22),
    t("107.00", 430, 330, h=22),
    t("CGST @2.5%", 40, 360, h=22),
    t("2.68", 440, 360, h=22),
    t("SGST @2.5%", 40, 390, h=22),
    t("2.68", 440, 390, h=22),
    t("Total Qty: 2", 40, 420, h=22),
    t("GRAND TOTAL", 40, 462, h=26),
    t("2", 270, 463, h=26),
    t("112.36", 425, 466, h=26),
    t("Cash", 40, 510, h=22),
    t("120.00", 430, 510, h=22),
    t("Change", 40, 540, h=22),
    t("7.64", 440, 540, h=22),
    t("Thank you! Visit again", 80, 600, h=22),
]


# --------------------------------------------------------------------------- numbers & dates


@pytest.mark.parametrize(
    "raw,expected",
    [
        ("1,250", "1250"),
        ("1,25,000.50", "125000.50"),
        ("450,00", "450.00"),
        ("450 . 00", "450.00"),
        ("1250", "1250"),
        ("12,50", "12.50"),
    ],
)
def test_parse_number(raw, expected):
    assert parse_number(raw) == Decimal(expected)


@pytest.mark.parametrize("raw", ["0", "12,3456", "1,2,3", "9999999999"])
def test_parse_number_rejects_implausible(raw):
    assert parse_number(raw) is None


def test_find_amounts_handles_currency_and_ocr_confusions():
    assert [h.value for h in find_amounts("TOTAL Rs.45O.OO")] == [Decimal("450.00")]
    hits = find_amounts("Paid ₹1,250 to Ramesh")
    assert hits[0].value == Decimal("1250") and hits[0].has_currency
    assert find_amounts("INV2026") == []  # digits glued to letters are not amounts


@pytest.mark.parametrize(
    "text,expected",
    [
        ("12:30 pm on 26 Dec 2026", date(2026, 12, 26)),
        ("Date: 26/12/2026", date(2026, 12, 26)),
        ("26-Dec-26 18:04", date(2026, 12, 26)),
        ("Dec 5, 2026", date(2026, 12, 5)),
        ("2026-11-30", date(2026, 11, 30)),
        ("05.11.2026", date(2026, 11, 5)),
        ("12/25/2026", date(2026, 12, 25)),  # impossible as DD/MM -> US order
        ("28 Dec", date(2025, 12, 28)),  # no year and in the future -> last year
        ("3rd January 2026", date(2026, 1, 3)),
    ],
)
def test_find_date(text, expected):
    found, text_seen = find_date([text], TODAY)
    assert found == expected and text_seen


def test_find_date_ignores_invalid_dates():
    assert find_date(["31/02/2026", "Ref 1234"], TODAY) == (None, None)


# --------------------------------------------------------------------------- Branch A: UPI


def test_classifies_payment_screenshot_and_receipt():
    assert classify(lines(*PHONEPE_PAID)) == "upi_screenshot"
    assert classify(lines(*DMART_RECEIPT)) == "receipt"
    assert classify(lines(t("hello world", 0, 0))) == "unknown"
    # a printed bill that was paid by UPI is still a receipt
    assert classify(lines(t("GSTIN 29AB", 0, 0), t("Total 300.00", 0, 40), t("Paid via Paytm", 0, 80))) == "receipt"


def test_phonepe_paid_screenshot():
    p = parse_upi(lines(*PHONEPE_PAID), TODAY)
    assert p.kind == "upi_screenshot"
    assert p.amount == Decimal("1250")
    assert p.type == "EXPENSE"
    assert p.merchant == "RAMESH KIRANA STORE"
    assert p.date == date(2026, 12, 26)
    assert p.utr == "412345678901" and p.reference == "412345678901"
    assert (p.currency, p.payment_method) == ("INR", "UPI")
    assert p.confidence > 0.8 and not p.notes


def test_rupee_misread_as_2_is_resolved_by_the_second_copy():
    raw = [x for x in PHONEPE_PAID if x[1] != "₹1,250"]
    raw += [t("2500", 60, 360, 260, h=64), t("₹500", 560, 640, h=22)]
    assert parse_upi(lines(*raw), TODAY).amount == Decimal("500")


def test_same_leading_2_on_every_copy_is_a_real_digit():
    # PP-OCRv5 (en) reads "₹" as "F" or drops it - never as "2" in our live
    # runs - so "2500" on both copies of the amount is a genuine ₹2,500.
    raw = [x for x in PHONEPE_PAID if x[1] != "₹1,250"]
    raw += [t("2500", 60, 360, 260, h=64), t("2500", 560, 640, h=22)]
    p = parse_upi(lines(*raw), TODAY)
    assert p.amount == Decimal("2500") and not p.notes


def test_live_ocr_rupee_readings():
    # Exact strings PaddleOCR produced for ₹ amounts on rendered PhonePe screens.
    for big, small, expected in [("F1,250", "F1,250", "1250"), ("F500", "F500", "500"), ("F2,000", "2,000", "2000")]:
        raw = [x for x in PHONEPE_PAID if x[1] != "₹1,250"] + [t(big, 60, 360, 260, h=64), t(small, 560, 640, h=22)]
        assert parse_upi(lines(*raw), TODAY).amount == Decimal(expected)


@pytest.mark.parametrize(
    "big,expected", [("Z750", "750"), ("₹ 2,000.50", "2000.50"), ("Rs. 99", "99"), ("2 300", "300")]
)
def test_rupee_symbol_variants(big, expected):
    raw = [x for x in PHONEPE_PAID if x[1] != "₹1,250"] + [t(big, 60, 360, 260, h=64)]
    assert parse_upi(lines(*raw), TODAY).amount == Decimal(expected)


def test_ambiguous_leading_2_is_flagged_not_guessed_silently():
    raw = [x for x in PHONEPE_PAID if x[1] != "₹1,250"] + [t("2500", 60, 360, 260, h=64)]
    p = parse_upi(lines(*raw), TODAY)
    assert p.amount == Decimal("2500")
    assert p.confidence < 0.7 and p.notes


def test_phonepe_received_is_income():
    raw = [
        t("Received Successfully", 60, 80),
        t("Received from", 60, 200, h=22),
        t("PRIYA SHARMA", 60, 232),
        t("+91 98765 43210", 60, 268, h=20),
        t("₹2,000", 60, 330, 240, h=64),
        t("Credited to", 60, 450, h=22),
        t("XXXXXXXX1111", 60, 480, h=22),
        t("UTR: 512345678902", 60, 512, h=22),
        t("05:10 pm on 20 Dec 2026", 60, 560, h=22),
    ]
    p = parse_upi(lines(*raw), TODAY)
    assert (p.type, p.amount, p.merchant) == ("INCOME", Decimal("2000"), "PRIYA SHARMA")
    assert p.date == date(2026, 12, 20) and p.utr == "512345678902"


def test_google_pay_screenshot():
    raw = [
        t("₹349", 150, 120, 300, h=70),
        t("To Swiggy", 120, 220),
        t("Completed", 140, 260, h=22),
        t("26 Dec 2026, 8:15 pm", 120, 290, h=22),
        t("UPI transaction ID", 40, 400, h=22),
        t("634512345678", 40, 428, h=22),
        t("From: SANTOSH (HDFC Bank)", 40, 470, h=22),
        t("Google Pay", 40, 520, h=22),
    ]
    found = lines(*raw)
    assert classify(found) == "upi_screenshot"
    p = parse_upi(found, TODAY)
    assert (p.amount, p.merchant, p.type) == (Decimal("349"), "Swiggy", "EXPENSE")
    assert p.utr == "634512345678" and p.date == date(2026, 12, 26)


def test_paytm_inline_name():
    raw = [
        t("Paid Successfully to Chai Point", 40, 100),
        t("₹ 60", 40, 160, 140, h=56),
        t("UPI Ref No: 734512345671", 40, 260, h=22),
        t("Paytm", 40, 300, h=22),
    ]
    p = parse_upi(lines(*raw), TODAY)
    assert (p.amount, p.merchant, p.utr) == (Decimal("60"), "Chai Point", "734512345671")


def test_upi_without_amount_reports_none():
    p = parse_upi(lines(t("Paid to", 0, 0), t("Ramesh", 0, 40), t("UTR 412345678901", 0, 80)), TODAY)
    assert p.amount is None and p.confidence == 0


# --------------------------------------------------------------------------- Branch B: receipts


def test_receipt_total_uses_rightmost_box_on_the_grand_total_row():
    p = parse_receipt(lines(*DMART_RECEIPT), TODAY)
    assert p.kind == "receipt"
    assert p.amount == Decimal("112.36")  # not the qty "2", not Sub Total, not Cash tendered
    assert p.merchant == "DMART"
    assert p.date == date(2026, 12, 26)
    assert p.tax_amount == Decimal("5.36")
    assert p.payment_method == "CASH"
    assert p.currency == "INR"
    assert p.confidence > 0.8


def test_row_matching_tolerates_slight_skew_and_ignores_the_next_row():
    found = lines(
        t("Cafe Coffee Day", 60, 20, h=40),
        t("TOTAL", 40, 500, h=30),
        t("450.00", 420, 509, h=30),  # 9px lower: same row
        t("Paid", 40, 545, h=30),
        t("500.00", 470, 548, h=30),  # next row, further right
    )
    assert receipt_total(found)[0] == Decimal("450.00")


def test_label_misread_and_inline_total():
    assert receipt_total(lines(t("T0TAL", 40, 300), t("380.00", 400, 300)))[0] == Decimal("380.00")
    assert receipt_total(lines(t("TOTAL Rs.450.00", 40, 300, 400)))[0] == Decimal("450.00")


def test_strongest_label_wins():
    found = lines(
        t("Total", 40, 300),
        t("400.00", 400, 300),
        t("Net Amount", 40, 340),
        t("420.00", 400, 340),
        t("Total Savings", 40, 380),
        t("50.00", 400, 380),
    )
    assert receipt_total(found)[0] == Decimal("420.00")


def test_receipt_amount_formats():
    assert receipt_total(lines(t("Amount Payable", 40, 300), t("1,25,000.50", 400, 300)))[0] == Decimal("125000.50")
    assert receipt_total(lines(t("Grand Total", 40, 300), t("Rs 450,00", 400, 300)))[0] == Decimal("450.00")


def test_receipt_without_total_label_has_no_amount():
    p = parse_receipt(lines(t("Some Store", 40, 20, h=40), t("GSTIN 29AB", 40, 80), t("Milk 62.00", 40, 120)), TODAY)
    assert p.kind == "receipt" and p.amount is None and p.confidence == 0


def test_merchant_skips_headers_and_addresses():
    found = lines(
        t("TAX INVOICE", 120, 10, h=24),
        t("Welcome to Hotel Saravana", 60, 45, h=40),
        t("12 MG Road, Chennai 600001", 60, 95, h=20),
        t("Ph: 044-24345678", 60, 120, h=20),
        t("Grand Total", 40, 400),
        t("540.00", 400, 400),
    )
    assert parse_receipt(found, TODAY).merchant == "Hotel Saravana"


# --------------------------------------------------------------------------- pipeline & images


def test_to_lines_accepts_rect_boxes_and_drops_low_scores():
    found = to_lines([([10, 50, 100, 80], "B", 0.9), ([10, 10, 100, 40], "A", 0.9), ([0, 0, 5, 5], "noise", 0.1)])
    assert [ln.text for ln in found] == ["A", "B"]


def test_decode_rejects_non_images():
    for bad in (b"", b"not an image", b"\x89PNG\r\n\x1a\n" + b"\0" * 20, b"%PDF-1.7 ..."):
        with pytest.raises(ImageError):
            decode_image(bad)


def test_decode_downscales_huge_images():
    ok, buf = cv2.imencode(".jpg", np.full((3000, 5000, 3), 200, np.uint8))
    assert decode_image(buf.tobytes()).shape[1] == MAX_OCR_SIDE


def test_upi_screenshot_is_read_once_receipt_twice():
    eng = FakeEngine(PHONEPE_PAID)
    res = read_receipt(png(), TODAY, engine=eng)
    assert res.detected_kind == "upi_screenshot" and eng.calls == 1
    assert (res.amount, res.utr, res.date) == ("1250.00", "412345678901", "2026-12-26")

    eng = FakeEngine(DMART_RECEIPT)
    res = read_receipt(png(), TODAY, engine=eng)
    assert res.detected_kind == "receipt" and eng.calls == 2  # raw + preprocessed
    assert (res.amount, res.tax_amount, res.merchant) == ("112.36", "5.36", "DMART")


def test_blank_image_is_unknown():
    res = read_receipt(png(), TODAY, engine=FakeEngine([]))
    assert (res.detected_kind, res.amount, res.line_count, res.confidence) == ("unknown", None, 0, 0)


def test_images_never_touch_the_filesystem(monkeypatch):
    def forbidden(*_a, **_k):
        raise AssertionError("filesystem access during OCR")

    monkeypatch.setattr(builtins, "open", forbidden)
    monkeypatch.setattr(cv2, "imwrite", forbidden)
    monkeypatch.setattr(tempfile, "NamedTemporaryFile", forbidden)
    monkeypatch.setattr(tempfile, "mkstemp", forbidden)
    assert read_receipt(png(), TODAY, engine=FakeEngine(DMART_RECEIPT)).amount == "112.36"


def _text_image(lines_of_text=8) -> np.ndarray:
    img = np.full((900, 900), 255, np.uint8)
    for i in range(lines_of_text):
        cv2.putText(img, "TOTAL 450.00 MILK BREAD 62.00", (60, 120 + i * 90), cv2.FONT_HERSHEY_SIMPLEX, 1.1, 0, 3)
    return img


@pytest.mark.parametrize("angle", [4.0, -4.0])
def test_deskew_estimates_and_corrects_rotation(angle):
    tilted = rotate(_text_image(), angle)
    est = estimate_skew(tilted)
    assert 2.5 <= abs(est) <= 5.5
    assert abs(estimate_skew(rotate(tilted, est))) < 1.0


def test_preprocess_returns_a_three_channel_image():
    out = preprocess_receipt(cv2.cvtColor(_text_image(), cv2.COLOR_GRAY2BGR))
    assert out.ndim == 3 and out.shape[2] == 3


# --------------------------------------------------------------------------- HTTP endpoint


def post(body: bytes, ctype: str = "image/png", key: str | None = KEY, today: str | None = "2026-12-27"):
    headers = {"content-type": ctype}
    if key is not None:
        headers["x-api-key"] = key
    return client.post("/ocr/receipt", content=body, headers=headers, params={"today": today} if today else None)


def test_endpoint_requires_api_key():
    assert post(png(), key=None).status_code == 401
    assert post(png(), key="wrong-key-wrong-key-wrong-key").status_code == 401


def test_endpoint_rejects_oversized_payload():
    assert post(b"\xff\xd8\xff" + b"\0" * MAX_IMAGE_BYTES, ctype="image/jpeg").status_code == 413


def test_endpoint_rejects_invalid_images(caplog):
    engines.set_engine(FakeEngine(PHONEPE_PAID))
    assert post(b"definitely not an image").status_code == 422
    assert post(png(), ctype="application/pdf").status_code == 422
    assert post(b"").status_code == 422
    assert "definitely" not in caplog.text


def test_endpoint_reads_screenshot_without_logging_its_content(caplog):
    engines.set_engine(FakeEngine(PHONEPE_PAID))
    with caplog.at_level(logging.INFO, logger="reporting"):
        r = post(png())
    assert r.status_code == 200
    body = r.json()
    assert body["detected_kind"] == "upi_screenshot"
    assert (body["amount"], body["type"], body["merchant"]) == ("1250.00", "EXPENSE", "RAMESH KIRANA STORE")
    assert (body["date"], body["utr"], body["payment_method"]) == ("2026-12-26", "412345678901", "UPI")
    assert body["line_count"] == len(PHONEPE_PAID)
    assert "ocr upi_screenshot" in caplog.text
    for secret in ("RAMESH", "1250", "1,250", "412345678901", "ybl"):
        assert secret not in caplog.text


def test_endpoint_reports_missing_engine(monkeypatch):
    def unavailable():
        raise OcrUnavailable("paddleocr is not installed")

    monkeypatch.setattr(engines, "get_engine", unavailable)
    assert post(png()).status_code == 503


def test_endpoint_rejects_bad_today_param():
    engines.set_engine(FakeEngine(PHONEPE_PAID))
    assert post(png(), today="27-12-2026").status_code == 422


# Real PhonePe "Transaction Successful" screen (Dec 2026 layout), as PaddleOCR read it:
# positions, sizes and the stray digits OCR'd from icons are kept; personal details are replaced.
# The amount sits on the payee row ("₹" read as "F"), and the round "Resend" icon became a
# "5" that is the TALLEST text on the screen - it must not win over the marked, repeated F120.
PHONEPE_2026 = [
    t("19:364", 109, 62, 289, h=52),
    t("5G+ 72", 774, 60, 999, h=56),
    t("Transaction Successful", 295, 170, 808, h=47),
    t("27 December 2026 at 19:36", 333, 225, 769, h=34),
    t("Paid to", 59, 340, 198, h=47),
    t("SREE GANESH STORES", 217, 435, 852, h=44),
    t("F120", 929, 429, 1043, h=54, score=0.88),
    t("7", 91, 455, 159, h=55),
    t("ganesh.stores@ybl", 217, 498, 554, h=44),
    t("Payment Details", 188, 646, 486, h=47),
    t("PhonePe Transaction ID", 65, 747, 437, h=34),
    t("T2612271936030000000001", 64, 804, 593, h=43),
    t("0", 984, 801, 1033, h=54, score=0.85),
    t("Debited from", 64, 894, 272, h=35),
    t("XXXXXXXX1111", 197, 967, 535, h=43),
    t("F120", 936, 966, 1040, h=48),
    t("UTR: 900000000001", 196, 1041, 554, h=37),
    t("0", 986, 1033, 1042, h=56, score=0.65),
    t("5", 120, 1235, 183, h=66, score=0.70),
    t("KY", 508, 1232, 594, h=74, score=0.84),
    t("Resend", 90, 1357, 217, h=41),
    t("Pay Again", 268, 1375, 434, h=49),
    t("Share", 897, 1356, 1002, h=42),
    t("Contact PhonePe Support", 190, 1558, 669, h=49),
    t("Powered by", 454, 1700, 648, h=48),
    t("UPI", 413, 1756, 531, h=44),
]


def test_phonepe_amount_on_payee_row_beats_icon_digits():
    found = lines(*PHONEPE_2026)
    assert classify(found) == "upi_screenshot"
    p = parse_upi(found, TODAY)
    assert p.amount == Decimal("120")  # not the "5" from the Resend icon
    assert p.merchant == "SREE GANESH STORES"
    assert (p.date, p.utr, p.type) == (date(2026, 12, 27), "900000000001", "EXPENSE")
    assert p.confidence >= 0.7 and not p.notes  # no "hard to read" warning for a clean screenshot


def test_unmarked_single_digit_never_beats_a_multi_digit_amount():
    raw = [x for x in PHONEPE_PAID if x[1] != "₹1,250"] + [t("1250", 60, 360, 260, h=40), t("5", 60, 700, h=70)]
    assert parse_upi(lines(*raw), TODAY).amount == Decimal("1250")
