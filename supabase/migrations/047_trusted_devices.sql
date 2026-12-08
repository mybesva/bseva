-- Trusted devices for Face ID / fingerprint (backend only for now; the apps don't use it yet).
-- After a normal sign-in, a phone can be enrolled: the server gives it a random device secret, which the app keeps
-- in the phone's secure storage behind Face ID / fingerprint. Later the app unlocks it with biometrics and uses it
-- to sign in again, or to confirm a sensitive action, without the password. Only a hash of the secret is stored.
-- The secret changes every time it is used. "Sign out everywhere", a password change or blocking the account
-- stops every device enrolled before it.
CREATE TABLE IF NOT EXISTS trusted_devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_name TEXT,
  platform TEXT NOT NULL DEFAULT 'other' CHECK (platform IN ('ios', 'android', 'other')),
  secret_hash TEXT NOT NULL,
  -- A Super Admin device counts as the second factor only when it was enrolled from a session that passed the
  -- emailed code.
  enrolled_with_mfa BOOLEAN NOT NULL DEFAULT FALSE,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  revoked_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_trusted_devices_user_active ON trusted_devices (user_id) WHERE revoked_at IS NULL;
ALTER TABLE trusted_devices ENABLE ROW LEVEL SECURITY;
