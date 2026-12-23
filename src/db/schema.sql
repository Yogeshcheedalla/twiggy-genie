-- Twiggy Genie schema. Dialect-neutral: TEXT ids, ISO-8601 TEXT timestamps,
-- INTEGER 0/1 booleans, money in whole rupees. See src/db/index.js.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT,
  password_salt TEXT,
  role TEXT NOT NULL DEFAULT 'user',
  is_eval INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profiles (
  user_id TEXT PRIMARY KEY,
  name TEXT,
  phone TEXT,
  address_line TEXT,
  city TEXT,
  lat REAL,
  lng REAL,
  diet TEXT NOT NULL DEFAULT 'veg',
  allergens TEXT NOT NULL DEFAULT '[]',
  budget INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  label TEXT,
  expires_at TEXT,
  created_at TEXT NOT NULL,
  last_used_at TEXT
);

CREATE TABLE IF NOT EXISTS restaurants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  city TEXT NOT NULL,
  cuisine TEXT NOT NULL,
  description_raw TEXT,
  description_clean TEXT,
  description_flags TEXT NOT NULL DEFAULT '[]',
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  rating REAL NOT NULL,
  open_hours TEXT NOT NULL,
  is_open INTEGER NOT NULL,
  price_band INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS dishes (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  veg_type TEXT NOT NULL,
  jain_friendly INTEGER NOT NULL,
  spice_level INTEGER NOT NULL,
  allergens TEXT NOT NULL DEFAULT '[]',
  price INTEGER NOT NULL,
  prep_minutes INTEGER NOT NULL,
  rating REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS carts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  restaurant_id TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cart_items (
  id TEXT PRIMARY KEY,
  cart_id TEXT NOT NULL,
  dish_id TEXT NOT NULL,
  qty INTEGER NOT NULL,
  unit_price INTEGER NOT NULL,
  note TEXT
);

CREATE TABLE IF NOT EXISTS confirmations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  cart_id TEXT NOT NULL,
  restaurant_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  total INTEGER NOT NULL,
  requires_explicit_ack INTEGER NOT NULL DEFAULT 0,
  signature TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  order_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  restaurant_id TEXT NOT NULL,
  cart_id TEXT,
  confirmation_id TEXT,
  status TEXT NOT NULL,
  subtotal INTEGER NOT NULL,
  delivery_fee INTEGER NOT NULL,
  taxes INTEGER NOT NULL,
  total INTEGER NOT NULL,
  address_line TEXT,
  city TEXT,
  eta_minutes INTEGER NOT NULL,
  sim_plan TEXT NOT NULL,
  placed_at TEXT NOT NULL,
  accepted_at TEXT,
  preparing_at TEXT,
  out_for_delivery_at TEXT,
  delivered_at TEXT,
  cancelled_at TEXT,
  cancel_reason TEXT
);

CREATE TABLE IF NOT EXISTS order_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  dish_id TEXT NOT NULL,
  name TEXT NOT NULL,
  qty INTEGER NOT NULL,
  unit_price INTEGER NOT NULL,
  line_total INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  type TEXT NOT NULL,
  actor TEXT,
  payload TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS violations (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  rule TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'blocked',
  detail TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS prefs (
  user_id TEXT PRIMARY KEY,
  learned TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_dishes_restaurant ON dishes (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_carts_user ON carts (user_id, status);
CREATE INDEX IF NOT EXISTS idx_cart_items_cart ON cart_items (cart_id);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders (user_id, placed_at);
CREATE INDEX IF NOT EXISTS idx_tokens_hash ON tokens (token_hash);
CREATE INDEX IF NOT EXISTS idx_events_user ON events (user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_confirmations_user ON confirmations (user_id, created_at);
