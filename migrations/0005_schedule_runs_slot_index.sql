-- runDue reads schedule_runs by slot alone every minute; the PK starts with (module, schedule), so that was a
-- full table scan (~8k rows x 1,440/day = D1 free-tier rows_read exhaustion). Housekeeping deletes by slot too.
CREATE INDEX IF NOT EXISTS schedule_runs_slot ON schedule_runs (slot);
