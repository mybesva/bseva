-- Standard bookings where the customer paid B-Seva for the samagri kit: the pujari brings the kit and a
-- Super Admin repays him for it offline. The amount is shown on the settlement (samagri_kit_paise) and is not
-- part of settlement_amount_paise, so bank payouts and recorded payments cover the pujari's share only.
ALTER TABLE settlements ADD COLUMN IF NOT EXISTS samagri_kit_paise INTEGER NOT NULL DEFAULT 0;
