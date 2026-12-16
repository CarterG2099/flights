-- When a finished search's best prices were last rechecked because someone opened it.
ALTER TABLE searches ADD COLUMN last_recheck_at INTEGER;
