-- Super Admin sign-in with an authenticator app (TOTP: Microsoft Authenticator, Google Authenticator, ...).
-- Once a Super Admin has set it up, the 6-digit code from the app replaces the emailed code at sign-in.
-- The shared secret is stored encrypted (field_crypto, "enc:v1:..."), never in plain text.
-- totp_last_step is the last 30-second step a code was accepted for, so the same code cannot be used twice.
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret_enc TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last_step BIGINT;

-- One-time recovery codes for a lost phone. Only a salted hash is kept; each works once.
CREATE TABLE IF NOT EXISTS totp_recovery_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  used_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_totp_recovery_codes_user_unused ON totp_recovery_codes (user_id) WHERE used_at IS NULL;
ALTER TABLE totp_recovery_codes ENABLE ROW LEVEL SECURITY;
