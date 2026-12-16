-- Hand updates (src/handupdate.ts, public/hand-update.html): Ocean owners reserve a spot to have Driftwood
-- installed or updated on their car's centre screen by hand, in person. The owner arranges the time and place by email.
CREATE TABLE hand_updates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  area TEXT NOT NULL,                      -- city or area
  times TEXT NOT NULL,                     -- preferred days and times, free text
  need TEXT NOT NULL,                      -- fresh-install | update | coastplay | other
  notes TEXT NOT NULL DEFAULT '',
  version TEXT NOT NULL DEFAULT '',        -- Driftwood version, if they know it
  heard TEXT NOT NULL DEFAULT '',          -- how they heard about it
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'scheduled', 'done', 'cancelled'))
);
CREATE INDEX hand_updates_created ON hand_updates (created_at);
