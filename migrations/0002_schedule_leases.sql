-- A claim is a lease until the run finishes: failed or killed runs can be retried.
ALTER TABLE schedule_runs ADD COLUMN done INTEGER NOT NULL DEFAULT 1;
ALTER TABLE schedule_runs ADD COLUMN attempts INTEGER NOT NULL DEFAULT 1;
