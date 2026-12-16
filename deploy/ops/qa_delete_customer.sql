-- Remove ONE customer account and everything that belongs to it from a database. Meant for QA test accounts.
--
-- Preview (default): shows what would be removed, then rolls everything back. Nothing changes.
--   psql "$DATABASE_URL" -v customer=CUST-EKT4754 -f deploy/ops/qa_delete_customer.sql
-- Delete for real (after checking the preview):
--   psql "$DATABASE_URL" -v customer=CUST-EKT4754 -v confirm=yes -f deploy/ops/qa_delete_customer.sql
--
-- What happens:
--   * The account must be exactly one user with that public ID and role 'customer', or the script stops.
--   * Rows that belong to the customer are deleted, with everything that depends on them (their bookings and
--     the payments, invoices, settlements, refunds, ratings and tickets of those bookings, their referrals,
--     wallet entries, deletion requests, reports, addresses, family members, notifications, sessions...).
--   * Rows where the customer is only the person who did something (e.g. blocked_by, handled_by) keep the row
--     and clear that reference.
--   * The email and phone are free again afterwards, so the person can register as a pujari.
--   * Uploaded files (profile photo) are not in the database; remove them from storage separately if needed.
\set ON_ERROR_STOP on
\if :{?customer}
\else
  \echo 'Pass the customer public ID: -v customer=CUST-XXXX'
  \quit
\endif

BEGIN;

CREATE TEMP TABLE _removed (tbl text, action text, n bigint) ON COMMIT DROP;
SELECT set_config('qa_delete.customer', :'customer', true);

-- Deletes the rows of `tbl` matching `cond`, after first deleting (recursively) every row that points at them
-- through a foreign key without ON DELETE CASCADE / SET NULL. Single-column keys to an id column only.
CREATE FUNCTION pg_temp.remove_rows(tbl regclass, cond text, depth int DEFAULT 0, path regclass[] DEFAULT '{}') RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  fk record;
  n bigint;
BEGIN
  IF depth > 8 THEN
    RAISE EXCEPTION 'Reference chain deeper than 8 levels at %, stopping', tbl;
  END IF;
  FOR fk IN
    SELECT c.conrelid::regclass AS child, a.attname AS col, ra.attname AS refcol, a.attnotnull AS notnull
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    JOIN pg_attribute ra ON ra.attrelid = c.confrelid AND ra.attnum = c.confkey[1]
    WHERE c.contype = 'f' AND c.confrelid = tbl AND c.confdeltype IN ('a', 'r') AND array_length(c.conkey, 1) = 1
  LOOP
    IF fk.child = tbl OR fk.child = ANY (path) THEN
      -- A loop (e.g. payments.duplicate_of -> payments): clear the pointer instead of following it.
      IF fk.notnull THEN
        RAISE EXCEPTION 'Required self/loop reference %.% cannot be cleared', fk.child, fk.col;
      END IF;
      EXECUTE format('UPDATE %s SET %I = NULL WHERE %I IN (SELECT %I FROM %s WHERE %s)',
                     fk.child, fk.col, fk.col, fk.refcol, tbl, cond);
      CONTINUE;
    END IF;
    PERFORM pg_temp.remove_rows(
      fk.child,
      format('%I IN (SELECT %I FROM %s WHERE %s)', fk.col, fk.refcol, tbl, cond),
      depth + 1,
      path || tbl
    );
  END LOOP;
  EXECUTE format('DELETE FROM %s WHERE %s', tbl, cond);
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n > 0 THEN
    INSERT INTO _removed VALUES (tbl::text, 'deleted', n);
  END IF;
END $$;

DO $$
DECLARE
  pid text := current_setting('qa_delete.customer');
  uid uuid;
  role_name text;
  hits int;
  fk record;
  n bigint;
  -- Columns where the customer is only the person who acted: keep the row, clear the reference.
  actor_cols text[] := ARRAY[
    'users.blocked_by', 'pujari_documents.uploaded_by', 'pujari_documents.verified_by', 'platform_settings.updated_by',
    'admin_permissions.granted_by', 'reward_ledger.reference_user_id', 'settlements.override_by',
    'support_tickets.assigned_admin_id', 'support_tickets.assigned_by', 'support_tickets.escalated_by',
    'support_tickets.resolved_by', 'pujari_service_offers.reviewed_by', 'pujari_verified_services.verified_by',
    'support_conversations.assigned_agent_id', 'gst_rate_config.created_by', 'tax_config_audit.actor_id',
    'account_deletion_requests.review_completed_by', 'account_deletion_requests.assigned_admin_id',
    'user_reports.handled_by', 'refunds.initiated_by', 'payouts.initiated_by', 'wallet_manual_refunds.created_by',
    'pujari_payout_verifications.approved_by', 'pujari_payout_verifications.checked_by'
  ];
BEGIN
  SELECT count(*) INTO hits FROM users WHERE public_id = pid;
  IF hits <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one user with public ID %, found %', pid, hits;
  END IF;
  SELECT id, role INTO uid, role_name FROM users WHERE public_id = pid;
  IF role_name <> 'customer' THEN
    RAISE EXCEPTION 'User % is a %, not a customer. Stopping.', pid, role_name;
  END IF;
  RAISE NOTICE 'Removing customer % (%)', pid, uid;

  -- Their bookings first, with everything attached to them.
  PERFORM pg_temp.remove_rows('bookings', format('customer_id = %L::uuid', uid));

  -- Every other table that points at the user.
  FOR fk IN
    SELECT c.conrelid::regclass AS child, a.attname AS col, a.attnotnull AS notnull
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f' AND c.confrelid = 'users'::regclass AND c.confdeltype IN ('a', 'r')
      AND array_length(c.conkey, 1) = 1
  LOOP
    IF (fk.child::text || '.' || fk.col) = ANY (actor_cols) AND NOT fk.notnull THEN
      EXECUTE format('UPDATE %s SET %I = NULL WHERE %I = %L::uuid', fk.child, fk.col, fk.col, uid);
      GET DIAGNOSTICS n = ROW_COUNT;
      IF n > 0 THEN
        INSERT INTO _removed VALUES (fk.child::text || '.' || fk.col, 'reference cleared', n);
      END IF;
    ELSE
      PERFORM pg_temp.remove_rows(fk.child, format('%I = %L::uuid', fk.col, uid));
    END IF;
  END LOOP;

  -- Codes sent to their email or phone (no foreign key).
  DELETE FROM otp_codes o USING users u
  WHERE u.id = uid AND (
    (u.email IS NOT NULL AND lower(o.email::text) = lower(u.email::text))
  );
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n > 0 THEN
    INSERT INTO _removed VALUES ('otp_codes', 'deleted', n);
  END IF;

  -- The account itself (tables with ON DELETE CASCADE go with it).
  PERFORM pg_temp.remove_rows('users', format('id = %L::uuid', uid));
END $$;

SELECT tbl AS "table", action, sum(n) AS rows FROM _removed GROUP BY tbl, action ORDER BY action, tbl;
SELECT count(*) AS "accounts left with this ID" FROM users WHERE public_id = :'customer';

\if :{?confirm}
  COMMIT;
  \echo 'DONE: the customer was removed.'
\else
  ROLLBACK;
  \echo 'PREVIEW ONLY: nothing was changed. Run again with -v confirm=yes to delete.'
\endif
