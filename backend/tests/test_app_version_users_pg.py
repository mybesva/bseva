"""Which app version each user has, against a real PostgreSQL database built by the deploy step (migration 054
included). Needs BSEVA_TEST_PG_URL (a loopback server); skips without it unless REQUIRE_PG_TESTS=1."""
from __future__ import annotations

import subprocess
import sys

from tests.test_payments_pg import BACKEND, _env, database  # noqa: F401  (database is the shared fixture)


def test_app_version_users(database):  # noqa: F811
    done = subprocess.run(
        [sys.executable, "tests/app_version_users_pg_checks.py"], cwd=BACKEND,
        env={**_env(database), "APP_VERSION_SCOPE": "live"}, capture_output=True, text=True, timeout=240,
    )
    assert done.returncode == 0 and "PASS" in done.stdout, done.stdout[-3000:] + done.stderr[-6000:]
