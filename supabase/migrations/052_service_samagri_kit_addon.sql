-- Per puja: can customers buy the samagri kit as an add-on on Standard and virtual bookings?
-- Off for every puja until an admin turns it on. Premium home pujas include the kit either way
-- (that depends on samagri_available, not on this).
ALTER TABLE services ADD COLUMN IF NOT EXISTS samagri_kit_addon_enabled BOOLEAN NOT NULL DEFAULT FALSE;
