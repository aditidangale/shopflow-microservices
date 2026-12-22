import { useEffect, useMemo, useState } from 'react';
import './App.css';

const TOKEN_KEY = 'shopflow_admin_token';
const CATEGORIES = ['All', 'Hardware', 'Audio', 'Displays', 'Accessories'];
const ORDER_STATUSES = ['CONFIRMED', 'SHIPPED', 'DELIVERED', 'CANCELLED'];

function formatPrice(value) {
  return `$${Number(value || 0).toFixed(2)}`;
}

function formatDate(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getStockBadge(stock) {
  if (stock <= 0) return { label: 'Out of Stock', cls: 'badge-out' };
  if (stock <= 5) return { label: `Low Stock (${stock})`, cls: 'badge-low' };
  return { label: `In Stock (${stock})`, cls: 'badge-ok' };
}

export default function App() {
  const [route, setRoute] = useState(
    window.location.pathname.startsWith('/admin') ? 'admin' : 'shop'
  );
  const [products, setProducts] = useState([]);
  const [loadingProducts, setLoadingProducts] = useState(true);
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');

  // Checkout Modal State
  const [checkoutProduct, setCheckoutProduct] = useState(null);
  const [qty, setQty] = useState(1);
  const [customerName, setCustomerName] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [receipt, setReceipt] = useState(null);

  // Admin State
  const [adminToken, setAdminToken] = useState(
    () => sessionStorage.getItem(TOKEN_KEY) || ''
  );
  const [adminUser, setAdminUser] = useState('');
  const [adminPass, setAdminPass] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);
  const [orders, setOrders] = useState([]);
  const [totalRevenue, setTotalRevenue] = useState(0);
  const [loadingOrders, setLoadingOrders] = useState(false);

  // Admin New Product Form
  const [newProd, setNewProd] = useState({
    name: '',
    category: 'Hardware',
    price: '',
    stock: '10',
    description: '',
  });
  const [creatingProduct, setCreatingProduct] = useState(false);

  // Toast Notification
  const [toast, setToast] = useState(null);

  function showToast(text, type = 'success') {
    setToast({ text, type });
    setTimeout(() => setToast(null), 4000);
  }

  function navigate(target) {
    const path = target === 'admin' ? '/admin' : '/';
    if (window.location.pathname !== path) {
      window.history.pushState({}, '', path);
    }
    setRoute(target);
  }

  useEffect(() => {
    const onPop = () =>
      setRoute(window.location.pathname.startsWith('/admin') ? 'admin' : 'shop');
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  async function fetchProducts() {
    setLoadingProducts(true);
    try {
      const res = await fetch('/api/products');
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to load catalog');
      setProducts(Array.isArray(json.data) ? json.data : []);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setLoadingProducts(false);
    }
  }

  async function fetchAdminOrders(token) {
    if (!token) return;
    setLoadingOrders(true);
    try {
      const res = await fetch('/api/orders', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json();
      if (res.status === 401) {
        handleAdminLogout('Session expired. Please sign in again.');
        return;
      }
      if (!res.ok) throw new Error(json.error || 'Failed to load orders');
      setOrders(Array.isArray(json.data) ? json.data : []);
      setTotalRevenue(Number(json.totalRevenue || 0));
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setLoadingOrders(false);
    }
  }

  useEffect(() => {
    fetchProducts();
  }, []);

  useEffect(() => {
    if (route === 'admin' && adminToken) {
      fetchAdminOrders(adminToken);
    }
  }, [route, adminToken]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      const matchCat =
        selectedCategory === 'All' ||
        p.category.toLowerCase() === selectedCategory.toLowerCase();
      const matchSearch =
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        (p.description || '').toLowerCase().includes(q);
      return matchCat && matchSearch;
    });
  }, [products, search, selectedCategory]);

  // Checkout Handlers
  function openCheckout(product) {
    setCheckoutProduct(product);
    setQty(1);
    setReceipt(null);
  }

  async function handlePlaceOrder(e) {
    e.preventDefault();
    if (!checkoutProduct) return;

    const quantity = Number(qty);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > checkoutProduct.stock) {
      showToast(`Enter a quantity between 1 and ${checkoutProduct.stock}.`, 'error');
      return;
    }

    setSubmittingOrder(true);
    try {
      const res = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          product_id: checkoutProduct.id,
          quantity,
          customer_name: customerName.trim(),
          customer_email: customerEmail.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Order failed');

      setReceipt(json.data);
      setCustomerName('');
      setCustomerEmail('');
      showToast(`Order #${json.data.id} confirmed!`);
      fetchProducts();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSubmittingOrder(false);
    }
  }

  // Admin Handlers
  async function handleAdminLogin(e) {
    e.preventDefault();
    setLoggingIn(true);
    try {
      const res = await fetch('/api/products/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: adminUser.trim(), password: adminPass }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Login failed');

      sessionStorage.setItem(TOKEN_KEY, json.token);
      setAdminToken(json.token);
      setAdminPass('');
      showToast('Signed in to Admin Portal');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setLoggingIn(false);
    }
  }

  function handleAdminLogout(msg = 'Signed out') {
    sessionStorage.removeItem(TOKEN_KEY);
    setAdminToken('');
    setOrders([]);
    showToast(msg, 'info');
  }

  async function handleCreateProduct(e) {
    e.preventDefault();
    setCreatingProduct(true);
    try {
      const res = await fetch('/api/products', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          name: newProd.name.trim(),
          category: newProd.category.trim(),
          price: Number(newProd.price),
          stock: Number(newProd.stock),
          description: newProd.description.trim(),
        }),
      });
      const json = await res.json();
      if (res.status === 401) {
        handleAdminLogout('Session expired. Please sign in again.');
        return;
      }
      if (!res.ok) throw new Error(json.error || 'Could not add product');

      setNewProd({ name: '', category: 'Hardware', price: '', stock: '10', description: '' });
      showToast(`Added "${json.data.name}"`);
      fetchProducts();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setCreatingProduct(false);
    }
  }

  async function handleAdjustStock(product, delta) {
    const nextStock = Math.max(0, product.stock + delta);
    try {
      const res = await fetch(`/api/products/${product.id}/stock`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ stock: nextStock }),
      });
      if (res.status === 401) {
        handleAdminLogout('Session expired. Please sign in again.');
        return;
      }
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || 'Failed to update stock');
      }
      fetchProducts();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function handleDeleteProduct(product) {
    if (!window.confirm(`Delete "${product.name}"?`)) return;
    try {
      const res = await fetch(`/api/products/${product.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      if (res.status === 401) {
        handleAdminLogout('Session expired. Please sign in again.');
        return;
      }
      if (!res.ok) throw new Error('Failed to delete product');
      showToast(`Deleted "${product.name}"`);
      fetchProducts();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function handleStatusChange(orderId, status) {
    try {
      const res = await fetch(`/api/orders/${orderId}/status`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ status }),
      });
      if (res.status === 401) {
        handleAdminLogout('Session expired. Please sign in again.');
        return;
      }
      if (!res.ok) throw new Error('Failed to update order status');
      fetchAdminOrders(adminToken);
      showToast(`Order #${orderId} → ${status}`);
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  const lowStockCount = products.filter((p) => p.stock <= 5).length;

  return (
    <div className="app-shell">
      {/* Navigation Bar */}
      <header className="navbar">
        <div className="nav-inner">
          <button className="brand-btn" onClick={() => navigate('shop')}>
            <span className="brand-mark">SF</span>
            <span className="brand-name">ShopFlow</span>
          </button>

          <nav className="nav-actions">
            <button
              className={`nav-link ${route === 'shop' ? 'active' : ''}`}
              onClick={() => navigate('shop')}
            >
              Storefront
            </button>
            <button
              className={`nav-link ${route === 'admin' ? 'active' : ''}`}
              onClick={() => navigate('admin')}
            >
              {adminToken ? 'Admin Dashboard' : 'Admin Portal'}
            </button>
          </nav>
        </div>
      </header>

      {/* Toast Banner */}
      {toast && (
        <div className={`toast toast-${toast.type}`} role="status">
          {toast.text}
        </div>
      )}

      <main className="main-content">
        {/* ================= STOREFRONT VIEW ================= */}
        {route === 'shop' && (
          <>
            <section className="hero">
              <div>
                <h1>Modern Tech, Delivered Fast</h1>
                <p>
                  Curated developer hardware, displays, and studio audio backed by
                  real-time inventory.
                </p>
              </div>
              <div className="search-wrap">
                <input
                  type="search"
                  className="search-input"
                  placeholder="Search keyboards, audio, displays..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  aria-label="Search products"
                />
              </div>
            </section>

            {/* Category Chips */}
            <div className="category-bar">
              {CATEGORIES.map((cat) => (
                <button
                  key={cat}
                  className={`chip ${selectedCategory === cat ? 'chip-active' : ''}`}
                  onClick={() => setSelectedCategory(cat)}
                >
                  {cat}
                </button>
              ))}
            </div>

            {/* Responsive Product Grid */}
            {loadingProducts ? (
              <div className="empty-state">Loading catalog...</div>
            ) : filteredProducts.length === 0 ? (
              <div className="empty-state">No products match your filter.</div>
            ) : (
              <section className="product-grid">
                {filteredProducts.map((product) => {
                  const stockBadge = getStockBadge(product.stock);
                  return (
                    <article key={product.id} className="product-card">
                      <div className="card-top">
                        <span className="cat-tag">{product.category}</span>
                        <span className={`stock-badge ${stockBadge.cls}`}>
                          {stockBadge.label}
                        </span>
                      </div>
                      <h2 className="product-title">{product.name}</h2>
                      <p className="product-desc">
                        {product.description || 'Built for reliable everyday performance.'}
                      </p>
                      <div className="card-footer">
                        <span className="product-price">
                          {formatPrice(product.price)}
                        </span>
                        <button
                          className="btn-primary"
                          disabled={product.stock <= 0}
                          onClick={() => openCheckout(product)}
                        >
                          {product.stock <= 0 ? 'Sold Out' : 'Order Now'}
                        </button>
                      </div>
                    </article>
                  );
                })}
              </section>
            )}
          </>
        )}

        {/* ================= ADMIN PORTAL VIEW ================= */}
        {route === 'admin' && (
          <section className="admin-section">
            {!adminToken ? (
              <div className="login-card">
                <h1>Admin Portal</h1>
                <p className="muted">
                  Sign in with your administrator credentials to manage inventory and
                  view customer orders.
                </p>
                <form onSubmit={handleAdminLogin} className="form-stack">
                  <label className="field">
                    <span>Username</span>
                    <input
                      type="text"
                      required
                      autoComplete="username"
                      value={adminUser}
                      onChange={(e) => setAdminUser(e.target.value)}
                      placeholder="admin"
                    />
                  </label>
                  <label className="field">
                    <span>Password</span>
                    <input
                      type="password"
                      required
                      autoComplete="current-password"
                      value={adminPass}
                      onChange={(e) => setAdminPass(e.target.value)}
                      placeholder="••••••••"
                    />
                  </label>
                  <button
                    type="submit"
                    className="btn-primary btn-full"
                    disabled={loggingIn}
                  >
                    {loggingIn ? 'Verifying...' : 'Sign In'}
                  </button>
                </form>
              </div>
            ) : (
              <>
                <div className="admin-header">
                  <div>
                    <h1>Admin Dashboard</h1>
                    <p className="muted">
                      Manage product catalog, stock levels, and customer orders.
                    </p>
                  </div>
                  <div className="admin-header-actions">
                    <button
                      className="btn-ghost"
                      onClick={() => {
                        fetchProducts();
                        fetchAdminOrders(adminToken);
                      }}
                    >
                      Refresh Data
                    </button>
                    <button
                      className="btn-danger"
                      onClick={() => handleAdminLogout()}
                    >
                      Sign Out
                    </button>
                  </div>
                </div>

                {/* KPI Strip */}
                <div className="kpi-grid">
                  <div className="kpi-card">
                    <span className="kpi-label">Catalog Products</span>
                    <strong className="kpi-value">{products.length}</strong>
                  </div>
                  <div className="kpi-card">
                    <span className="kpi-label">Low / Out of Stock</span>
                    <strong className="kpi-value">{lowStockCount}</strong>
                  </div>
                  <div className="kpi-card">
                    <span className="kpi-label">Total Orders</span>
                    <strong className="kpi-value">{orders.length}</strong>
                  </div>
                  <div className="kpi-card">
                    <span className="kpi-label">Confirmed Revenue</span>
                    <strong className="kpi-value">{formatPrice(totalRevenue)}</strong>
                  </div>
                </div>

                {/* Add Product Panel */}
                <div className="panel">
                  <h2>Add New Product</h2>
                  <form onSubmit={handleCreateProduct} className="add-product-grid">
                    <label className="field">
                      <span>Product Name</span>
                      <input
                        type="text"
                        required
                        minLength={2}
                        maxLength={120}
                        value={newProd.name}
                        onChange={(e) =>
                          setNewProd({ ...newProd, name: e.target.value })
                        }
                        placeholder="Ergonomic Laptop Stand"
                      />
                    </label>
                    <label className="field">
                      <span>Category</span>
                      <select
                        value={newProd.category}
                        onChange={(e) =>
                          setNewProd({ ...newProd, category: e.target.value })
                        }
                      >
                        {CATEGORIES.filter((c) => c !== 'All').map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      <span>Price (USD)</span>
                      <input
                        type="number"
                        step="0.01"
                        min="0.01"
                        required
                        value={newProd.price}
                        onChange={(e) =>
                          setNewProd({ ...newProd, price: e.target.value })
                        }
                        placeholder="49.99"
                      />
                    </label>
                    <label className="field">
                      <span>Initial Stock</span>
                      <input
                        type="number"
                        min="0"
                        required
                        value={newProd.stock}
                        onChange={(e) =>
                          setNewProd({ ...newProd, stock: e.target.value })
                        }
                      />
                    </label>
                    <label className="field field-wide">
                      <span>Short Description</span>
                      <input
                        type="text"
                        maxLength={400}
                        value={newProd.description}
                        onChange={(e) =>
                          setNewProd({ ...newProd, description: e.target.value })
                        }
                        placeholder="Brief feature highlight shown on storefront card"
                      />
                    </label>
                    <div className="field-submit">
                      <button
                        type="submit"
                        className="btn-primary"
                        disabled={creatingProduct}
                      >
                        {creatingProduct ? 'Saving...' : '+ Add Product'}
                      </button>
                    </div>
                  </form>
                </div>

                {/* Inventory Table */}
                <div className="panel">
                  <h2>Inventory Management</h2>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>ID</th>
                          <th>Product</th>
                          <th>Category</th>
                          <th>Price</th>
                          <th>Stock</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {products.map((p) => (
                          <tr key={p.id}>
                            <td>#{p.id}</td>
                            <td>{p.name}</td>
                            <td>{p.category}</td>
                            <td>{formatPrice(p.price)}</td>
                            <td>{p.stock}</td>
                            <td className="row-actions">
                              <button
                                className="btn-ghost-sm"
                                onClick={() => handleAdjustStock(p, 5)}
                              >
                                +5
                              </button>
                              <button
                                className="btn-ghost-sm"
                                onClick={() => handleAdjustStock(p, -1)}
                                disabled={p.stock <= 0}
                              >
                                -1
                              </button>
                              <button
                                className="btn-danger-sm"
                                onClick={() => handleDeleteProduct(p)}
                              >
                                Delete
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Private Orders Table */}
                <div className="panel">
                  <h2>Customer Orders</h2>
                  {loadingOrders ? (
                    <p className="muted">Loading orders...</p>
                  ) : orders.length === 0 ? (
                    <p className="muted">No orders placed yet.</p>
                  ) : (
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Order #</th>
                            <th>Customer</th>
                            <th>Email</th>
                            <th>Product</th>
                            <th>Qty</th>
                            <th>Total</th>
                            <th>Date</th>
                            <th>Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {orders.map((o) => (
                            <tr key={o.id}>
                              <td>#{o.id}</td>
                              <td>{o.customer_name}</td>
                              <td>{o.customer_email}</td>
                              <td>{o.product_name || `Product #${o.product_id}`}</td>
                              <td>{o.quantity}</td>
                              <td>{formatPrice(o.total_price)}</td>
                              <td>{formatDate(o.created_at)}</td>
                              <td>
                                <select
                                  className="status-select"
                                  value={o.status}
                                  onChange={(e) =>
                                    handleStatusChange(o.id, e.target.value)
                                  }
                                >
                                  {ORDER_STATUSES.map((s) => (
                                    <option key={s} value={s}>
                                      {s}
                                    </option>
                                  ))}
                                </select>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </>
            )}
          </section>
        )}
      </main>

      {/* ================= CHECKOUT MODAL ================= */}
      {checkoutProduct && (
        <div
          className="modal-backdrop"
          onClick={() => setCheckoutProduct(null)}
        >
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>{receipt ? 'Order Confirmed' : 'Place Order'}</h2>
              <button
                className="modal-close"
                onClick={() => setCheckoutProduct(null)}
                aria-label="Close modal"
              >
                ×
              </button>
            </div>

            {receipt ? (
              <div className="receipt">
                <p className="receipt-badge">Order #{receipt.id} • {receipt.status}</p>
                <p>
                  Thank you, <strong>{receipt.customer_name}</strong>! Your order has
                  been confirmed and is being prepared for dispatch.
                </p>
                <div className="receipt-summary">
                  <div>
                    <span>Item</span>
                    <strong>{receipt.product_name}</strong>
                  </div>
                  <div>
                    <span>Quantity</span>
                    <strong>{receipt.quantity}</strong>
                  </div>
                  <div>
                    <span>Total Charged</span>
                    <strong>{formatPrice(receipt.total_price)}</strong>
                  </div>
                </div>
                <button
                  className="btn-primary btn-full"
                  onClick={() => setCheckoutProduct(null)}
                >
                  Continue Shopping
                </button>
              </div>
            ) : (
              <form onSubmit={handlePlaceOrder} className="form-stack">
                <div className="checkout-item">
                  <div>
                    <strong>{checkoutProduct.name}</strong>
                    <span className="muted">
                      {formatPrice(checkoutProduct.price)} each •{' '}
                      {checkoutProduct.stock} available
                    </span>
                  </div>
                </div>

                <label className="field">
                  <span>Quantity</span>
                  <input
                    type="number"
                    min={1}
                    max={Math.min(50, checkoutProduct.stock)}
                    required
                    value={qty}
                    onChange={(e) => setQty(e.target.value)}
                  />
                </label>

                <label className="field">
                  <span>Full Name</span>
                  <input
                    type="text"
                    required
                    minLength={2}
                    maxLength={100}
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="Your full name"
                  />
                </label>

                <label className="field">
                  <span>Email Address</span>
                  <input
                    type="email"
                    required
                    value={customerEmail}
                    onChange={(e) => setCustomerEmail(e.target.value)}
                    placeholder="you@example.com"
                  />
                </label>

                <div className="order-total">
                  <span>Estimated Total</span>
                  <strong>
                    {formatPrice(Number(checkoutProduct.price) * Math.max(1, Number(qty) || 1))}
                  </strong>
                </div>

                <button
                  type="submit"
                  className="btn-primary btn-full"
                  disabled={submittingOrder}
                >
                  {submittingOrder ? 'Processing Order...' : 'Confirm Order'}
                </button>
              </form>
            )}
          </div>
        </div>
      )}

      {/* ================= NATURAL STORE FOOTER ================= */}
      <footer className="site-footer">
        <div className="footer-inner">
          <div className="footer-brand">
            <div className="footer-logo">
              <span className="brand-mark">SF</span>
              <span className="brand-name">ShopFlow</span>
            </div>
            <p className="footer-tagline">
              Thoughtfully curated tech essentials for modern desks, creators, and
              everyday work.
            </p>
            <p className="footer-trust">
              Free shipping on orders over $75 · 30-day easy returns
            </p>
          </div>

          <div className="footer-col">
            <h3>Shop</h3>
            <ul>
              {CATEGORIES.map((cat) => (
                <li key={cat}>
                  <button
                    type="button"
                    className="footer-link"
                    onClick={() => {
                      setSelectedCategory(cat);
                      navigate('shop');
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                  >
                    {cat === 'All' ? 'All Products' : cat}
                  </button>
                </li>
              ))}
            </ul>
          </div>

          <div className="footer-col">
            <h3>Account</h3>
            <ul>
              <li>
                <button
                  type="button"
                  className="footer-link"
                  onClick={() => {
                    navigate('shop');
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                >
                  Browse Store
                </button>
              </li>
              <li>
                <button
                  type="button"
                  className="footer-link"
                  onClick={() => {
                    navigate('admin');
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                >
                  Store Management
                </button>
              </li>
            </ul>
          </div>

          <div className="footer-col">
            <h3>Customer Care</h3>
            <ul className="footer-info">
              <li>support@shopflow-aditi.duckdns.org</li>
              <li>Mon – Sat, 9:00 AM – 6:00 PM IST</li>
              <li>1-year manufacturer warranty</li>
              <li>Secure encrypted checkout</li>
            </ul>
          </div>
        </div>

        <div className="footer-bottom">
          <span>© {new Date().getFullYear()} ShopFlow. All rights reserved.</span>
          <span>Privacy · Terms · Shipping &amp; Returns</span>
        </div>
      </footer>
    </div>
  );
}