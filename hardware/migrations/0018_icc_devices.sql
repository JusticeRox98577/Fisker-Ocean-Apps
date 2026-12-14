-- Devices that asked the app-icc update target for updates with an X-Nova-Device header (releases.ts recordDevice):
-- a one-way hash of an install's device id, never the id itself. Shown in /admin (Releases) only, so the owner can
-- find their own device's hash for OWNER_DEVICE_IDS. One row per device (its last check wins); at most 1000 rows,
-- and rows not seen for 90 days are deleted by the daily cleanup. Times are Unix milliseconds.
CREATE TABLE icc_devices(
 device TEXT PRIMARY KEY,           -- 64 hex digits
 version INTEGER NOT NULL,          -- the versionCode it said it has (have=)
 key_ok INTEGER NOT NULL,           -- 1: its last check carried a valid owner key
 checks INTEGER NOT NULL DEFAULT 1,
 first_seen INTEGER NOT NULL,
 last_seen INTEGER NOT NULL);
CREATE INDEX icc_devices_seen ON icc_devices(last_seen);
