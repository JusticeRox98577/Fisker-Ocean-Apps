-- The Nova Light dev TX build (owner-only, Oceanlive-nova docs/light-tx-dev.md): the owner's own test board
-- may send frames on CAN channels 1-3, each command signed in /admin with the owner's dev command key. The
-- server only stores and relays the signed blobs (devtx.ts); it can't make one. Nothing here exists for a box
-- until the admin marks it "dev TX". All times in these two tables are Unix seconds.
CREATE TABLE dev_tx_boxes(
 uid TEXT PRIMARY KEY,                      -- the board's device ID (24 hex digits)
 dev_tx INTEGER NOT NULL DEFAULT 0,         -- 1: gets tx commands, live sessions and the dev release channel
 pub TEXT,                                  -- the dev command public key built into its firmware (64 hex)
 live_until INTEGER NOT NULL DEFAULT 0,     -- live session end (0 = none)
 live_kb INTEGER NOT NULL DEFAULT 0,        -- the board's total live-session data, as it reports it
 last_counter INTEGER NOT NULL DEFAULT 0,   -- the highest command counter the board has accepted
 tx_build INTEGER NOT NULL DEFAULT 0,       -- 1: its last check-in came from a TX build
 seen_at INTEGER,
 created_at INTEGER NOT NULL);
-- One row per signed command queued in /admin. code etc. come from the board's results (code 255 = cancelled here).
CREATE TABLE tx_commands(
 id INTEGER PRIMARY KEY AUTOINCREMENT, uid TEXT NOT NULL, counter INTEGER NOT NULL,
 kind INTEGER NOT NULL, preset INTEGER NOT NULL DEFAULT 0, blob TEXT NOT NULL,
 note TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
 delivered_at INTEGER, result_at INTEGER, code INTEGER, sent INTEGER,
 tec INTEGER, rec INTEGER, flags INTEGER, UNIQUE(uid,counter));
CREATE INDEX tx_commands_uid ON tx_commands(uid,counter);
