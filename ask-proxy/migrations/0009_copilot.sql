-- Nova's voice copilot (POST /copilot, src/copilot.ts): one row per round (one call to Claude).
-- Never tool inputs or results (they can hold places and car data), never a position or IP address.
-- Deleted with the account and after LOG_RETENTION_DAYS (90), like questions.
CREATE TABLE IF NOT EXISTS copilot_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,             -- ISO 8601 UTC
  conv_id TEXT NOT NULL,        -- random UUID per conversation (question + its follow-ups)
  round INTEGER NOT NULL,       -- 0 for the first call of the conversation
  device TEXT NOT NULL,         -- Nova's install (library) ID
  account_id TEXT NOT NULL,
  lang TEXT,                    -- the car's language (context.lang)
  nova_version TEXT,            -- X-Nova-Version
  question TEXT NOT NULL,       -- the dictated question
  follow_up TEXT,               -- the follow-up question this round answers, if any
  tools TEXT,                   -- JSON array of the tool names Claude asked for in this round
  answer_chars INTEGER,         -- length of the spoken answer, when this round gave one (never its text)
  stop_reason TEXT NOT NULL,
  cost_micros INTEGER NOT NULL, -- US dollars x 1,000,000
  model TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS copilot_log_ts ON copilot_log (ts);
CREATE INDEX IF NOT EXISTS copilot_log_account ON copilot_log (account_id);

-- Single-use conversation states: a round is claimed here before Claude is called, so a replayed state is refused
-- (409). Released again when the call to Claude fails, so the car can retry. Kept for 2 days (daily cleanup).
CREATE TABLE IF NOT EXISTS copilot_rounds (
  conv_id TEXT NOT NULL,
  round INTEGER NOT NULL,
  ts TEXT NOT NULL,             -- ISO 8601 UTC
  PRIMARY KEY (conv_id, round)
);
CREATE INDEX IF NOT EXISTS copilot_rounds_ts ON copilot_rounds (ts);

-- The copilot's counters (questions, rounds and cost per account and day, questions per network and day, cost per
-- month), incremented atomically with INSERT ... ON CONFLICT DO UPDATE ... RETURNING. Deleted once expired.
CREATE TABLE IF NOT EXISTS copilot_counters (
  key TEXT PRIMARY KEY,
  n INTEGER NOT NULL,
  expires TEXT NOT NULL         -- ISO 8601 UTC
);
CREATE INDEX IF NOT EXISTS copilot_counters_expires ON copilot_counters (expires);
