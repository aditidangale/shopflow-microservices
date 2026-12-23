require('dotenv').config();
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');
const { createClient } = require('redis');

// Fail fast if critical secrets are missing
const REQUIRED_ENV = [
  'DATABASE_URL',
  'REDIS_URL',
  'INTERNAL_API_SECRET',
  'JWT_SECRET',
  'ADMIN_USERNAME',
  'ADMIN_PASSWORD_HASH',
];
for (const key of REQUIRED_ENV) {
  if (!process.env[key]) {
    console.error(`[FATAL] Missing required env var: ${key}`);
    process.exit(1);
  }
}

const PORT = Number(process.env.PORT) || 4001;
const CACHE_KEY_ALL = 'shopflow:products:all';
const CACHE_TTL_SEC = 60;

const ALLOWED_ORIGINS = (
  process.env.ALLOWED_ORIGIN || 'https://shopflow-aditi.duckdns.org'
)
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // Behind 1 Nginx reverse proxy

// Security Middleware
app.use(helmet());
app.use(
  cors({
    origin(origin, callback) {
      if (!origin || ALLOWED_ORIGINS.includes(origin)) {
        return callback(null, true);
      }
      return callback(new Error('Not allowed by CORS'));
    },
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  })
);
app.use(express.json({ limit: '16kb' }));

// Rate Limiting (per real client IP via trust proxy)
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 150,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please slow down and try again.' },
});

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many failed login attempts. Try again in 15 minutes.' },
});

app.use('/api/', apiLimiter);

// Database & Redis Clients
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

const redisClient = createClient({
  url: process.env.REDIS_URL,
  socket: {
    reconnectStrategy: (retries) => Math.min(retries * 200, 3000),
  },
});

redisClient.on('error', (err) => {
  console.error('[Redis] Error:', err.message);
});

(async () => {
  try {
    await redisClient.connect();
    console.log('[Redis] Connected');
  } catch (err) {
    console.error('[Redis] Initial connect failed:', err.message);
  }
})();

// Helpers
async function invalidateCache() {
  if (redisClient.isReady) {
    try {
      await redisClient.del(CACHE_KEY_ALL);
    } catch (err) {
      console.error('[Redis] Cache invalidation failed:', err.message);
    }
  }
}

function timingSafeMatch(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const bufA = Buffer.from(provided);
  const bufB = Buffer.from(expected);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// Auth Middleware: Admin JWT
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

// Auth Middleware: Internal Service-to-Service Secret
function requireInternalSecret(req, res, next) {
  const provided = req.headers['x-internal-secret'];
  if (!timingSafeMatch(provided, process.env.INTERNAL_API_SECRET)) {
    return res.status(403).json({ error: 'Forbidden: internal service access only.' });
  }
  return next();
}

// Health Endpoint (also aliased to /health for Docker/Kubernetes probes)
async function healthHandler(_req, res) {
  try {
    await pool.query('SELECT 1');
    const redisState = redisClient.isReady ? 'connected' : 'disconnected';
    return res.json({
      service: 'product-service',
      status: 'ok',
      db: 'connected',
      redis: redisState,
      timestamp: new Date().toISOString(),
    });
  } catch {
    return res.status(503).json({
      service: 'product-service',
      status: 'degraded',
      db: 'disconnected',
    });
  }
}
app.get('/health', healthHandler);
app.get('/health/products', healthHandler);

// Admin Login -> Issues 2-hour JWT
app.post('/api/products/admin/login', loginLimiter, async (req, res) => {
  try {
    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');

    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password are required.' });
    }

    const userMatch = timingSafeMatch(username, process.env.ADMIN_USERNAME);
    const passMatch = await bcrypt.compare(password, process.env.ADMIN_PASSWORD_HASH);

    if (!userMatch || !passMatch) {
      return res.status(401).json({ error: 'Invalid username or password.' });
    }

    const token = jwt.sign(
      { sub: username, role: 'admin' },
      process.env.JWT_SECRET,
      { algorithm: 'HS256', expiresIn: '2h' }
    );

    return res.json({ token, username, expiresIn: '2h' });
  } catch (err) {
    console.error('[Login] Error:', err.message);
    return res.status(500).json({ error: 'Authentication error.' });
  }
});

// Public: List Products (Redis Read-Through Cache)
app.get('/api/products', async (req, res, next) => {
  try {
    const search = String(req.query.search || '').trim().toLowerCase();
    const category = String(req.query.category || '').trim();

    let products = null;
    let source = 'postgresql';

    if (redisClient.isReady) {
      try {
        const cached = await redisClient.get(CACHE_KEY_ALL);
        if (cached) {
          products = JSON.parse(cached);
          source = 'redis-cache';
        }
      } catch (err) {
        console.error('[Redis] Read error:', err.message);
      }
    }

    if (!products) {
      const result = await pool.query(
        'SELECT id, name, category, price, stock, description, created_at FROM products ORDER BY id ASC'
      );
      products = result.rows;
      if (redisClient.isReady) {
        redisClient
          .set(CACHE_KEY_ALL, JSON.stringify(products), { EX: CACHE_TTL_SEC })
          .catch((err) => console.error('[Redis] Write error:', err.message));
      }
    }

    let filtered = products;
    if (category && category.toLowerCase() !== 'all') {
      filtered = filtered.filter(
        (p) => p.category.toLowerCase() === category.toLowerCase()
      );
    }
    if (search) {
      filtered = filtered.filter(
        (p) =>
          p.name.toLowerCase().includes(search) ||
          p.category.toLowerCase().includes(search) ||
          (p.description || '').toLowerCase().includes(search)
      );
    }

    return res.json({ source, count: filtered.length, data: filtered });
  } catch (err) {
    return next(err);
  }
});

// Public: Get Single Product
app.get('/api/products/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid product ID.' });
    }
    const { rows } = await pool.query(
      'SELECT id, name, category, price, stock, description, created_at FROM products WHERE id = $1',
      [id]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Product not found.' });
    }
    return res.json({ data: rows[0] });
  } catch (err) {
    return next(err);
  }
});

// Admin: Create Product
app.post('/api/products', requireAdmin, async (req, res, next) => {
  try {
    const name = String(req.body?.name || '').trim();
    const category = String(req.body?.category || '').trim();
    const description = String(req.body?.description || '').trim().slice(0, 400);
    const price = Number(req.body?.price);
    const stock = Number(req.body?.stock);

    if (name.length < 2 || name.length > 120) {
      return res.status(400).json({ error: 'Name must be 2–120 characters.' });
    }
    if (category.length < 2 || category.length > 60) {
      return res.status(400).json({ error: 'Category must be 2–60 characters.' });
    }
    if (!Number.isFinite(price) || price <= 0 || price > 100000) {
      return res.status(400).json({ error: 'Price must be a positive number.' });
    }
    if (!Number.isInteger(stock) || stock < 0 || stock > 100000) {
      return res.status(400).json({ error: 'Stock must be a whole number >= 0.' });
    }

    const { rows } = await pool.query(
      `INSERT INTO products (name, category, price, stock, description)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, category, price, stock, description, created_at`,
      [name, category, price.toFixed(2), stock, description]
    );

    await invalidateCache();
    return res.status(201).json({ message: 'Product added.', data: rows[0] });
  } catch (err) {
    return next(err);
  }
});

// Admin: Update Stock
app.patch('/api/products/:id/stock', requireAdmin, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const stock = Number(req.body?.stock);

    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid product ID.' });
    }
    if (!Number.isInteger(stock) || stock < 0 || stock > 100000) {
      return res.status(400).json({ error: 'Stock must be a whole number >= 0.' });
    }

    const { rows } = await pool.query(
      'UPDATE products SET stock = $1 WHERE id = $2 RETURNING id, name, category, price, stock, description',
      [stock, id]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Product not found.' });
    }

    await invalidateCache();
    return res.json({ message: 'Stock updated.', data: rows[0] });
  } catch (err) {
    return next(err);
  }
});

// Admin: Delete Product
app.delete('/api/products/:id', requireAdmin, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid product ID.' });
    }

    const { rowCount } = await pool.query('DELETE FROM products WHERE id = $1', [id]);
    if (rowCount === 0) {
      return res.status(404).json({ error: 'Product not found.' });
    }

    await invalidateCache();
    return res.json({ message: 'Product deleted.' });
  } catch (err) {
    return next(err);
  }
});

// Internal Only: Atomic Stock Decrement (prevents race-condition overselling)
app.post('/api/products/:id/decrement', requireInternalSecret, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const quantity = Number(req.body?.quantity);

    if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(quantity) || quantity <= 0) {
      return res.status(400).json({ error: 'Valid product ID and positive quantity required.' });
    }

    const { rows } = await pool.query(
      `UPDATE products
       SET stock = stock - $1
       WHERE id = $2 AND stock >= $1
       RETURNING id, name, category, price, stock`,
      [quantity, id]
    );

    if (rows.length === 0) {
      const exists = await pool.query('SELECT stock FROM products WHERE id = $1', [id]);
      if (exists.rows.length === 0) {
        return res.status(404).json({ error: 'Product not found.' });
      }
      return res.status(409).json({
        error: `Insufficient stock. Only ${exists.rows[0].stock} left.`,
      });
    }

    await invalidateCache();
    return res.json({ message: 'Stock decremented.', data: rows[0] });
  } catch (err) {
    return next(err);
  }
});

// Internal Only: Saga Compensation Rollback (restores stock if order DB insert fails)
app.post('/api/products/:id/increment', requireInternalSecret, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const quantity = Number(req.body?.quantity);

    if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(quantity) || quantity <= 0) {
      return res.status(400).json({ error: 'Valid product ID and positive quantity required.' });
    }

    await pool.query('UPDATE products SET stock = stock + $1 WHERE id = $2', [quantity, id]);
    await invalidateCache();
    return res.json({ message: 'Stock restored.' });
  } catch (err) {
    return next(err);
  }
});

// Global Error Handler (never leaks internal stack traces)
app.use((err, _req, res, _next) => {
  if (err.message === 'Not allowed by CORS') {
    return res.status(403).json({ error: 'Origin not allowed.' });
  }
  console.error('[Product-Service Error]:', err.message);
  return res.status(500).json({ error: 'Internal server error.' });
});

const server = app.listen(PORT, process.env.HOST || '127.0.0.1', () => {
  console.log(`[product-service] listening on 127.0.0.1:${PORT}`);
});

// Graceful Shutdown (PM2, Docker, Kubernetes ready)
async function shutdown(signal) {
  console.log(`[product-service] ${signal} received, shutting down...`);
  server.close(async () => {
    await pool.end().catch(() => {});
    if (redisClient.isOpen) await redisClient.disconnect().catch(() => {});
    process.exit(0);
  });
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));