-- Separate duration for Premium bookings, in minutes. NULL (every puja to start with) = same as duration_minutes.
ALTER TABLE services ADD COLUMN IF NOT EXISTS premium_duration_minutes INTEGER
  CHECK (premium_duration_minutes IS NULL OR premium_duration_minutes > 0);
