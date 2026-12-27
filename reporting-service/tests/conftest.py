import json
import os
from pathlib import Path

import pytest

os.environ.setdefault("REPORTING_SERVICE_API_KEY", "test-key-test-key-test-key-1234")
FIXTURES = Path(__file__).parent / "fixtures"


@pytest.fixture
def sample() -> dict:
    return json.loads((FIXTURES / "sample_payload.json").read_text())


@pytest.fixture
def empty() -> dict:
    return json.loads((FIXTURES / "empty_payload.json").read_text())
