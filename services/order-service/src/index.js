require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');

const REQUIRED_ENV = [
  'DATABASE_URL',
  'PRODUCT_SERVICE_URL',
  'INTERNAL_API_SECRET',
  'JWT_SECRET',
];
for (const key of REQUIRED_ENV) {
  if (!process.env[key]) {
    console.error(`[FATAL] Missing required env var: ${key}`);
    process.exit(1);
  }
}

const PORT = Number(process.env.PORT) || 4002;
const PRODUCT_SERVICE_URL = process.env.PRODUCT_SERVICE_URL.replace(/\/+$/, '');
const VALID_STATUSES = ['CONFIRMED', 'SHIPPED', 'DELIVERED', 'CANCELLED'];
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const ALLOWED_ORIGINS = (
  process.env.ALLOWED_ORIGIN || 'https://shopflow-aditi.duckdns.org'
)
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // Behind 1 Nginx reverse proxy

app.use(helmet());
app.use(
  cors({
    origin(origin, callback) {
      if (!origin || ALLOWED_ORIGINS.includes(origin)) {
        return callback(null, true);
      }
      return callback(new Error('Not allowed by CORS'));
    },
    methods: ['GET', 'POST', 'PATCH'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  })
);
app.use(express.json({ limit: '16kb' }));

// Rate Limiters
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please try again later.' },
});

const createOrderLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Order rate limit reached. Please wait a few minutes.' },
});

app.use('/api/', apiLimiter);

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

// Admin JWT Verification (protects customer PII on GET /api/orders)
function requireAdmin(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) {
    return res.status(401).json({ error: 'Admin login required (missing token).' });
  }
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET, {
      algorithms: ['HS256'],
    });
    if (payload.role !== 'admin') {
      return res.status(403).json({ error: 'Insufficient privileges.' });
    }
    req.admin = payload;
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired admin token.' });
  }
}

// Health Endpoint (with /health alias for Docker/Kubernetes probes)
async function healthHandler(_req, res) {
  try {
    await pool.query('SELECT 1');
    return res.json({
      service: 'order-service',
      status: 'ok',
      db: 'connected',
      timestamp: new Date().toISOString(),
    });
  } catch {
    return res.status(503).json({
      service: 'order-service',
      status: 'degraded',
      db: 'disconnected',
    });
  }
}
app.get('/health', healthHandler);
app.get('/health/orders', healthHandler);

// Admin Only: List All Customer Orders + Revenue KPIs
app.get('/api/orders', requireAdmin, async (_req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, product_id, product_name, quantity, total_price,
              customer_name, customer_email, status, created_at
       FROM orders
       ORDER BY created_at DESC, id DESC
       LIMIT 200`
    );

    const totalRevenue = rows
      .filter((o) => o.status !== 'CANCELLED')
      .reduce((sum, o) => sum + Number(o.total_price || 0), 0);

    return res.json({
      count: rows.length,
      totalRevenue: Number(totalRevenue.toFixed(2)),
      data: rows,
    });
  } catch (err) {
    return next(err);
  }
});

// Public Shopper Checkout: Place Order (Server-calculated price + Saga rollback)
app.post('/api/orders', createOrderLimiter, async (req, res, next) => {
  const productId = Number(req.body?.product_id);
  const quantity = Number(req.body?.quantity);
  const customerName = String(req.body?.customer_name || '').trim();
  const customerEmail = String(req.body?.customer_email || '').trim().toLowerCase();

  if (!Number.isInteger(productId) || productId <= 0) {
    return res.status(400).json({ error: 'Please select a valid product.' });
  }
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
    return res.status(400).json({ error: 'Quantity must be between 1 and 50.' });
  }
  if (customerName.length < 2 || customerName.length > 100) {
    return res.status(400).json({ error: 'Full name must be 2–100 characters.' });
  }
  if (!EMAIL_REGEX.test(customerEmail) || customerEmail.length > 160) {
    return res.status(400).json({ error: 'Please enter a valid email address.' });
  }

  let decrementedProduct = null;

  try {
    // Step 1: Atomically reserve & decrement stock inside product-service
    const prodRes = await fetch(
      `${PRODUCT_SERVICE_URL}/api/products/${productId}/decrement`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-internal-secret': process.env.INTERNAL_API_SECRET,
        },
        body: JSON.stringify({ quantity }),
        signal: AbortSignal.timeout(5000),
      }
    );

    const prodPayload = await prodRes.json().catch(() => ({}));
    if (!prodRes.ok) {
      return res
        .status(prodRes.status >= 400 && prodRes.status < 500 ? prodRes.status : 502)
        .json({ error: prodPayload.error || 'Could not reserve product stock.' });
    }

    decrementedProduct = prodPayload.data;

    // Step 2: Always compute total server-side (never trust client prices)
    const unitPrice = Number(decrementedProduct.price);
    const totalPrice = Number((unitPrice * quantity).toFixed(2));

    // Step 3: Persist order in orders_db
    const { rows } = await pool.query(
      `INSERT INTO orders (
         product_id, product_name, quantity, total_price,
         customer_name, customer_email, status
       )
       VALUES ($1, $2, $3, $4, $5, $6, 'CONFIRMED')
       RETURNING id, product_id, product_name, quantity, total_price,
                 customer_name, customer_email, status, created_at`,
      [
        productId,
        decrementedProduct.name,
        quantity,
        totalPrice,
        customerName,
        customerEmail,
      ]
    );

    return res.status(201).json({
      message: 'Order confirmed!',
      data: rows[0],
    });
  } catch (err) {
    // Saga Compensation: restore stock if DB insert failed after stock decrement
    if (decrementedProduct) {
      fetch(`${PRODUCT_SERVICE_URL}/api/products/${productId}/increment`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-internal-secret': process.env.INTERNAL_API_SECRET,
        },
        body: JSON.stringify({ quantity }),
        signal: AbortSignal.timeout(5000),
      }).catch((rbErr) =>
        console.error('[Order-Service] Stock rollback failed:', rbErr.message)
      );
    }
    return next(err);
  }
});

// Admin Only: Update Order Status
app.patch('/api/orders/:id/status', requireAdmin, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const status = String(req.body?.status || '').toUpperCase().trim();

    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid order ID.' });
    }
    if (!VALID_STATUSES.includes(status)) {
      return res.status(400).json({
        error: `Status must be one of: ${VALID_STATUSES.join(', ')}`,
      });
    }

    const { rows } = await pool.query(
      `UPDATE orders SET status = $1 WHERE id = $2
       RETURNING id, product_id, product_name, quantity, total_price,
                 customer_name, customer_email, status, created_at`,
      [status, id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Order not found.' });
    }

    return res.json({ message: 'Order status updated.', data: rows[0] });
  } catch (err) {
    return next(err);
  }
});

// Global Error Handler
app.use((err, _req, res, _next) => {
  if (err.message === 'Not allowed by CORS') {
    return res.status(403).json({ error: 'Origin not allowed.' });
  }
  console.error('[Order-Service Error]:', err.message);
  return res.status(500).json({ error: 'Internal server error.' });
});

const server = app.listen(PORT, process.env.HOST || '127.0.0.1', () => {
  console.log(`[order-service] listening on 127.0.0.1:${PORT}`);
});

async function shutdown(signal) {
  console.log(`[order-service] ${signal} received, shutting down...`);
  server.close(async () => {
    await pool.end().catch(() => {});
    process.exit(0);
  });
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));