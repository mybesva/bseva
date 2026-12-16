#!/usr/bin/env python3
"""Turn off a Super Admin's authenticator app (lost or replaced phone), run by an operator on the server.

  python scripts/reset_super_admin_totp.py --email owner@example.com [--yes]

Deletes the stored secret and the recovery codes, ends that Super Admin's open sessions, and writes an entry to
the security audit log. At the next sign-in they confirm with the emailed code and set up the app again.
There is no in-app reset: no one ranks above a Super Admin.
"""
from __future__ import annotations

import argparse
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--email", required=True)
    ap.add_argument("--yes", action="store_true", help="skip the confirmation question")
    a = ap.parse_args()
    email = a.email.strip().lower()

    from sqlalchemy import text
    from sqlalchemy.orm import Session

    from app import totp
    from app.db import engine
    from app.sensitive_auth import log_event

    with Session(engine) as db:
        row = db.execute(
            text("SELECT id, name, email, role, totp_enabled_at FROM users WHERE lower(email) = :e"), {"e": email}
        ).mappings().first()
        if not row:
            raise SystemExit("No account with that email")
        if row["role"] != "super_admin":
            raise SystemExit("Refusing: that account is not a Super Admin")
        if not row["totp_enabled_at"]:
            print("The authenticator app is not set up for this account; nothing to reset.")
            return 0
        if not a.yes and input(f"Reset the authenticator app for {row['email']}? Type 'reset' to continue: ").strip() != "reset":
            raise SystemExit("Cancelled")
        totp.clear(db, str(row["id"]))
        # A lost phone may be in someone else's hands: end every session that was signed in with it.
        db.execute(text("UPDATE users SET sessions_revoked_at = NOW() WHERE id = :id"), {"id": row["id"]})
        log_event(db, dict(row), "super_admin_totp_reset", "success", reason="operator_script")
        db.commit()
    print(f"authenticator reset for {email}; they will set it up again at the next sign-in")
    return 0


if __name__ == "__main__":
    sys.exit(main())
