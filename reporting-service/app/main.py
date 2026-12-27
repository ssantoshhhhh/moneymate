"""HTTP API of the reporting service (internal network only).

POST /render/{xlsx|pdf}  body: ReportPayload v1  header: X-API-Key
  -> 200 {file_base64, sha256, size, generator_version, checks[]}
  -> 401 bad key · 413 too large · 422 schema/reconciliation failure · 500 render failure
POST /ocr/receipt  body: raw JPEG/PNG/WEBP bytes (Content-Type: image/*)  header: X-API-Key
  query: today=YYYY-MM-DD (the user's local date, for year-less receipt dates)
  -> 200 OcrReceiptResponse
  -> 401 bad key · 413 > 16 MB · 422 not a readable image · 503 OCR engine unavailable
GET /health
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import logging
import os
import time
from datetime import date
from typing import Literal

from fastapi import FastAPI, Header, HTTPException, Query, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse
from pydantic import ValidationError

from . import GENERATOR_VERSION
from .excel_generator import generate_xlsx
from .models import ReportPayload
from .ocr import ImageError, OcrUnavailable, read_receipt
from .pdf_generator import generate_pdf
from .report_calculator import reconcile
from .validators import validate_pdf, validate_xlsx

MAX_BODY_BYTES = 25 * 1024 * 1024
MAX_IMAGE_BYTES = 16 * 1024 * 1024  # = MAX_MEDIA_BYTES on the Node side
IMAGE_TYPES = {"image/jpeg", "image/jpg", "image/png", "image/webp"}

logging.basicConfig(
    level=os.environ.get("LOG_LEVEL", "INFO").upper(),
    format='{"level":"%(levelname)s","service":"reporting","msg":"%(message)s"}',
)
log = logging.getLogger("reporting")


def _api_key() -> str:
    key = os.environ.get("REPORTING_SERVICE_API_KEY", "")
    if len(key) < 24:
        raise RuntimeError("REPORTING_SERVICE_API_KEY must be set (>= 24 characters)")
    return key


app = FastAPI(title="MoneyMate Reporting", docs_url=None, redoc_url=None, openapi_url=None)


@app.get("/health")
def health() -> dict:
    return {"status": "ok", "version": GENERATOR_VERSION}


def _authorize(x_api_key: str) -> None:
    if not hmac.compare_digest(x_api_key.encode(), _api_key().encode()):
        raise HTTPException(status_code=401, detail="unauthorized")


async def _read_limited(request: Request, limit: int) -> bytes:
    """Read the body, refusing anything over `limit` without buffering it all first."""
    if int(request.headers.get("content-length") or 0) > limit:
        raise HTTPException(status_code=413, detail="payload too large")
    buf = bytearray()
    async for chunk in request.stream():
        buf += chunk
        if len(buf) > limit:
            raise HTTPException(status_code=413, detail="payload too large")
    return bytes(buf)


@app.post("/render/{fmt}")
async def render(fmt: Literal["xlsx", "pdf"], request: Request, x_api_key: str = Header(default="")) -> JSONResponse:
    _authorize(x_api_key)
    if int(request.headers.get("content-length") or 0) > MAX_BODY_BYTES:
        raise HTTPException(status_code=413, detail="payload too large")
    raw = await request.body()
    if len(raw) > MAX_BODY_BYTES:
        raise HTTPException(status_code=413, detail="payload too large")

    try:
        payload = ReportPayload.model_validate_json(raw)
    except ValidationError as e:
        # Field paths only - never echo values (financial data).
        raise HTTPException(
            status_code=422,
            detail={"error": "invalid payload", "fields": [".".join(map(str, x["loc"])) for x in e.errors()][:20]},
        ) from None

    problems = reconcile(payload)
    if problems:
        log.warning("report %s rejected: %d reconciliation problem(s)", payload.reportId, len(problems))
        raise HTTPException(status_code=422, detail={"error": "reconciliation failed", "problems": problems[:20]})

    started = time.perf_counter()
    try:
        if fmt == "xlsx":
            data, charts, _ = generate_xlsx(payload)
            checks = validate_xlsx(data, payload, charts)
        else:
            data = generate_pdf(payload)
            checks = validate_pdf(data)
    except Exception:  # noqa: BLE001
        log.exception("render failed for report %s", payload.reportId)
        raise HTTPException(status_code=500, detail="render failed") from None

    failed = [c.name for c in checks if not c.ok]
    log.info(
        "report %s rendered %s in %.0f ms (%d bytes, %d checks, %d failed)",
        payload.reportId,
        fmt,
        (time.perf_counter() - started) * 1000,
        len(data),
        len(checks),
        len(failed),
    )
    return JSONResponse(
        {
            "file_base64": base64.b64encode(data).decode(),
            "sha256": hashlib.sha256(data).hexdigest(),
            "size": len(data),
            "generator_version": GENERATOR_VERSION,
            "checks": [c.as_dict() for c in checks],
        }
    )


@app.post("/ocr/receipt")
async def ocr_receipt(
    request: Request,
    x_api_key: str = Header(default=""),
    today: date | None = Query(default=None),
) -> JSONResponse:
    """Read a receipt photo or UPI payment screenshot. Logs counts and timings only, never content."""
    _authorize(x_api_key)
    ctype = (request.headers.get("content-type") or "").split(";")[0].strip().lower()
    if ctype not in IMAGE_TYPES:
        raise HTTPException(status_code=422, detail={"error": "unsupported content type"})
    raw = await _read_limited(request, MAX_IMAGE_BYTES)
    if not raw:
        raise HTTPException(status_code=422, detail={"error": "empty body"})

    started = time.perf_counter()
    try:
        result = await run_in_threadpool(read_receipt, raw, today)
    except ImageError:
        log.info("ocr rejected: unreadable image (%d bytes)", len(raw))
        raise HTTPException(status_code=422, detail={"error": "invalid image"}) from None
    except OcrUnavailable:
        log.error("ocr engine unavailable")
        raise HTTPException(status_code=503, detail="ocr unavailable") from None
    except Exception as e:  # noqa: BLE001 - type name only: messages could carry image text
        log.error("ocr failed (%s)", type(e).__name__)
        raise HTTPException(status_code=500, detail="ocr failed") from None
    log.info(
        "ocr %s in %.0f ms (%d lines, amount=%s, date=%s, confidence=%.2f)",
        result.detected_kind,
        (time.perf_counter() - started) * 1000,
        result.line_count,
        "yes" if result.amount else "no",
        "yes" if result.date else "no",
        result.confidence,
    )
    return JSONResponse(result.model_dump())
