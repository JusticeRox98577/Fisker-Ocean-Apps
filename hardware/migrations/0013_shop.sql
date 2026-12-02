-- The parts shop (src/shop.ts, public/parts.html): spare cables and parts, paid through Stripe Checkout.

-- Stock per part. A SKU without a row has none, so nothing sells until stock is set in /admin.
CREATE TABLE shop_stock (
  sku TEXT PRIMARY KEY,
  qty INTEGER NOT NULL DEFAULT 0 CHECK (qty >= 0)
) WITHOUT ROWID;

-- One row per Checkout page. 'pending' until Stripe says it's paid (or the page expires: 'cancelled').
CREATE TABLE shop_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at INTEGER NOT NULL,
  email TEXT NOT NULL DEFAULT '',          -- from Stripe, once paid
  name TEXT NOT NULL DEFAULT '',           -- the shipping name, from Stripe
  items TEXT NOT NULL,                     -- JSON [{ sku, name, qty, price }], prices in US cents at the time
  subtotal_cents INTEGER NOT NULL,
  shipping_cents INTEGER NOT NULL,
  total_cents INTEGER NOT NULL,
  stripe_session TEXT,                     -- the Checkout page (cs_…)
  payment_intent TEXT,                     -- pi_…, for refunds and the Stripe dashboard
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'shipped', 'cancelled')),
  shipping_address TEXT,                   -- JSON, Stripe's address object (US only)
  tracking TEXT NOT NULL DEFAULT '',       -- the note given when it's marked shipped
  paid_at INTEGER,
  shipped_at INTEGER,
  stock_note TEXT NOT NULL DEFAULT ''      -- set when a part ran short (or the amount didn't match) at payment
);
CREATE INDEX shop_orders_status ON shop_orders (status, created_at);
