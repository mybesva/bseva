-- Settlements paid outside B-Seva (NEFT / IMPS / RTGS / UPI / cheque / cash) by a Super Admin, recorded with the
-- bank reference (UTR) so the same payment can't be recorded twice. Used while bank payouts run offline.
ALTER TABLE settlements ADD COLUMN IF NOT EXISTS payment_method TEXT;
ALTER TABLE settlements ADD COLUMN IF NOT EXISTS paid_offline_on DATE;
ALTER TABLE settlements ADD COLUMN IF NOT EXISTS paid_offline_paise INTEGER;
-- One settlement per bank reference. Only offline payments have a payment_method, so existing rows are not affected.
CREATE UNIQUE INDEX IF NOT EXISTS settlements_offline_reference_uq
  ON settlements (upper(payment_reference))
  WHERE payment_method IS NOT NULL AND payment_reference IS NOT NULL;
