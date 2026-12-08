"""Trusted devices (Face ID / fingerprint) against a real PostgreSQL database built by the deploy step, so the
047 migration is applied exactly as in production. Needs BSEVA_TEST_PG_URL (a loopback server); skips without it
unless REQUIRE_PG_TESTS=1."""
from __future__ import annotations

import subprocess
import sys

import pytest

from tests.test_payments_pg import BACKEND, database, _env  # noqa: F401  (database is the shared fixture)


def _checks() -> list[str]:
    source = (BACKEND / "tests" / "trusted_devices_pg_checks.py").read_text()
    return [line.split("(")[0][len("def check_"):] for line in source.splitlines() if line.startswith("def check_")]


@pytest.mark.parametrize("check", _checks())
def test_trusted_devices(database, check):  # noqa: F811
    done = subprocess.run(
        [sys.executable, "tests/trusted_devices_pg_checks.py", check], cwd=BACKEND, env=_env(database),
        capture_output=True, text=True, timeout=240,
    )
    assert done.returncode == 0 and f"PASS {check}" in done.stdout, done.stdout[-3000:] + done.stderr[-6000:]
