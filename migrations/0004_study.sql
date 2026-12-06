-- Study lessons delivered so far. A lesson with no row hasn't been sent yet.
CREATE TABLE study (
  id TEXT PRIMARY KEY,                 -- lesson id, e.g. dsa-01
  sent_at INTEGER NOT NULL,            -- epoch ms; delivery order
  sent_date TEXT NOT NULL,             -- owner's local date, YYYY-MM-DD
  status TEXT NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'got', 'again')),
  due TEXT                             -- local date the lesson is due for review (status 'again')
);
CREATE INDEX study_due ON study (status, due);
