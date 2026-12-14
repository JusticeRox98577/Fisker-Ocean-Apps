-- Nova's driver profiles (GET/PUT/DELETE /nova/profile, src/profiles.ts): one profile per Ocean Live account, since the
-- profile is the driver's. Only profiles the driver linked to an account are here; unlinked profiles stay in the car.
-- `data` is the profile as Nova sends it (JSON: look, places, routes, media), never logged. Deleted with the account.
CREATE TABLE IF NOT EXISTS nova_profiles (
  account_id TEXT PRIMARY KEY,
  data TEXT NOT NULL,           -- JSON object, at most 64 KB
  version INTEGER NOT NULL,     -- 1 on the first save, +1 on each save (optimistic concurrency)
  updated TEXT NOT NULL,        -- ISO 8601 UTC: when the driver last changed it (Nova's clock, never in the future)
  saved TEXT NOT NULL           -- ISO 8601 UTC: when the server stored this version
);
