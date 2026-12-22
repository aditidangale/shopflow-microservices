-- Run against: products_db
CREATE TABLE IF NOT EXISTS products (
  id SERIAL PRIMARY KEY,
  name VARCHAR(150) NOT NULL,
  category VARCHAR(80) NOT NULL,
  price NUMERIC(10, 2) NOT NULL CHECK (price >= 0),
  stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
  description TEXT DEFAULT '',
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- Safely add columns/constraints if upgrading an existing table
ALTER TABLE products ADD COLUMN IF NOT EXISTS description TEXT DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP;

CREATE INDEX IF NOT EXISTS idx_products_category ON products (category);

-- Ensure 6 balanced catalog items exist without duplicating existing rows
INSERT INTO products (name, category, price, stock, description)
SELECT v.name, v.category, v.price, v.stock, v.description
FROM (VALUES
  ('Mechanical Keyboard Pro', 'Hardware', 129.99, 25, 'Hot-swappable tactile switches with aluminum frame and USB-C.'),
  ('Noise-Cancelling Headphones', 'Audio', 249.50, 18, 'Active noise cancellation with 40-hour battery and multipoint Bluetooth.'),
  ('4K UltraSharp Monitor 27"', 'Displays', 419.00, 12, 'IPS panel, 99% sRGB coverage, and 65W USB-C power delivery.'),
  ('USB-C 10-in-1 Docking Hub', 'Accessories', 64.99, 40, 'Dual 4K HDMI, Gigabit Ethernet, SD reader, and 100W pass-through.'),
  ('Wireless Gaming Mouse', 'Hardware', 79.99, 30, 'Ultra-lightweight 60g ergonomic design with 26K DPI optical sensor.'),
  ('Studio Condenser Mic', 'Audio', 119.00, 15, 'Cardioid USB/XLR microphone built for calls, streams, and podcasts.')
) AS v(name, category, price, stock, description)
WHERE NOT EXISTS (
  SELECT 1 FROM products p WHERE LOWER(p.name) = LOWER(v.name)
);

-- Least-privilege grants for product_svc_user
REVOKE ALL ON DATABASE products_db FROM PUBLIC;
GRANT CONNECT ON DATABASE products_db TO product_svc_user;
GRANT USAGE ON SCHEMA public TO product_svc_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE products TO product_svc_user;
GRANT USAGE, SELECT ON SEQUENCE products_id_seq TO product_svc_user;