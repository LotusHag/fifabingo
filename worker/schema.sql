CREATE TABLE IF NOT EXISTS quotes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL UNIQUE COLLATE NOCASE,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS nights (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  size INTEGER NOT NULL,
  mode TEXT NOT NULL DEFAULT 'line', -- 'line': any row/column/diagonal wins; 'full': the whole card
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

-- card is a JSON array of quote texts (a snapshot, so deleting a quote never breaks a card);
-- marks is a JSON array of the same length holding the time each cell was marked, or 0.
CREATE TABLE IF NOT EXISTS players (
  id TEXT PRIMARY KEY,
  night_id INTEGER NOT NULL REFERENCES nights(id),
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  card TEXT NOT NULL,
  marks TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (night_id, name_key)
);

CREATE INDEX IF NOT EXISTS players_night ON players(night_id);
