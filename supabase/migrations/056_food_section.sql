-- Food: satvik food for pujas, cooked by kitchens that customers register from the same app.
-- Customer payments use the payments table (purpose 'food_order', subject_id = food_orders.id). What B-Seva owes a
-- kitchen lives here, because settlements and payouts belong to a pujari and a booking.

CREATE SEQUENCE IF NOT EXISTS food_order_number_seq START 100001;

CREATE TABLE IF NOT EXISTS food_kitchens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL UNIQUE REFERENCES users(id),
  name TEXT NOT NULL DEFAULT '',
  about TEXT NOT NULL DEFAULT '',
  kitchen_type TEXT NOT NULL DEFAULT 'cloud_kitchen' CHECK (kitchen_type IN ('cloud_kitchen', 'restaurant', 'home_kitchen')),
  phone TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  locality TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT '',
  pincode TEXT NOT NULL DEFAULT '',
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  photo_path TEXT,
  fssai_number TEXT NOT NULL DEFAULT '',
  -- How the food reaches the customer, and when.
  delivers BOOLEAN NOT NULL DEFAULT TRUE,
  pickup BOOLEAN NOT NULL DEFAULT TRUE,
  delivery_radius_km INTEGER NOT NULL DEFAULT 8 CHECK (delivery_radius_km BETWEEN 1 AND 50),
  delivery_fee_paise INTEGER NOT NULL DEFAULT 0 CHECK (delivery_fee_paise >= 0),
  min_order_paise INTEGER NOT NULL DEFAULT 0 CHECK (min_order_paise >= 0),
  notice_hours INTEGER NOT NULL DEFAULT 24 CHECK (notice_hours BETWEEN 24 AND 168),
  opens_at TIME NOT NULL DEFAULT '06:00',
  closes_at TIME NOT NULL DEFAULT '20:00',
  -- The owner's own on/off switch.
  is_open BOOLEAN NOT NULL DEFAULT TRUE,
  -- Where B-Seva pays. The account number is encrypted by the app (field_crypto).
  payout_holder TEXT NOT NULL DEFAULT '',
  upi_id TEXT,
  bank_name TEXT,
  bank_account_number TEXT,
  bank_ifsc TEXT,
  payout_updated_at TIMESTAMPTZ,
  satvik_agreed_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending', 'approved', 'rejected', 'suspended')),
  status_note TEXT NOT NULL DEFAULT '',
  submitted_at TIMESTAMPTZ,
  reviewed_at TIMESTAMPTZ,
  reviewed_by UUID REFERENCES users(id),
  -- NULL = the common rate (platform setting food_commission_percent).
  commission_percent NUMERIC(5,2) CHECK (commission_percent BETWEEN 0 AND 50),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (opens_at < closes_at)
);
CREATE INDEX IF NOT EXISTS idx_food_kitchens_status ON food_kitchens (status, submitted_at);

CREATE TABLE IF NOT EXISTS food_kitchen_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kitchen_id UUID NOT NULL REFERENCES food_kitchens(id) ON DELETE CASCADE,
  document_type TEXT NOT NULL CHECK (document_type IN ('fssai', 'id_proof')),
  -- Private file, served only to the owner and to admins who review kitchens.
  storage_path TEXT NOT NULL,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (kitchen_id, document_type)
);

CREATE TABLE IF NOT EXISTS food_dishes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kitchen_id UUID NOT NULL REFERENCES food_kitchens(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  ingredients TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'meal' CHECK (category IN ('prasadam', 'meal', 'sweet', 'snack', 'other')),
  portion TEXT NOT NULL DEFAULT '',
  price_paise INTEGER NOT NULL CHECK (price_paise BETWEEN 100 AND 10000000),
  photo_path TEXT,
  is_available BOOLEAN NOT NULL DEFAULT TRUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  status_note TEXT NOT NULL DEFAULT '',
  reviewed_at TIMESTAMPTZ,
  reviewed_by UUID REFERENCES users(id),
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_food_dishes_kitchen ON food_dishes (kitchen_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_food_dishes_pending ON food_dishes (created_at) WHERE status = 'pending' AND deleted_at IS NULL;

-- One hand-made transfer from B-Seva to a kitchen, covering one or more finished orders.
CREATE TABLE IF NOT EXISTS food_kitchen_payouts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kitchen_id UUID NOT NULL REFERENCES food_kitchens(id),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  reference TEXT NOT NULL,
  paid_by UUID REFERENCES users(id),
  paid_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_food_kitchen_payouts_kitchen ON food_kitchen_payouts (kitchen_id, paid_at DESC);

CREATE TABLE IF NOT EXISTS food_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number TEXT NOT NULL UNIQUE,
  customer_id UUID NOT NULL REFERENCES users(id),
  kitchen_id UUID NOT NULL REFERENCES food_kitchens(id),
  status TEXT NOT NULL DEFAULT 'awaiting_payment' CHECK (status IN (
    'awaiting_payment', 'placed', 'accepted', 'preparing', 'ready', 'out_for_delivery', 'completed', 'cancelled'
  )),
  payment_status TEXT NOT NULL DEFAULT 'pending' CHECK (payment_status IN ('pending', 'paid', 'refunded', 'failed')),
  fulfilment TEXT NOT NULL CHECK (fulfilment IN ('delivery', 'pickup')),
  scheduled_for TIMESTAMPTZ NOT NULL,
  -- Copied when ordering, so later edits never change a past order.
  kitchen_name TEXT NOT NULL,
  contact_name TEXT,
  contact_phone TEXT,
  address TEXT,
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  distance_km NUMERIC(6,2),
  note TEXT NOT NULL DEFAULT '',
  items_paise INTEGER NOT NULL CHECK (items_paise > 0),
  delivery_fee_paise INTEGER NOT NULL DEFAULT 0 CHECK (delivery_fee_paise >= 0),
  total_paise INTEGER NOT NULL,
  -- Commission is taken on the food only; the delivery fee goes to the kitchen in full.
  commission_percent NUMERIC(5,2) NOT NULL,
  commission_paise INTEGER NOT NULL CHECK (commission_paise >= 0),
  kitchen_paise INTEGER NOT NULL CHECK (kitchen_paise >= 0),
  payout_id UUID REFERENCES food_kitchen_payouts(id),
  -- Shown to the customer; the kitchen types it when handing the food over.
  handover_code TEXT NOT NULL,
  handover_attempts INTEGER NOT NULL DEFAULT 0,
  -- An order the kitchen has not accepted by then is cancelled and refunded.
  accept_by TIMESTAMPTZ,
  cancelled_by TEXT CHECK (cancelled_by IN ('customer', 'kitchen', 'admin', 'system')),
  cancel_reason TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT,
  paid_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (total_paise = items_paise + delivery_fee_paise),
  CHECK (total_paise = commission_paise + kitchen_paise),
  CHECK (payout_id IS NULL OR (status = 'completed' AND payment_status = 'paid'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_food_orders_idempotency ON food_orders (customer_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_food_orders_customer ON food_orders (customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_food_orders_kitchen ON food_orders (kitchen_id, scheduled_for);
CREATE INDEX IF NOT EXISTS idx_food_orders_accept ON food_orders (accept_by) WHERE status = 'placed';
CREATE INDEX IF NOT EXISTS idx_food_orders_unpaid ON food_orders (kitchen_id) WHERE status = 'completed' AND payout_id IS NULL;

CREATE TABLE IF NOT EXISTS food_order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES food_orders(id) ON DELETE CASCADE,
  dish_id UUID REFERENCES food_dishes(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  portion TEXT NOT NULL DEFAULT '',
  price_paise INTEGER NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 500)
);
CREATE INDEX IF NOT EXISTS idx_food_order_items_order ON food_order_items (order_id);

CREATE TABLE IF NOT EXISTS food_order_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id UUID NOT NULL REFERENCES food_orders(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  actor TEXT NOT NULL CHECK (actor IN ('customer', 'kitchen', 'admin', 'system')),
  actor_id UUID REFERENCES users(id),
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_food_order_events_order ON food_order_events (order_id, id);

-- Riders: kept ready for later. No screen and no API uses these tables yet; kitchens deliver themselves today.
CREATE TABLE IF NOT EXISTS food_riders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES users(id),
  vehicle_type TEXT NOT NULL DEFAULT 'scooter' CHECK (vehicle_type IN ('bicycle', 'scooter', 'car')),
  vehicle_number TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending', 'approved', 'rejected', 'suspended')),
  status_note TEXT NOT NULL DEFAULT '',
  is_online BOOLEAN NOT NULL DEFAULT FALSE,
  last_latitude DOUBLE PRECISION,
  last_longitude DOUBLE PRECISION,
  last_location_at TIMESTAMPTZ,
  payout_holder TEXT NOT NULL DEFAULT '',
  upi_id TEXT,
  bank_account_number TEXT,
  bank_ifsc TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS food_rider_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rider_id UUID NOT NULL REFERENCES food_riders(id) ON DELETE CASCADE,
  document_type TEXT NOT NULL CHECK (document_type IN ('id_proof', 'driving_licence', 'vehicle_rc', 'photo')),
  storage_path TEXT NOT NULL,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (rider_id, document_type)
);
CREATE TABLE IF NOT EXISTS food_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL UNIQUE REFERENCES food_orders(id) ON DELETE CASCADE,
  rider_id UUID REFERENCES food_riders(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'searching'
    CHECK (status IN ('searching', 'offered', 'accepted', 'at_pickup', 'picked_up', 'delivered', 'cancelled')),
  rider_fee_paise INTEGER NOT NULL DEFAULT 0 CHECK (rider_fee_paise >= 0),
  offered_at TIMESTAMPTZ,
  accepted_at TIMESTAMPTZ,
  picked_up_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  proof_photo_path TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_food_deliveries_rider ON food_deliveries (rider_id, created_at DESC);
CREATE TABLE IF NOT EXISTS food_delivery_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  delivery_id UUID NOT NULL REFERENCES food_deliveries(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  rider_id UUID REFERENCES food_riders(id) ON DELETE SET NULL,
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_food_delivery_events_delivery ON food_delivery_events (delivery_id, id);

ALTER TABLE food_kitchens ENABLE ROW LEVEL SECURITY;
ALTER TABLE food_kitchen_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE food_dishes ENABLE ROW LEVEL SECURITY;
ALTER TABLE food_kitchen_payouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE food_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE food_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE food_order_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE food_riders ENABLE ROW LEVEL SECURITY;
ALTER TABLE food_rider_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE food_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE food_delivery_events ENABLE ROW LEVEL SECURITY;
