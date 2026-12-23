#!/bin/bash
set -euo pipefail

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "postgres" <<-EOSQL
  CREATE ROLE product_svc_user WITH LOGIN PASSWORD '${PRODUCT_DB_PASSWORD}';
  CREATE ROLE order_svc_user   WITH LOGIN PASSWORD '${ORDER_DB_PASSWORD}';
  CREATE DATABASE products_db OWNER postgres;
  CREATE DATABASE orders_db   OWNER postgres;
EOSQL

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "products_db" -f /shopflow-sql/products_init.sql
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "orders_db"   -f /shopflow-sql/orders_init.sql
