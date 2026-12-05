CREATE TABLE settings (module TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (module, key));
CREATE TABLE secrets (key TEXT PRIMARY KEY, iv TEXT NOT NULL, data TEXT NOT NULL);
CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER);
CREATE TABLE schedule_runs (module TEXT NOT NULL, schedule TEXT NOT NULL, slot TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (module, schedule, slot));
CREATE TABLE google_connections (email TEXT PRIMARY KEY, label TEXT NOT NULL, calendars TEXT NOT NULL DEFAULT '["primary"]', status TEXT NOT NULL DEFAULT 'ok');
