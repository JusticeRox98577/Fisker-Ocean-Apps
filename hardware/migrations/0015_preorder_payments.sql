-- Payments through Stripe, made safer (src/preorders.ts):
-- the reservation's latest Checkout page, so a new one expires it first (one reservation can't be paid twice
-- on two pages left open);
ALTER TABLE preorders ADD COLUMN checkout_session TEXT;
-- and payments that arrived after a cancellation and were refunded automatically: one row per payment, so
-- the webhook and the buyer's return from Stripe can't refund (and count) the same payment twice.
CREATE TABLE late_refunds (
  pi TEXT PRIMARY KEY,
  reservation INTEGER NOT NULL,
  amount INTEGER NOT NULL,
  at INTEGER NOT NULL
) WITHOUT ROWID;
