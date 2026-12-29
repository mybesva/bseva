"""Background worker for long-running deployments (AWS QA/Production).

Runs the same jobs the /ops/cron/* endpoints expose, on a fixed schedule, without public HTTP calls:

    python -m app.worker

* Each job takes a Postgres advisory lock (pg_try_advisory_lock) on a dedicated connection, so two
  workers — e.g. during a deploy overlap — never run the same job at the same time.
* Jobs are window scans; after a restart the next tick catches up. Side effects are deduplicated
  inside the jobs (job_dedupe, notification checks).
* Heartbeat: WORKER_HEARTBEAT_FILE is touched after every loop (used by the container healthcheck).
* SIGTERM/SIGINT: the current job finishes, then the worker exits cleanly.
"""
from __future__ import annotations

import json
import logging
import os
import signal
import sys
import time
import zlib
from collections.abc import Callable
from pathlib import Path

from sqlalchemy import text

from app.db import SessionLocal, engine

logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"), format="%(message)s", stream=sys.stdout)
logger = logging.getLogger("bseva.worker")

HEARTBEAT = Path(os.environ.get("WORKER_HEARTBEAT_FILE", "/tmp/worker-heartbeat"))
_stopping = False


def _log(event: str, **fields) -> None:
    logger.info(json.dumps({"ts": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "event": event, **fields}, default=str))


def _with_session(fn: Callable) -> Callable[[], dict]:
    def run() -> dict:
        db = SessionLocal()
        try:
            out = fn(db)
            db.commit()
            return out if isinstance(out, dict) else {"result": out}
        except Exception:
            db.rollback()
            raise
        finally:
            db.close()

    return run


def _puja_lifecycle(db) -> dict:
    from app.jobs.booking_reminders import (
        issue_complete_otps_nearing_end,
        issue_start_otps_nearing_start,
        notify_location_unlocked,
    )

    return {
        "start_otp": issue_start_otps_nearing_start(db),
        "complete_otp": issue_complete_otps_nearing_end(db),
        "location_unlock": notify_location_unlocked(db),
    }


def _reminders(db) -> dict:
    from app.jobs.booking_reminders import send_upcoming_booking_reminders

    return send_upcoming_booking_reminders(db, hours_ahead=24)


def _offers(db) -> dict:
    from app.booking_offers import refresh_offers_for_open_bookings

    return {"newly_invited": len(refresh_offers_for_open_bookings(db))}


def _prune(db) -> dict:
    deleted = {}
    for table, column, days, extra in (
        ("job_dedupe", "created_at", 30, ""),
        ("security_rate_limits", "window_start", 2, ""),
        ("otp_send_events", "created_at", 2, ""),
        ("whatsapp_webhook_events", "received_at", 30, ""),
        # Refused contact messages are kept only long enough to investigate abuse; real ones are kept.
        ("contact_submissions", "created_at", 90, " AND status IN ('spam', 'duplicate')"),
    ):
        label = f"{table}{'_spam' if extra else ''}"
        try:
            with db.begin_nested():
                res = db.execute(
                    text(f"DELETE FROM {table} WHERE {column} < NOW() - make_interval(days => :d){extra}"), {"d": days}
                )
                deleted[label] = res.rowcount
        except Exception:
            deleted[label] = "unavailable"
    return deleted


def _privacy(db) -> dict:
    from app.account_lifecycle import purge_location_history, run_due_deletions

    from app.field_crypto import encrypt_existing_bank_numbers

    return {
        "deletions": run_due_deletions(db),
        "location_pings_purged": purge_location_history(db),
        "bank_numbers_encrypted": encrypt_existing_bank_numbers(db),
    }


def _settlements(db) -> dict:
    from app.settlement_cycle import run_due_settlements

    return run_due_settlements(db)


def _payments(db) -> dict:
    from app.payments.service import run_payment_jobs
    from app.payouts.service import run_payout_jobs

    return {**run_payment_jobs(db), "payouts": run_payout_jobs(db)}


def _refunds(db) -> dict:
    from app.payments.service import submit_open_refunds

    return {"refunds": submit_open_refunds(db)}


def _food(db) -> dict:
    from app.food import cancel_unaccepted

    return cancel_unaccepted(db)


def _app_versions(db) -> dict:
    from app.app_versions import refresh_live_versions

    return refresh_live_versions(db)


# name -> (interval seconds, job). Matches the documented cron cadence.
JOBS: dict[str, tuple[int, Callable[[], dict]]] = {
    "puja_lifecycle": (int(os.environ.get("WORKER_LIFECYCLE_SECONDS", 60)), _with_session(_puja_lifecycle)),
    "booking_reminders": (int(os.environ.get("WORKER_REMINDER_SECONDS", 300)), _with_session(_reminders)),
    "booking_offers": (int(os.environ.get("WORKER_OFFERS_SECONDS", 300)), _with_session(_offers)),
    "settlements": (int(os.environ.get("WORKER_SETTLEMENT_SECONDS", 3600)), _with_session(_settlements)),
    # Expire unpaid bookings, re-verify open gateway payments, submit refunds, recover payout status.
    "payments": (int(os.environ.get("WORKER_PAYMENTS_SECONDS", 60)), _with_session(_payments)),
    # Its own job (and lock), so a failing payment step never stops open refunds settling: each one is sent or
    # re-checked at its gateway with back-off (payments.service.REFUND_RECHECK_SECONDS_SQL) until it is
    # successful or failed, without anyone pressing Re-check.
    "refunds": (int(os.environ.get("WORKER_REFUNDS_SECONDS", 120)), _with_session(_refunds)),
    # Paid food orders the kitchen never accepted: cancelled and refunded.
    "food_orders": (int(os.environ.get("WORKER_FOOD_SECONDS", 300)), _with_session(_food)),
    "prune": (86400, _with_session(_prune)),
    "privacy": (int(os.environ.get("WORKER_PRIVACY_SECONDS", 3600)), _with_session(_privacy)),
    # Which app version is live in each store, for the in-app "update available" prompt.
    "app_versions": (int(os.environ.get("WORKER_APP_VERSION_SECONDS", 3600)), _with_session(_app_versions)),
}


def _run_locked(name: str, job: Callable[[], dict]) -> None:
    lock_id = zlib.crc32(f"bseva-job:{name}".encode())
    started = time.monotonic()
    with engine.connect() as conn:
        got = conn.execute(text("SELECT pg_try_advisory_lock(:k)"), {"k": lock_id}).scalar()
        conn.commit()
        if not got:
            _log("job_skipped_locked", job=name)
            return
        try:
            result = job()
            _log("job_ok", job=name, ms=int((time.monotonic() - started) * 1000), result=result)
        except Exception as exc:
            _log("job_failed", job=name, ms=int((time.monotonic() - started) * 1000), error=type(exc).__name__, detail=str(exc)[:300])
        finally:
            conn.execute(text("SELECT pg_advisory_unlock(:k)"), {"k": lock_id})
            conn.commit()


def _stop(signum, _frame) -> None:
    global _stopping
    _stopping = True
    _log("worker_stopping", signal=signum)


def main() -> int:
    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)
    if (os.environ.get("WORKER_ENABLED", "1").strip().lower()) in ("0", "false", "no", "off"):
        _log("worker_disabled")
        while not _stopping:
            HEARTBEAT.touch()
            time.sleep(30)
        return 0
    next_run = {name: 0.0 for name in JOBS}
    _log("worker_started", jobs={k: v[0] for k, v in JOBS.items()})
    while not _stopping:
        now = time.monotonic()
        for name, (interval, job) in JOBS.items():
            if _stopping:
                break
            if now >= next_run[name]:
                try:
                    _run_locked(name, job)
                except Exception as exc:  # database unreachable etc. — keep the loop alive
                    _log("job_error", job=name, error=type(exc).__name__, detail=str(exc)[:300])
                next_run[name] = time.monotonic() + interval
        HEARTBEAT.touch()
        for _ in range(10):
            if _stopping:
                break
            time.sleep(1)
    _log("worker_stopped")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
