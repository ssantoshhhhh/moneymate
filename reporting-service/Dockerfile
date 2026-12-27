# MoneyMate reporting service (internal only - never exposed publicly).
# Renders Excel/PDF reports and reads receipt / UPI-screenshot images locally.
FROM python:3.12-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PIP_DEFAULT_TIMEOUT=120 PIP_RETRIES=5
# DejaVu Sans contains the ₹ glyph used in PDF statements; libgomp1 is
# PaddlePaddle's OpenMP runtime.
RUN apt-get update && apt-get install -y --no-install-recommends fonts-dejavu-core libgomp1 \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /srv
COPY requirements.txt requirements-ocr.txt ./
# paddlex pins the GUI build opencv-contrib-python (it needs libGL, which this
# image does not have) and checks for it by package name. Both wheels ship the
# same cv2/ files, so reinstalling the headless wheel last makes the headless
# binary the one that loads (paddlex uses no contrib or GUI modules). The
# import check fails the build if the GUI binary won.
RUN pip install -r requirements.txt -r requirements-ocr.txt \
  && pip install --force-reinstall --no-deps opencv-python-headless==4.10.0.84 \
  && python -c "import cv2, numpy; print('cv2', cv2.__version__, 'numpy', numpy.__version__)"

RUN useradd --system --create-home --uid 10001 reporting
# OCR models are downloaded once at build time and loaded from this directory
# at runtime (no network access needed in production).
ENV PADDLE_PDX_CACHE_HOME=/srv/models \
    PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK=True \
    OCR_DET_MODEL=PP-OCRv5_mobile_det \
    OCR_REC_MODEL=en_PP-OCRv5_mobile_rec \
    OCR_CPU_THREADS=2
RUN mkdir -p /srv/models && chown reporting /srv/models
USER reporting
RUN python -c "import os; from paddleocr import PaddleOCR; PaddleOCR(text_detection_model_name=os.environ['OCR_DET_MODEL'], text_recognition_model_name=os.environ['OCR_REC_MODEL'], use_doc_orientation_classify=False, use_doc_unwarping=False, use_textline_orientation=False)" \
  && ls /srv/models/official_models/"$OCR_DET_MODEL" /srv/models/official_models/"$OCR_REC_MODEL" >/dev/null

COPY --chown=root:root app ./app
EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/health',timeout=2).status==200 else 1)"
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "2", "--no-server-header"]
