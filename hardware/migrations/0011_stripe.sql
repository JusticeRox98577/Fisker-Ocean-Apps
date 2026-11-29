-- Payments through Stripe (src/stripe.ts, src/preorders.ts). Each deposit or balance is paid from the
-- person's reservation page through a Stripe Checkout page for exactly that amount; the webhook marks it.
-- pay_state: '' | 'processing' (a bank payment that is clearing, a few days) | 'failed' (it bounced).
ALTER TABLE preorders ADD COLUMN pay_state TEXT NOT NULL DEFAULT '';
-- The Stripe PaymentIntent of each payment, for refunds and for finding it in the Stripe dashboard.
ALTER TABLE preorders ADD COLUMN deposit_pi TEXT;
ALTER TABLE preorders ADD COLUMN balance_pi TEXT;
-- Money given back so far, US cents.
ALTER TABLE preorders ADD COLUMN refunded_cents INTEGER NOT NULL DEFAULT 0;

-- Stripe webhook events already handled (Stripe can send one more than once).
CREATE TABLE stripe_events (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL
) WITHOUT ROWID;
