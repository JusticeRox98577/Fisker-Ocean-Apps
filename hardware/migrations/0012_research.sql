-- The Nova Light research build (Oceanlive-nova fw/nrf/src_light/research.c): the owner's own board
-- maps the car's CAN networks. Nothing here exists for a box until the admin marks it "research".
CREATE TABLE research_boxes (
  uid TEXT PRIMARY KEY,                 -- the board's device ID (24 hex digits)
  research INTEGER NOT NULL DEFAULT 0,  -- 1: its check-ins get the research block and its uploads are kept
  rates TEXT NOT NULL DEFAULT '[-1,-1,-1,-1]', -- per CAN channel: index into the firmware's bit rate list, -1 = detect
  capture INTEGER NOT NULL DEFAULT 0,   -- the last capture asked for ("Capture now" adds one)
  stats BLOB,                           -- the latest ID map ("NLR1" block), replaced at every upload
  stats_at INTEGER,
  created_at INTEGER NOT NULL
);

-- One row per "Capture now". The board answers with its meta, then the log sectors, then "end".
CREATE TABLE research_captures (
  uid TEXT NOT NULL,
  capture INTEGER NOT NULL,
  asked_at INTEGER NOT NULL,
  meta TEXT,                            -- the board's meta, one line of JSON
  seq INTEGER,                          -- the newest log sector's sequence number when the log was frozen
  sectors INTEGER,                      -- how many sectors the board will send (up to 512)
  started_at INTEGER,                   -- when the meta arrived
  finished_at INTEGER,                  -- when "end" arrived
  PRIMARY KEY (uid, capture)
);

-- The log sectors of a capture, 4096 bytes each, exactly as they are in the board's log flash.
-- A sector sent twice (its answer was lost) replaces the first copy.
CREATE TABLE research_sectors (
  uid TEXT NOT NULL,
  capture INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (uid, capture, seq)
);
