-- Run against: orders_db
CREATE TABLE IF NOT EXISTS orders (
  id SERIAL PRIMARY KEY,
  product_id INTEGER NOT NULL,
  product_name VARCHAR(150) NOT NULL DEFAULT '',
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  total_price NUMERIC(10, 2) NOT NULL CHECK (total_price >= 0),
  customer_name VARCHAR(120) NOT NULL,
  customer_email VARCHAR(180) NOT NULL,
  status VARCHAR(30) NOT NULL DEFAULT 'CONFIRMED',
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- Safely add columns if upgrading an existing table
ALTER TABLE orders ADD COLUMN IF NOT EXISTS product_name VARCHAR(150) NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS status VARCHAR(30) NOT NULL DEFAULT 'CONFIRMED';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP;

CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders (created_at DESC);

-- Least-privilege grants for order_svc_user
REVOKE ALL ON DATABASE orders_db FROM PUBLIC;
GRANT CONNECT ON DATABASE orders_db TO order_svc_user;
GRANT USAGE ON SCHEMA public TO order_svc_user;
GRANT SELECT, INSERT, UPDATE ON TABLE orders TO order_svc_user;
GRANT USAGE, SELECT ON SEQUENCE orders_id_seq TO order_svc_user;