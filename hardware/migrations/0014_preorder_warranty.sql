-- The 3-year hardware and support add-on (src/preorders.ts, WARRANTY_ADDON_CENTS). SuperNovas reserved
-- below today's flat price ($599, before it became $799 with the warranty included) can add it when they
-- pay the balance. What they paid for it, US cents: 0 when not bought (or when it's included in the price).
ALTER TABLE preorders ADD COLUMN warranty_cents INTEGER NOT NULL DEFAULT 0;
