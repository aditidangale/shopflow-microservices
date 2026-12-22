# ShopFlow — Production-Hardened 3-Tier Microservices E-Commerce Platform

ShopFlow is a 3-tier microservices e-commerce application deployed natively on AWS EC2 (Ubuntu Linux) behind an Nginx reverse proxy with HTTPS, PostgreSQL database isolation, Redis read-through caching, and PM2 process supervision.

## Architecture

- **Presentation Tier:** React + Vite SPA served as static assets via Nginx (`/var/www/shopflow`) with SPA routing for `/` (Storefront) and `/admin` (Admin Portal).
- **Application Tier:** Decoupled Node.js/Express microservices (`product-service` on port `4001`, `order-service` on port `4002`) managed by PM2 `systemd`.
- **Data & Cache Tier:** Separate PostgreSQL databases (`products_db`, `orders_db`) with least-privilege roles (`product_svc_user`, `order_svc_user`) and authenticated Redis caching (`requirepass`).
- **Infrastructure:** Modular Terraform provisioning AWS VPC (public/private subnets, Internet Gateway, Security Groups with dynamic `/32` SSH, static Elastic IP, and 20 GB `gp3` EBS root storage).

## Security Hardening Implemented

- **Edge & Transport:** Let's Encrypt TLS (HTTPS), HTTP/2, HSTS, CSP, `X-Frame-Options: DENY`, direct-IP scanner drop (`444`), per-IP Nginx rate limiting, and external `403` blocks on internal stock endpoints (`/decrement`, `/increment`).
- **Application & Data:** `bcryptjs` + 2-hour `HS256` JWT admin authentication locking `GET /api/orders` (customer PII), `crypto.timingSafeEqual` for `x-internal-secret` service-to-service auth, parameterized SQL queries, atomic stock updates with Saga rollback on failed order writes, `helmet`, strict CORS, and `16kb` payload limits.
- **Host OS:** UFW firewall, `fail2ban`, key-only SSH (`PasswordAuthentication no`), and `unattended-upgrades`.

## Project Structure

- `database/` — Idempotent SQL schemas and least-privilege grants (`products_init.sql`, `orders_init.sql`)
- `services/product-service/` — Catalog API, Redis caching, Admin JWT login, internal atomic stock endpoints
- `services/order-service/` — Order placement with server-side pricing, Saga compensation, and admin-protected order history
- `frontend/` — React + Vite storefront and `/admin` inventory/order dashboard

## Quick Start

1. Copy `.env.example` to `.env` inside `services/product-service/` and `services/order-service/` and fill in strong secrets.
2. Initialize `products_db` and `orders_db` using the SQL scripts in `database/`.
3. Run `npm install` in both service folders and start them with PM2 (`pm2 start src/index.js`).
4. Build the frontend (`cd frontend && npm install && npm run build`) and serve `dist/` via Nginx.
