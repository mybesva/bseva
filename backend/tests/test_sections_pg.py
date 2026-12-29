"""News and Food: hidden or live, and who may open them, against a real PostgreSQL database (see tests/test_super_admin_totp_pg.py)."""
from __future__ import annotations

import subprocess
import sys

import pytest

from tests.test_super_admin_totp_pg import BACKEND, database, _env  # noqa: F401  (database is the shared fixture)


def _checks() -> list[str]:
    source = (BACKEND / "tests" / "sections_pg_checks.py").read_text()
    return [line.split("(")[0][len("def check_"):] for line in source.splitlines() if line.startswith("def check_")]


@pytest.mark.parametrize("check", _checks())
def test_sections(database, check):  # noqa: F811
    done = subprocess.run(
        [sys.executable, "tests/sections_pg_checks.py", check], cwd=BACKEND, env=_env(database),
        capture_output=True, text=True, timeout=240,
    )
    assert done.returncode == 0 and f"PASS {check}" in done.stdout, done.stdout[-3000:] + done.stderr[-6000:]
