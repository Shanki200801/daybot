-- Free text sent to the bot, kept until the board bridge forwards it.
CREATE TABLE inbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  forwarded_at INTEGER
);
CREATE INDEX inbox_pending ON inbox (forwarded_at, id);
